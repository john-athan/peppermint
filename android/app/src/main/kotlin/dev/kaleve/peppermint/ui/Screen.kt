package dev.kaleve.peppermint.ui

import android.content.Context
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowInsets
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import dev.kaleve.device.isCompleteCode
import dev.kaleve.peppermint.core.formatClock
import dev.kaleve.peppermint.core.formatLength
import dev.kaleve.peppermint.data.Episode
import dev.kaleve.peppermint.work.SyncState

/** Everything the screen can do that is not the model's: opening the web app, asking for the notification permission. */
class Actions(val getCode: () -> Unit, val askNotifications: () -> Unit)

/**
 * The Listen screen as framework views. It is built once per configuration; [render] puts the model into it and
 * changes only what differs, so scrolling, typing and a screen reader's place are kept.
 */
class Screen(private val ctx: Context, private val m: Model, private val p: Palette, private val a: Actions) {
    private val body = ctx.column()
    val scroll = ScrollView(ctx).apply { addView(body) }
    val view: LinearLayout = ctx.column().apply {
        setBackgroundColor(p.ground)
        add(scroll, height = 0, weight = 1f)
        setOnApplyWindowInsetsListener { v, insets ->
            val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime())
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsets.CONSUMED
        }
    }

    private var paired: Boolean? = null
    private var unpaired: Unpaired? = null
    private var listening: Listening? = null

    fun render() {
        if (paired != m.paired) {
            paired = m.paired
            body.removeAllViews()
            listening?.let { view.removeView(it.player) }
            unpaired = if (m.paired) null else Unpaired()
            listening = if (m.paired) Listening() else null
        }
        unpaired?.render()
        listening?.render()
    }

    /** The playing position, which moves between the player's events. */
    fun tick() { listening?.position() }

    private inner class Unpaired {
        private val field = CodeField(ctx, p) { m.code = it; m.changed() }
        private val submit = ctx.pillButton(p, "Connect") { m.connect(m.confirm ?: m.code) }
        private val getCode = ctx.ghostButton(p, "Get a code", onClick = a.getCode)
        private val question = ctx.text("", 17f, p.ink, SEMIBOLD)
        private val confirm = ctx.card(p)
        private val confirmed = ctx.pillButton(p, "Connect") { m.confirm?.let(m::connect) }
        private val message = ctx.text("", 14f, p.rose)

        init {
            body.setPadding(ctx.dp(20), ctx.dp(20), ctx.dp(20), ctx.dp(20))
            body.add(ctx.text("peppermint", 30f, p.ink, BOLD))
            body.add(ctx.text("Connect this phone to your account and it downloads your podcasts and records the edition, so they play offline with the screen off.", 15f, p.muted), 16)

            val inner = ctx.column().apply { setPadding(ctx.dp(16), ctx.dp(16), ctx.dp(16), ctx.dp(16)) }
            inner.add(question)
            inner.add(ctx.text("Only continue if you opened this link on your own Account page.", 13f, p.muted), 12)
            inner.add(confirmed, 12)
            inner.add(ctx.ghostButton(p, "Cancel") { m.confirm = null; m.message = null; m.changed() }, 12)
            confirm.add(inner)
            body.add(confirm, 16)

            field.setText(m.code)
            body.add(field, 16, height = ctx.dp(56))
            body.add(submit, 16)
            body.add(getCode, 16)
            body.add(message, 16)
        }

        fun render() {
            val pending = m.confirm != null
            question.show("Connect this phone to ${m.host}?")
            if (field.text.toString() != m.code) field.setText(m.code)
            confirmed.show(if (m.busy) "Connecting" else "Connect"); confirmed.enable(p, !m.busy)
            submit.show(if (m.busy) "Connecting" else "Connect"); submit.enable(p, isCompleteCode(m.code) && !m.busy)
            message.show(m.message)
            // last: [show] makes a view visible
            confirm.visibility = if (pending) View.VISIBLE else View.GONE
            for (v in listOf(field, submit, getCode)) v.visibility = if (pending) View.GONE else View.VISIBLE
        }
    }

    private inner class Listening {
        private val title = inset(ctx.text("", 28f, p.ink, BOLD))
        private val message = inset(ctx.text("", 14f, p.rose))
        private val status = ctx.text("", 13f, p.muted)
        private val playEdition = ctx.roundButton(p, "Play the edition", true, PlayGlyph(ctx, p.onMint), ctx.dp(20)) {
            a.askNotifications(); m.playEdition()
        }
        private val list = ctx.card(p)
        private val empty = ctx.text("Nothing to listen to yet. New episodes of the podcasts you follow, and the ones you saved, appear here.", 14f, p.muted)
            .apply { setPadding(ctx.dp(16), ctx.dp(16), ctx.dp(16), ctx.dp(16)) }
        private val rows = mutableListOf<EpisodeRow>()
        private val wifi = SwitchRow(ctx, p, "Wi-Fi only", "Downloads and recordings wait for Wi-Fi.") { m.changeWifiOnly(it) }

        private val playing = ctx.text("", 15f, p.ink, SEMIBOLD, maxLines = 1)
        private val progress = ProgressLine(ctx, p)
        private val clock = ctx.text("", 12f, p.muted)
        private val glyph = PlayGlyph(ctx, p.onMint)
        private val toggle = ctx.roundButton(p, "Play", true, glyph, ctx.dp(20)) { m.remote.toggle() }
        val player = ctx.card(p)

        init {
            body.setPadding(ctx.dp(16), ctx.dp(20), ctx.dp(16), ctx.dp(20))
            body.add(title)
            body.add(message, 16)

            val edition = ctx.row().apply { setPadding(ctx.dp(16), ctx.dp(16), ctx.dp(16), ctx.dp(16)) }
            val texts = ctx.column()
            texts.add(ctx.text("Edition", 16f, p.ink, SEMIBOLD))
            texts.add(status)
            edition.add(texts, width = 0, weight = 1f)
            edition.add(playEdition, 12, ctx.dp(48), ctx.dp(48))
            body.add(ctx.card(p).apply { add(edition) }, 16)

            list.add(empty)
            body.add(list, 16)
            body.add(ctx.card(p).apply { add(wifi) }, 16)
            body.add(ctx.ghostButton(p, "Disconnect", p.rose) { m.disconnect() }, 16)

            val mini = ctx.column().apply { setPadding(ctx.dp(16), ctx.dp(12), ctx.dp(16), ctx.dp(12)) }
            mini.add(playing)
            mini.add(progress, 8, height = ctx.dp(4))
            val controls = ctx.row()
            controls.add(clock, width = 0, weight = 1f)
            controls.add(skip("Back 15 seconds", "-15") { m.remote.back() }, 12, ctx.dp(44), ctx.dp(44))
            controls.add(toggle, 12, ctx.dp(52), ctx.dp(52))
            controls.add(skip("Forward 30 seconds", "+30") { m.remote.forward() }, 12, ctx.dp(44), ctx.dp(44))
            mini.add(controls, 8)
            player.add(mini)
            view.addView(player, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
                setMargins(ctx.dp(12), ctx.dp(8), ctx.dp(12), ctx.dp(8))
            })
        }

        private fun inset(t: TextView) = t.apply { setPadding(ctx.dp(4), 0, ctx.dp(4), 0) }

        private fun skip(desc: String, label: String, onClick: () -> Unit) =
            ctx.roundButton(p, desc, false, ctx.text(label, 13f, p.ink, SEMIBOLD).apply { gravity = android.view.Gravity.CENTER }, MATCH_PARENT, onClick)

        fun render() {
            val q = m.queue
            title.show(q?.name?.ifBlank { null } ?: "peppermint")
            message.show(m.message)
            val e = q?.edition
            status.show(when {
                m.editionReady && e != null -> "Ready, ${e.day} ${e.slot}"
                SyncState.recording -> "Recording"
                else -> "Not yet"
            })
            playEdition.visibility = if (m.editionReady) View.VISIBLE else View.GONE

            val episodes = m.episodes()
            empty.visibility = if (episodes.isEmpty()) View.VISIBLE else View.GONE
            while (rows.size < episodes.size) rows += EpisodeRow(rows.size).also { list.add(it.view) }
            while (rows.size > episodes.size) list.removeView(rows.removeAt(rows.lastIndex).view)
            episodes.forEachIndexed { i, ep -> rows[i].render(episodes, ep) }

            if (wifi.on != m.wifiOnly) wifi.on = m.wifiOnly

            player.visibility = if (m.remote.mediaId != null) View.VISIBLE else View.GONE
            playing.show(m.remote.title)
            glyph.playing = m.remote.playing
            val says = if (m.remote.playing) "Pause" else "Play"
            if (toggle.contentDescription != says) toggle.contentDescription = says
            position()
        }

        fun position() {
            val r = m.remote
            progress.fraction = if (r.durationMs > 0) r.positionMs.toFloat() / r.durationMs else 0f
            clock.show("${formatClock(r.positionMs)} / ${formatClock(r.durationMs)}")
        }

        private inner class EpisodeRow(private val index: Int) {
            private val name = ctx.text("", 15f, p.ink, MEDIUM, maxLines = 2)
            private val detail = ctx.text("", 13f, p.muted, maxLines = 1)
            private var shown = emptyList<Episode>()
            val view = Row(ctx, p.rule, index == 0).apply {
                setPadding(ctx.dp(16), ctx.dp(12), ctx.dp(16), ctx.dp(12))
                background = ctx.pressable(null, p.ink, 0f)
                add(name); add(detail)
                isClickable = true
                isFocusable = true
                isScreenReaderFocusable = true
                role("android.widget.Button")
                setOnClickListener { a.askNotifications(); m.playFrom(shown, index) }
            }

            fun render(episodes: List<Episode>, ep: Episode) {
                shown = episodes
                name.show(ep.title)
                val current = m.remote.mediaId == ep.id.toString()
                name.weigh(if (current) BOLD else MEDIUM)
                view.isSelected = current
                val state = when { ep.id in m.onDisk -> "Downloaded"; ep.id == SyncState.downloading -> "Downloading"; else -> "Waiting" }
                detail.show(listOfNotNull(ep.show.ifBlank { null }, formatLength(ep.duration), state).joinToString(", "))
            }
        }
    }
}
