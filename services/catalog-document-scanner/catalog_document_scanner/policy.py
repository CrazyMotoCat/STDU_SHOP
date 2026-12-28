"""Context-specific, closed passive graph and page-content validation."""
from __future__ import annotations

import io
import re
import struct
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any

from PIL import Image, JpegImagePlugin  # load decoder before parser sandbox

from .common import (
    MAX_DEPTH, MAX_IMAGE_PIXELS, MAX_PAGES, MAX_STREAM,
    invalid, unsupported, resource_limit,
)
from .static_streams import validate_sfnt, validate_icc
from .syntax import (
    Name, Ref, Stream, Word, Physical, Lexer, decode_stream, dict_keys, integer,
)

NAME_ID = re.compile(r"[A-Za-z0-9._+,-]{1,128}\Z")
INTENTS = {"AbsoluteColorimetric", "RelativeColorimetric", "Saturation", "Perceptual"}
STANDARD_FONTS = {
    "Courier", "Courier-Bold", "Courier-Oblique", "Courier-BoldOblique",
    "Helvetica", "Helvetica-Bold", "Helvetica-Oblique", "Helvetica-BoldOblique",
    "Times-Roman", "Times-Bold", "Times-Italic", "Times-BoldItalic",
    "Symbol", "ZapfDingbats",
}
ENCODINGS = {"StandardEncoding", "WinAnsiEncoding", "MacRomanEncoding", "MacExpertEncoding", "PDFDocEncoding"}
MARKED_TAGS = {
    "Artifact", "Span", "P", "Figure", "Form", "Link", "Document", "Part",
    "Art", "Sect", "Div", "H", "H1", "H2", "H3", "H4", "H5", "H6",
    "L", "LI", "Lbl", "LBody", "Table", "TR", "TH", "TD", "THead", "TBody",
    "TFoot", "Caption", "Quote", "Note", "Reference", "Code", "BibEntry",
}
# Link/Form are marked-content labels only, not annotations/forms. No action
# dictionary or active marked-content property is accepted.
METADATA_KEYS = {"Author", "Title", "Subject", "Keywords", "Creator", "Producer", "CreationDate", "ModDate", "Trapped"}


def n(v, allowed=None):
    if not isinstance(v, Name) or (allowed is not None and str(v) not in allowed):
        unsupported()
    return str(v)


def dynamic(v):
    value = n(v) if isinstance(v, Name) else v
    if not isinstance(value, str) or not NAME_ID.fullmatch(value):
        unsupported()
    return value


def bstr(v, maximum=4096):
    if type(v) is not bytes or len(v) > maximum:
        unsupported()
    return v


def boolean(v):
    if type(v) is not bool:
        unsupported()
    return v


def number(v, lower=-10**9, upper=10**9):
    if type(v) not in (int, Decimal) or not lower <= v <= upper:
        unsupported()
    return v


def nums(v, count=None, lower=-10**9, upper=10**9):
    if not isinstance(v, list) or (count is not None and len(v) != count):
        unsupported()
    return [number(x, lower, upper) for x in v]


def box(v):
    a = nums(v, 4)
    if a[2] <= a[0] or a[3] <= a[1]:
        invalid()
    return a


def matrix(v):
    nums(v, 6)


@dataclass
class ColorSpace:
    components: int
    upper: int | Decimal = 1
    lower: int | Decimal = 0


@dataclass
class Resources:
    fonts: dict[str, Any] = field(default_factory=dict)
    images: dict[str, Any] = field(default_factory=dict)
    states: dict[str, Any] = field(default_factory=dict)
    spaces: dict[str, ColorSpace] = field(default_factory=dict)
    properties: dict[str, Any] = field(default_factory=dict)


class Validator:
    def __init__(self, pdf: Physical):
        self.pdf = pdf
        self.used: set[tuple[int, int]] = set(pdf.structural)
        self.active: set[tuple[int, int]] = set()
        self.page_nodes: set[tuple[int, int]] = set()
        self.page_count = 0
        self.graph_visits = 0

    def visit(self, n=1):
        self.graph_visits += n
        if self.graph_visits > 200_000:
            resource_limit()

    def resolve(self, value):
        self.visit()
        if isinstance(value, Ref):
            self.used.add(value.key)
            obj = self.pdf.lookup(value)
            if isinstance(obj, Ref):  # unsupported reference chains
                unsupported()
            return obj
        return value

    def dictionary(self, value, required, allowed):
        obj = self.resolve(value)
        dict_keys(obj, required, allowed)
        return obj

    def sequence(self, value, length=None):
        seq = self.resolve(value)
        if not isinstance(seq, list) or (length is not None and len(seq) != length):
            unsupported()
        self.visit(len(seq))
        return seq

    def stream(self, value, required=(), allowed=()):
        st = self.resolve(value)
        if not isinstance(st, Stream):
            unsupported()
        common = {"Length", "Filter", "DecodeParms"}
        dict_keys(st.attrs, set(required) | {"Length"}, set(allowed) | common)
        length = self.resolve(st.attrs["Length"])
        if type(length) is not int or length != len(st.raw):
            invalid()
        data = decode_stream(st, self.pdf.budget)
        return st, data

    def guard(self, value):
        # Recursive structures other than the explicit page Parent pointer must
        # not cycle, and depth is bounded even when each node is indirect.
        if not isinstance(value, Ref):
            return None
        key = value.key
        if key in self.active:
            invalid()
        if len(self.active) >= MAX_DEPTH:
            resource_limit()
        self.active.add(key)
        return key

    def unguard(self, key):
        if key is not None:
            self.active.remove(key)

    def validate(self):
        trailer = self.pdf.trailer
        if "ID" in trailer:
            ids = self.sequence(trailer["ID"], 2)
            for x in ids:
                bstr(self.resolve(x), 256)
        if "Info" in trailer:
            info = self.dictionary(trailer["Info"], (), METADATA_KEYS)
            for k, v in info.items():
                v = self.resolve(v)
                if k == "Trapped":
                    n(v, {"True", "False", "Unknown"})
                else:
                    bstr(v, 1024)
        root = self.dictionary(
            trailer["Root"], {"Type", "Pages"},
            {"Type", "Pages", "PageMode", "PageLayout", "Version", "OutputIntents"},
        )
        n(root["Type"], {"Catalog"})
        if "PageMode" in root:
            n(root["PageMode"], {"UseNone"})
        if "PageLayout" in root:
            n(root["PageLayout"], {"SinglePage", "OneColumn", "TwoColumnLeft", "TwoColumnRight", "TwoPageLeft", "TwoPageRight"})
        if "Version" in root:
            n(root["Version"], {self.pdf.version})
        if "OutputIntents" in root:
            for intent in self.sequence(root["OutputIntents"]):
                self.output_intent(intent)
        count = self.pages(root["Pages"], None, None, None, 0)
        if count == 0:
            unsupported()
        if count > MAX_PAGES:
            resource_limit()
        # Even a syntactically valid unreferenced object cannot be admitted.
        # ObjStm/XRef and exact indirect length scalars were verified physically.
        if self.used != set(self.pdf.objects):
            unsupported()

    def pages(self, value, parent, inherited_box, inherited_resources, depth):
        if depth > MAX_DEPTH:
            resource_limit()
        if not isinstance(value, Ref) or value.key in self.page_nodes:
            invalid()
        self.page_nodes.add(value.key)
        page = self.resolve(value)
        if not isinstance(page, dict):
            invalid()
        typ = n(page.get("Type"), {"Page", "Pages"})
        if parent is None:
            if typ != "Pages" or "Parent" in page:
                invalid()
        elif page.get("Parent") != parent:
            invalid()
        common = {"Type", "Parent", "Resources", "MediaBox", "CropBox", "Rotate"}
        if typ == "Pages":
            dict_keys(page, {"Type", "Kids", "Count"}, common | {"Kids", "Count"})
        else:
            dict_keys(page, {"Type", "Parent"}, common | {"Contents", "BleedBox", "TrimBox", "ArtBox", "UserUnit", "Trans"})
        media = box(self.sequence(page["MediaBox"], 4)) if "MediaBox" in page else inherited_box
        for key in ("CropBox", "BleedBox", "TrimBox", "ArtBox"):
            if key in page:
                box(self.sequence(page[key], 4))
        if "Rotate" in page:
            rotate = integer(self.resolve(page["Rotate"]), -3600, 3600)
            if rotate % 90:
                invalid()
        resources = self.resources(page["Resources"]) if "Resources" in page else inherited_resources
        if typ == "Pages":
            count_value=self.resolve(page["Count"])
            if type(count_value) is int and count_value>MAX_PAGES:
                resource_limit()
            expected = integer(count_value, 0, MAX_PAGES)
            kids = self.sequence(page["Kids"])
            if len(kids) > MAX_PAGES:
                resource_limit()
            actual = sum(self.pages(k, value, media, resources, depth + 1) for k in kids)
            if actual != expected:
                invalid()
            return actual
        self.page_count += 1
        if self.page_count > MAX_PAGES:
            resource_limit()
        if media is None:
            invalid()
        if "UserUnit" in page:
            if self.pdf.version < "1.6": unsupported()
            number(self.resolve(page["UserUnit"]), Decimal("0.001"), 75000)
        if "Trans" in page:
            self.dictionary(page["Trans"], (), ())
        if "Contents" in page:
            content = self.resolve(page["Contents"])
            values = content if isinstance(content, list) else [page["Contents"]]
            interpreter = ContentInterpreter(self, resources if resources else Resources())
            for content_value in values:
                stream, data = self.stream(content_value)
                if stream.jpeg:
                    unsupported()
                interpreter.parse(data)
            interpreter.finish()
        return 1

    def resources(self, value):
        key = self.guard(value)
        try:
            d = self.dictionary(value, (), {"ProcSet", "Font", "XObject", "ExtGState", "ColorSpace", "Properties"})
            res = Resources()
            if "ProcSet" in d:
                for proc in self.sequence(d["ProcSet"]):
                    n(proc, {"PDF", "Text", "ImageB", "ImageC", "ImageI"})
            for category in ("ColorSpace", "Font", "XObject", "ExtGState", "Properties"):
                if category not in d:
                    continue
                entries = self.resolve(d[category])
                if not isinstance(entries, dict):
                    unsupported()
                for name, val in entries.items():
                    dynamic(name)
                    if category == "Font":
                        self.font(val)
                        res.fonts[name] = val
                    elif category == "XObject":
                        self.image(val, res)
                        res.images[name] = val
                    elif category == "ExtGState":
                        self.ext_state(val)
                        res.states[name] = val
                    elif category == "ColorSpace":
                        res.spaces[name] = self.color_space(val)
                    else:
                        # Initial fixed subset has no Optional Content Groups,
                        # MCID or external property references.
                        self.dictionary(val, (), ())
                        res.properties[name] = val
            return res
        finally:
            self.unguard(key)

    def ext_state(self, value):
        d = self.dictionary(
            value, (), {"Type", "LW", "LC", "LJ", "ML", "D", "RI", "OP", "op", "OPM", "BM", "CA", "ca", "AIS", "TK", "FL", "SM", "SA", "SMask"},
        )
        # RI is not in the frozen dictionary-key allowlist; use Intent only
        # where explicitly permitted (images). Reject RI even though valid PDF.
        if "RI" in d:
            unsupported()
        if "Type" in d:
            n(d["Type"], {"ExtGState"})
        for k, v in d.items():
            v = self.resolve(v)
            if k in {"BM","CA","ca","AIS","TK","SMask"} and self.pdf.version < "1.4":
                unsupported()
            if k in {"LW", "FL"}:
                number(v, 0, 100 if k == "FL" else 10**9)
            elif k == "ML":
                number(v, 1)
            elif k in {"LC", "LJ"}:
                integer(v, 0, 2)
            elif k == "OPM":
                integer(v, 0, 1)
            elif k in {"OP", "op", "AIS", "TK", "SA"}:
                boolean(v)
            elif k in {"CA", "ca", "SM"}:
                number(v, 0, 1)
            elif k == "BM":
                blends = {"Normal", "Compatible", "Multiply", "Screen", "Overlay", "Darken", "Lighten", "ColorDodge", "ColorBurn", "HardLight", "SoftLight", "Difference", "Exclusion", "Hue", "Saturation", "Color", "Luminosity"}
                if isinstance(v, list):
                    if not v:
                        invalid()
                    for x in v:
                        n(x, blends)
                else:
                    n(v, blends)
            elif k == "SMask":
                n(v, {"None"})
            elif k == "D":
                a = self.sequence(v, 2)
                dash(self.sequence(a[0]), a[1])

    def color_space(self, value, res: Resources | None = None):
        key = self.guard(value)
        try:
            v = self.resolve(value)
            if isinstance(v, Name):
                if str(v) in {"DeviceGray", "DeviceRGB", "DeviceCMYK"}:
                    return ColorSpace({"DeviceGray": 1, "DeviceRGB": 3, "DeviceCMYK": 4}[str(v)])
                if res and str(v) in res.spaces:
                    return res.spaces[str(v)]
                unsupported()
            if not isinstance(v, list) or not v:
                unsupported()
            mode = n(v[0], {"ICCBased", "Indexed"})
            if mode == "ICCBased":
                if len(v) != 2:
                    invalid()
                return self.icc(v[1])
            if len(v) != 4:
                invalid()
            base = self.color_space(v[1], res)
            if base.components not in (1, 3, 4) or base.upper != 1:
                unsupported()
            upper = integer(v[2], 0, 255)
            lookup = self.resolve(v[3])
            if isinstance(lookup, Stream):
                st, lookup = self.stream(v[3])
                if st.jpeg:
                    unsupported()
            if type(lookup) is not bytes or len(lookup) != (upper + 1) * base.components:
                invalid()
            return ColorSpace(1, upper=upper)
        finally:
            self.unguard(key)

    def icc(self, value):
        key=self.guard(value)
        try:
            st,data=self.stream(value,{"N"},{"N","Alternate","Range"})
            if st.jpeg: unsupported()
            d=st.attrs
            components=integer(self.resolve(d["N"]),1,4)
            validate_icc(data,components)
            if "Alternate" in d:
                alt=self.color_space(d["Alternate"])
                if alt.components!=components: invalid()
            if "Range" in d:
                if nums(self.sequence(d["Range"]),components*2)!=[0,1]*components:
                    unsupported()
            return ColorSpace(components)
        finally:
            self.unguard(key)

    def output_intent(self, value):
        d = self.dictionary(value, {"Type", "S", "OutputConditionIdentifier", "DestOutputProfile"},
                            {"Type", "S", "OutputConditionIdentifier", "OutputCondition", "RegistryName", "Info", "DestOutputProfile"})
        n(d["Type"], {"OutputIntent"})
        n(d["S"], {"GTS_PDFX", "GTS_PDFA1", "GTS_PDFE1"})
        for k in ("OutputConditionIdentifier", "OutputCondition", "RegistryName", "Info"):
            if k in d:
                bstr(self.resolve(d[k]), 1024)
        self.icc(d["DestOutputProfile"])

    def image(self, value, resources=None, *, auxiliary=False):
        key = self.guard(value)
        try:
            st, pixels = self.stream(value, {"Type", "Subtype", "Width", "Height"},
                                     {"Type", "Subtype", "Name", "Width", "Height", "ColorSpace", "BitsPerComponent", "Decode", "Interpolate", "Intent", "ImageMask", "Mask", "SMask", "Matte"})
            d = st.attrs
            n(d["Type"], {"XObject"})
            n(d["Subtype"], {"Image"})
            width, height = self.resolve(d["Width"]), self.resolve(d["Height"])
            if type(width) is not int or type(height) is not int or width<1 or height<1:
                invalid()
            if width * height > MAX_IMAGE_PIXELS:
                resource_limit()
            if "Name" in d:
                dynamic(d["Name"])
            if "Interpolate" in d:
                boolean(self.resolve(d["Interpolate"]))
            if "Intent" in d:
                n(d["Intent"], INTENTS)
            mask = boolean(self.resolve(d["ImageMask"])) if "ImageMask" in d else False
            if mask:
                if "ColorSpace" in d or d.get("BitsPerComponent", 1) != 1:
                    unsupported()
                space, bits = ColorSpace(1), 1
            else:
                if "ColorSpace" not in d or "BitsPerComponent" not in d:
                    invalid()
                space = self.color_space(d["ColorSpace"], resources)
                bits = integer(self.resolve(d["BitsPerComponent"]), 1, 16)
                if bits not in (1, 2, 4, 8, 16):
                    unsupported()
            expected = ((width * space.components * bits + 7) // 8) * height
            if expected > MAX_STREAM:
                resource_limit()
            if "Decode" in d:
                nums(self.sequence(d["Decode"]), 2 * space.components)
            if st.jpeg:
                if mask or bits != 8 or space.upper != 1 or space.components not in (1, 3, 4):
                    unsupported()
                self.pdf.budget.stream(expected)  # charge before decoder allocation
                self.jpeg(pixels, width, height, space.components)
            elif len(pixels) != expected:
                invalid()
            if auxiliary and ("Mask" in d or "SMask" in d):
                unsupported()
            if "Matte" in d:
                if not auxiliary:
                    unsupported()
                vals = self.sequence(d["Matte"])
                if not 1 <= len(vals) <= 4:
                    unsupported()
                nums(vals, lower=0, upper=1)
            if "Mask" in d:
                if mask:
                    invalid()
                val = self.resolve(d["Mask"])
                if isinstance(val, list):
                    a = [integer(x,0,(1<<bits)-1) for x in self.sequence(val, 2*space.components)]
                    if any(lo > hi for lo,hi in zip(a[::2], a[1::2])):
                        invalid()
                else:
                    w,h,is_mask,components = self.image(d["Mask"], resources, auxiliary=True)
                    if not is_mask or w != width or h != height:
                        invalid()
            if "SMask" in d:
                if self.pdf.version < "1.4": unsupported()
                if mask:
                    invalid()
                if isinstance(d["SMask"], Name):
                    n(d["SMask"], {"None"})
                else:
                    w,h,is_mask,components = self.image(d["SMask"], resources, auxiliary=True)
                    if is_mask or components != 1 or w != width or h != height:
                        invalid()
            return width, height, mask, space.components
        finally:
            self.unguard(key)

    def jpeg(self, data, width, height, components):
        # Parse complete JPEG markers, including entropy stuffing and restart
        # records. A decoder alone may ignore a concatenated image/trailer.
        if not data.startswith(b"\xff\xd8"):
            invalid()
        pos=2
        seen_frame=False
        seen_scan=False
        component_ids=set()
        markers=0
        seen_app=set()
        quant_tables=set()
        huffman_tables=set()
        while pos<len(data):
            if data[pos]!=255:
                invalid()
            while pos<len(data) and data[pos]==255:
                pos+=1
            if pos>=len(data): invalid()
            code=data[pos]
            pos+=1
            markers+=1
            if markers>10000: resource_limit()
            if code==0xd9:
                if not seen_frame or not seen_scan or pos!=len(data):
                    invalid()
                break
            if code in {0xd8,0x00,0x01} or 0xd0<=code<=0xd7 or pos+2>len(data):
                invalid()
            length=int.from_bytes(data[pos:pos+2],"big")
            if length<2 or pos+length>len(data):
                invalid()
            segment=data[pos+2:pos+length]
            pos+=length
            if code in {0xc0,0xc1,0xc2}:
                if seen_frame or len(segment)<6:
                    invalid()
                precision,h,w,count=struct.unpack_from(">BHHB",segment)
                if precision!=8 or (w,h,count)!=(width,height,components) or len(segment)!=6+3*count:
                    invalid()
                component_ids={segment[6+3*i] for i in range(count)}
                if len(component_ids)!=count: invalid()
                for i in range(count):
                    sampling,table=segment[7+3*i:9+3*i]
                    if not 1<=sampling>>4<=4 or not 1<=sampling&15<=4 or table>3:
                        invalid()
                seen_frame=True
            elif code==0xda:
                if not seen_frame or not segment:
                    invalid()
                count=segment[0]
                ids=[segment[1+2*i] for i in range(count)] if len(segment)==1+2*count+3 else []
                if not 1<=count<=components or len(ids)!=count or len(set(ids))!=count or not set(ids).issubset(component_ids):
                    invalid()
                if any(segment[2+2*i]>>4>3 or segment[2+2*i]&15>3 for i in range(count)):
                    invalid()
                if not quant_tables or not huffman_tables:
                    invalid()
                seen_scan=True
                # Scan entropy until next unstuffed non-restart marker.
                while pos<len(data):
                    at=data.find(b"\xff",pos)
                    if at<0 or at+1>=len(data): invalid()
                    j=at+1
                    while j<len(data) and data[j]==255: j+=1
                    if j>=len(data): invalid()
                    nxt=data[j]
                    if nxt==0:
                        if j!=at+1: invalid()
                        pos=j+1
                    elif 0xd0<=nxt<=0xd7:
                        pos=j+1
                    else:
                        pos=at
                        break
            elif code==0xe0:
                if code in seen_app or not segment.startswith(b"JFIF\0") or len(segment)!=14 or seen_scan:
                    unsupported()
                if segment[5]!=1 or segment[7]>2 or segment[12:14]!=b"\0\0":
                    unsupported()
                seen_app.add(code)
            elif code==0xee:
                if code in seen_app or not segment.startswith(b"Adobe") or len(segment)!=12 or seen_scan:
                    unsupported()
                if segment[-1]>2:
                    unsupported()
                seen_app.add(code)
            elif code==0xdb:
                at=0
                while at<len(segment):
                    precision,table=segment[at]>>4,segment[at]&15
                    if precision not in (0,1) or table>3: invalid()
                    width=precision+1
                    end=at+1+64*width
                    if end>len(segment):invalid()
                    if any(int.from_bytes(segment[i:i+width],"big")==0 for i in range(at+1,end,width)):
                        invalid()
                    quant_tables.add(table)
                    at=end
                if not segment: invalid()
            elif code==0xc4:
                at=0
                while at<len(segment):
                    if at+17>len(segment):invalid()
                    kind,table=segment[at]>>4,segment[at]&15
                    if kind not in (0,1) or table>3:invalid()
                    counts=segment[at+1:at+17]
                    total=sum(counts)
                    available=1
                    for count in counts:
                        available=2*available-count
                        if available<=0:invalid()
                    end=at+17+total
                    if not 1<=total<=256 or end>len(segment):invalid()
                    vals=segment[at+17:end]
                    if len(set(vals))!=len(vals):invalid()
                    if kind==0 and any(v>11 for v in vals):invalid()
                    if kind==1 and any(v&15>10 for v in vals):invalid()
                    huffman_tables.add((kind,table))
                    at=end
                if not segment:invalid()
            elif code==0xdd:
                if len(segment)!=2: invalid()
            else:
                # No embedded arbitrary APP metadata, comments, arithmetic,
                # hierarchical or alternate JPEG programs in this subset.
                unsupported()
        else:
            invalid()
        mode = {1: "L", 3: "RGB", 4: "CMYK"}[components]
        Image.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS
        try:
            with Image.open(io.BytesIO(data), formats=["JPEG"]) as image:
                if not isinstance(image, JpegImagePlugin.JpegImageFile) or image.size != (width,height) or image.mode != mode:
                    invalid()
                image.load()
        except (OSError, ValueError, Image.DecompressionBombError):
            invalid()

    def font(self, value, descendant=False):
        key = self.guard(value)
        try:
            d = self.resolve(value)
            if not isinstance(d, dict):
                unsupported()
            n(d.get("Type"), {"Font"})
            subtype = n(d.get("Subtype"), {"Type0", "Type1", "TrueType", "CIDFontType0", "CIDFontType2"})
            base = dynamic(d.get("BaseFont"))
            if subtype == "Type0":
                if descendant:
                    unsupported()
                dict_keys(d, {"Type","Subtype","BaseFont","Encoding","DescendantFonts"}, {"Type","Subtype","BaseFont","Encoding","DescendantFonts","ToUnicode","Name"})
                enc = self.resolve(d["Encoding"])
                if isinstance(enc, Name):
                    n(enc, {"Identity-H", "Identity-V"})
                else:
                    self.cmap(d["Encoding"], unicode=False)
                desc = self.sequence(d["DescendantFonts"], 1)
                self.font(desc[0], descendant=True)
            elif subtype in {"CIDFontType0","CIDFontType2"}:
                if not descendant:
                    unsupported()
                dict_keys(d, {"Type","Subtype","BaseFont","CIDSystemInfo","FontDescriptor"}, {"Type","Subtype","BaseFont","CIDSystemInfo","FontDescriptor","DW","W","DW2","W2","CIDToGIDMap"})
                self.cid_info(d["CIDSystemInfo"])
                self.descriptor(d["FontDescriptor"], base, subtype)
                if "DW" in d:
                    number(self.resolve(d["DW"]), 0)
                if "DW2" in d:
                    nums(self.sequence(d["DW2"]), 2)
                for k, width in [("W",1),("W2",3)]:
                    if k in d:
                        self.cid_widths(self.sequence(d[k]), width)
                if "CIDToGIDMap" in d:
                    map_value = self.resolve(d["CIDToGIDMap"])
                    if isinstance(map_value, Name):
                        n(map_value, {"Identity"})
                    else:
                        st, payload = self.stream(d["CIDToGIDMap"])
                        if st.jpeg or not payload or len(payload) % 2:
                            invalid()
            else:
                if descendant:
                    unsupported()
                dict_keys(d, {"Type","Subtype","BaseFont"}, {"Type","Subtype","BaseFont","Name","FirstChar","LastChar","Widths","Encoding","FontDescriptor","ToUnicode"})
                if "FontDescriptor" in d:
                    self.descriptor(d["FontDescriptor"], base, subtype)
                elif base not in STANDARD_FONTS or subtype != "Type1":
                    unsupported()  # no unverified external font
                if any(k in d for k in ("FirstChar","LastChar","Widths")):
                    if not {"FirstChar","LastChar","Widths"}.issubset(d):
                        invalid()
                    a,b = integer(self.resolve(d["FirstChar"]), 0, 255),integer(self.resolve(d["LastChar"]),0,255)
                    if a>b:
                        invalid()
                    nums(self.sequence(d["Widths"]),b-a+1, lower=0)
                if "Encoding" in d:
                    self.encoding(d["Encoding"])
            if "Name" in d:
                dynamic(d["Name"])
            if "ToUnicode" in d:
                self.cmap(d["ToUnicode"], unicode=True)
        finally:
            self.unguard(key)

    def encoding(self, value):
        e = self.resolve(value)
        if isinstance(e, Name):
            n(e, ENCODINGS)
            return
        d = self.dictionary(e, (), {"Type","BaseEncoding","Differences"})
        if "Type" in d:
            n(d["Type"],{"Encoding"})
        if "BaseEncoding" in d:
            n(d["BaseEncoding"], ENCODINGS)
        if "Differences" in d:
            index = None
            for v in self.sequence(d["Differences"]):
                if type(v) is int:
                    index = integer(v,0,255)
                else:
                    if index is None or index>255:
                        invalid()
                    dynamic(n(v))
                    index += 1

    def cid_info(self, value):
        d = self.dictionary(value, {"Registry","Ordering","Supplement"}, {"Registry","Ordering","Supplement"})
        bstr(self.resolve(d["Registry"]), 128)
        bstr(self.resolve(d["Ordering"]), 128)
        integer(self.resolve(d["Supplement"]), 0, 65535)

    def cid_widths(self, seq, width):
        i=0
        # CID width grammar: start [widths...] or start end width(s).
        while i<len(seq):
            first=integer(seq[i],0,65535)
            i+=1
            if i>=len(seq):
                invalid()
            v=seq[i]
            i+=1
            if isinstance(v,list):
                if not v or len(v)%width or first+len(v)//width>65536:
                    invalid()
                nums(v)
            else:
                last=integer(v,first,65535)
                if i+width>len(seq):
                    invalid()
                nums(seq[i:i+width],width)
                i+=width
                self.visit(last-first+1)

    def descriptor(self, value, base, subtype):
        metrics={"FontFamily","FontStretch","FontWeight","Flags","FontBBox","ItalicAngle","Ascent","Descent","CapHeight","XHeight","StemV","StemH","AvgWidth","MaxWidth","MissingWidth"}
        d=self.dictionary(value,{"Type","FontName","Flags","FontBBox","ItalicAngle"},{"Type","FontName","FontFile","FontFile2","FontFile3","CIDSet"}|metrics)
        n(d["Type"],{"FontDescriptor"})
        if dynamic(d["FontName"])!=base:
            invalid()
        integer(self.resolve(d["Flags"]),0,2**31-1)
        nums(self.sequence(d["FontBBox"]),4)
        for k in metrics-{"FontFamily","FontStretch","Flags","FontBBox"}:
            if k in d:
                number(self.resolve(d[k]))
        if "FontFamily" in d:
            bstr(self.resolve(d["FontFamily"]),128)
        if "FontStretch" in d:
            n(d["FontStretch"],{"UltraCondensed","ExtraCondensed","Condensed","SemiCondensed","Normal","SemiExpanded","Expanded","ExtraExpanded","UltraExpanded"})
        if "CIDSet" in d:
            st,data=self.stream(d["CIDSet"])
            if st.jpeg:
                unsupported()
        fonts=[k for k in ("FontFile","FontFile2","FontFile3") if k in d]
        if len(fonts)!=1:
            unsupported()
        field=fonts[0]
        if field=="FontFile":
            # Raw executable Type1/PostScript font programs are not silently
            # treated as passive. Seek a supported static sfnt embedding.
            unsupported()
        if field=="FontFile2":
            if subtype not in {"TrueType","CIDFontType2"}:
                unsupported()
            st,payload=self.stream(d[field])
        else:
            st,payload=self.stream(d[field],{"Subtype"},{"Subtype"})
            n(st.attrs["Subtype"],{"OpenType"})
        if st.jpeg:
            unsupported()
        self.sfnt(payload)

    def sfnt(self,data):
        validate_sfnt(data,self.visit)

    def cmap(self, value, unicode=True):
        st,payload=self.stream(value,(),{"Type","CMapName","CIDSystemInfo"})
        if st.jpeg:
            unsupported()
        if "Type" in st.attrs:
            n(st.attrs["Type"],{"CMap"})
        if "CMapName" in st.attrs:
            dynamic(st.attrs["CMapName"])
        if "CIDSystemInfo" in st.attrs:
            self.cid_info(st.attrs["CIDSystemInfo"])
        if len(payload)>1024*1024:
            resource_limit()
        lex=Lexer(payload,self.pdf.budget)
        tokens=[]
        while not lex.done():
            tokens.append(lex.value(references=False,operators=True))
        Cmap(tokens,self,unicode).validate()


class Cmap:
    """Static mapping grammar, never a PostScript interpreter."""
    def __init__(self,tokens,validator,unicode):
        self.t=tokens
        self.i=0
        self.v=validator
        self.unicode=unicode
        self.mapped=0
        self.ranges=[]
        self.source_codes=set()

    def pop(self):
        if self.i>=len(self.t):
            invalid()
        value=self.t[self.i]
        self.i+=1
        return value

    def see(self,v):
        return self.i<len(self.t) and type(self.t[self.i])==type(v) and self.t[self.i]==v

    def want(self,v):
        got=self.pop()
        if type(got)!=type(v) or got!=v:
            unsupported()

    def destination(self,x):
        if self.unicode:
            b=bstr(x,64)
            if not b or len(b)%2:
                invalid()
            try:
                b.decode("utf-16-be","strict")
            except UnicodeError:
                invalid()
            return b
        return integer(x,0,65535)

    def source(self,x):
        b=bstr(x,4)
        if not b:
            invalid()
        return b

    def increment(self,count):
        self.mapped+=count
        if self.mapped>200000:
            resource_limit()
        self.v.visit(count)

    def validate(self):
        wrapped=self.see(Name("CIDInit"))
        if wrapped:
            self.want(Name("CIDInit"));self.want(Name("ProcSet"));self.want(Word("findresource"));self.want(Word("begin"))
            integer(self.pop(),1,64);self.want(Word("dict"));self.want(Word("begin"))
        self.want(Word("begincmap"))
        seen=set()
        while not self.see(Word("endcmap")):
            item=self.pop()
            if isinstance(item,Name):
                if item in seen:
                    invalid()
                seen.add(item)
                if item=="CIDSystemInfo":
                    d=self.pop()
                    if isinstance(d,dict):
                        self.v.cid_info(d)
                    elif type(d) is int and d==3:
                        self.want(Word("dict"));self.want(Word("dup"));self.want(Word("begin"))
                        self.want(Name("Registry"));bstr(self.pop(),128);self.want(Word("def"))
                        self.want(Name("Ordering"));bstr(self.pop(),128);self.want(Word("def"))
                        self.want(Name("Supplement"));integer(self.pop(),0,65535);self.want(Word("def"));self.want(Word("end"))
                    else:
                        unsupported()
                elif item=="CMapName":
                    dynamic(n(self.pop()))
                elif item=="CMapType":
                    integer(self.pop(),1,2)
                elif item=="WMode":
                    integer(self.pop(),0,1)
                else:
                    unsupported()
                self.want(Word("def"))
                continue
            count=integer(item,1,10000)
            begin=self.pop()
            if type(begin) is not Word:
                unsupported()
            if begin=="begincodespacerange":
                for _ in range(count):
                    a,b=self.source(self.pop()),self.source(self.pop())
                    if len(a)!=len(b) or a>b:
                        invalid()
                    # Code spaces must be prefix-disjoint, including across
                    # widths. Otherwise the same input bytes can tokenize as
                    # either a short code or part of a longer code.
                    for lo,hi in self.ranges:
                        width=min(len(a),len(lo))
                        x,y=a[:width],b[:width]
                        u,v=lo[:width],hi[:width]
                        if x<=v and u<=y:
                            invalid()
                    self.ranges.append((a,b))
                self.want(Word("endcodespacerange"))
            elif begin==("beginbfchar" if self.unicode else "begincidchar"):
                for _ in range(count):
                    src=self.source(self.pop())
                    self.in_range(src,src)
                    self.destination(self.pop())
                    self.increment(1)
                self.want(Word("endbfchar" if self.unicode else "endcidchar"))
            elif begin==("beginbfrange" if self.unicode else "begincidrange"):
                for _ in range(count):
                    a,b=self.source(self.pop()),self.source(self.pop())
                    self.in_range(a,b)
                    size=int.from_bytes(b,"big")-int.from_bytes(a,"big")+1
                    self.increment(size)
                    dest=self.pop()
                    if self.unicode and isinstance(dest,list):
                        if len(dest)!=size:
                            invalid()
                        for d in dest:
                            self.destination(d)
                    elif self.unicode:
                        d=self.destination(dest)
                        start=int.from_bytes(d,"big")
                        if start+size-1>=1<<(len(d)*8):
                            invalid()
                        for off in range(size):
                            self.destination((start+off).to_bytes(len(d),"big"))
                    else:
                        d=self.destination(dest)
                        if d+size-1>65535:
                            invalid()
                self.want(Word("endbfrange" if self.unicode else "endcidrange"))
            else:
                unsupported()
        self.want(Word("endcmap"))
        if not self.ranges or not self.mapped:
            unsupported()
        if wrapped:
            self.want(Word("CMapName"));self.want(Word("currentdict"));self.want(Name("CMap"));self.want(Word("defineresource"));self.want(Word("pop"));self.want(Word("end"));self.want(Word("end"))
        if self.i!=len(self.t):
            unsupported()

    def in_range(self,a,b):
        if len(a)!=len(b) or a>b or not any(len(a)==len(lo) and lo<=a<=b<=hi for lo,hi in self.ranges):
            invalid()
        start,end=int.from_bytes(a,"big"),int.from_bytes(b,"big")
        if end-start+1>200000-self.mapped:
            resource_limit()
        for code in range(start,end+1):
            key=(len(a),code)
            if key in self.source_codes:
                invalid()
            self.source_codes.add(key)


def dash(a, phase):
    nums(a,lower=0)
    if a and not any(a):
        invalid()
    number(phase,0)


class ContentInterpreter:
    def __init__(self,validator,resources):
        self.v=validator
        self.r=resources
        self.graphics=[]
        self.marked=[]
        self.text=False
        self.font=False
        self.path=False
        self.clip=False
        self.stroke=ColorSpace(1)
        self.fill=ColorSpace(1)

    def parse(self,data):
        lx=Lexer(data,self.v.pdf.budget)
        operands=[]
        while not lx.done():
            token=lx.value(references=False,operators=True)
            if type(token) is Word:
                self.operator(str(token),operands)
                operands=[]
            else:
                operands.append(token)
                if len(operands)>16:
                    unsupported()
        if operands:
            invalid()

    def finish(self):
        if self.graphics or self.text or self.marked or self.path or self.clip:
            invalid()

    def operator(self,op,a):
        self.v.visit()
        def arity(k):
            if len(a)!=k:
                invalid()
        def numeric(k):
            arity(k)
            return nums(a,k)
        def name_resource(index,collection):
            name=n(a[index])
            if name not in collection:
                invalid()
            return name
        text_ops={"Tc","Tw","Tz","TL","Tf","Tr","Ts","Td","TD","Tm","T*","Tj","TJ","'","\""}
        if op in text_ops and not self.text:
            invalid()
        paths={"m","l","c","v","y","h","re","S","s","f","F","f*","B","B*","b","b*","n","W","W*","Do"}
        if op in paths and self.text:
            invalid()
        if self.path and op not in paths-{"Do"}:
            invalid()
        if self.text and op not in text_ops|{"ET","CS","cs","SC","SCN","sc","scn","G","g","RG","rg","K","k","gs","MP","DP","BMC","BDC","EMC"}:
            invalid()
        if self.clip and op not in {"S","s","f","F","f*","B","B*","b","b*","n"}:
            invalid()
        if op=="q":
            arity(0)
            if len(self.graphics)>=MAX_DEPTH:
                resource_limit()
            if self.text:
                invalid()
            self.graphics.append((self.stroke,self.fill,self.font))
        elif op=="Q":
            arity(0)
            if not self.graphics or self.text or self.path:
                invalid()
            self.stroke,self.fill,self.font=self.graphics.pop()
        elif op=="cm":
            numeric(6)
        elif op in {"w","M","i"}:
            arity(1);number(a[0],1 if op=="M" else 0,100 if op=="i" else 10**9)
        elif op in {"J","j"}:
            arity(1);integer(a[0],0,2)
        elif op=="d":
            arity(2);dash(a[0],a[1])
        elif op=="ri":
            arity(1);n(a[0],INTENTS)
        elif op=="gs":
            arity(1);name_resource(0,self.r.states)
        elif op in {"m","re"}:
            numeric(2 if op=="m" else 4);self.path=True
        elif op in {"l","c","v","y","h"}:
            if not self.path:
                invalid()
            numeric({"l":2,"c":6,"v":4,"y":4,"h":0}[op])
        elif op in {"W","W*"}:
            arity(0)
            if not self.path or self.clip:
                invalid()
            self.clip=True
        elif op in {"S","s","f","F","f*","B","B*","b","b*","n"}:
            arity(0)
            if not self.path and op!="n":
                invalid()
            self.path=False
            self.clip=False
        elif op=="Do":
            arity(1);name_resource(0,self.r.images)
        elif op=="BT":
            arity(0)
            if self.text or self.path:
                invalid()
            self.text=True
        elif op=="ET":
            arity(0)
            if not self.text:
                invalid()
            self.text=False
        elif op in {"Tc","Tw","Tz","TL","Ts"}:
            numeric(1)
        elif op=="Tf":
            arity(2);name_resource(0,self.r.fonts);number(a[1],Decimal("0.00001"));self.font=True
        elif op=="Tr":
            arity(1);integer(a[0],0,7)
        elif op in {"Td","TD","Tm","T*"}:
            numeric({"Td":2,"TD":2,"Tm":6,"T*":0}[op])
        elif op in {"Tj","'","\"","TJ"}:
            if not self.font:
                invalid()
            if op=="TJ":
                arity(1)
                if not isinstance(a[0],list):
                    invalid()
                for v in a[0]:
                    if type(v) is bytes:
                        bstr(v,1024*1024)
                    else:
                        number(v)
            elif op=="\"":
                arity(3);number(a[0]);number(a[1]);bstr(a[2],1024*1024)
            else:
                arity(1);bstr(a[0],1024*1024)
        elif op in {"CS","cs"}:
            arity(1)
            n(a[0])
            v=self.v.color_space(a[0],self.r)
            if op=="CS":
                self.stroke=v
            else:
                self.fill=v
        elif op in {"SC","SCN","sc","scn"}:
            space=self.stroke if op[0].isupper() else self.fill
            arity(space.components);nums(a,space.components,space.lower,space.upper)
        elif op in {"G","g","RG","rg","K","k"}:
            count={"g":1,"rg":3,"k":4}[op.lower()]
            arity(count);nums(a,count,0,1)
            if op[0].isupper():
                self.stroke=ColorSpace(count)
            else:
                self.fill=ColorSpace(count)
        elif op in {"MP","DP","BMC","BDC"}:
            arity(2 if op in {"DP","BDC"} else 1);n(a[0],MARKED_TAGS)
            if len(a)==2:
                if isinstance(a[1],Name):
                    name_resource(1,self.r.properties)
                elif a[1]!={}:
                    unsupported()
            if op in {"BMC","BDC"}:
                if len(self.marked)>=MAX_DEPTH:
                    resource_limit()
                self.marked.append(op)
        elif op=="EMC":
            arity(0)
            if not self.marked:
                invalid()
            self.marked.pop()
        else:
            unsupported()
