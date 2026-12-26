package dev.kaleve.peppermint.play

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Binder
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import dev.kaleve.peppermint.ListenActivity
import dev.kaleve.peppermint.R
import dev.kaleve.peppermint.core.isHeard
import dev.kaleve.peppermint.data.Settings
import dev.kaleve.peppermint.data.Store

/**
 * Plays episodes and the edition so that they go on with the screen off: lock screen, headphones and the
 * notification all talk to the MediaSession. It also keeps the place per episode (every 10 s while playing, on pause
 * and on stop) and reports an episode as heard when it ends or passes 95 %.
 *
 * The screen binds to it ([Local]). It is a started, foreground service from the first play until ten minutes after
 * the last pause, so a headphone button still reaches it.
 */
class PlaybackService : Service() {
    inner class Local : Binder() { val service get() = this@PlaybackService }

    lateinit var player: Playlist; private set
    /** The screen, while it is connected. */
    var listener: (() -> Unit)? = null

    private lateinit var session: MediaSession
    private val handler = Handler(Looper.getMainLooper())
    private val store by lazy { Store(this) }
    private val settings by lazy { Settings(this) }
    private val notifications by lazy { getSystemService(NotificationManager::class.java) }
    private var foreground = false
    private var dismissed = false
    private var wasPlaying = false

    private val tick = object : Runnable {
        override fun run() { checkProgress(); player.keepAwake(); handler.postDelayed(this, SAVE_EVERY_MS) }
    }
    private val demote = Runnable { if (foreground) { stopForeground(STOP_FOREGROUND_DETACH); foreground = false } }

    override fun onCreate() {
        super.onCreate()
        running = this
        notifications.createNotificationChannel(
            NotificationChannel(CHANNEL, getString(R.string.now_playing), NotificationManager.IMPORTANCE_LOW))
        session = MediaSession(this, "peppermint")
        session.setSessionActivity(openScreen())
        session.setCallback(object : MediaSession.Callback() {
            override fun onPlay() = player.play()
            override fun onPause() = player.pause()
            override fun onStop() = player.pause()
            override fun onSkipToNext() = player.next()
            override fun onSkipToPrevious() = player.previous()
            override fun onFastForward() = player.forward()
            override fun onRewind() = player.back()
            override fun onSeekTo(pos: Long) = player.seekTo(pos)
        })
        player = Playlist(this, Watcher())
    }

    override fun onBind(intent: Intent?): IBinder = Local()

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_DISMISSED) { dismissed = true; player.pause(); stopSelf() }
        return START_NOT_STICKY
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        if (!player.playWhenReady) { player.clear(); stopSelf() }
    }

    override fun onDestroy() {
        running = null
        handler.removeCallbacks(tick); handler.removeCallbacks(demote)
        listener = null
        player.clear()
        Now.episodeId = null
        session.release()
        notifications.cancel(NOTIFICATION)
        super.onDestroy()
    }

    /** Disconnect: the files and positions are gone, so nothing is saved or reported. */
    fun drop() {
        player.clear(report = false)
        Now.episodeId = null
        stopForeground(STOP_FOREGROUND_REMOVE); foreground = false
        notifications.cancel(NOTIFICATION)
        stopSelf()
    }

    private fun heard(id: Long) { if (id !in settings.heardHere) Heard.mark(this, id) }

    /** Saves the place of the current episode, and reports it heard past 95 %. */
    private fun checkProgress() {
        val id = player.current?.id?.toLongOrNull() ?: return
        if (id in settings.heardHere || player.buffering || player.failed) return
        val pos = player.positionMs
        if (isHeard(pos, player.durationMs, false)) heard(id) else if (pos > 0) store.savePosition(id, pos)
    }

    private inner class Watcher : Playlist.Events {
        override fun entered(track: Track) {
            val id = track.id.toLongOrNull()
            Now.episodeId = id
            // an episode starts where it was left; one picked from the list already has its place
            if (id != null && player.positionMs == 0L) store.position(id).takeIf { it > 0 }?.let(player::seekTo)
        }

        override fun left(track: Track, positionMs: Long, durationMs: Long, finished: Boolean) {
            val id = track.id.toLongOrNull() ?: return
            if (finished || isHeard(positionMs, durationMs, false)) heard(id)
            else if (id !in settings.heardHere && positionMs > 0) store.savePosition(id, positionMs)
        }

        override fun changed() {
            if (player.isPlaying != wasPlaying) {
                wasPlaying = player.isPlaying
                handler.removeCallbacks(tick)
                checkProgress()
                if (wasPlaying) handler.postDelayed(tick, SAVE_EVERY_MS)
            }
            publish()
            listener?.invoke()
        }
    }

    /** Puts what the player is doing into the session, the notification and the foreground state. */
    private fun publish() {
        val track = player.current
        if (track == null) {
            session.isActive = false
            return
        }
        session.isActive = true
        val duration = player.durationMs.takeIf { it > 0 } ?: track.durationMs ?: -1
        session.setMetadata(MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, track.title)
            .putString(MediaMetadata.METADATA_KEY_ARTIST, track.artist)
            .putLong(MediaMetadata.METADATA_KEY_DURATION, duration)
            .build())
        val state = when {
            player.failed -> PlaybackState.STATE_ERROR
            player.buffering -> PlaybackState.STATE_BUFFERING
            player.isPlaying -> PlaybackState.STATE_PLAYING
            else -> PlaybackState.STATE_PAUSED
        }
        var actions = PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_PLAY_PAUSE or
            PlaybackState.ACTION_STOP or PlaybackState.ACTION_SEEK_TO or PlaybackState.ACTION_REWIND or
            PlaybackState.ACTION_FAST_FORWARD or PlaybackState.ACTION_SKIP_TO_PREVIOUS
        if (player.hasNext) actions = actions or PlaybackState.ACTION_SKIP_TO_NEXT
        session.setPlaybackState(PlaybackState.Builder()
            .setActions(actions)
            .setState(state, player.positionMs, if (player.isPlaying) 1f else 0f, SystemClock.elapsedRealtime())
            .build())

        val notification = notification(track)
        if (player.playWhenReady) {
            dismissed = false
            handler.removeCallbacks(demote)
            if (!foreground) {
                try {
                    startForegroundService(Intent(this, PlaybackService::class.java))
                    startForeground(NOTIFICATION, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
                    foreground = true
                } catch (_: IllegalStateException) { /* the system forbids it from the background: play on as we are */ }
            }
        } else if (foreground && !handler.hasCallbacks(demote)) handler.postDelayed(demote, FOREGROUND_AFTER_PAUSE_MS)
        if (!dismissed) notifications.notify(NOTIFICATION, notification)
    }

    private fun openScreen(): PendingIntent = PendingIntent.getActivity(this, 0, Intent(this, ListenActivity::class.java),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

    /** A media notification: the system draws its buttons from the session's state. */
    private fun notification(track: Track): Notification = Notification.Builder(this, CHANNEL)
        .setSmallIcon(R.drawable.ic_stat)
        .setContentTitle(track.title)
        .setContentText(track.artist)
        .setContentIntent(openScreen())
        .setDeleteIntent(PendingIntent.getService(this, 0,
            Intent(this, PlaybackService::class.java).setAction(ACTION_DISMISSED), PendingIntent.FLAG_IMMUTABLE))
        .setStyle(Notification.MediaStyle().setMediaSession(session.sessionToken))
        .setVisibility(Notification.VISIBILITY_PUBLIC)
        .setOnlyAlertOnce(true)
        .setShowWhen(false)
        .build()

    companion object {
        /** The service while it exists, for a Disconnect that comes from the sync. Main thread only. */
        var running: PlaybackService? = null; private set

        private const val SAVE_EVERY_MS = 10_000L
        private const val FOREGROUND_AFTER_PAUSE_MS = 10 * 60_000L
        // the ids the previous player used, so the user's settings for the channel stay
        private const val CHANNEL = "default_channel_id"
        private const val NOTIFICATION = 1001
        private const val ACTION_DISMISSED = "dev.kaleve.peppermint.DISMISSED"
    }
}
