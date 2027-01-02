"""Private, source-bound lexical occurrences for the three exact approved trial fixtures."""

from hashlib import sha256

from xlsx_fixtures import SEALED_DIGESTS, build_fixture
from xlsx_grammar import SHARED, Budget, _one, _Xml, require
from xlsx_physical import evaluate_with_members


class _Spans(_Xml):
    """Capture byte positions at the production lexer's actual token transitions."""

    def __init__(self, data, budget):
        super().__init__(data, budget)
        self.spans = {}

    def start(self):
        start = self.i
        parent = self.stack[-1] if self.stack else None
        super().start()
        node = parent.children[-1] if parent is not None else self.root
        self.spans[id(node)] = [
            start,
            self.i if self.buf[self.i - 2 : self.i] == b"/>" else -1,
            -1,
            -1,
        ]

    def end(self):
        node = self.stack[-1] if self.stack else None
        super().end()
        self.spans[id(node)][1] = self.i

    def data(self):
        node = self.stack[-1] if self.stack else None
        start = self.i
        super().data()
        if node is not None and node.name in ("t", "v"):
            span = self.spans[id(node)]
            require(span[2] == -1)
            span[2:] = [start, self.i]

    def text_span(self, node):
        a, b, x, y = self.spans[id(node)]
        require(0 <= a < x < y < b <= len(self.buf))
        require(self.buf[x:y] == node.text.encode("ascii"))
        return x, y


def _recipe(original):
    require(type(original) is bytes and len(original) in (4073, 2209, 2280))
    seal = sha256(original).hexdigest(), len(original)
    for recipe, expected in SEALED_DIGESTS.items():
        if seal == expected:
            require(original == build_fixture(recipe))
            return recipe
    require(False)


def evaluate_literal_with_members(original):
    """Return original model incl. ordered occurrence inventory, plus exact decoded members.

    Only used in the isolated trial. Integer offsets are half-open in the named
    decoded member, never in normalized XML or compressed bytes. No file I/O.
    """
    recipe = _recipe(original)
    manifest, parts = evaluate_with_members(original)
    members = {m["path"]: m for m in manifest["members"]}
    shared = members.get(SHARED)
    # This additional traversal is bounded by the fixed three source seals.
    budget = Budget()
    targets = []
    if shared is not None:
        source = _Spans(parts[shared["index"]], budget)
        sst = source.parse()
        for si in sst.children:
            targets.append(source.text_span(_one(si)))

    occurrences = []
    total = 0
    for sheet in manifest["sheets"]:
        member = members[sheet["path"]]
        data = parts[member["index"]]
        lexer = _Spans(data, budget)
        root = lexer.parse()
        for r, row in zip(_one(root).children, sheet["rows"], strict=True):
            for c, cell in zip(r.children, row["cells"], strict=True):
                kind = cell["kind"]
                require(c.name == "c" and c.attrs["r"] == cell["ref"])
                require(kind in ("inline", "number", "shared"))
                leaf = _one(_one(c)) if kind == "inline" else _one(c)
                require(leaf.name == ("t" if kind == "inline" else "v"))
                token_start, token_end = lexer.text_span(leaf)
                cell_start, cell_end = lexer.spans[id(c)][:2]
                require(0 <= cell_start < token_start < token_end < cell_end <= len(data))
                token = data[token_start:token_end]
                require(token == cell["raw"].encode("ascii"))
                target = member
                start, end = token_start, token_end
                if kind == "shared":
                    require(shared is not None and token.isdigit())
                    idx = int(token)
                    require(str(idx).encode("ascii") == token and idx < len(targets))
                    target = shared
                    start, end = targets[idx]
                literal = parts[target["index"]][start:end]
                require(literal == cell["value"].encode("ascii") and literal)
                total += len(literal)
                require(len(occurrences) < 32 and total <= 239)
                occurrences.append(
                    {
                        "ordinal": len(occurrences) + 1,
                        "sheetId": sheet["sheetId"],
                        "sheetPath": member["path"],
                        "cell": cell["ref"],
                        "kind": kind,
                        "worksheetMemberIndex": member["index"],
                        "worksheetMemberSha256": member["decodedSha256"],
                        "cellStart": cell_start,
                        "cellEnd": cell_end,
                        "tokenStart": token_start,
                        "tokenEnd": token_end,
                        "literalMemberIndex": target["index"],
                        "literalMemberPath": target["path"],
                        "literalMemberSha256": target["decodedSha256"],
                        "literalStart": start,
                        "literalEnd": end,
                        "literalSize": len(literal),
                        "literalSha256": sha256(literal).hexdigest(),
                    }
                )
    require(len(occurrences) == 32 and total == (239 if recipe == "av-control" else 183))
    return {**manifest, "occurrences": occurrences}, parts
