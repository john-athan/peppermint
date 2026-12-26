package dev.kaleve.peppermint

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.WindowInsetsController
import dev.kaleve.device.WebApp
import dev.kaleve.device.isCompleteCode
import dev.kaleve.device.normalizeCode
import dev.kaleve.peppermint.ui.Actions
import dev.kaleve.peppermint.ui.Model
import dev.kaleve.peppermint.ui.Palettes
import dev.kaleve.peppermint.ui.Screen
import dev.kaleve.peppermint.work.Scheduler
import dev.kaleve.peppermint.work.SyncState

/**
 * Listening: pairing on first start, then the edition, the queue, the player and the Wi-Fi switch. Opened by the
 * icon's shortcut, the player notification, and the links `peppermint://pair?code=…` and `peppermint://play?episode=N`.
 * It has its own task (taskAffinity in the manifest), so the launcher icon keeps opening the web app.
 */
class ListenActivity : Activity() {
    private lateinit var model: Model
    private var screen: Screen? = null
    private val web by lazy { WebApp(this) }
    private val handler = Handler(Looper.getMainLooper())

    /** The playing position moves between the player's events. */
    private val poll = object : Runnable {
        override fun run() { model.remote.poll(); screen?.tick(); handler.postDelayed(this, 500) }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        model = Model(applicationContext) { screen?.render() }
        build()
        model.refresh()
        if (savedInstanceState == null) handle(intent)
    }

    /** A new screen for the current configuration: colours, density, and on a foldable the other display. */
    private fun build() {
        val dark = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
        val actions = Actions(
            getCode = { web.open(Uri.parse(model.server + "/account")) {} },
            askNotifications = {
                if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
                    requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 0)
            },
        )
        val at = screen?.scroll?.scrollY ?: 0
        val next = Screen(this, model, if (dark) Palettes.dark else Palettes.light, actions)
        screen = next
        setContentView(next.view)
        next.render()
        next.scroll.post { next.scroll.scrollTo(0, at) }
        val light = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
        window.insetsController?.setSystemBarsAppearance(if (dark) 0 else light, light)
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        build()
    }

    override fun onStart() {
        super.onStart()
        SyncState.listener = ::refresh
        model.remote.connect()
        refresh()
        poll.run()
    }

    override fun onResume() {
        super.onResume()
        if (model.paired) Scheduler.kick(applicationContext)
    }

    override fun onStop() {
        handler.removeCallbacks(poll)
        SyncState.listener = null
        model.remote.release()
        super.onStop()
    }

    private fun refresh() {
        if (SyncState.unauthorized) model.message = "This phone was disconnected. Connect it again with a new code."
        model.refresh()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handle(intent)
    }

    override fun onDestroy() {
        web.close()
        model.remote.release()
        model.close()
        super.onDestroy()
    }

    /** Never takes a server from a link: the code is claimed on the stored server, and only after the user says Connect. */
    private fun handle(i: Intent) {
        val data = i.data ?: return
        if (data.scheme != "peppermint") return
        when (data.host) {
            "pair" -> {
                val code = data.getQueryParameter("code")
                if (code != null && isCompleteCode(code)) { model.confirm = normalizeCode(code); model.message = null }
                else model.message = "That link has no valid code. Make a new one on the Account page."
                model.changed()
            }
            "play" -> data.getQueryParameter("episode")?.toLongOrNull()?.let { id ->
                model.refresh()
                if (model.paired) model.playLink(id)
            }
        }
    }
}
