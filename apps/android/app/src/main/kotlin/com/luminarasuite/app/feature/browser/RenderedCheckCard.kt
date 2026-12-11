package com.luminarasuite.app.feature.browser

import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.DesktopWindows
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.luminarasuite.app.core.designsystem.EyebrowKicker
import com.luminarasuite.app.core.designsystem.GhostPillButton
import com.luminarasuite.app.core.designsystem.LiveTrack
import com.luminarasuite.app.core.designsystem.LuminaraColors
import com.luminarasuite.app.core.designsystem.LuminaraTextStyles
import com.luminarasuite.app.core.designsystem.MeasurementStatusBadge
import com.luminarasuite.app.core.designsystem.WorkbenchCard
import com.luminarasuite.app.core.model.BrowserRenderedAuditResult
import com.luminarasuite.app.core.model.decodeBase64Payload

data class RenderedCheckUiState(
    val isRunning: Boolean = false,
    val targetUrl: String? = null,
    val result: BrowserRenderedAuditResult? = null,
    val errorMessage: String? = null,
    val fallbackNote: String? = null,
)

@Composable
fun Base64JpegViewport(
    base64Jpeg: String?,
    emptyTitle: String,
    emptyBody: String,
    modifier: Modifier = Modifier,
    statusPill: String? = null,
    testTag: String? = null,
) {
    val bitmap: ImageBitmap? =
        remember(base64Jpeg) {
            base64Jpeg?.let(::decodeBase64Payload)?.let { bytes ->
                runCatching { BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap() }.getOrNull()
            }
        }
    val shape = RoundedCornerShape(18.dp)
    Box(
        modifier =
        modifier
            .fillMaxWidth()
            .heightIn(min = 190.dp, max = 320.dp)
            .clip(shape)
            .background(LuminaraColors.Paper3)
            .border(1.dp, LuminaraColors.RuleBorder, shape)
            .then(if (testTag != null) Modifier.testTag(testTag) else Modifier),
        contentAlignment = Alignment.Center,
    ) {
        if (bitmap != null) {
            Image(
                bitmap = bitmap,
                contentDescription = "Live Chromium viewport frame",
                contentScale = ContentScale.Fit,
                modifier = Modifier.fillMaxWidth().heightIn(min = 190.dp, max = 320.dp),
            )
        } else {
            Column(
                modifier = Modifier.padding(24.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Icon(
                    imageVector = Icons.Outlined.DesktopWindows,
                    contentDescription = null,
                    tint = LuminaraColors.GoldAccent,
                    modifier = Modifier.size(30.dp),
                )
                Text(text = emptyTitle, style = LuminaraTextStyles.SectionTitle, textAlign = TextAlign.Center)
                Text(text = emptyBody, style = LuminaraTextStyles.Body, textAlign = TextAlign.Center)
            }
        }
        if (!statusPill.isNullOrBlank()) {
            Text(
                text = statusPill,
                style = LuminaraTextStyles.EyebrowMono.copy(fontSize = 10.sp, color = LuminaraColors.GoldLight),
                modifier =
                Modifier
                    .align(Alignment.TopEnd)
                    .padding(10.dp)
                    .background(LuminaraColors.Paper.copy(alpha = 0.85f), CircleShape)
                    .border(1.dp, LuminaraColors.GoldRule, CircleShape)
                    .padding(horizontal = 10.dp, vertical = 4.dp),
            )
        }
    }
}

@Composable
fun PairedBrowserCheckCard(
    state: RenderedCheckUiState,
    modifier: Modifier = Modifier,
    onOpenBrowserVm: ((String) -> Unit)? = null,
    onFollowUp: ((BrowserRenderedAuditResult) -> Unit)? = null,
    followUpLabel: String? = null,
) {
    val hasContent =
        state.isRunning || state.result != null || state.errorMessage != null || state.fallbackNote != null
    if (!hasContent) return

    val railColor =
        when {
            state.errorMessage != null -> LuminaraColors.ErrorRed
            state.fallbackNote != null -> LuminaraColors.WarnAmber
            state.result != null -> LuminaraColors.PassGreen
            else -> LuminaraColors.GoldAccent
        }

    WorkbenchCard(modifier = modifier, emphasized = state.result != null, railColor = railColor) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            EyebrowKicker("Paired browser check")
            state.result?.let { MeasurementStatusBadge(it.effectiveMeasurementStatus) }
        }
        if (state.isRunning) {
            Text(
                text = "Rendering ${state.targetUrl.orEmpty()} in paired Chromium...",
                style = LuminaraTextStyles.Body,
            )
            LiveTrack()
        }
        state.fallbackNote?.let { note ->
            Text(text = note, style = LuminaraTextStyles.Body.copy(color = LuminaraColors.WarnAmber))
        }
        state.errorMessage?.let { err ->
            Text(text = err, style = LuminaraTextStyles.Body.copy(color = LuminaraColors.ErrorRed))
        }
        state.result?.let { res ->
            RenderedAuditSummary(res = res)
            val resolvedUrl = res.url?.takeIf { it.isNotBlank() } ?: state.targetUrl
            if (onOpenBrowserVm != null || (onFollowUp != null && followUpLabel != null)) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (onFollowUp != null && followUpLabel != null) {
                        GhostPillButton(
                            text = followUpLabel,
                            onClick = { onFollowUp(res) },
                            modifier = Modifier.weight(1f),
                        )
                    }
                    if (onOpenBrowserVm != null && !resolvedUrl.isNullOrBlank()) {
                        GhostPillButton(
                            text = "Watch in VM",
                            onClick = { onOpenBrowserVm(resolvedUrl) },
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun RenderedAuditSummary(res: BrowserRenderedAuditResult) {
    Text(
        text = res.title?.takeIf { it.isNotBlank() } ?: res.url ?: "Rendered snapshot",
        style = LuminaraTextStyles.HeadlineSerif.copy(fontSize = 19.sp, lineHeight = 25.sp),
    )
    res.url?.takeIf { it.isNotBlank() }?.let { url ->
        Text(
            text = url,
            style = LuminaraTextStyles.Body.copy(fontSize = 12.sp, color = LuminaraColors.Ink3),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(text = "Interactive elements", style = LuminaraTextStyles.Body)
        Text(text = "${res.resolvedElementCount}", style = LuminaraTextStyles.MetricTabular)
    }
    res.receiptId?.takeIf { it.isNotBlank() }?.let { receipt ->
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(text = "Receipt ID", style = LuminaraTextStyles.Body)
            Text(
                text = receipt,
                style = LuminaraTextStyles.EyebrowMono.copy(color = LuminaraColors.GoldLight),
            )
        }
    }
    res.textExcerpt?.takeIf { it.isNotBlank() }?.let { excerpt ->
        Text(
            text = excerpt,
            style = LuminaraTextStyles.Body,
            maxLines = 4,
            overflow = TextOverflow.Ellipsis,
        )
    }
    if (!res.screenshotBase64.isNullOrBlank()) {
        Base64JpegViewport(
            base64Jpeg = res.screenshotBase64,
            emptyTitle = "No preview frame",
            emptyBody = "Screenshot preview unavailable.",
            statusPill = res.effectiveMeasurementStatus.uppercase(),
        )
    }
}
