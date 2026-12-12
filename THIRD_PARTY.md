# Third-party material

| What | Where | Source | License |
| --- | --- | --- | --- |
| Svelte | `app/`, pinned in `app/bun.lock`, compiled into the page | <https://svelte.dev> | MIT |
| AndroidX (Compose, Activity, Lifecycle, WorkManager, Browser, Media3) | `android/`, pinned in `android/app/build.gradle.kts` | <https://developer.android.com/jetpack/androidx> | Apache-2.0 |
| kotlinx.coroutines | `android/`, pinned in `android/app/build.gradle.kts` | <https://github.com/Kotlin/kotlinx.coroutines> | Apache-2.0 |

Nothing else: the server, its feed, mail and image handling, and the storage are
written here on Bun's own HTTP server and SQLite.

## Reviewed and cleared

Findings from `oss provenance peppermint` that were investigated and closed.

### `heardHere` in `android/.../ui/Model.kt`, and ingoau/hocket (reviewed 2026-12-12)

The gate flagged `var heardHere by mutableStateOf<Set<Long>>(emptySet())` against
`ingoau/hocket` `android/app/src/main/java/app/hocket/ui/player/PlayerQuickMenus.kt`
(AGPL-3.0). Code search matched on the name only. In hocket, `heardHere` is a
local `val` Boolean that says whether the phone's own speaker is playing. Here it
is a set of episode ids already listened to on this device, used to filter the
queue. Different type, different meaning, different statement: convergent
naming, not a copy.
