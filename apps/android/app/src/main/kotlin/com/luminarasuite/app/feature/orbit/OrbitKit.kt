package com.luminarasuite.app.feature.orbit

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.luminarasuite.app.core.designsystem.JakartaFamily
import com.luminarasuite.app.core.designsystem.OrbitColors
import com.luminarasuite.app.core.designsystem.OrbitRadii
import com.luminarasuite.app.core.designsystem.PlayfairFamily

/**
 * Orbit type. The web uses Instrument Serif and Outfit; the app ships Playfair Display and Plus Jakarta
 * Sans, which are used until the brand fonts are added. Numerals and questions stay roman, never italic.
 */
internal object OrbitText {
    val Display =
        TextStyle(
            fontFamily = PlayfairFamily,
            fontWeight = FontWeight.Medium,
            fontSize = 30.sp,
            lineHeight = 36.sp,
            color = OrbitColors.Ink,
        )
    val Question =
        TextStyle(
            fontFamily = PlayfairFamily,
            fontWeight = FontWeight.Medium,
            fontSize = 21.sp,
            lineHeight = 27.sp,
            color = OrbitColors.Ink,
        )
    val Title =
        TextStyle(
            fontFamily = JakartaFamily,
            fontWeight = FontWeight.SemiBold,
            fontSize = 16.sp,
            lineHeight = 22.sp,
            color = OrbitColors.Ink,
        )
    val Body =
        TextStyle(
            fontFamily = JakartaFamily,
            fontWeight = FontWeight.Normal,
            fontSize = 14.sp,
            lineHeight = 21.sp,
            color = OrbitColors.Ink2,
        )
    val Label =
        TextStyle(
            fontFamily = JakartaFamily,
            fontWeight = FontWeight.Bold,
            fontSize = 12.sp,
            lineHeight = 16.sp,
            letterSpacing = 0.6.sp,
            color = OrbitColors.Accent,
        )
}

internal val OrbitGutter = 20.dp
private val ButtonHeight = 52.dp

/** A card. The one that needs you gets a gold gradient border; the rest a quiet rule. */
@Composable
internal fun OrbitSurface(
    modifier: Modifier = Modifier,
    needsYou: Boolean = false,
    content: @Composable ColumnScope.() -> Unit,
) {
    val shape = RoundedCornerShape(OrbitRadii.OrbitLg)
    val border =
        if (needsYou) {
            BorderStroke(
                1.5.dp,
                Brush.linearGradient(listOf(OrbitColors.Accent2, OrbitColors.Accent, OrbitColors.Accent3)),
            )
        } else {
            BorderStroke(1.dp, OrbitColors.Rule)
        }
    Column(
        modifier =
        modifier
            .fillMaxWidth()
            .clip(shape)
            .background(OrbitColors.Paper3)
            .border(border, shape)
            .padding(18.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
        content = content,
    )
}

/** The one gold action. Black text on gold, 4.5:1 or better. */
@Composable
internal fun GoldButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    PillButton(
        text = text,
        onClick = onClick,
        modifier = modifier,
        enabled = enabled,
        fill = if (enabled) OrbitColors.Accent else OrbitColors.Paper3,
        textColor = if (enabled) OrbitColors.AccentInk else OrbitColors.Ink2,
        border = if (enabled) null else BorderStroke(1.dp, OrbitColors.Rule),
    )
}

/** A quiet button for the safe choices: skip, decline, not now. */
@Composable
internal fun QuietButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    PillButton(
        text = text,
        onClick = onClick,
        modifier = modifier,
        enabled = enabled,
        fill = OrbitColors.Paper2,
        textColor = if (enabled) OrbitColors.Ink else OrbitColors.Ink2,
        border = BorderStroke(1.dp, OrbitColors.RuleStrong),
    )
}

@Composable
private fun PillButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier,
    enabled: Boolean,
    fill: androidx.compose.ui.graphics.Color,
    textColor: androidx.compose.ui.graphics.Color,
    border: BorderStroke?,
) {
    val shape = RoundedCornerShape(OrbitRadii.OrbitPill)
    Box(
        modifier =
        modifier
            .defaultMinSize(minHeight = ButtonHeight)
            .clip(shape)
            .background(fill)
            .let { if (border != null) it.border(border, shape) else it }
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(PaddingValues(horizontal = 22.dp, vertical = 12.dp)),
        contentAlignment = Alignment.Center,
    ) {
        Text(text = text, style = OrbitText.Title.copy(color = textColor, fontSize = 15.sp))
    }
}
