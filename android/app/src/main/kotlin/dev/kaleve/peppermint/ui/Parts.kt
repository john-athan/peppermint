package dev.kaleve.peppermint.ui

import android.annotation.SuppressLint
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Typeface
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.text.Editable
import android.text.InputType
import android.text.TextUtils
import android.text.TextWatcher
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import dev.kaleve.device.displayCode
import dev.kaleve.device.normalizeCode

fun Context.dp(v: Float): Int = (v * resources.displayMetrics.density + .5f).toInt()
fun Context.dp(v: Int): Int = dp(v.toFloat())

private fun weight(w: Int) = Typeface.create(Typeface.DEFAULT, w, false)
const val NORMAL = 400
const val MEDIUM = 500
const val SEMIBOLD = 600
const val BOLD = 700

fun Context.text(value: String, size: Float, color: Int, w: Int = NORMAL, maxLines: Int = Int.MAX_VALUE) = TextView(this).apply {
    text = value
    setTextSize(TypedValue.COMPLEX_UNIT_SP, size)
    setTextColor(color)
    typeface = weight(w)
    includeFontPadding = false
    setLineHeight(TypedValue.COMPLEX_UNIT_SP, size * 1.4f)
    if (maxLines != Int.MAX_VALUE) { this.maxLines = maxLines; ellipsize = TextUtils.TruncateAt.END }
}

/** A text is set only when it differs, so a screen reader is not told of what did not change. */
fun TextView.show(value: String?) {
    visibility = if (value == null) View.GONE else View.VISIBLE
    if (value != null && text.toString() != value) text = value
}

fun TextView.weigh(w: Int) { if (typeface.weight != w) typeface = weight(w) }

fun Context.shape(fill: Int, radius: Float, stroke: Int = 0, strokeDp: Float = 1f) = GradientDrawable().apply {
    setColor(fill)
    cornerRadius = dp(radius).toFloat()
    if (stroke != 0) setStroke(dp(strokeDp), stroke)
}

/** [background] with a press highlight in [ink], clipped to the same shape. */
fun Context.pressable(background: Drawable?, ink: Int, radius: Float) = RippleDrawable(
    ColorStateList.valueOf(ink and 0x00FFFFFF or 0x22000000), background, shape(-1, radius))

/** Tells a screen reader what a plain view is. */
fun View.role(name: CharSequence, checked: (() -> Boolean)? = null) {
    accessibilityDelegate = object : View.AccessibilityDelegate() {
        override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
            super.onInitializeAccessibilityNodeInfo(host, info)
            info.className = name
            if (checked != null) {
                info.isCheckable = true
                info.setChecked(if (checked()) AccessibilityNodeInfo.CHECKED_STATE_TRUE else AccessibilityNodeInfo.CHECKED_STATE_FALSE)
            }
        }
    }
}

fun Context.column() = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
fun Context.row() = LinearLayout(this).apply { gravity = Gravity.CENTER_VERTICAL }

/** Adds [child] [gap] dp after the one before it. */
fun LinearLayout.add(child: View, gap: Int = 0, width: Int = MATCH_PARENT, height: Int = WRAP_CONTENT, weight: Float = 0f) {
    val lp = LinearLayout.LayoutParams(width, height, weight)
    if (childCount > 0) if (orientation == LinearLayout.VERTICAL) lp.topMargin = context.dp(gap) else lp.marginStart = context.dp(gap)
    addView(child, lp)
}

fun Context.card(p: Palette) = column().apply {
    background = shape(p.surface, 18f, p.rule)
    clipToOutline = true
}

/** A list row: a thin rule above every one but the first. */
@SuppressLint("ViewConstructor") // made in code only
class Row(context: Context, private val rule: Int, private val first: Boolean) : LinearLayout(context) {
    private val paint = Paint().apply { color = rule; strokeWidth = context.dp(1).toFloat() }
    init { orientation = VERTICAL; setWillNotDraw(false) }
    override fun dispatchDraw(canvas: Canvas) {
        super.dispatchDraw(canvas)
        if (!first) canvas.drawLine(0f, 0f, width.toFloat(), 0f, paint)
    }
}

private fun Context.button(label: String, color: Int, onClick: () -> Unit) = text(label, 15f, color, SEMIBOLD).apply {
    gravity = Gravity.CENTER
    minHeight = dp(48)
    isClickable = true
    isFocusable = true
    role("android.widget.Button")
    setOnClickListener { onClick() }
}

fun Context.pillButton(p: Palette, label: String, onClick: () -> Unit) = button(label, p.onMint, onClick).apply {
    background = pressable(shape(p.mint, 24f), p.onMint, 24f)
}

fun TextView.enable(p: Palette, on: Boolean) {
    isEnabled = on
    background = context.pressable(context.shape(if (on) p.mint else p.mint and 0x00FFFFFF or 0x66000000, 24f), p.onMint, 24f)
}

fun Context.ghostButton(p: Palette, label: String, color: Int = p.mint, onClick: () -> Unit) = button(label, color, onClick).apply {
    background = pressable(shape(0, 24f, color, 1.5f), color, 24f)
}

/** A title, a line under it and a switch; the whole row toggles. */
@SuppressLint("ViewConstructor") // made in code only
class SwitchRow(context: Context, p: Palette, title: String, sub: String, private val onChange: (Boolean) -> Unit) : LinearLayout(context) {
    var on = false
        set(v) { field = v; knob.invalidate() }

    private val knob = object : View(context) {
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        override fun onDraw(canvas: Canvas) {
            val d = resources.displayMetrics.density
            paint.color = if (on) p.mint else p.surface3
            canvas.drawRoundRect(0f, 0f, width.toFloat(), height.toFloat(), height / 2f, height / 2f, paint)
            paint.color = if (on) p.onMint else p.surface
            canvas.drawCircle((if (on) 32f else 14f) * d, 14f * d, 11f * d, paint)
        }
    }

    init {
        gravity = Gravity.CENTER_VERTICAL
        minimumHeight = context.dp(56)
        setPadding(context.dp(16), context.dp(6), context.dp(16), context.dp(6))
        val texts = context.column()
        texts.add(context.text(title, 15f, p.ink))
        texts.add(context.text(sub, 13f, p.muted))
        add(texts, width = 0, weight = 1f)
        add(knob, 12, context.dp(46), context.dp(28))
        background = context.pressable(null, p.ink, 0f)
        isClickable = true
        isFocusable = true
        isScreenReaderFocusable = true
        role("android.widget.Switch") { on }
        setOnClickListener { on = !on; onChange(on) }
    }
}

/** Play triangle or pause bars, drawn so the app needs no icon font. */
@SuppressLint("ViewConstructor") // made in code only
class PlayGlyph(context: Context, private val color: Int) : View(context) {
    var playing = false
        set(v) { if (field != v) { field = v; invalidate() } }
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val triangle = Path()

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        triangle.rewind()
        triangle.moveTo(w * .25f, h * .1f); triangle.lineTo(w * .88f, h * .5f); triangle.lineTo(w * .25f, h * .9f); triangle.close()
    }

    override fun onDraw(canvas: Canvas) {
        paint.color = color
        val w = width.toFloat(); val h = height.toFloat()
        if (playing) {
            canvas.drawRect(w * .2f, h * .12f, w * .42f, h * .88f, paint)
            canvas.drawRect(w * .58f, h * .12f, w * .8f, h * .88f, paint)
        } else {
            canvas.drawPath(triangle, paint)
        }
    }
}

/** A round button; [desc] is what a screen reader says. */
fun Context.roundButton(p: Palette, desc: String, filled: Boolean, content: View, contentSize: Int, onClick: () -> Unit) =
    FrameLayout(this).apply {
        content.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        addView(content, FrameLayout.LayoutParams(contentSize, contentSize, Gravity.CENTER))
        background = pressable(shape(if (filled) p.mint else p.surface2, 100f), if (filled) p.onMint else p.ink, 100f)
        contentDescription = desc
        isClickable = true
        isFocusable = true
        role("android.widget.Button")
        setOnClickListener { onClick() }
    }

/** The pairing code, shown as ABCD-EFGH while typing. */
@SuppressLint("ViewConstructor") // made in code only
class CodeField(context: Context, p: Palette, onChange: (String) -> Unit) : EditText(context) {
    init {
        id = View.generateViewId()
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 22f)
        setTextColor(p.ink)
        setHintTextColor(p.muted and 0x00FFFFFF or 0x80000000.toInt())
        hint = "ABCD-EFGH"
        inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
        background = context.shape(p.surface, 14f, p.rule)
        textCursorDrawable = GradientDrawable().apply { setColor(p.mint); setSize(context.dp(2), 0) }
        height = context.dp(56)
        gravity = Gravity.CENTER_VERTICAL
        setPadding(context.dp(16), 0, context.dp(16), 0)
        includeFontPadding = false
        style(true)
        // a screen reader hears what the field is for, not only the example in it
        accessibilityDelegate = object : View.AccessibilityDelegate() {
            override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
                super.onInitializeAccessibilityNodeInfo(host, info)
                info.hintText = "Pairing code, like ABCD-EFGH"
                if (info.isShowingHintText) { info.text = null; info.isShowingHintText = false }
            }
        }
        addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
            override fun afterTextChanged(s: Editable) {
                val shown = displayCode(s.toString())
                if (s.toString() != shown) {
                    // the cursor stays behind the same characters, whatever dash came or went before it
                    val before = normalizeCode(s.substring(0, selectionStart.coerceAtLeast(0))).length
                    s.replace(0, s.length, shown)
                    setSelection((if (before > 4) before + 1 else before).coerceAtMost(s.length))
                    return
                }
                style(shown.isEmpty())
                onChange(shown)
            }
        })
    }

    /** The placeholder is light and close, what is typed is heavy and spaced. */
    private fun style(empty: Boolean) {
        typeface = weight(if (empty) NORMAL else SEMIBOLD)
        letterSpacing = if (empty) 0f else 3f / 22f
    }
}

/** Progress of the playing item, a bar without a handle: seeking is back 15 and forward 30. */
@SuppressLint("ViewConstructor") // made in code only
class ProgressLine(context: Context, private val p: Palette) : View(context) {
    var fraction = 0f
        set(v) { field = v.coerceIn(0f, 1f); invalidate() }
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)

    override fun onDraw(canvas: Canvas) {
        val r = height / 2f
        paint.color = p.surface3
        canvas.drawRoundRect(0f, 0f, width.toFloat(), height.toFloat(), r, r, paint)
        paint.color = p.mint
        if (fraction > 0f) canvas.drawRoundRect(0f, 0f, width * fraction, height.toFloat(), r, r, paint)
    }
}
