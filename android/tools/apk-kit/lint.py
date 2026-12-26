"""The part of Android lint that caught real mistakes, small enough to read.

- a call to an Android or Java API newer than minSdk that no SDK_INT test guards
- a translation that is missing, left over, or takes other format arguments
- a resource nothing refers to (a missing one already fails the build)
- a manifest component without its class, or an intent filter without android:exported

The API check reads the compiled classes, so it sees what the code calls whatever
way the source spells it. A guard is any comparison of Build.VERSION.SDK_INT with
a constant in the same method, followed along the branches. For what it cannot
see (a helper that tests the version, a class only made on new devices) annotate
the method or class @android.annotation.TargetApi(N).

apk.json may carry {"lint": {"ignore": ["unused:drawable/x", "api:android/...", "translation:name"]}}:
a problem is dropped when its key contains one of these.
"""

from __future__ import annotations

import re
import struct
from pathlib import Path
from xml.etree import ElementTree as ET

ANDROID = "{http://schemas.android.com/apk/res/android}"


# -- the API database -----------------------------------------------------


def level(text: str | None, default: tuple[int, int] = (1, 0)) -> tuple[int, int]:
    if not text:
        return default
    major, _, minor = text.partition(".")
    return int(major), int(minor or 0)


class Api:
    def __init__(self, path: Path) -> None:
        self.classes: dict[str, tuple[tuple[int, int], list[str], dict[str, tuple[int, int]]]] = {}
        for c in ET.parse(path).getroot().iter("class"):
            since = level(c.get("since"))
            parents, members = [], {}
            for m in c:
                if m.tag in ("extends", "implements"):
                    parents.append(m.get("name"))
                elif m.tag in ("method", "field"):
                    key = m.get("name")
                    if m.tag == "method":
                        key = key[: key.index(")") + 1]  # the return type does not select a method
                    members[key] = level(m.get("since"), since)
            self.classes[c.get("name")] = (since, parents, members)

    def since(self, owner: str, member: str | None) -> tuple[int, int] | None:
        """The level that first has this member on this class, or None when it is not Android's."""
        if owner not in self.classes:
            return None
        cls = self.classes[owner]
        if member is None:
            return cls[0]
        found: list[tuple[int, int]] = []
        queue, seen = [owner], set()
        while queue:
            name = queue.pop()
            if name in seen or name not in self.classes:
                continue
            seen.add(name)
            _, parents, members = self.classes[name]
            if member in members:
                found.append(members[member])
            elif not member.startswith("<init>"):
                queue += parents
        return max(cls[0], min(found)) if found else cls[0]


# -- class files ----------------------------------------------------------


class Class:
    def __init__(self, data: bytes) -> None:
        self.data = data
        self.at = 8
        count = self.u2()
        self.pool: list = [None] * count
        i = 1
        while i < count:
            tag = self.u1()
            if tag == 1:
                n = self.u2()
                self.pool[i] = self.data[self.at:self.at + n].decode("utf-8", "replace")
                self.at += n
            elif tag == 3:
                self.pool[i] = struct.unpack(">i", self.take(4))[0]
            elif tag in (7, 8, 16, 19, 20):
                self.pool[i] = (tag, self.u2())
            elif tag in (9, 10, 11, 12, 17, 18):
                self.pool[i] = (tag, self.u2(), self.u2())
            elif tag == 15:
                self.take(3)
            elif tag in (4, 5, 6):
                self.take(4 if tag == 4 else 8)
                i += tag != 4  # long and double take two slots
            else:
                raise ValueError(f"constant tag {tag}")
            i += 1
        self.u2()
        self.name = self.class_name(self.u2())
        sup = self.u2()
        self.parent = self.class_name(sup) if sup else None
        self.take(2 * self.u2())
        for _ in range(self.u2()):  # fields
            self.take(6)
            self.attributes()
        self.methods = []
        for _ in range(self.u2()):
            _, name, desc = self.u2(), self.u2(), self.u2()
            self.methods.append((self.pool[name], self.pool[desc], self.attributes()))
        self.attrs = self.attributes()

    def take(self, n: int) -> bytes:
        self.at += n
        return self.data[self.at - n:self.at]

    def u1(self) -> int:
        return self.take(1)[0]

    def u2(self) -> int:
        return struct.unpack(">H", self.take(2))[0]

    def attributes(self) -> dict[str, bytes]:
        out = {}
        for _ in range(self.u2()):
            name = self.pool[self.u2()]
            out[name] = self.take(struct.unpack(">I", self.take(4))[0])
        return out

    def class_name(self, i: int) -> str:
        return self.pool[self.pool[i][1]]

    def target_api(self, attrs: dict[str, bytes]) -> tuple[int, int] | None:
        for key in ("RuntimeInvisibleAnnotations", "RuntimeVisibleAnnotations"):
            raw = attrs.get(key)
            if not raw:
                continue
            # TargetApi has one int value: type, 1 pair, "value", tag I, constant.
            for i in range(len(raw) - 8):
                type_i, pairs, name_i, tag, const = struct.unpack(">HHHcH", raw[i:i + 9])
                if (tag == b"I" and pairs == 1 and type_i < len(self.pool) and name_i < len(self.pool)
                        and self.pool[type_i] == "Landroid/annotation/TargetApi;" and self.pool[name_i] == "value"):
                    return self.pool[const], 0
        return None


# -- bytecode -------------------------------------------------------------

_LENGTH = [1] * 256
for _ops, _n in (((0x10, 0x12, 0x15, 0x16, 0x17, 0x18, 0x19, 0x36, 0x37, 0x38, 0x39, 0x3a, 0xa9, 0xbc), 2),
                 ((0x11, 0x13, 0x14, 0x84, *range(0x99, 0xa9), *range(0xb2, 0xb9), 0xbb, 0xbd, 0xc0, 0xc1,
                   0xc6, 0xc7), 3),
                 ((0xc5,), 4), ((0xb9, 0xba, 0xc8, 0xc9), 5)):
    for _op in _ops:
        _LENGTH[_op] = _n


def instructions(code: bytes) -> dict[int, tuple[int, int, list[int]]]:
    """offset -> (opcode, offset of the next one, jump targets)."""
    out, at = {}, 0
    while at < len(code):
        op, targets = code[at], []
        if op in (0xaa, 0xab):
            base = (at + 4) & ~3
            default = struct.unpack(">i", code[base:base + 4])[0]
            if op == 0xaa:
                low, high = struct.unpack(">ii", code[base + 4:base + 12])
                n, first, step = high - low + 1, base + 12, 4
            else:
                n, first, step = struct.unpack(">i", code[base + 4:base + 8])[0], base + 12, 8
            targets = [at + default] + [at + struct.unpack(">i", code[first + k * step:first + k * step + 4])[0]
                                        for k in range(n)]
            end = base + 12 + n * 4 if op == 0xaa else base + 8 + n * 8
        elif op == 0xc4:
            end = at + (6 if code[at + 1] == 0x84 else 4)
        else:
            end = at + _LENGTH[op]
            if 0x99 <= op <= 0xa8 or op in (0xc6, 0xc7):
                targets = [at + struct.unpack(">h", code[at + 1:at + 3])[0]]
            elif op in (0xc8, 0xc9):
                targets = [at + struct.unpack(">i", code[at + 1:at + 5])[0]]
        out[at] = (op, end, targets)
        at = end
    return out


def constant(cls: Class, code: bytes, at: int, op: int) -> int | None:
    if 0x02 <= op <= 0x08:
        return op - 3
    if op == 0x10:
        return struct.unpack(">b", code[at + 1:at + 2])[0]
    if op == 0x11:
        return struct.unpack(">h", code[at + 1:at + 3])[0]
    if op in (0x12, 0x13):
        value = cls.pool[code[at + 1] if op == 0x12 else struct.unpack(">H", code[at + 1:at + 3])[0]]
        return value if isinstance(value, int) else None
    return None


def guards(cls: Class, code: bytes, ins: dict) -> dict[int, tuple[int | None, int | None]]:
    """For each branch on SDK_INT: the level (known on the jump, known when falling through)."""
    order = list(ins)
    out = {}
    mirrored = {0xa1: 0xa3, 0xa3: 0xa1, 0xa2: 0xa4, 0xa4: 0xa2, 0x9f: 0x9f, 0xa0: 0xa0}

    def sdk(at: int) -> bool:
        if ins[at][0] != 0xb2:
            return False
        _, owner, pair = cls.pool[struct.unpack(">H", code[at + 1:at + 3])[0]]
        return cls.class_name(owner) == "android/os/Build$VERSION" and cls.pool[cls.pool[pair][1]] == "SDK_INT"

    for i in range(2, len(order)):
        a, b, at = order[i - 2], order[i - 1], order[i]
        op = ins[at][0]
        if not 0x9f <= op <= 0xa4:
            continue
        if sdk(a):
            n = constant(cls, code, b, ins[b][0])
        elif sdk(b):
            n, op = constant(cls, code, a, ins[a][0]), mirrored[op]
        else:
            continue
        if n is None:
            continue
        out[at] = {0x9f: (n, None), 0xa0: (None, n),          # == n, != n
                   0xa1: (None, n), 0xa2: (n, None),          # < n, >= n
                   0xa3: (n + 1, None), 0xa4: (None, n + 1)}[op]  # > n, <= n
    return out


def levels(cls: Class, code: bytes, handlers: list, ins: dict, start: tuple[int, int]) -> dict[int, tuple[int, int]]:
    """The API level every reachable instruction can rely on: the lowest over all paths to it."""
    known = guards(cls, code, ins)
    out = {0: start}
    work = [0]
    while work:
        at = work.pop()
        op, end, targets = ins[at]
        here = out[at]
        jump, fall = known.get(at, (None, None))
        nexts = [(t, max(here, (jump or 0, 0))) for t in targets]
        if op not in (0xa7, 0xc8, 0xaa, 0xab, 0xbf) and not 0xac <= op <= 0xb1:
            nexts.append((end, max(here, (fall or 0, 0))))
        nexts += [(h, here) for lo, hi, h in handlers if lo <= at < hi]
        for t, value in nexts:
            if t in ins and (t not in out or value < out[t]):
                out[t] = value
                work.append(t)
    return out


def api_problems(cls: Class, api: Api, app: dict[str, Class], min_sdk: int) -> list[tuple[str, str]]:
    floor = max((min_sdk, 0), cls.target_api(cls.attrs) or (0, 0))
    found: dict[str, str] = {}
    for name, desc, attrs in cls.methods:
        if "Code" not in attrs:
            continue
        raw = attrs["Code"]
        length = struct.unpack(">I", raw[4:8])[0]
        code = raw[8:8 + length]
        count = struct.unpack(">H", raw[8 + length:10 + length])[0]
        handlers = [struct.unpack(">HHHH", raw[10 + length + 8 * k:18 + length + 8 * k])[:3] for k in range(count)]
        ins = instructions(code)
        start = max(floor, cls.target_api(attrs) or (0, 0))
        for at, have in levels(cls, code, handlers, ins, start).items():
            op = ins[at][0]
            if not (0xb2 <= op <= 0xb9 or op in (0xbb, 0xc1)):
                continue
            entry = cls.pool[struct.unpack(">H", code[at + 1:at + 3])[0]]
            if op in (0xbb, 0xc1):
                owner, member = cls.pool[entry[1]], None
            else:
                owner = cls.class_name(entry[1])
                pair = cls.pool[entry[2]]
                member = cls.pool[pair[1]]
                if op >= 0xb6:
                    member += cls.pool[pair[2]][: cls.pool[pair[2]].index(")") + 1]
                # A call on one of our classes may be one it inherits from Android.
                while owner in app:
                    mine = app[owner]
                    if member is None or any(m == pair_name(member) and (op < 0xb6 or d.startswith(member[len(m):]))
                                             for m, d, _ in mine.methods):
                        break
                    owner = mine.parent
            since = api.since(owner, member) if owner else None
            if since and since > have:
                what = owner.replace("/", ".") + (f".{pair_name(member)}" if member else "")
                shown = f"{since[0]}.{since[1]}" if since[1] else str(since[0])
                found.setdefault(what, f"{what} needs API {shown}, minSdk is {min_sdk} and nothing here tests "
                                       f"SDK_INT (in {cls.name.replace('/', '.')}.{name})")
    return [(f"api:{what}", text) for what, text in found.items()]


def pair_name(member: str) -> str:
    return member.split("(")[0]


# -- resources ------------------------------------------------------------

_FORMAT = re.compile(r"%(?:(\d+)\$)?[-#+ 0,(<]*\d*(?:\.\d+)?([a-zA-Z%])")


def formats(node: ET.Element) -> set[str]:
    out, n = set(), 0
    for m in _FORMAT.finditer("".join(node.itertext())):
        if m[2] not in "%n":
            n += 1
            out.add(f"{m[1] or n}{m[2]}")
    return out


def xml_files(res: list[Path]):
    for d in res:
        for f in sorted(d.glob("*/*.xml")):
            yield f.parent.name, f, ET.parse(f).getroot()


def translation_problems(res: list[Path]) -> list[tuple[str, str]]:
    default: dict[str, ET.Element] = {}
    fixed: set[str] = set()
    locales: dict[str, dict[str, ET.Element]] = {}
    for folder, _, root in xml_files(res):
        m = re.fullmatch(r"values(?:-([a-z]{2,3})(-r[A-Z]{2})?|-b\+[\w+]+)?", folder)
        if not m or root.tag != "resources":
            continue
        for node in root:
            if node.tag not in ("string", "plurals", "string-array"):
                continue
            name = node.get("name")
            if folder == "values":
                default[name] = node
                if node.get("translatable") == "false" or (node.text or "").startswith("@"):
                    fixed.add(name)
            else:
                locales.setdefault(folder[len("values-"):], {})[name] = node
    out = []
    for locale, strings in sorted(locales.items()):
        base = locales.get(locale.split("-r")[0], {}) if "-r" in locale else {}
        if "-r" not in locale:  # a region folder only holds what differs
            out += [(f"translation:{n}", f"{n} has no {locale} translation") for n in default
                    if n not in strings and n not in fixed]
        for name, node in {**base, **strings}.items() if "-r" in locale else strings.items():
            if name not in default:
                out.append((f"translation:{name}", f"{name} is translated to {locale} and not in values/"))
            elif name in fixed:
                out.append((f"translation:{name}", f"{name} is translatable=false and translated to {locale}"))
            elif node.tag == "string" and formats(node) != formats(default[name]):
                out.append((f"translation:{name}", f"{name}: {locale} takes {sorted(formats(node))}, "
                                                   f"values/ takes {sorted(formats(default[name]))}"))
    return out


def unused_problems(res: list[Path], sources: list[Path], manifest: Path) -> list[tuple[str, str]]:
    defined: dict[tuple[str, str], str] = {}
    used: set[tuple[str, str]] = set()
    ref = re.compile(r"[@?](?:\+)?(?:[\w.]+:)?(\w+)/([\w.]+)")
    norm = lambda s: s.replace(".", "_")

    def scan(text: str) -> None:
        used.update((t, norm(n)) for t, n in ref.findall(text))
        used.update(("attr", norm(n)) for n in re.findall(r"\?(?:attr/)?([\w.]+)", text))

    for folder, f, root in xml_files(res):
        kind = folder.split("-")[0]
        scan(f.read_text(encoding="utf-8"))
        if kind != "values":
            continue
        for node in root:
            name = node.get("name")
            if not name or node.tag in ("public", "declare-styleable", "eat-comment"):
                continue
            kind_of = node.get("type") if node.tag == "item" else node.tag
            kind_of = {"string-array": "array", "integer-array": "array"}.get(kind_of, kind_of)
            if kind_of != "id":
                defined[(kind_of, norm(name))] = f"{kind_of}/{name}"
            # A style's parent is named without @style/, explicitly or by its dots.
            if node.tag == "style":
                parent = node.get("parent")
                if parent is None and "." in name:
                    parent = name.rsplit(".", 1)[0]
                if parent:
                    used.add(("style", norm(parent.split("/")[-1])))
                used.update(("attr", norm(i.get("name", ""))) for i in node)
    for d in res:
        for f in sorted(d.glob("*/*")):
            kind = f.parent.name.split("-")[0]
            if kind != "values" and not f.name.startswith("."):
                name = f.name.split(".")[0]
                defined[(kind, name)] = f"{kind}/{name}"
    scan(manifest.read_text(encoding="utf-8"))
    for f in sources:
        text = f.read_text(encoding="utf-8")
        used.update(re.findall(r"\bR\s*\.\s*(\w+)\s*\.\s*(\w+)", text))
        used.update(re.findall(r"^import\s+[\w.]*\bR\.(\w+)\.(\w+)", text, re.M))
    return [(f"unused:{label}", f"{label} is not used anywhere") for key, label in sorted(defined.items())
            if key not in used]


def manifest_problems(manifest: Path, known: set[str], namespace: str) -> list[tuple[str, str]]:
    out = []
    root = ET.parse(manifest).getroot()
    for app in root.iter("application"):
        for node in [app, *app]:
            if node.tag not in ("application", "activity", "service", "receiver", "provider"):
                continue
            name = node.get(ANDROID + "name")
            if name:
                full = namespace + name if name.startswith(".") else name if "." in name else f"{namespace}.{name}"
                if full.replace(".", "/") not in known and not full.startswith("android."):
                    out.append((f"manifest:{name}", f"the manifest declares {node.tag} {full}, and there is no such class"))
            if node.find("intent-filter") is not None and node.get(ANDROID + "exported") is None:
                out.append((f"manifest:{name}", f"{node.tag} {name} has an intent filter and no android:exported"))
    return out


def run(*, classes: Path, gen: Path, sources: list[Path], res: list[Path], manifest: Path,
        lib_jars: list[Path], api_versions: Path, min_sdk: int, namespace: str, ignore: list[str]) -> list[str]:
    import zipfile

    generated = {f.relative_to(gen).with_suffix("").as_posix() for f in gen.rglob("R.java")}
    mine = {}
    for f in sorted(classes.rglob("*.class")):
        c = Class(f.read_bytes())
        mine[c.name] = c
    api = Api(api_versions)
    problems: list[tuple[str, str]] = []
    for name, c in mine.items():
        if name.split("$")[0] not in generated:
            problems += api_problems(c, api, mine, min_sdk)
    known = set(mine)
    for j in lib_jars:
        with zipfile.ZipFile(j) as z:
            known |= {n[:-6] for n in z.namelist() if n.endswith(".class")}
    problems += translation_problems(res)
    problems += unused_problems(res, sources, manifest)
    problems += manifest_problems(manifest, known, namespace)
    return list(dict.fromkeys(text for key, text in problems if not any(i in key for i in ignore)))
