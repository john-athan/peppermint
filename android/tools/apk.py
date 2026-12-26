#!/usr/bin/env python3
"""Builds an Android app without Gradle: aapt2, kotlinc, javac, R8, zipalign, apksigner.

    tools/apk.py build [variant]     debug, release (default) or a variant of apk.json
    tools/apk.py test [variant]      JVM unit tests (default: debug)
    tools/apk.py lint [variant]      API levels, translations, unused resources, manifest
    tools/apk.py check               test, lint and the release build: everything
    tools/apk.py install [variant]   build (default: debug) and adb install -r
    tools/apk.py lock group:artifact:version... [--exclude group[:artifact]]...
                 [--write] [--test] [--variant a,b]
                                     resolve libraries once into apk.lock lines

apk.json says what the app is; see oss-kit's templates/shared/apk/README.md.
This file is owned by oss-kit: change it there and `oss sync-tooling`.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.request
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

KIT = Path(__file__).resolve().parent / "apk-kit"
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(KIT))
sys.dont_write_bytecode = True
import lint  # noqa: E402
import maven  # noqa: E402

CACHE = Path.home() / ".cache" / "oss-kit"
ANDROID = "http://schemas.android.com/apk/res/android"
ET.register_namespace("android", ANDROID)
TOOLS = "{http://schemas.android.com/tools}"
# What aapt stores as it is: compressing these again gains nothing and costs a copy at runtime.
STORED = {".jpg", ".jpeg", ".png", ".gif", ".webp", ".wav", ".mp2", ".mp3", ".ogg", ".aac", ".mpg",
          ".mpeg", ".mid", ".midi", ".smf", ".jet", ".rtttl", ".imy", ".xmf", ".mp4", ".m4a", ".m4v",
          ".3gp", ".3gpp", ".3g2", ".3gpp2", ".amr", ".awb", ".wma", ".wmv", ".webm", ".mkv", ".arsc"}
# The same bytes on every build: the date AGP uses, not the clock.
EPOCH = (1981, 1, 1, 1, 1, 2)


def die(message: str) -> None:
    sys.exit(f"apk: {message}")


def run(cmd: list, **kw) -> None:
    res = subprocess.run([str(c) for c in cmd], **kw)
    if res.returncode:
        die(f"{Path(str(cmd[0])).name} failed (exit {res.returncode})")


def properties(path: Path) -> dict[str, str]:
    """A Java .properties file: what Gradle read the keystore settings with."""
    out: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.lstrip()
        if not line or line[0] in "#!":
            continue
        m = re.match(r"((?:\\.|[^=:\s\\])+)\s*[=:]?\s*(.*)$", line)
        if m:
            unescape = lambda s: re.sub(r"\\u([0-9a-fA-F]{4})|\\(.)",
                                        lambda g: chr(int(g[1], 16)) if g[1] else {"t": "\t", "n": "\n"}.get(g[2], g[2]), s)
            out[unescape(m[1])] = unescape(m[2])
    return out


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def fetch(url: str, digest: str) -> Path:
    """A download, kept outside the repos and only ever used when its sha256 matches."""
    target = CACHE / "downloads" / f"{digest[:16]}-{url.rsplit('/', 1)[-1]}"
    if target.exists() and sha256(target) == digest:
        return target
    target.parent.mkdir(parents=True, exist_ok=True)
    print(f"apk: downloading {url}", flush=True)
    part = target.with_name(f"{target.name}.{os.getpid()}")
    with urllib.request.urlopen(url, timeout=120) as res, part.open("wb") as f:
        shutil.copyfileobj(res, f)
    got = sha256(part)
    if got != digest:
        part.unlink()
        die(f"{url} has sha256 {got}, expected {digest}")
    part.replace(target)
    return target


class App:
    def __init__(self) -> None:
        self.conf = json.loads((ROOT / "apk.json").read_text(encoding="utf-8"))
        self.pin = properties(Path(__file__).resolve().parent / "apk.pin")
        for key in ("applicationId", "versionName", "versionCode", "minSdk", "targetSdk", "compileSdk"):
            if key not in self.conf:
                die(f"apk.json has no {key}")
        self.module = ROOT / self.conf.get("module", "app")
        self.id = self.conf["applicationId"]
        self.namespace = self.conf.get("namespace", self.id)
        self.min_sdk = int(self.conf["minSdk"])
        self.build = ROOT / "build" / "apk"

    # -- tools -----------------------------------------------------------

    def java_home(self) -> Path:
        want = int(self.pin["java"])
        found = [os.environ.get("JAVA_HOME"), os.environ.get(f"JAVA_HOME_{want}_X64"),
                 f"/opt/homebrew/opt/openjdk@{want}/libexec/openjdk.jdk/Contents/Home",
                 "/opt/homebrew/opt/openjdk/libexec/openjdk.jdk/Contents/Home"]
        for home in filter(None, found):
            release = Path(home) / "release"
            if release.exists():
                m = re.search(r'JAVA_VERSION="(\d+)', release.read_text())
                if m and int(m[1]) >= want:
                    return Path(home)
        die(f"no JDK {want} or newer: set JAVA_HOME")

    def java(self) -> Path:
        return self.java_home() / "bin" / "java"

    def sdk(self) -> Path:
        for home in (os.environ.get("ANDROID_HOME"), os.environ.get("ANDROID_SDK_ROOT"),
                     str(Path.home() / "Library" / "Android" / "sdk")):
            if home and Path(home).is_dir():
                return Path(home)
        die("no Android SDK: set ANDROID_HOME")

    def sdk_part(self, package: str) -> Path:
        path = self.sdk() / package.replace(";", "/")
        if path.is_dir():
            return path
        manager = self.sdk() / "cmdline-tools" / "latest" / "bin" / "sdkmanager"
        if os.environ.get("CI") and manager.exists():
            run([manager, package], input=b"y\n" * 20, env=dict(os.environ, JAVA_HOME=str(self.java_home())))
            if path.is_dir():
                return path
        die(f'the Android SDK has no {package}: sdkmanager "{package}"')

    def tool(self, name: str) -> Path:
        return self.sdk_part(f"build-tools;{self.pin['build_tools']}") / name

    def platform(self) -> Path:
        return self.sdk_part(f"platforms;android-{self.conf['compileSdk']}")

    def android_jar(self) -> Path:
        return self.platform() / "android.jar"

    def kotlin(self) -> Path:
        """The official kotlin-compiler release, unpacked once per pin."""
        version, digest = self.pin["kotlin"], self.pin["kotlin_sha256"]
        home = CACHE / "kotlin" / f"{version}-{digest[:8]}"
        if not home.is_dir():
            archive = fetch("https://github.com/JetBrains/kotlin/releases/download/"
                            f"v{version}/kotlin-compiler-{version}.zip", digest)
            home.parent.mkdir(parents=True, exist_ok=True)
            tmp = Path(tempfile.mkdtemp(dir=home.parent))
            with zipfile.ZipFile(archive) as z:
                z.extractall(tmp, [n for n in z.namelist() if n.startswith("kotlinc/lib/")])
            try:
                (tmp / "kotlinc").rename(home)
            except OSError:
                if not home.is_dir():
                    raise
            shutil.rmtree(tmp, ignore_errors=True)
        return home / "lib"

    def stdlib(self) -> list[Path]:
        return [self.kotlin() / "kotlin-stdlib.jar", *sorted(self.kotlin().glob("annotations-*.jar"))]

    # -- variants and sources --------------------------------------------

    def variant(self, name: str) -> dict:
        conf = self.conf.get("variants", {}).get(name, {})
        base = conf.get("base", name)
        if base not in ("debug", "release"):
            die(f"no variant {name}: debug, release, or one in apk.json with base debug or release")
        minify = conf.get("minify", base == "release")
        return {"name": name, "base": base, "minify": minify,
                "shrink": conf.get("shrinkResources", minify), "conf": conf}

    def sets(self, v: dict) -> list[Path]:
        return [self.module / "src" / n for n in dict.fromkeys(("main", v["base"], v["name"]))]

    def dirs(self, v: dict, key: str, convention: tuple[str, ...]) -> list[Path]:
        """src/<set>/<convention> of every source set, plus what apk.json adds under `key`."""
        out = [s / c for s in self.sets(v) for c in convention]
        for extra in (self.conf.get(key, []), v["conf"].get(key, [])):
            for d in extra:
                path = self.module / d
                if not path.is_dir():
                    die(f"apk.json names {d} under {key}, and there is no such directory")
                out.append(path)
        return [d for d in out if d.is_dir()]

    def sources(self, v: dict) -> list[Path]:
        return files(self.dirs(v, "sources", ("kotlin", "java")), (".kt", ".java"))

    # -- libraries -------------------------------------------------------

    def libs(self, v: dict, test: bool = False) -> list[dict]:
        """apk.lock, one library a line: `<sha256> <url or path> [test] [variant,...]`."""
        lock = ROOT / "apk.lock"
        out = []
        for line in lock.read_text(encoding="utf-8").splitlines() if lock.exists() else []:
            words = line.split("#", 1)[0].split()
            if not words:
                continue
            digest, where, *rest = words
            for_test = "test" in rest
            only = [w for r in rest if r != "test" for w in r.split(",")]
            if for_test != test or (only and v["name"] not in only):
                continue
            if "://" in where:
                if not where.startswith("https://"):
                    die(f"apk.lock: {where} is not https")
                path = fetch(where, digest)
            else:
                path = ROOT / where
                if not path.is_file() or sha256(path) != digest:
                    die(f"apk.lock: {where} is missing or does not have sha256 {digest}")
            out.append(unpack(path, digest))
        return out


def files(dirs: list[Path], suffixes: tuple[str, ...] = ()) -> list[Path]:
    return [f for d in dirs for f in sorted(d.rglob("*"))
            if f.is_file() and not f.name.startswith(".") and (not suffixes or f.suffix in suffixes)]


def unpack(path: Path, digest: str) -> dict:
    """An AAR or JAR as the parts the build merges."""
    if path.suffix == ".jar":
        return {"jars": [path], "dir": None}
    home = CACHE / "aar" / digest
    if not home.is_dir():
        home.parent.mkdir(parents=True, exist_ok=True)
        tmp = Path(tempfile.mkdtemp(dir=home.parent))
        with zipfile.ZipFile(path) as z:
            z.extractall(tmp)  # zipfile strips absolute paths and ".."
        try:
            tmp.rename(home)
        except OSError:
            if not home.is_dir():
                raise
            shutil.rmtree(tmp, ignore_errors=True)
    jars = [home / "classes.jar", *sorted(home.glob("libs/*.jar"))]
    return {"jars": [j for j in jars if j.exists()], "dir": home}


def lib_dirs(libs: list[dict], name: str) -> list[Path]:
    return [lib["dir"] / name for lib in libs if lib["dir"] and (lib["dir"] / name).is_dir()]


# -- manifest ------------------------------------------------------------


def read_manifest(path: Path, application_id: str) -> ET.Element:
    """A manifest with ${applicationId} filled in; any other placeholder would reach the APK as it stands."""
    text = path.read_text(encoding="utf-8").replace("${applicationId}", application_id)
    left = sorted(set(re.findall(r"\$\{[^}]*\}", text)))
    if left:
        die(f"{path}: {', '.join(left)} is not supported, only ${{applicationId}} is")
    return ET.fromstring(text)


def merge_manifest(app: App, v: dict, libs: list[dict]) -> ET.Element:
    """main, overlaid by the variant's manifests, plus what the libraries declare."""
    main = app.module / "src" / "main" / "AndroidManifest.xml"
    if "manifest" in v["conf"]:
        overlays = [app.module / v["conf"]["manifest"]]
    else:
        overlays = [s / "AndroidManifest.xml" for s in app.sets(v)[1:]]
    root = read_manifest(main, app.id)
    root.set("package", app.namespace)
    for path, wins in [(o, True) for o in overlays if o.exists()] + \
                      [(lib["dir"] / "AndroidManifest.xml", False) for lib in libs
                       if lib["dir"] and (lib["dir"] / "AndroidManifest.xml").exists()]:
        other = read_manifest(path, app.id)
        odd = {n.get(TOOLS + "node") for n in other.iter()} - {None, "merge", "remove"}
        if odd:
            die(f"{path}: tools:node={', '.join(sorted(odd))} is not supported")
        package = other.get("package")
        for node in other.iter():
            name = node.get(f"{{{ANDROID}}}name")
            if package and name and name.startswith("."):
                node.set(f"{{{ANDROID}}}name", package + name)
        merge_element(root, other, wins)
    for parent in list(root.iter()):
        for child in list(parent):
            if child.get(TOOLS + "node") == "remove":
                parent.remove(child)
    for node in root.iter():  # tools: attributes are instructions to the merger, not part of the app
        for key in [k for k in node.attrib if k.startswith(TOOLS)]:
            del node.attrib[key]
    application = root.find("application")
    if application is not None:  # as AGP: libraries stay in the APK unless they are stored compressed
        application.set(f"{{{ANDROID}}}extractNativeLibs",
                        "true" if app.conf.get("compressNativeLibs") else "false")
    return root


def merge_element(into: ET.Element, other: ET.Element, wins: bool) -> None:
    for key, value in other.attrib.items():
        if key != "package" and (wins or key not in into.attrib):
            into.set(key, value)
    for child in other:
        if child.tag == "uses-sdk":
            continue
        name = child.get(f"{{{ANDROID}}}name")
        # A manifest has one <application> and one <queries>, whatever name either side gives it.
        same = next((c for c in into if c.tag == child.tag and (child.tag in ("application", "queries")
                     or (name is not None and c.get(f"{{{ANDROID}}}name") == name))), None)
        if same is None or child.tag == "intent-filter":
            into.append(child)
        elif same.get(TOOLS + "node") != "remove":
            if child.get(TOOLS + "node") == "remove":
                same.set(TOOLS + "node", "remove")
            else:
                merge_element(same, child, wins)


# -- resources, classes, dex ---------------------------------------------


def aapt_link(app: App, v: dict, libs: list[dict], out: Path, proto: bool) -> Path:
    """Compiles and links the resources; returns the APK holding them and writes R.java to out/gen."""
    aapt2 = app.tool("aapt2")
    compiled, overlays = [], []
    lib_res = lib_dirs(libs, "res")
    for i, res in enumerate(lib_res + app.dirs(v, "res", ("res",))):
        zipped = out / f"res{i}.zip"
        run([aapt2, "compile", "--dir", res, "-o", zipped])
        (compiled if i < len(lib_res) else overlays).append(zipped)
    manifest = out / "AndroidManifest.xml"
    ET.ElementTree(merge_manifest(app, v, libs)).write(manifest, encoding="utf-8", xml_declaration=True)

    target = out / ("res-proto.apk" if proto else "res.apk")
    cmd = [aapt2, "link", "-o", target, "-I", app.android_jar(), "--manifest", manifest,
           "--java", out / "gen", "--proguard", out / "aapt.pro", "--auto-add-overlay",
           # As AGP does: R8 finds the resources a build needs by the R fields its code reads.
           "--non-final-ids",
           "--min-sdk-version", app.min_sdk, "--target-sdk-version", app.conf["targetSdk"],
           "--version-code", app.conf["versionCode"], "--version-name", app.conf["versionName"]]
    if proto:
        cmd.append("--proto-format")
    if v["base"] == "debug":
        cmd.append("--debug-mode")
    if app.id != app.namespace:
        cmd += ["--rename-manifest-package", app.id]
    packages = [ET.parse(lib["dir"] / "AndroidManifest.xml").getroot().get("package") for lib in libs
                if lib["dir"] and (lib["dir"] / "AndroidManifest.xml").exists()
                and (lib["dir"] / "res").is_dir()]
    if packages:
        cmd += ["--extra-packages", ":".join(filter(None, packages))]
    run(cmd + compiled + [a for o in overlays for a in ("-R", o)])
    return target


def kotlinc(app: App, sources: list[Path], classpath: list[Path], out: Path, scratch: Path,
            friend: Path | None = None) -> None:
    """Kotlin first (it reads the Java sources), then javac on what is Java.

    `friend`: classes whose `internal` declarations these sources may use, as tests do."""
    out.mkdir(parents=True, exist_ok=True)
    cp = os.pathsep.join(str(p) for p in classpath)
    if any(f.suffix == ".kt" for f in sources):
        args = scratch / f"{out.name}.args"
        lines = ["-no-stdlib", "-no-reflect", "-jvm-target", app.pin["java"], "-module-name", "app",
                 "-classpath", cp, "-d", str(out), *([f"-Xfriend-paths={friend}"] if friend else []),
                 *map(str, sources)]
        args.write_text("".join('"%s"\n' % s.replace("\\", "\\\\").replace('"', '\\"') for s in lines),
                        encoding="utf-8")
        run([app.java(), "-Xmx2g", "-cp", app.kotlin() / "kotlin-compiler.jar",
             "org.jetbrains.kotlin.cli.jvm.K2JVMCompiler", "-kotlin-home", app.kotlin().parent, f"@{args}"])
    javas = [f for f in sources if f.suffix == ".java"]
    if javas:
        run([app.java_home() / "bin" / "javac", "-nowarn", "-encoding", "utf-8", "--release", app.pin["java"],
             "-cp", os.pathsep.join([str(out), cp]), "-d", out, *javas])


def jar(classes: Path, target: Path) -> Path:
    with zipfile.ZipFile(target, "w") as z:
        for f in files([classes], (".class",)):
            z.writestr(zipfile.ZipInfo(f.relative_to(classes).as_posix(), EPOCH), f.read_bytes())
    return target


def compile_app(app: App, v: dict, out: Path, proto: bool = False) -> tuple[Path, list[dict], Path]:
    """Resources and classes of a variant: (classes dir, libraries, resource APK)."""
    libs = app.libs(v)
    shutil.rmtree(out, ignore_errors=True)
    out.mkdir(parents=True)
    res = aapt_link(app, v, libs, out, proto)
    generated = files([out / "gen"], (".java",))
    classpath = [app.android_jar(), *(j for lib in libs for j in lib["jars"]), *app.stdlib()]
    kotlinc(app, app.sources(v) + generated, classpath, out / "classes", out)
    return out / "classes", libs, res


def dex(app: App, v: dict, out: Path, classes: Path, libs: list[dict], res: Path) -> Path:
    """Classes to dex. Release goes through R8, which also shrinks the resources.

    Leaves out/java.zip, whose other entries are the Java resources of the APK."""
    jars = [j for lib in libs for j in lib["jars"]]
    merged = merge_jars(jars + app.stdlib(), out / "libs.jar")
    program = [jar(classes, out / "app.jar"), merged]
    target = out / "dex"
    target.mkdir()
    cmd = [app.java(), "-cp", app.tool("lib") / "d8.jar"]
    if not v["minify"]:
        run(cmd + ["com.android.tools.r8.D8", "--debug" if v["base"] == "debug" else "--release",
                   "--min-api", app.min_sdk, "--lib", app.android_jar(), "--output", target, *program])
        shutil.copyfile(merged, out / "java.zip")
        return res
    rules = [KIT / "base.pro", out / "aapt.pro", app.module / "proguard-rules.pro"]
    rules += [lib["dir"] / "proguard.txt" for lib in libs if lib["dir"]]
    for i, j in enumerate(j for lib in libs for j in lib["jars"]):  # rules a jar carries itself
        with zipfile.ZipFile(j) as z:
            for n, name in enumerate(jar_rules(z.namelist())):
                rules.append(out / f"jar{i}-{n}.pro")
                rules[-1].write_bytes(z.read(name))
    # R8 repeats at info level every rule that matched nothing.
    cmd += ["com.android.tools.r8.R8", "--map-diagnostics", "info", "none", "--release", "--min-api", app.min_sdk, "--lib", app.android_jar(),
            # A zip output carries the resources along, META-INF/services renamed with the classes.
            "--output", out / "java.zip", "--pg-map-output", out / "mapping.txt"]
    for rule in rules:
        if rule.exists():
            cmd += ["--pg-conf", rule]
    if v["shrink"]:
        cmd += ["--android-resources", res, out / "res-shrunk.apk"]
    run(cmd + program)
    with zipfile.ZipFile(out / "java.zip") as z:
        z.extractall(target, [n for n in z.namelist() if n.endswith(".dex")])
    if not v["shrink"]:
        return res
    binary = out / "res.apk"
    run([app.tool("aapt2"), "convert", "--output-format", "binary", "-o", binary, out / "res-shrunk.apk"])
    short = out / "res-short.apk"
    run([app.tool("aapt2"), "optimize", "--shorten-resource-paths", "-o", short, binary])
    return short


def merge_jars(jars: list[Path], target: Path) -> Path:
    """One jar of the libraries and the stdlib: service files joined, of other duplicates the first."""
    classes: dict[str, str] = {}
    entries: dict[str, bytes] = {}
    for j in jars:
        with zipfile.ZipFile(j) as z:
            for n in z.namelist():
                if n.endswith("/") or n.endswith("module-info.class"):
                    continue
                if n.startswith("META-INF/services/"):
                    lines = entries.get(n, b"").split() + z.read(n).split()
                    entries[n] = b"\n".join(dict.fromkeys(lines)) + b"\n"
                elif n.endswith(".class") and not n.startswith("META-INF/"):
                    if n in classes:
                        die(f"class {n[:-6]} is in both {classes[n]} and {j}")
                    classes[n] = str(j)
                    entries[n] = z.read(n)
                elif not n.startswith(("META-INF/com.android.tools/", "META-INF/proguard/")):
                    entries.setdefault(n, z.read(n))
    with zipfile.ZipFile(target, "w") as z:
        for n in sorted(entries):
            z.writestr(zipfile.ZipInfo(n, EPOCH), entries[n])
    return target


def jar_rules(names: list[str], r8: tuple[int, ...] = (9, 0, 3)) -> list[str]:
    """As AGP picks them: the rules under META-INF/com.android.tools for this R8, else META-INF/proguard."""
    def fits(folder: str) -> bool:
        m = re.fullmatch(r"r8(?:-from-([\d.]+))?(?:-upto-([\d.]+))?", folder)
        num = lambda s: tuple(int(x) for x in s.split("."))
        return bool(m) and (not m[1] or r8 >= num(m[1])) and (not m[2] or r8 < num(m[2]))

    tools = [n for n in names if n.startswith("META-INF/com.android.tools/") and n[-1] != "/"]
    if tools:
        return [n for n in tools if fits(n.split("/")[2])]
    return [n for n in names if n.startswith("META-INF/proguard/") and n[-1] != "/"]


# -- the package ---------------------------------------------------------


def package(app: App, v: dict, out: Path, libs: list[dict], res: Path) -> Path:
    """One zip, entries sorted and dated alike, so the same sources give the same bytes."""
    entries: dict[str, tuple[bytes, bool]] = {}  # name -> (content, store uncompressed)

    def add(name: str, data: bytes, stored: bool = False) -> None:
        if name in entries:
            die(f"two files want to be {name} in the APK")
        entries[name] = (data, stored or os.path.splitext(name)[1].lower() in STORED)

    with zipfile.ZipFile(res) as z:
        for info in z.infolist():
            add(info.filename, z.read(info), info.compress_type == zipfile.ZIP_STORED)
    for f in files([out / "dex"], (".dex",)):
        add(f.name, f.read_bytes(), app.min_sdk >= 28)

    no_compress = tuple("." + e.lstrip(".") for e in app.conf.get("noCompress", []))
    assets: dict[str, Path] = {}  # later sources replace earlier ones
    for d in lib_dirs(libs, "assets") + app.dirs(v, "assets", ("assets",)):
        for f in files([d]):
            assets[f.relative_to(d).as_posix()] = f
    for rel, f in assets.items():
        add(f"assets/{rel}", f.read_bytes(), bool(no_compress) and rel.endswith(no_compress))

    abis = app.conf.get("abis")
    natives: dict[str, Path] = {}
    for d in lib_dirs(libs, "jni") + app.dirs(v, "jniLibs", ("jniLibs",)):
        for f in files([d], (".so",)):
            rel = f.relative_to(d)
            if not abis or rel.parts[0] in abis:
                natives[rel.as_posix()] = f
    for rel, f in natives.items():
        add(f"lib/{rel}", f.read_bytes(), not app.conf.get("compressNativeLibs", False))

    # Java resources. The Kotlin stdlib's .kotlin_builtins are only read by
    # kotlin-reflect, so they go in when a library brings that.
    reflects = any("kotlin-reflect" in j.name for lib in libs for j in lib["jars"])
    with zipfile.ZipFile(out / "java.zip") as z:
        for n in sorted(z.namelist()):
            if n.endswith(".kotlin_builtins"):
                wanted = reflects
            else:
                wanted = n.startswith("META-INF/services/") or \
                    not (n.endswith(("/", ".class", ".dex", ".kotlin_module")) or n.startswith("META-INF/"))
            if wanted and n not in entries:
                add(n, z.read(n))

    unsigned = out / "unsigned.apk"
    with zipfile.ZipFile(unsigned, "w") as z:
        for name in sorted(entries):
            data, stored = entries[name]
            info = zipfile.ZipInfo(name, EPOCH)
            info.create_system = 0
            info.compress_type = zipfile.ZIP_STORED if stored else zipfile.ZIP_DEFLATED
            z.writestr(info, data, compresslevel=9)
    aligned = out / "aligned.apk"
    run([app.tool("zipalign"), "-f", "-P", "16", "4", unsigned, aligned])
    return aligned


def debug_key(app: App) -> tuple[Path, str, str, str]:
    """The key every Android tool on this machine shares; its password is public by design."""
    store = Path.home() / ".android" / "debug.keystore"
    if not store.exists():
        store.parent.mkdir(exist_ok=True)
        run([app.java_home() / "bin" / "keytool", "-genkeypair", "-keystore", store, "-storepass:env", "APK_DEBUG",
             "-keypass:env", "APK_DEBUG", "-alias", "androiddebugkey", "-keyalg", "RSA", "-keysize", "2048",
             "-validity", "10000", "-dname", "CN=Android Debug,O=Android,C=US"],
            env=dict(os.environ, APK_DEBUG="android"), stderr=subprocess.DEVNULL)
    return store, "androiddebugkey", "android", "android"


def release_key(app: App) -> tuple[Path, str, str, str] | None:
    env = os.environ
    if env.get("APK_KEYSTORE"):  # CI
        password = env.get("APK_KEYSTORE_PASSWORD", "")
        return Path(env["APK_KEYSTORE"]), env.get("APK_KEY_ALIAS", ""), password, password
    where = app.conf.get("keystore")
    if not where or not Path(where).expanduser().exists():
        return None
    p = properties(Path(where).expanduser())
    missing = [k for k in ("storeFile", "keyAlias", "storePassword", "keyPassword") if not p.get(k)]
    if missing:
        die(f"{where} lacks {', '.join(missing)}")
    return Path(p["storeFile"]), p["keyAlias"], p["storePassword"], p["keyPassword"]


def sign(app: App, apk: Path, key: tuple[Path, str, str, str], target: Path) -> None:
    store, alias, store_pass, key_pass = key
    # Passwords go through the environment: a command line is visible to every process.
    run([app.java(), "--enable-native-access=ALL-UNNAMED", "-jar", app.tool("lib") / "apksigner.jar", "sign",
         "--ks", store, "--ks-key-alias", alias, "--ks-pass", "env:APK_KS_PASS", "--key-pass", "env:APK_KEY_PASS",
         # The scheme Gradle signed with: v2 alone, as every app here needs Android 9 or later.
         "--v1-signing-enabled", str(app.min_sdk < 24).lower(), "--v2-signing-enabled", "true",
         "--v3-signing-enabled", "false", "--v4-signing-enabled", "false", "--alignment-preserved", "true",
         "--out", target, apk],
        env=dict(os.environ, APK_KS_PASS=store_pass, APK_KEY_PASS=key_pass))


def build(app: App, name: str) -> Path:
    v = app.variant(name)
    out = app.build / name
    classes, libs, res = compile_app(app, v, out, proto=v["shrink"])
    res = dex(app, v, out, classes, libs, res)
    aligned = package(app, v, out, libs, res)
    key = debug_key(app) if v["base"] == "debug" else release_key(app)
    target = app.build / (f"{name}.apk" if key else f"{name}-unsigned.apk")
    for old in (app.build / f"{name}.apk", app.build / f"{name}-unsigned.apk"):
        old.unlink(missing_ok=True)
    if key:
        sign(app, aligned, key, target)
    else:
        shutil.copyfile(aligned, target)
    print(f"apk: {target.relative_to(ROOT)}  {target.stat().st_size:,} bytes, sha256 {sha256(target)}")
    return target


def test(app: App, name: str) -> None:
    v = app.variant(name)
    tests = app.module / "src" / "test"
    sources = files([tests / "kotlin", tests / "java"], (".kt", ".java"))
    if not sources:
        print("apk: no unit tests")
        return
    out = app.build / f"test-{name}"
    classes, libs, _ = compile_app(app, v, out)
    jars = [j for lib in libs + app.libs(v, test=True) for j in lib["jars"]] + app.stdlib()
    kit = files([KIT], (".java",))
    kotlinc(app, sources + kit, [classes, *jars, app.android_jar()], out / "test-classes", out, friend=classes)
    resources = [d for d in [tests / "resources", *(app.module / d for d in app.conf.get("testResources", []))]
                 if d.is_dir()]
    # android.jar last: its methods only throw, so a real org.json wins when apk.lock has one.
    cp = [out / "test-classes", classes, *resources, *jars, app.android_jar()]
    run([app.java(), "-ea", "-cp", os.pathsep.join(map(str, cp)), "ApkTestRunner", out / "test-classes"],
        cwd=app.module)


def check_lint(app: App, name: str) -> None:
    v = app.variant(name)
    out = app.build / f"lint-{name}"
    classes, libs, _ = compile_app(app, v, out)
    problems = lint.run(
        classes=classes, gen=out / "gen", sources=app.sources(v),
        res=app.dirs(v, "res", ("res",)), manifest=out / "AndroidManifest.xml",
        lib_jars=[j for lib in libs for j in lib["jars"]],
        api_versions=app.platform() / "data" / "api-versions.xml",
        min_sdk=app.min_sdk, namespace=app.namespace, ignore=app.conf.get("lint", {}).get("ignore", []))
    for p in problems:
        print(f"lint: {p}")
    if problems:
        die(f"{len(problems)} lint problem(s)")
    print("apk: lint found nothing")


def lock(argv: list[str]) -> None:
    """Resolves coordinates to apk.lock lines; with --write, replaces the block it wrote last time."""
    roots, exclude, write, scope = [], [], False, []
    words = iter(argv)
    for word in words:
        if word == "--exclude":
            exclude.append(next(words, ""))
        elif word == "--write":
            write = True
        elif word == "--test":
            scope.append("test")
        elif word == "--variant":
            scope.append(next(words, ""))
        elif word.startswith("-"):
            sys.exit(__doc__)
        else:
            roots.append(word)
    if not roots:
        sys.exit(__doc__)
    lines = []
    try:
        for (group, artifact), (version, url) in maven.Resolver(exclude=exclude).resolve(roots).items():
            if not url:
                continue
            data = maven.download(url)
            if data is None:
                die(f"{url} does not exist")
            digest = hashlib.sha256(data).hexdigest()
            target = CACHE / "downloads" / f"{digest[:16]}-{url.rsplit('/', 1)[-1]}"
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
            lines.append(" ".join([digest, url, *scope]))
    except maven.Unresolved as e:
        die(str(e))
    name = " ".join(["libraries", *scope])
    asked = " ".join([*roots, *(f"--exclude {e}" for e in exclude)])
    block = "\n".join([f"# {name}: apk.py lock {asked}", *lines, f"# end {name}"]) + "\n"
    if not write:
        print(block, end="")
        return
    path = ROOT / "apk.lock"
    text = path.read_text(encoding="utf-8") if path.exists() else ""
    old = re.compile(rf"^# {name}: .*?^# end {name}\n", re.M | re.S)
    text = old.sub(lambda _: block, text) if old.search(text) else text + block
    path.write_text(text, encoding="utf-8")
    print(f"apk: {len(lines)} libraries in apk.lock")


def main(argv: list[str]) -> None:
    if argv[:1] == ["lock"]:
        lock(argv[1:])
        return
    command, name = (argv + ["", ""])[:2]
    if len(argv) > 2 or command not in ("build", "test", "lint", "check", "install"):
        sys.exit(__doc__)
    app = App()
    if command == "build":
        build(app, name or "release")
    elif command == "test":
        test(app, name or "debug")
    elif command == "lint":
        check_lint(app, name or "debug")
    elif command == "check":
        test(app, name or "debug")
        check_lint(app, name or "debug")
        build(app, "release")
    else:
        run([app.sdk() / "platform-tools" / "adb", "install", "-r", build(app, name or "debug")])


if __name__ == "__main__":
    main(sys.argv[1:])
