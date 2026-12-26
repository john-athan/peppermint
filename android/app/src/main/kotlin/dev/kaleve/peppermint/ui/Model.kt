package dev.kaleve.peppermint.ui

import android.content.Context
import android.os.Handler
import android.os.Looper
import dev.kaleve.device.ApiError
import dev.kaleve.device.TokenVault
import dev.kaleve.device.Unauthorized
import dev.kaleve.peppermint.data.*
import dev.kaleve.peppermint.play.Remote
import dev.kaleve.peppermint.play.editionTracks
import dev.kaleve.peppermint.play.episodeTrack
import dev.kaleve.peppermint.work.Scheduler
import dev.kaleve.peppermint.work.SyncState
import java.io.IOException
import java.util.concurrent.Executors

/** What the Listen screen shows and does. Main thread only; [changed] tells the screen. Files and
 *  preferences are read again by [refresh]; requests run on [background], which [close] stops waiting for. */
class Model(private val app: Context, private val onChange: () -> Unit) {
    private val vault = TokenVault(app)
    private val settings = Settings(app)
    private val store = Store(app)
    val remote = Remote(app) { changed() }
    private val background = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private var closed = false

    var paired = vault.load() != null
    var queue: Queue? = null
    var onDisk: Set<Long> = emptySet()
    var heardHere: Set<Long> = emptySet()
    var editionReady = false
    var wifiOnly = settings.wifiOnly

    var code = ""
    /** A code from a `peppermint://pair` link, waiting for the user's Connect. */
    var confirm: String? = null
    var busy = false
    var message: String? = null

    fun changed() { if (!closed) onChange() }
    fun close() { closed = true; background.shutdown() }

    val host: String get() = settings.server.substringAfter("://").substringBefore('/')
    val server: String get() = settings.server

    fun refresh() {
        paired = vault.load() != null
        queue = store.loadQueue()
        onDisk = store.onDisk().map { it.id }.toSet()
        heardHere = settings.heardHere
        val q = queue
        editionReady = q?.edition != null && q.edition.key(q.lang) == settings.editionKey && store.editionFiles().isNotEmpty()
        changed()
    }

    fun episodes(): List<Episode> = queue?.episodes?.filter { it.id !in heardHere } ?: emptyList()

    fun connect(raw: String) {
        if (busy) return
        busy = true; message = null; changed()
        background.execute {
            var failure: String? = null
            try {
                // saved here, not on the screen: the code is spent even if the screen is gone meanwhile
                vault.save(Api(settings.server).claim(raw))
            } catch (e: ApiError) {
                failure = if (e.status == 429) "Too many tries. Wait a minute." else "That code is wrong or has expired. Make a new one on the Account page."
            } catch (_: IOException) {
                failure = "The server cannot be reached. Check your network."
            }
            main.post {
                busy = false
                message = failure
                if (failure == null) {
                    code = ""; confirm = null; SyncState.unauthorized = false
                    Scheduler.configure(app); Scheduler.kick(app)
                }
                refresh()
            }
        }
    }

    fun changeWifiOnly(on: Boolean) {
        wifiOnly = on; settings.wifiOnly = on
        Scheduler.configure(app); Scheduler.kick(app, replace = true)
        changed()
    }

    fun disconnect() {
        remote.release()
        Account.disconnect(app)
        refresh()
    }

    /** From the list: this episode, then the ones after it. */
    fun playFrom(list: List<Episode>, index: Int) {
        val tracks = list.drop(index).map { episodeTrack(it, store.episodeFile(it.id)) }
        remote.play(tracks, store.position(list[index].id))
    }

    fun playEdition() {
        val files = store.editionFiles()
        if (files.isNotEmpty()) remote.play(editionTracks(files, settings.editionTitle))
    }

    /** `peppermint://play?episode=N`: ask the server for it, so an episode outside the queue plays too. */
    fun playLink(id: Long) {
        val token = vault.load() ?: return
        background.execute {
            var episode: Episode? = null
            var failure: String? = null
            var refused = false
            try {
                episode = Api(settings.server, token).episode(id)
            } catch (_: Unauthorized) {
                refused = true
            } catch (e: ApiError) {
                failure = if (e.status == 404) "That episode is not available." else "The server could not give that episode."
            } catch (_: IOException) {
                failure = "The server cannot be reached. Check your network."
            }
            main.post {
                if (closed) return@post
                if (refused) disconnect()
                episode?.let { remote.play(listOf(episodeTrack(it, store.episodeFile(it.id))), store.position(it.id)) }
                if (failure != null) { message = failure; changed() }
            }
        }
    }
}
