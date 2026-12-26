package dev.kaleve.peppermint.data

import android.content.Context
import dev.kaleve.device.TokenVault
import dev.kaleve.peppermint.play.PlaybackService
import dev.kaleve.peppermint.work.Scheduler
import dev.kaleve.peppermint.work.SyncState

/** Main thread only. Ends the pairing on this phone: token, scheduled work, playback, downloads and everything remembered. */
object Account {
    fun disconnect(ctx: Context) {
        TokenVault(ctx).clear()
        Scheduler.cancel(ctx)
        PlaybackService.running?.drop()
        Store(ctx).wipe()
        Settings(ctx).apply { editionKey = null; heardHere = emptySet(); heardPending = emptySet() }
        SyncState.reset()
    }
}
