# apk: Android apps without Gradle

`tools/apk.py` runs the platform's own tools: aapt2, kotlinc, javac, R8 (in
build-tools' `d8.jar`), zipalign, apksigner. The one download is the official
Kotlin compiler, pinned by sha256 and cached in `~/.cache/oss-kit`. Versions come
from `tools/apk.pin`, written by oss-kit from `fleet.json`. These files are
oss-kit's: change them there, then `oss sync-tooling <repo>`.

For apps without Gradle-only features. The F-Droid apps stay on Gradle.

## apk.json

Next to `tools/`, in the directory that holds the app.

```json
{
  "applicationId": "dev.kaleve.kurzarm",
  "versionName": "1.0",
  "versionCode": 1,
  "minSdk": 28,
  "targetSdk": 36,
  "compileSdk": "37.1",
  "keystore": "~/.config/kurzarm-android/keystore.properties"
}
```

`oss release` bumps `versionName` and `versionCode` here. `keystore` is the
properties file Gradle used (`storeFile`, `storePassword`, `keyAlias`,
`keyPassword`); without it the release APK is unsigned.

Optional, paths relative to the module (`module`, default `app`):

| Key | Meaning |
|---|---|
| `namespace` | R's package and the base of `.Name` in the manifest, default `applicationId` |
| `sources`, `res`, `assets`, `jniLibs` | directories on top of `src/<set>/...` |
| `testResources` | on the test classpath, on top of `src/test/resources` |
| `abis` | keep only these from `jniLibs` and AARs |
| `noCompress` | extensions stored as they are (`["onnx", "bin"]`) |
| `compressNativeLibs` | Gradle's `useLegacyPackaging` |
| `variants` | `{"probe": {"base": "release", "minify": false, "sources": [...], "assets": [...], "manifest": "src/debug/AndroidManifest.xml"}}` |
| `lint.ignore` | substrings of problem keys, e.g. `"unused:drawable/x"` |

Source sets, as in Gradle: `src/main`, `src/<debug|release>`, `src/<variant>`,
each with `kotlin`, `java`, `res`, `assets`, `jniLibs`, `AndroidManifest.xml`.
There is no `BuildConfig`, no product flavour and no Compose plugin. Native code
is built by the app's own script into a `jniLibs` directory.

## Commands

    tools/apk.py build [debug|release|variant]   -> build/apk/<variant>.apk
    tools/apk.py test | lint | check | install

## Moving an app over

1. Write `apk.json` from `app/build.gradle.kts`. Keep `proguard-rules.pro`.
2. Delete `app/build.gradle.kts`, `build.gradle.kts`, `settings.gradle.kts`,
   `gradle.properties`, `gradlew*`, `gradle/`.
3. oss-kit sees only tracked files and only a directory that has both
   `apk.json` and `tools/validate.sh`: `git add` them first (in `android/`, an
   empty `android/tools/validate.sh` will do). Then `oss sync-tooling <repo>`
   writes `tools/` and dependabot.yml, and in a root app the workflows. An app in
   `android/` gets no workflows: call `android/tools/validate.sh` from the root
   `tools/validate.sh`. Delete an old `security.yml` if nothing is left to scan.
4. Fix what `tools/validate.sh` finds, compare the APK with the last Gradle one
   (`aapt2 dump badging`, `dump resources`, `apksigner verify --print-certs`),
   install it over the old one.

## Adding a library

    tools/apk.py lock group:artifact:version ... [--exclude group[:artifact]] --write
                 [--test] [--variant a,b]

writes a block into `apk.lock`, next to `apk.json`, one line per artifact:

    <sha256> <https url, or a path in the repo> [test] [variant,variant]

Running it again replaces the block with the same `--test`/`--variant`, so pass
every direct library each time (the block's first line records the last call).
It resolves as Gradle does where it matters: Gradle module metadata where there
is some (a multiplatform library leads to its -android or -jvm artifact), else
the POM; the highest version wins. The Kotlin stdlib comes with the compiler and
is left out. For a range it takes the lower bound, and "strictly" is not enforced.
A local AAR is a line you write yourself, with its path and `shasum -a 256`.

Commit the file: the build downloads exactly these, checked against the hashes,
and resolves nothing. `oss toolchains` asks OSV about every line from
Google's Maven or Maven Central and counts newer releases of the libraries you
asked for (those that came along are only shown); local paths are "not watched". To hold one back, put the fleet's hold marker above it.

From an AAR the build takes `classes.jar`, `libs/`, `res`, `assets`, `jni`, the
manifest (merged; `tools:node` `merge` and `remove` only) and `proguard.txt`;
from any jar its `META-INF` R8 rules and service files. `test` lines are only on
the unit test classpath (`org.json`).

The R8 in build-tools is older than the Kotlin compiler and AGP's R8: with
Kotlin libraries it warns that it cannot read their metadata. Code that uses
`kotlin-reflect` needs to be tried in a release build.

## Native code (ndk-build)

The kit builds no C. The app has its own script that runs ndk-build with a pinned
NDK into a directory, and then the kit packs that directory. For babelfisch
(`android/apk.json`, sources in `audio/`), `android/tools/build.sh`:

```sh
#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
NDK=30.0.16248370
[ -d "$ANDROID_HOME/ndk/$NDK" ] || "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" "ndk;$NDK"
"$ANDROID_HOME/ndk/$NDK/ndk-build" -C audio NDK_PROJECT_PATH=. APP_BUILD_SCRIPT=Android.mk \
  APP_ABI=arm64-v8a APP_PLATFORM=android-33 \
  NDK_OUT="$PWD/.build/ndk/obj" NDK_LIBS_OUT="$PWD/.build/ndk/libs"
python3 android/tools/apk.py "${@:-build}"
```

with, in `apk.json` (paths are relative to the module, `android/app`):

```json
"jniLibs": ["../../.build/ndk/libs"],
"abis": ["arm64-v8a"]
```

`jniLibs` must exist when `apk.py` runs, for `test` and `lint` too, so the root
`tools/validate.sh` calls `android/tools/build.sh check`, not the generated
`android/tools/validate.sh`. `ndk-build` strips the library as Gradle did.

## Unit tests

`src/test/kotlin` runs on the JVM against this kit's own `org.junit`: `Test`,
`Before`, `After`, `Rule` with `TemporaryFolder`, and `Assert`. Anything else
does not compile; add it here. Android classes throw, as in a plain Gradle test.

## Against a Gradle build

Smaller because Gradle also packs the Kotlin stdlib's `*.kotlin_builtins` (read
only by kotlin-reflect) and two files of build metadata. Resources, locales,
densities and the signing certificate are the same. R8 is the one in build-tools,
older than AGP's, so the dex is a little larger. No baseline profile is made or
merged: an app whose libraries ship one loses it.
