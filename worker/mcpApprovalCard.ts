/**
 * The Approval card that goes with an MCP approval answer (Track TM3, behind ORBIT_RULES).
 * The Worker builds the card; a host that can draw buttons uses it, any other host shows the
 * one-sentence text and the one link. Built from fixed wording and the tool's action type, never
 * from the caller's arguments, so an agent cannot put its own words in front of the owner.
 */
import { CARD_SCHEMA_VERSION, CARD_DEFAULT_LINK, cardToSentence, validateCard, type ApprovalCard } from '../shared/cards';
import type { ActionType } from '../services/orbit/actionRules';
import { actionWording } from '../services/orbit/actionWording';

const WHY: Record<ActionType, string> = {
  read: 'it reads your project data',
  draft: 'it saves a draft that is not published',
  publish: 'it changes something your visitors can see',
  spend: 'it uses paid research credits',
  send: 'it contacts someone or acts on another site',
  delete: 'it removes or closes something',
};

type ApprovalCardInput = {
  requestId: string;
  toolName: string;
  actionType: ActionType;
  /** Project domain, or null for an account-level call. */
  domain: string | null;
  /** True for a destructive tool (high risk). */
  destructive: boolean;
  /** True when the tool spends paid credits; the amount is then "not measured". */
  paid: boolean;
  expiresAt: number;
  now: number;
};

/** A date and minute in UTC, e.g. 2026-12-11T10:30Z, which the card's date rule accepts. */
function minuteStamp(ms: number): string {
  return `${new Date(ms).toISOString().slice(0, 16)}Z`;
}

function riskFor(input: ApprovalCardInput): ApprovalCard['risk'] {
  if (input.destructive) return 'high';
  return input.actionType === 'read' || input.actionType === 'draft' ? 'low' : 'medium';
}

/** The card, or null when it does not pass validateCard (the answer is then sent without one). */
export function buildApprovalCard(input: ApprovalCardInput): ApprovalCard | null {
  const target = (input.domain ?? '').replace(/^www\./i, '').trim() || 'your account';
  const wording = actionWording(input.toolName);
  const card: ApprovalCard = {
    version: CARD_SCHEMA_VERSION as 1,
    kind: 'approval',
    id: `card_appr_${input.requestId}`,
    createdAt: new Date(input.now).toISOString(),
    requestId: input.requestId,
    teammate: wording.teammate,
    // The sentence reads "<teammate> asks to <action> <target>", so the action ends in "on".
    action: `${wording.label} on`,
    target,
    why: WHY[input.actionType],
    cost: input.paid ? { amount: null, unit: 'usd' } : null,
    risk: riskFor(input),
    expires: minuteStamp(input.expiresAt),
  };
  if (validateCard(card).ok) return card;
  // A domain the text rule refuses (for example one with a scheme in it): say "this project" instead.
  const plain: ApprovalCard = { ...card, target: 'this project' };
  return validateCard(plain).ok ? plain : null;
}

/** One sentence and the one real approval link (the card's own link rule only allows luminarasuite.com). */
export function approvalSentence(card: ApprovalCard, approvalUrl: string): string {
  const withDefault = cardToSentence(card);
  const body = withDefault.endsWith(CARD_DEFAULT_LINK) ? withDefault.slice(0, -CARD_DEFAULT_LINK.length).trimEnd() : withDefault;
  return `${body} ${approvalUrl}`;
}
