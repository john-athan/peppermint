# Third-party material

| What | Where | Source | License |
| --- | --- | --- | --- |
| Svelte | `app/`, pinned in `app/bun.lock`, compiled into the page | <https://svelte.dev> | MIT, Copyright (c) 2016-2026 Svelte Contributors |
| clsx, esm-env | `app/tools/build-app.ts` | <https://github.com/lukeed/clsx>, <https://github.com/benmccann/esm-env> | MIT, Copyright (c) Luke Edwards, (c) Benjamin McCann |
| kokoro-js 1.2.1, the natural voice | `app/vendor/kokoro.web.js`, patched by `app/tools/vendor-kokoro.ts` | <https://github.com/hexgrad/kokoro> | Apache-2.0 |
| transformers.js 3.5.1 | inside that bundle | <https://github.com/huggingface/transformers.js> | Apache-2.0 |
| onnxruntime-web 1.22.0-dev.20250409 | inside that bundle | <https://github.com/microsoft/onnxruntime> | MIT, Copyright (c) Microsoft Corporation |
| phonemizer 1.2.1 with eSpeak NG | inside that bundle, so `kokoro.web.js` as a whole is under GPL-3.0 | <https://github.com/xenova/phonemizer.js>, <https://github.com/espeak-ng/espeak-ng> | Apache-2.0 for the wrapper, GPL-3.0-or-later for eSpeak NG |
| Kokoro-82M, the voice model | not here: the server fetches it (`app/server/voice.ts`) | <https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX> | Apache-2.0 |

`LICENSE` (MIT) covers what is written here, not `app/vendor/kokoro.web.js`.

Nothing else: the server, its feed, mail and image handling, and the storage are
written here on Bun's own HTTP server and SQLite. The Android app ships the Kotlin standard library (Apache-2.0) and
otherwise uses the platform only.

## Reviewed and cleared

Findings from `oss provenance peppermint` that were investigated and closed.

### `heardHere` in `android/.../ui/Model.kt`, and ingoau/hocket (reviewed 2026-12-12)

The gate flagged `var heardHere by mutableStateOf<Set<Long>>(emptySet())` (as it was then) against
`ingoau/hocket` `android/app/src/main/java/app/hocket/ui/player/PlayerQuickMenus.kt`
(AGPL-3.0). Code search matched on the name only. In hocket, `heardHere` is a
local `val` Boolean that says whether the phone's own speaker is playing. Here it
is a set of episode ids already listened to on this device, used to filter the
queue. Different type, different meaning, different statement: convergent
naming, not a copy.
