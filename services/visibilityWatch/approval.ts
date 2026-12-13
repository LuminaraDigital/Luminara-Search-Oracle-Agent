/** Pending items can be approved or rejected once. A decided item stays decided. */

export type ApprovalStatus = 'pending' | 'approved' | 'rejected';
export type ApprovalDecision = 'approve' | 'reject';

export function decideApproval(
  current: ApprovalStatus,
  decision: ApprovalDecision,
): { ok: true; status: 'approved' | 'rejected' } | { ok: false; code: 'already_decided' } {
  if (current !== 'pending') return { ok: false, code: 'already_decided' };
  if (decision === 'approve') return { ok: true, status: 'approved' };
  return { ok: true, status: 'rejected' };
}

export function isApprovalStatus(value: string): value is ApprovalStatus {
  return value === 'pending' || value === 'approved' || value === 'rejected';
}
