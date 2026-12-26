"""Just enough of a Maven resolver to write apk.lock once.

It reads what Gradle reads: the Gradle module metadata (`.module`) where a
library publishes it, else the POM. For a multiplatform library the metadata
points from the plain name to its -android or -jvm artifact ("available-at"),
and that redirect is followed. Of two versions of one library the highest wins,
as in Gradle. Compile and runtime dependencies are taken, optional and test ones
are not. A version range means its lower bound, and a "strictly" constraint is
treated as a plain requirement.

The Kotlin standard library comes with the pinned compiler, so it is left out.

oss-kit's `oss toolchains` loads this file too, for coordinates and versions.
"""

from __future__ import annotations

import json
import re
import urllib.error
import urllib.request
from xml.etree import ElementTree as ET

# In the order Gradle's google() and mavenCentral() were listed.
REPOS = ("https://dl.google.com/android/maven2", "https://repo1.maven.org/maven2")
# Shipped by apk.py from the compiler's own lib/: a second copy would be a duplicate class.
PROVIDED = {("org.jetbrains.kotlin", "kotlin-stdlib"), ("org.jetbrains.kotlin", "kotlin-stdlib-jdk7"),
            ("org.jetbrains.kotlin", "kotlin-stdlib-jdk8"), ("org.jetbrains.kotlin", "kotlin-stdlib-common"),
            ("org.jetbrains", "annotations")}


class Unresolved(Exception):
    pass


def download(url: str) -> bytes | None:
    """The body, or None when the repository does not have it."""
    try:
        with urllib.request.urlopen(url, timeout=60) as res:
            return res.read()
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        raise Unresolved(f"{url}: HTTP {e.code}")
    except OSError as e:
        raise Unresolved(f"{url}: {e}")


def version_key(version: str) -> list[tuple]:
    """Gradle's order, near enough: 1.0-alpha < 1.0-rc1 < 1.0 < 1.0.1 < 1.10."""
    special = {"dev": -1, "rc": 1, "snapshot": 2, "final": 3, "ga": 3, "release": 3, "sp": 4}
    key = [(2, int(p), "") if p.isdigit() else (0, special.get(p.lower(), 0), p.lower())
           for p in re.findall(r"\d+|[A-Za-z]+", version)]
    return key + [(1, 0, "")]  # the end: above any qualifier, below any further number


def stable(version: str) -> bool:
    return not re.search(r"(?i)(alpha|beta|rc|dev|snapshot|eap|preview|(^|[.-])m\d)", version)


def coordinates(url: str) -> tuple[str, str, str] | None:
    """(group, artifact, version) of a file in Google's Maven or Maven Central."""
    for repo in (*REPOS, "https://maven.google.com", "https://repo.maven.apache.org/maven2"):
        if url.startswith(repo + "/"):
            parts = url[len(repo) + 1:].split("/")
            if len(parts) >= 4 and parts[-1].startswith(f"{parts[-3]}-"):
                return ".".join(parts[:-3]), parts[-3], parts[-2]
    return None


def path(group: str, artifact: str, version: str) -> str:
    return f"{group.replace('.', '/')}/{artifact}/{version}/{artifact}-{version}"


class Resolver:
    def __init__(self, get=download, exclude: list[str] | None = None) -> None:
        self.get = get
        self.exclude = [tuple((e.split(":") + ["*"])[:2]) for e in exclude or []]
        self.cache: dict[tuple, dict] = {}
        self.poms: dict[tuple, tuple[str, ET.Element]] = {}

    # -- one artifact ----------------------------------------------------

    def pom(self, g: str, a: str, v: str) -> tuple[str, ET.Element]:
        if (g, a, v) not in self.poms:
            for repo in REPOS:
                data = self.get(f"{repo}/{path(g, a, v)}.pom")
                if data is not None:
                    text = data.decode("utf-8", "replace")
                    root = ET.fromstring(re.sub(r"<project\b[^>]*>", "<project>", text, count=1))
                    for el in root.iter():
                        el.tag = el.tag.split("}")[-1]
                    self.poms[g, a, v] = repo, root
                    break
            else:
                raise Unresolved(f"{g}:{a}:{v} is in neither Google's Maven nor Maven Central")
        return self.poms[g, a, v]

    def node(self, g: str, a: str, v: str) -> dict:
        """What one version brings: its file, the libraries it needs, the versions it constrains."""
        if (g, a, v) not in self.cache:
            repo, pom = self.pom(g, a, v)
            module = self.get(f"{repo}/{path(g, a, v)}.module")
            node = self.from_module(json.loads(module), repo, g, a, v) if module else None
            self.cache[g, a, v] = node or self.from_pom(repo, g, a, v)
        return self.cache[g, a, v]

    def from_module(self, module: dict, repo: str, g: str, a: str, v: str) -> dict | None:
        def rank(variant: dict) -> tuple | None:
            attrs = variant.get("attributes", {})
            category = attrs.get("org.gradle.category", "library")
            usage = attrs.get("org.gradle.usage", "java-runtime")
            platform = attrs.get("org.jetbrains.kotlin.platform.type")
            if category not in ("library", "platform") or not usage.endswith("runtime"):
                return None
            if platform not in (None, "androidJvm", "jvm") or \
                    attrs.get("com.android.build.api.attributes.BuildTypeAttr") == "debug":
                return None
            if any(c["name"] != a for c in variant.get("capabilities", [])):
                return None
            return (platform == "androidJvm", attrs.get("org.gradle.jvm.environment") == "android",
                    platform == "jvm", category == "library")

        ranked = [(rank(x), i, x) for i, x in enumerate(module.get("variants", []))]
        ranked = [r for r in ranked if r[0] is not None]
        if not ranked:
            return None
        variant = max(ranked, key=lambda r: (r[0], -r[1]))[2]
        there = variant.get("available-at")
        if there:
            return {"file": None, "deps": [(there["group"], there["module"], there["version"], [])],
                    "constraints": []}

        def wanted(d: dict) -> str | None:
            version = d.get("version", {})
            return version.get("strictly") or version.get("requires") or version.get("prefers")

        deps, constraints = [], []
        for d in variant.get("dependencies", []):
            excludes = [(e.get("group", "*"), e.get("module", "*")) for e in d.get("excludes", [])]
            deps.append((d["group"], d["module"], wanted(d), excludes))
        for d in variant.get("dependencyConstraints", []):
            if wanted(d):
                constraints.append((d["group"], d["module"], wanted(d)))
        files = [f for f in variant.get("files", []) if f["url"].endswith((".aar", ".jar"))]
        if len(files) > 1:
            raise Unresolved(f"{g}:{a}:{v} has several files: {[f['url'] for f in files]}")
        # "url" is relative to the artifact's directory, "name" is only what Gradle calls it.
        base = f"{repo}/{path(g, a, v).rsplit('/', 1)[0]}"
        return {"file": f"{base}/{files[0]['url']}" if files else None, "deps": deps, "constraints": constraints}

    def effective(self, g: str, a: str, v: str) -> tuple[dict, dict, list]:
        """A POM with its parents: properties, managed dependencies, dependencies (raw)."""
        _, root = self.pom(g, a, v)
        props: dict[str, str] = {}
        managed: list[ET.Element] = []
        deps: list[ET.Element] = []
        parent = root.find("parent")
        if parent is not None:
            pg, pa, pv = (parent.findtext(k, "").strip() for k in ("groupId", "artifactId", "version"))
            props, managed, deps = self.effective(pg, pa, pv)
            props = dict(props, **{"project.parent.version": pv, "project.parent.groupId": pg})
        props = dict(props)
        for el in root.find("properties") if root.find("properties") is not None else []:
            props[el.tag] = (el.text or "").strip()
        for key, value in (("groupId", g), ("artifactId", a), ("version", v)):
            props[f"project.{key}"] = props[f"pom.{key}"] = value
        # The child's own entries come last and win.
        return (props, managed + root.findall("dependencyManagement/dependencies/dependency"),
                deps + root.findall("dependencies/dependency"))

    def from_pom(self, repo: str, g: str, a: str, v: str) -> dict:
        props, managed_raw, deps_raw = self.effective(g, a, v)

        def text(el: ET.Element, key: str) -> str:
            value = (el.findtext(key) or "").strip()
            for _ in range(10):
                value = re.sub(r"\$\{([^}]+)\}", lambda m: props.get(m[1], m[0]), value)
            return value

        managed: dict[tuple[str, str], tuple[str, str]] = {}
        imports: dict[tuple[str, str], tuple[str, str]] = {}
        for d in managed_raw:
            key = text(d, "groupId"), text(d, "artifactId")
            if text(d, "scope") == "import":
                for k, value in self.bom(*key, text(d, "version")).items():
                    imports.setdefault(k, value)
            else:
                managed[key] = text(d, "version"), text(d, "scope")
        managed = {**imports, **managed}
        deps = []
        for d in deps_raw:
            key = text(d, "groupId"), text(d, "artifactId")
            version, scope = managed.get(key, ("", ""))
            version, scope = text(d, "version") or version, text(d, "scope") or scope or "compile"
            if scope not in ("compile", "runtime") or text(d, "optional") == "true":
                continue
            excludes = [(text(e, "groupId") or "*", text(e, "artifactId") or "*")
                        for e in d.findall("exclusions/exclusion")]
            deps.append((*key, version or None, excludes))
        packaging = (self.pom(g, a, v)[1].findtext("packaging") or "jar").strip()
        ext = {"aar": "aar", "pom": None}.get(packaging, "jar")
        # A BOM (packaging pom) asked for as a platform holds its versions, as in Gradle.
        constraints = [] if ext else [(*k, version) for k, (version, _) in self.bom(g, a, v).items() if version]
        return {"file": f"{repo}/{path(g, a, v)}.{ext}" if ext else None, "deps": deps, "constraints": constraints}

    def bom(self, g: str, a: str, v: str) -> dict[tuple[str, str], tuple[str, str]]:
        props, managed, _ = self.effective(g, a, v)
        out: dict[tuple[str, str], tuple[str, str]] = {}
        imports: dict[tuple[str, str], tuple[str, str]] = {}
        for d in managed:
            values = [(d.findtext(k) or "").strip() for k in ("groupId", "artifactId", "version", "scope")]
            values = [re.sub(r"\$\{([^}]+)\}", lambda m: props.get(m[1], m[0]), x) for x in values]
            if values[3] == "import":
                for k, value in self.bom(*values[:3]).items():
                    imports.setdefault(k, value)
            else:
                out[values[0], values[1]] = values[2], values[3]
        return {**imports, **out}

    # -- the graph -------------------------------------------------------

    def resolve(self, roots: list[str]) -> dict[tuple[str, str], tuple[str, str | None]]:
        """(group, artifact) -> (version, file url) for everything the roots need."""
        start = []
        for r in roots:
            parts = r.split(":")
            if len(parts) != 3:
                raise Unresolved(f"{r!r} is not group:artifact:version")
            start.append((*parts, []))
        chosen: dict[tuple[str, str], str] = {}
        for _ in range(50):
            asked: dict[tuple[str, str], list[str]] = {}
            constrained: dict[tuple[str, str], list[str]] = {}
            seen: dict[tuple[str, str], str | None] = {}
            queue = list(start)
            while queue:
                g, a, v, excluded = queue.pop(0)
                key = g, a
                if any(eg in ("*", g) and ea in ("*", a) for eg, ea in [*self.exclude, *excluded]) or key in PROVIDED:
                    continue
                if v:
                    v = v.strip("[]()").split(",")[0]
                    asked.setdefault(key, []).append(v)
                if key in seen:
                    continue
                version = chosen.get(key) or v
                if not version:
                    continue  # a constraint or a later edge may still name one
                node = self.node(g, a, version)
                seen[key] = version
                for cg, ca, cv in node["constraints"]:
                    constrained.setdefault((cg, ca), []).append(cv)
                queue += [(dg, da, dv or chosen.get((dg, da)), [*excluded, *ex]) for dg, da, dv, ex in node["deps"]]
            best = {k: max(asked.get(k, []) + constrained.get(k, []), key=version_key)
                    for k in set(asked) | (set(constrained) & set(seen))}
            if best == chosen and all(seen.get(k) == best.get(k) for k in seen):
                return {k: (v, self.node(*k, v)["file"]) for k, v in sorted(seen.items())}
            chosen = best
        raise Unresolved("the versions do not settle")
