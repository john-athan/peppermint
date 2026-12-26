package dev.kaleve.peppermint.work

import android.os.Handler
import android.os.Looper

/** What a running sync tells the screen. The job and the activity share a process, so a listener does. */
object SyncState {
    /** Episode being downloaded right now. */
    @Volatile var downloading: Long? = null
    /** The edition is being fetched or recorded. */
    @Volatile var recording = false
    /** The server refused the token: the phone is no longer paired. */
    @Volatile var unauthorized = false

    /** Called on the main thread after any of this, the files or the stored queue changed. */
    var listener: (() -> Unit)? = null
    private val main = Handler(Looper.getMainLooper())

    fun changed() { main.post { listener?.invoke() } }
    fun reset() { downloading = null; recording = false; unauthorized = false; changed() }
}
