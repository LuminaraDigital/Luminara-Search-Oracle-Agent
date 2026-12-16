/** Grades a fix from evidence alone. This function has no approval status and no publisher. */

export type FixGrade = {
  grade: 'verified' | 'not_verified';
  reason: string;
};

export function gradeFix(evidence: { proposed: string; liveBody: string }): FixGrade {
  const proposed = evidence.proposed.trim();
  if (proposed.length < 8) {
    return { grade: 'not_verified', reason: 'The proposal has no text long enough to look for on the page.' };
  }
  const needle = proposed.slice(0, 120);
  if (evidence.liveBody.includes(needle)) {
    return { grade: 'verified', reason: 'The live page contains the proposed text.' };
  }
  return { grade: 'not_verified', reason: 'The live page does not contain the proposed text.' };
}
