package com.luminarasuite.app.core.orbit

import com.luminarasuite.app.core.network.ActionRequestDetail
import kotlin.math.abs

/**
 * The action types of plan section 4.3 that can reach this screen, plus UNKNOWN. [confirm] is true for
 * anything that publishes, sends or deletes, and for every tool this list does not know: a new tool
 * gets the careful path until someone classifies it.
 */
enum class ActionType(
    val label: String,
    val confirm: Boolean,
) {
    READ("Read", false),
    DRAFT("Draft", false),
    PUBLISH("Publish to the website", true),
    SEND("Send or contact someone", true),
    DELETE("Delete", true),
    UNKNOWN("Run an action", true),
}

private val READ_TOOLS =
    setOf(
        "memory_recall",
        "memory_timeline",
        "dream_status",
        "get_business_memory",
        "ask_auditor",
        "ask_fixer",
        "ask_coach",
    )
private val DRAFT_TOOLS = setOf("draft_fix", "crm_quotes_draft")
private val PUBLISH_TOOLS = setOf("prepare_cms_mcp_call")
private val SEND_TOOLS = setOf("crm_bridge_push_record", "decide_booking_signoff")
private val DELETE_TOOLS = setOf("memory_forget")

/** Maps a Worker tool name to its action type. Unknown names are UNKNOWN, which needs a confirm. */
fun actionTypeOf(toolName: String): ActionType =
    when {
        toolName in PUBLISH_TOOLS -> ActionType.PUBLISH
        toolName in SEND_TOOLS -> ActionType.SEND
        toolName in DELETE_TOOLS -> ActionType.DELETE
        toolName in DRAFT_TOOLS -> ActionType.DRAFT
        toolName in READ_TOOLS -> ActionType.READ
        else -> ActionType.UNKNOWN
    }

/** The teammate a tool belongs to, or null when it is not clear (the screen then says "A teammate"). */
fun teammateOf(toolName: String): Teammate? =
    when {
        toolName == "ask_auditor" || toolName.startsWith("browse_") -> Teammate.AUDITOR
        toolName == "ask_coach" -> Teammate.COACH
        toolName == "ask_fixer" ||
            actionTypeOf(
                toolName,
            ) in setOf(ActionType.PUBLISH, ActionType.DRAFT) -> Teammate.FIXER
        else -> null
    }

/** The button text that names the target, for actions that need a confirm. One-tap actions just say Approve. */
fun approveLabel(
    type: ActionType,
    domain: String?,
): String {
    val target = domain?.takeIf { it.isNotBlank() } ?: "this site"
    return when (type) {
        ActionType.READ, ActionType.DRAFT -> "Approve"
        ActionType.PUBLISH -> "Publish to $target"
        ActionType.SEND -> "Send for $target"
        ActionType.DELETE -> "Delete on $target"
        ActionType.UNKNOWN -> "Run this on $target"
    }
}

/** Where a request stands on screen. */
sealed interface ApprovalStep {
    data object Reviewing : ApprovalStep

    /** The confirm step, with the time it appeared. */
    data class Confirming(
        val shownAt: Long,
    ) : ApprovalStep

    data object Submitting : ApprovalStep
}

data class StepResult(
    val step: ApprovalStep,
    /** True once, at the moment the decision should be sent. */
    val submit: Boolean = false,
)

/**
 * The approve path. Rules: the person must have seen the details (canApprove); a consequential action
 * goes through a confirm step; a confirm tapped within [CONFIRM_DELAY_MS] of appearing is ignored, so a
 * double tap on the first button cannot reach the second; and nothing submits twice.
 */
object ApprovalFlow {
    const val CONFIRM_DELAY_MS = 700L

    fun approveTapped(
        step: ApprovalStep,
        canApprove: Boolean,
        type: ActionType,
        now: Long,
    ): StepResult =
        when {
            step !is ApprovalStep.Reviewing || !canApprove -> StepResult(step)
            type.confirm -> StepResult(ApprovalStep.Confirming(now))
            else -> StepResult(ApprovalStep.Submitting, submit = true)
        }

    fun confirmTapped(
        step: ApprovalStep,
        now: Long,
    ): StepResult =
        if (step is ApprovalStep.Confirming && now - step.shownAt >= CONFIRM_DELAY_MS) {
            StepResult(ApprovalStep.Submitting, submit = true)
        } else {
            StepResult(step)
        }

    fun cancelConfirm(step: ApprovalStep): ApprovalStep =
        if (step is ApprovalStep.Confirming) ApprovalStep.Reviewing else step

    /** Decline is always one tap, and never twice. */
    fun declineTapped(step: ApprovalStep): StepResult =
        if (step is ApprovalStep.Submitting) StepResult(step) else StepResult(ApprovalStep.Submitting, submit = true)

    /** A failed decision goes back to Reviewing: the request is still undecided. */
    fun failed(): ApprovalStep = ApprovalStep.Reviewing
}

/** The approve button enables only when the full redacted details are on screen, untruncated and unexpired. */
fun canApprove(
    detail: ActionRequestDetail?,
    now: Long,
): Boolean = detail != null && !detail.argsTruncated && detail.expiresAt > now && detail.status == "pending"

/** What a drag on a card can mean. There is no approve here on purpose: a swipe never says yes. */
enum class SwipeOutcome { SKIP, NONE }

/** How far a card must be dragged sideways to skip, in dp. The screen converts it to pixels. */
const val SWIPE_THRESHOLD_DP = 72f

/** Only a firm sideways drag skips the card. Everything else does nothing. */
fun swipeOutcome(
    dx: Float,
    thresholdPx: Float,
): SwipeOutcome = if (abs(dx) >= thresholdPx) SwipeOutcome.SKIP else SwipeOutcome.NONE

/** The words beside a disabled Approve button, or null when approving is possible. */
fun approveBlockReason(
    detail: ActionRequestDetail?,
    loading: Boolean,
    now: Long,
): String? =
    when {
        detail == null -> if (loading) "Loading the details" else "Could not load the details. Try again."
        detail.argsTruncated -> "Too long to review here: decline only"
        detail.expiresAt <= now -> "This request has expired: decline only"
        detail.status != "pending" -> "Already handled"
        else -> null
    }
