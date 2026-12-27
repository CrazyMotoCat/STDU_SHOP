"""Conservative static font and matrix/TRC ICC stream validation.

The frozen profile allows static embedded fonts, not an arbitrary executable
font. Initial eligible embedding is a checked single TrueType sfnt with bounded
simple/composite outlines and no hinting/variable/CFF/SVG/program tables.
Unsupported valid font/profile features fail closed; source bytes are unchanged.
"""
from __future__ import annotations

import io
import struct
from PIL import ImageFont, ImageCms

from .common import invalid, unsupported, resource_limit, MAX_DEPTH, MAX_VISITS


def u16(data, p):
    if p+2>len(data): invalid()
    return int.from_bytes(data[p:p+2],"big")


def i16(data,p):
    if p+2>len(data): invalid()
    return int.from_bytes(data[p:p+2],"big",signed=True)


def u32(data,p):
    if p+4>len(data): invalid()
    return int.from_bytes(data[p:p+4],"big")


def signed32(data,p):
    if p+4>len(data): invalid()
    return int.from_bytes(data[p:p+4],"big",signed=True)


def zero_gap(data):
    if any(data):
        invalid()


def glyph(data, num_glyphs, visit):
    if not data:
        return [],0,0
    if len(data)<10:
        invalid()
    contours=i16(data,0)
    x0,y0,x1,y1=[i16(data,p) for p in (2,4,6,8)]
    if x0>x1 or y0>y1:
        invalid()
    pos=10
    if contours>=0:
        if contours>32767:
            resource_limit()
        ends=[u16(data,i) for i in range(pos,pos+2*contours,2)]
        if ends!=sorted(set(ends)):
            invalid()
        pos+=2*contours
        count=ends[-1]+1 if ends else 0
        visit(count)
        instructions=u16(data,pos)
        pos+=2
        if instructions:
            unsupported()  # no executable hint bytes
        flags=[]
        while len(flags)<count:
            if pos>=len(data): invalid()
            flag=data[pos];pos+=1
            if flag&128:
                invalid()
            repeats=1
            if flag&8:
                if pos>=len(data): invalid()
                repeats+=data[pos];pos+=1
            if len(flags)+repeats>count:
                invalid()
            flags.extend([flag]*repeats)
        for short,same in ((2,16),(4,32)):
            coordinate=0
            for flag in flags:
                if flag&short:
                    if pos>=len(data): invalid()
                    value=data[pos];pos+=1
                    coordinate+=value if flag&same else -value
                elif not flag&same:
                    coordinate+=i16(data,pos);pos+=2
                if not -32768<=coordinate<=32767:
                    invalid()
        children=[]
    elif contours==-1:
        children=[]
        while True:
            flags=u16(data,pos);child=u16(data,pos+2);pos+=4
            if child>=num_glyphs or flags&~0x1fef or not flags&2 or flags&0x100:
                unsupported()
            if flags&0x800 and flags&0x1000:
                invalid()
            pos+=4 if flags&1 else 2
            scale=[bit for bit in (8,64,128) if flags&bit]
            if len(scale)>1:
                invalid()
            pos+=({8:2,64:4,128:8}[scale[0]] if scale else 0)
            if pos>len(data): invalid()
            children.append(child);visit()
            if len(children)>64: resource_limit()
            if not flags&32: break
    else:
        invalid()
    if pos>len(data) or len(data)-pos>3:
        invalid()
    zero_gap(data[pos:])
    return children,(count if contours>=0 else 0),max(0,contours)


def cmap(data, glyph_count, visit):
    if len(data)<4 or u16(data,0)!=0:
        invalid()
    count=u16(data,2)
    if not 1<=count<=64 or len(data)<4+8*count:
        invalid()
    spans=set()
    for i in range(count):
        off=u32(data,8+i*8)
        if off<4+8*count or off+2>len(data):
            invalid()
        fmt=u16(data,off)
        if fmt in (0,4,6):
            length=u16(data,off+2)
        elif fmt==12:
            if u16(data,off+2)!=0: invalid()
            length=u32(data,off+4)
        else:
            unsupported()
        if length<6 or off+length>len(data): invalid()
        span=(off,off+length)
        if span in spans: continue
        spans.add(span)
        sub=data[off:off+length]
        if fmt==0:
            if length!=262 or max(sub[6:])>=glyph_count: invalid()
            visit(256)
        elif fmt==6:
            first,amount=u16(sub,6),u16(sub,8)
            if length!=10+2*amount or first+amount>65536: invalid()
            for at in range(10,length,2):
                if u16(sub,at)>=glyph_count: invalid()
            visit(amount)
        elif fmt==12:
            groups=u32(sub,12)
            if not 1<=groups<=10000 or length!=16+12*groups: invalid()
            prior=-1
            for at in range(16,length,12):
                first,last,start=struct.unpack_from(">III",sub,at)
                if first<=prior or last<first or last>0x10ffff or start+last-first>=glyph_count:
                    invalid()
                if first<=0xdfff and last>=0xd800: unsupported()
                prior=last
                visit(last-first+1)
        elif fmt==4:
            if length%2 or length<24: invalid()
            twice=u16(sub,6)
            if not twice or twice%2: invalid()
            seg=twice//2
            if length<16+8*seg: invalid()
            end_at=14
            start_at=end_at+2*seg+2
            delta_at=start_at+2*seg
            range_at=delta_at+2*seg
            glyph_at=range_at+2*seg
            if u16(sub,start_at-2)!=0: invalid()
            prior=-1
            for i in range(seg):
                lo,hi=u16(sub,start_at+2*i),u16(sub,end_at+2*i)
                delta,offset=i16(sub,delta_at+2*i),u16(sub,range_at+2*i)
                if lo>hi or lo<=prior or offset%2: invalid()
                prior=hi
                visit(hi-lo+1)
                for c in range(lo,hi+1):
                    if offset:
                        p=range_at+2*i+offset+2*(c-lo)
                        if p<glyph_at or p+2>length: invalid()
                        gid=u16(sub,p)
                        if gid: gid=(gid+delta)&65535
                    else:
                        gid=(c+delta)&65535
                    if gid>=glyph_count: invalid()
            if prior!=65535: invalid()
    ordered=sorted(spans)
    if any(a[1]>b[0] for a,b in zip(ordered,ordered[1:])): invalid()


def names(data, visit):
    if len(data)<6 or u16(data,0)!=0:
        unsupported()
    count,offset=u16(data,2),u16(data,4)
    if count>1024 or offset<6+12*count or offset>len(data):
        invalid()
    for at in range(6,6+12*count,12):
        platform,encoding,lang,ident,length,start=struct.unpack_from(">HHHHHH",data,at)
        a,b=offset+start,offset+start+length
        if b>len(data) or length>16384: invalid()
        try:
            if platform in (0,3):
                data[a:b].decode("utf-16-be","strict")
            elif platform==1:
                data[a:b].decode("mac_roman","strict")
            else: unsupported()
        except UnicodeError:
            invalid()
    visit(count)


def post(data, glyph_count, visit):
    if len(data)<32: invalid()
    ver=u32(data,0)
    if ver in (0x00010000,0x00030000):
        if len(data)!=32 or (ver==0x00010000 and glyph_count>258): invalid()
        return
    if ver!=0x00020000 or len(data)<34 or u16(data,32)!=glyph_count:
        unsupported()
    end=34+2*glyph_count
    if end>len(data): invalid()
    indexes=[u16(data,i) for i in range(34,end,2)]
    custom=max(0,max(indexes,default=257)-257)
    if custom>glyph_count: invalid()
    visit(glyph_count)
    for _ in range(custom):
        if end>=len(data): invalid()
        size=data[end];end+=1
        if not size or end+size>len(data): invalid()
        if any(c<33 or c>126 for c in data[end:end+size]): invalid()
        end+=size
    if end!=len(data): invalid()


def validate_sfnt(data, visit):
    if len(data)<12 or data[:4]!=b"\x00\x01\x00\x00":
        unsupported()  # no CFF/TTC until complete validation
    count=u16(data,4)
    if not 1<=count<=32 or 12+16*count>len(data): invalid()
    safe={b"head",b"hhea",b"maxp",b"OS/2",b"hmtx",b"cmap",b"loca",b"glyf",b"name",b"post",b"gasp"}
    required={b"head",b"hhea",b"maxp",b"hmtx",b"cmap",b"loca",b"glyf",b"name",b"post"}
    tables={};spans=[];prev_tag=b""
    for i in range(count):
        tag,checksum,at,length=struct.unpack_from(">4sIII",data,12+16*i)
        if tag not in safe or tag<=prev_tag or tag in tables: unsupported()
        prev_tag=tag
        if at%4 or at<12+16*count or at+length>len(data) or not length: invalid()
        padded_end=at+((length+3)//4)*4
        if padded_end>len(data): invalid()
        zero_gap(data[at+length:padded_end])
        payload=data[at:at+length]
        padded=data[at:padded_end]
        if tag==b"head":
            if length!=54: invalid()
            padded=padded[:8]+b"\0"*4+padded[12:]
        if (sum(x[0] for x in struct.iter_unpack(">I",padded)) & 0xffffffff)!=checksum: invalid()
        tables[tag]=payload;spans.append((at,padded_end))
    if not required.issubset(tables): invalid()
    spans.sort()
    prior=12+16*count
    for at,end in spans:
        if at<prior: invalid()
        zero_gap(data[prior:at]);prior=end
    zero_gap(data[prior:])
    if len(data)%4 or (sum(x[0] for x in struct.iter_unpack(">I",data))&0xffffffff)!=0xb1b0afba:
        invalid()
    head=tables[b"head"]; maxp=tables[b"maxp"]; hhea=tables[b"hhea"]
    if u32(head,0)!=0x00010000 or head[12:16]!=b"_\x0f<\xf5" or not 16<=u16(head,18)<=16384 or i16(head,52)!=0:
        invalid()
    n_glyph=u16(maxp,4)
    if len(maxp)!=32 or u32(maxp,0)!=0x00010000 or not 1<=n_glyph<=65535:
        invalid()
    if len(hhea)!=36 or u32(hhea,0)!=0x00010000 or i16(hhea,32)!=0: invalid()
    metrics=u16(hhea,34)
    if not 1<=metrics<=n_glyph or len(tables[b"hmtx"])!=4*metrics+2*(n_glyph-metrics):
        invalid()
    loc_format=i16(head,50)
    if loc_format not in (0,1): invalid()
    stride=2 if loc_format==0 else 4
    loca=tables[b"loca"];glyf=tables[b"glyf"]
    if len(loca)!=(n_glyph+1)*stride: invalid()
    offsets=[(2*u16(loca,i) if stride==2 else u32(loca,i)) for i in range(0,len(loca),stride)]
    if offsets[0]!=0 or offsets!=sorted(offsets) or offsets[-1]>len(glyf): invalid()
    zero_gap(glyf[offsets[-1]:])
    graph=[]
    for a,b in zip(offsets,offsets[1:]):
        graph.append(glyph(glyf[a:b],n_glyph,visit))
    expanded={}
    active=set()
    def expansion(idx):
        if idx in expanded:return expanded[idx]
        if idx in active:invalid()
        if len(active)>=MAX_DEPTH:resource_limit()
        active.add(idx)
        children,points,contours=graph[idx]
        depth=0
        components=1
        for child in children:
            d,c,p,t=expansion(child)
            depth=max(depth,d+1)
            components+=c
            points+=p
            contours+=t
            if max(components,points,contours)>MAX_VISITS or depth>MAX_DEPTH:
                resource_limit()
        active.remove(idx)
        if children:
            if (points>u16(maxp,10) or contours>u16(maxp,12) or
                len(children)>u16(maxp,28) or depth>u16(maxp,30)):
                invalid()
        elif points>u16(maxp,6) or contours>u16(maxp,8):
            invalid()
        expanded[idx]=(depth,components,points,contours)
        return expanded[idx]
    for idx in range(n_glyph):
        _,components,points,contours=expansion(idx)
        visit(components+points+contours)
    cmap(tables[b"cmap"],n_glyph,visit)
    names(tables[b"name"],visit)
    post(tables[b"post"],n_glyph,visit)
    if b"OS/2" in tables:
        os2=tables[b"OS/2"];ver=u16(os2,0)
        if len(os2)!={0:78,1:86,2:96,3:96,4:96,5:100}.get(ver,0):
            unsupported()
    if b"gasp" in tables:
        gasp=tables[b"gasp"];ver=u16(gasp,0);count=u16(gasp,2)
        if ver not in (0,1) or len(gasp)!=4+count*4: invalid()
        sizes=[u16(gasp,4+i*4) for i in range(count)]
        if sizes!=sorted(set(sizes)): invalid()
        if any(u16(gasp,6+i*4)&~(3 if ver==0 else 15) for i in range(count)):
            invalid()
    # Actual pinned FreeType parser, metrics-only (no rendering/save).
    try:
        font=ImageFont.truetype(io.BytesIO(data),size=16,layout_engine=ImageFont.Layout.BASIC)
        font.getmetrics()
    except (OSError,ValueError):
        invalid()


def validate_icc(data, components):
    """Only finite matrix/TRC RGB or grayscale ICC profiles, no LUT programs."""
    if len(data)<132 or u32(data,0)!=len(data) or data[36:40]!=b"acsp":
        invalid()
    if data[8] not in (2,4) or data[12:16] not in (b"mntr",b"spac",b"scnr") or data[20:24]!=b"XYZ ":
        unsupported()
    if components not in (1,3) or data[16:20]!={1:b"GRAY",3:b"RGB "}[components]:
        unsupported()
    count=u32(data,128)
    if not 1<=count<=64 or 132+12*count>len(data): invalid()
    tables={};spans=[]
    for i in range(count):
        name,off,length=struct.unpack_from(">4sII",data,132+i*12)
        if name in tables or off%4 or off<132+count*12 or length<8 or off+length>len(data):
            invalid()
        tables[name]=data[off:off+length];spans.append((off,off+length))
    distinct=sorted(set(spans))
    prior=132+12*count
    for a,b in distinct:
        if a<prior:invalid()
        zero_gap(data[prior:a]);prior=b
    zero_gap(data[prior:])
    required={b"wtpt",b"kTRC"} if components==1 else {b"wtpt",b"rXYZ",b"gXYZ",b"bXYZ",b"rTRC",b"gTRC",b"bTRC"}
    if not required.issubset(tables): invalid()
    for name,p in tables.items():
        typ=p[:4]
        zero_gap(p[4:8])
        if name in {b"wtpt",b"bkpt",b"rXYZ",b"gXYZ",b"bXYZ"}:
            if typ!=b"XYZ " or len(p)!=20: invalid()
            nums=[signed32(p,x) for x in (8,12,16)]
            if any(abs(x)>8*65536 for x in nums): unsupported()
        elif name in {b"rTRC",b"gTRC",b"bTRC",b"kTRC"}:
            if typ==b"curv":
                count=u32(p,8)
                if count>65536 or len(p)!=12+2*count: invalid()
                vals=[u16(p,i) for i in range(12,len(p),2)]
                if count>1 and vals!=sorted(vals): unsupported()
            elif typ==b"para":
                fn=u16(p,8)
                if fn not in (0,1,2,3,4) or u16(p,10)!=0 or len(p)!=12+4*{0:1,1:3,2:4,3:5,4:7}[fn]:
                    invalid()
                if any(abs(signed32(p,x))>32*65536 for x in range(12,len(p),4)) or signed32(p,12)<=0:
                    unsupported()
            else:unsupported()
        elif name in {b"desc",b"cprt",b"dmnd",b"dmdd"}:
            if typ==b"text":
                if not p[8:] or not p.endswith(b"\0") or any(c<32 or c>126 for c in p[8:-1]): unsupported()
            elif typ==b"mluc":
                records=u32(p,8);size=u32(p,12)
                if not 1<=records<=64 or size!=12 or 16+records*12>len(p): invalid()
                strings=set()
                total=0
                languages=set()
                for at in range(16,16+records*12,12):
                    language=p[at:at+4]
                    if language in languages:invalid()
                    languages.add(language)
                    length,start=u32(p,at+4),u32(p,at+8)
                    if length%2 or start<16+records*12 or start+length>len(p) or length>16384:
                        invalid()
                    total+=length
                    if total>65536:resource_limit()
                    strings.add((start,start+length))
                    try:p[start:start+length].decode("utf-16-be","strict")
                    except UnicodeError:invalid()
                prior=16+records*12
                for a,b in sorted(strings):
                    if a<prior:invalid()
                    zero_gap(p[prior:a]);prior=b
                zero_gap(p[prior:])
            else:
                unsupported()
        elif name==b"chad":
            if typ!=b"sf32" or len(p)!=44 or any(abs(signed32(p,x))>8*65536 for x in range(8,44,4)):
                invalid()
        elif name==b"chrm":
            if typ!=b"chrm" or u16(p,8)!=components or len(p)!=12+8*components:invalid()
            if any(u32(p,x)>65536 for x in range(12,len(p),4)):unsupported()
        else:
            unsupported()
    try:
        profile=ImageCms.ImageCmsProfile(io.BytesIO(data))
        if str(profile.profile.xcolor_space).strip()!={1:"GRAY",3:"RGB"}[components]:
            invalid()
    except (OSError,ValueError,ImageCms.PyCMSError):
        invalid()
