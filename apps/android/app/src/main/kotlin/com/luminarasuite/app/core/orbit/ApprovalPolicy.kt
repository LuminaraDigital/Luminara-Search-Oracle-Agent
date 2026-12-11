package com.luminarasuite.app.core.orbit

import com.luminarasuite.app.core.network.ActionRequestDetail

/**
 * What kind of action a request asks for, as the server says it in the request's `actionType`.
 * The app holds no list of tool names: it only reads this one word.
 *
 * [confirm] is false only for [READ] and [DRAFT]. Everything else, an absent value, or a value this app
 * does not recognise takes the careful path: a named button, then a confirm step.
 */
internal enum class ActionType(
    val label: String,
    val confirm: Boolean,
) {
    READ("Read", false),
    DRAFT("Draft", false),
    PUBLISH("Publish to the website", true),
    SPEND("Spend money", true),
    SEND("Send or contact someone", true),
    DELETE("Delete", true),
    UNKNOWN("Run an action", true),
    ;

    companion object {
        /** Exact, lower-case match. "Read", " read" or anything else unknown is [UNKNOWN]. */
        fun fromServer(value: String?): ActionType =
            when (value) {
                "read" -> READ
                "draft" -> DRAFT
                "publish" -> PUBLISH
                "spend" -> SPEND
                "send" -> SEND
                "delete" -> DELETE
                else -> UNKNOWN
            }
    }
}

/** The type of a request whose details have loaded, or [ActionType.UNKNOWN] while they have not. */
internal fun ActionRequestDetail?.actionTypeOrUnknown(): ActionType = ActionType.fromServer(this?.actionType)

/**
 * The teammate drawn beside a request. This is cosmetic: it picks a character and never changes what
 * an approval needs. A tool this does not recognise shows as "A teammate".
 */
internal fun teammateOf(toolName: String): Teammate? =
    when {
        toolName == "ask_auditor" || toolName.startsWith("browse_") -> Teammate.AUDITOR
        toolName == "ask_coach" -> Teammate.COACH
        toolName == "ask_fixer" || toolName.startsWith("draft_") || toolName == "prepare_cms_mcp_call" ->
            Teammate.FIXER
        else -> null
    }

/** The button text that names the target, for actions that need a confirm. One-tap actions just say Approve. */
internal fun approveLabel(
    type: ActionType,
    domain: String?,
): String {
    val target = domain?.takeIf { it.isNotBlank() } ?: "this site"
    return when (type) {
        ActionType.READ, ActionType.DRAFT -> "Approve"
        ActionType.PUBLISH -> "Publish to $target"
        ActionType.SPEND -> "Spend for $target"
        ActionType.SEND -> "Send for $target"
        ActionType.DELETE -> "Delete on $target"
        ActionType.UNKNOWN -> "Run this on $target"
    }
}

/** Where a request stands on screen. A failed answer is carried by [Reviewing], so it cannot outlive it. */
internal sealed interface ApprovalStep {
    data class Reviewing(
        val error: String? = null,
    ) : ApprovalStep

    /** The confirm step, with the time it appeared. */
    data class Confirming(
        val shownAt: Long,
    ) : ApprovalStep

    data object Submitting : ApprovalStep
}

internal data class StepResult(
    val step: ApprovalStep,
    /** True once, at the moment the decision should be sent. */
    val submit: Boolean = false,
)

/**
 * The approve path. Rules: the person must have seen the details (canApprove); a consequential action
 * goes through a confirm step; a confirm tapped within [CONFIRM_DELAY_MS] of appearing is ignored, so a
 * double tap on the first button cannot reach the second; and nothing submits twice.
 */
internal object ApprovalFlow {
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
        if (step is ApprovalStep.Confirming) ApprovalStep.Reviewing() else step

    /** Decline is always one tap, and never twice. */
    fun declineTapped(step: ApprovalStep): StepResult =
        if (step is ApprovalStep.Submitting) StepResult(step) else StepResult(ApprovalStep.Submitting, submit = true)

    /** A failed decision goes back to Reviewing with the reason: the request is still undecided. */
    fun failed(message: String): ApprovalStep = ApprovalStep.Reviewing(message)
}

/** How far a card must be dragged sideways to skip, in dp. The screen converts it to pixels. */
internal const val SWIPE_THRESHOLD_DP = 72f

/** The words beside a disabled Approve button, or null when approving is possible. */
internal fun approveBlockReason(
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
