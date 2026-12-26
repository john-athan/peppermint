package dev.kaleve.peppermint.play

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import android.net.wifi.WifiManager
import android.os.PowerManager

/**
 * A queue over the platform's MediaPlayer: what a media app owes the phone around it. Audio focus (a call or another
 * player stops it; this is speech, so it pauses rather than ducks), pulled headphones, and a wake lock (plus a Wi-Fi
 * lock for a stream) so it goes on with the screen off. Main thread only.
 */
class Playlist(private val ctx: Context, private val events: Events) {
    interface Events {
        /** Anything a screen or the lock screen shows may have changed. */
        fun changed()
        /** [track] is now the current one. */
        fun entered(track: Track)
        /** [track] stops being the current one at [positionMs]; [finished] when it ran to its end. */
        fun left(track: Track, positionMs: Long, durationMs: Long, finished: Boolean)
    }

    private var tracks = emptyList<Track>()
    private var index = 0
    private var mp: MediaPlayer? = null
    private var prepared = false
    /** Where to start once prepared, or where a seek is heading. */
    private var target: Long? = null
    private var ended = false
    /** Another app has the audio for a moment: we go on when it gives it back. */
    private var interrupted = false
    private var hasFocus = false
    private var listening = false

    /** The user wants it to play. */
    var playWhenReady = false; private set
    var failed = false; private set
    val current: Track? get() = tracks.getOrNull(index)
    val hasNext: Boolean get() = index < tracks.lastIndex
    val isPlaying: Boolean get() = playWhenReady && prepared && !interrupted
    val buffering: Boolean get() = playWhenReady && !prepared && !failed

    val positionMs: Long get() = target ?: mp?.takeIf { prepared }?.currentPosition?.toLong()?.coerceAtLeast(0) ?: 0
    /** 0 while unknown. */
    val durationMs: Long get() = mp?.takeIf { prepared }?.duration?.toLong()?.coerceAtLeast(0) ?: 0

    private val attributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
    private val audio = ctx.getSystemService(AudioManager::class.java)
    private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
        .setAudioAttributes(attributes).setWillPauseWhenDucked(true)
        .setOnAudioFocusChangeListener(::focusChanged).build()
    private val wake = ctx.getSystemService(PowerManager::class.java)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "peppermint:playback").apply { setReferenceCounted(false) }
    private val wifi = ctx.getSystemService(WifiManager::class.java)
        .createWifiLock(WifiManager.WIFI_MODE_FULL_LOW_LATENCY, "peppermint:stream").apply { setReferenceCounted(false) }
    private val noisy = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = pause()
    }

    /** Plays [list] from its first track, [startMs] into it. */
    fun play(list: List<Track>, startMs: Long) {
        leave(finished = false)
        tracks = list; index = 0
        load(startMs)
        play()
    }

    fun play() {
        if (current == null) return
        if (!hasFocus || interrupted) {
            if (audio.requestAudioFocus(focus) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) return
            hasFocus = true; interrupted = false
        }
        playWhenReady = true
        when {
            failed -> load(target ?: 0)
            ended -> { ended = false; seekTo(0); start() }
            else -> start()
        }
        update()
    }

    fun pause() {
        playWhenReady = false
        if (prepared) mp?.pause()
        abandonFocus()
        update()
    }

    /** While another app has the audio the button shows Play, so it asks for the audio back. */
    fun toggle() = if (playWhenReady && !interrupted) pause() else play()

    fun seekTo(ms: Long) {
        val p = mp ?: return
        val to = ms.coerceIn(0, durationMs.takeIf { it > 0 } ?: Long.MAX_VALUE)
        target = to
        ended = false
        if (prepared) p.seekTo(to, MediaPlayer.SEEK_CLOSEST)
        update()
    }

    fun back() = seekTo(positionMs - BACK_MS)
    fun forward() = seekTo(positionMs + FORWARD_MS)

    fun next() { if (hasNext) go(index + 1, finished = false) }

    /** Back to the start of this track; within its first seconds, to the one before. */
    fun previous() { if (index > 0 && positionMs <= RESTART_AFTER_MS) go(index - 1, finished = false) else seekTo(0) }

    /** Stops and forgets the queue. [report] is false when what was playing has just been wiped. */
    fun clear(report: Boolean = true) {
        if (report) leave(finished = false)
        tracks = emptyList(); index = 0
        playWhenReady = false
        mp?.release(); mp = null; prepared = false; target = null; failed = false; ended = false
        abandonFocus()
        update()
    }

    private fun leave(finished: Boolean) {
        val t = current ?: return
        if (mp != null) events.left(t, positionMs, durationMs.takeIf { it > 0 } ?: t.durationMs ?: 0, finished)
    }

    private fun go(to: Int, finished: Boolean) {
        leave(finished)
        index = to
        load(0)
        update()
    }

    private fun load(startMs: Long) {
        mp?.release()
        prepared = false; failed = false; ended = false
        target = startMs.takeIf { it > 0 }
        val track = current ?: return
        val p = MediaPlayer()
        mp = p
        p.setAudioAttributes(attributes)
        p.setOnPreparedListener {
            prepared = true
            val to = target
            if (to != null && to > 0) p.seekTo(to, MediaPlayer.SEEK_CLOSEST) else target = null
            if (playWhenReady && !interrupted) p.start()
            update()
        }
        p.setOnSeekCompleteListener { target = null; update() }
        p.setOnCompletionListener {
            if (hasNext) go(index + 1, finished = true)
            else {
                ended = true; playWhenReady = false
                abandonFocus()
                events.left(track, durationMs, durationMs, true)
                update()
            }
        }
        p.setOnErrorListener { _, _, _ ->
            val at = positionMs
            prepared = false; failed = true; playWhenReady = false
            target = at
            abandonFocus()
            update()
            true // handled: no completion, so a stream that broke does not count as heard
        }
        try {
            p.setDataSource(ctx, track.uri)
            p.prepareAsync()
        } catch (_: Exception) { // an address or a file the player refuses at once
            failed = true; playWhenReady = false
        }
        events.entered(track)
    }

    private fun start() { if (prepared && !interrupted) mp?.start() }

    private fun focusChanged(change: Int) {
        when (change) {
            AudioManager.AUDIOFOCUS_GAIN -> { interrupted = false; if (playWhenReady) start() }
            AudioManager.AUDIOFOCUS_LOSS -> { hasFocus = false; pause() }
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT, AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> {
                interrupted = true
                if (prepared) mp?.pause()
            }
        }
        update()
    }

    private fun abandonFocus() {
        if (hasFocus) audio.abandonAudioFocusRequest(focus)
        hasFocus = false; interrupted = false
    }

    /** Renews the locks while playing; the caller's tick does this well within the timeout. */
    fun keepAwake() {
        if (!playWhenReady) {
            if (wake.isHeld) wake.release()
            if (wifi.isHeld) wifi.release()
            return
        }
        wake.acquire(LOCK_MS)
        if (current?.uri?.scheme?.startsWith("http") == true) wifi.acquire() else if (wifi.isHeld) wifi.release()
    }

    private fun update() {
        keepAwake()
        if (playWhenReady != listening) {
            listening = playWhenReady
            if (listening) ctx.registerReceiver(noisy, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY), Context.RECEIVER_NOT_EXPORTED)
            else ctx.unregisterReceiver(noisy)
        }
        events.changed()
    }

    private companion object {
        const val BACK_MS = 15_000L
        const val FORWARD_MS = 30_000L
        const val RESTART_AFTER_MS = 3_000L
        const val LOCK_MS = 10 * 60_000L
    }
}
