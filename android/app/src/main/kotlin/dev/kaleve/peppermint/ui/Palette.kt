package dev.kaleve.peppermint.ui

/** The colours of the web app's mint paper (client/app.css, `:root` and its dark variant). */
data class Palette(
    val ground: Int, val surface: Int, val surface2: Int, val surface3: Int,
    val ink: Int, val muted: Int, val rule: Int,
    val mint: Int, val onMint: Int, val rose: Int,
    val dark: Boolean,
)

object Palettes {
    val light = Palette(
        ground = 0xFFE8F7EC.toInt(), surface = 0xFFF7FDF8.toInt(), surface2 = 0xFFDAF1E1.toInt(), surface3 = 0xFFC6E8D1.toInt(),
        ink = 0xFF0F2A1B.toInt(), muted = 0xFF4C6B58.toInt(), rule = 0xFFC2E2CC.toInt(),
        mint = 0xFF12804C.toInt(), onMint = 0xFFFFFFFF.toInt(), rose = 0xFFC2405A.toInt(),
        dark = false,
    )
    val dark = Palette(
        ground = 0xFF071A10.toInt(), surface = 0xFF0D2618.toInt(), surface2 = 0xFF123220.toInt(), surface3 = 0xFF19412A.toInt(),
        ink = 0xFFDDF7E6.toInt(), muted = 0xFF8DB39B.toInt(), rule = 0xFF1D4029.toInt(),
        mint = 0xFF5FE39B.toInt(), onMint = 0xFF04160B.toInt(), rose = 0xFFFF7088.toInt(),
        dark = true,
    )
}
