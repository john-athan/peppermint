package dev.kaleve.peppermint.play

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.IBinder

/**
 * The screen's handle on the PlaybackService: bound while the screen is visible. What the mini player shows is read
 * from the player on each of its events ([onChange]) and by [poll] for the moving position.
 */
class Remote(private val ctx: Context, private val onChange: () -> Unit) {
    var mediaId: String? = null; private set
    var title = ""; private set
    var subtitle = ""; private set
    var playing = false; private set
    var positionMs = 0L; private set
    var durationMs = 0L; private set

    private var service: PlaybackService? = null
    private var bound = false
    private var waiting: ((Playlist) -> Unit)? = null

    private val connection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName, binder: IBinder) {
            val s = (binder as PlaybackService.Local).service
            service = s
            s.listener = ::read
            waiting?.invoke(s.player); waiting = null
            read()
        }
        override fun onServiceDisconnected(name: ComponentName) { service = null }
    }

    fun connect() {
        if (!bound) bound = ctx.bindService(Intent(ctx, PlaybackService::class.java), connection, Context.BIND_AUTO_CREATE)
    }

    fun release() {
        service?.listener = null
        if (bound) ctx.unbindService(connection)
        bound = false; service = null; waiting = null
    }

    private fun read() {
        val p = service?.player ?: return
        val t = p.current
        mediaId = t?.id
        title = t?.title ?: ""
        subtitle = t?.artist ?: ""
        playing = p.isPlaying
        poll()
        onChange()
    }

    /** Position and length, called while the screen shows the player. */
    fun poll() {
        val p = service?.player ?: return
        positionMs = p.positionMs
        durationMs = p.durationMs
    }

    /** Plays [tracks] in order from the first one, starting [startMs] into it. */
    fun play(tracks: List<Track>, startMs: Long = 0) = with { it.play(tracks, startMs) }

    fun toggle() = with { it.toggle() }
    fun back() = with { it.back() }
    fun forward() = with { it.forward() }

    private fun with(block: (Playlist) -> Unit) {
        val s = service
        if (s != null) block(s.player) else { waiting = block; connect() }
    }
}
