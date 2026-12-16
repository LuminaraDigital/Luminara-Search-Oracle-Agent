/**
 * Propose, wait, publish, read the page, then hand only the evidence to the checker.
 * A status other than approved never calls publish.
 */
import { gradeFix, type FixGrade } from './checker';

export type PublishPlatform = 'wordpress' | 'webflow' | 'github_pr';

export type PublishJob = {
  platform: PublishPlatform;
  pageUrl: string;
  schemaJsonLd: string;
  title: string;
};

export type SitePublisher = {
  publish(job: PublishJob): Promise<{ ok: boolean; detail: string }>;
  readBack(pageUrl: string): Promise<{ body: string }>;
};

export type FixerResult = {
  published: boolean;
  grade: FixGrade['grade'] | 'not_run';
  reason: string;
  audit: { role: 'fixer' | 'checker'; action: string; detail: string };
  check: { role: 'checker'; action: string; detail: string } | null;
};

export async function runFixerLoop(input: {
  status: 'pending' | 'approved' | 'rejected';
  job: PublishJob;
  publisher: SitePublisher;
}): Promise<FixerResult> {
  if (input.status !== 'approved') {
    return {
      published: false,
      grade: 'not_run',
      reason: 'Waiting for approval. Nothing was sent.',
      audit: { role: 'fixer', action: 'publish_refused', detail: `status ${input.status}` },
      check: null,
    };
  }
  const sent = await input.publisher.publish(input.job);
  const live = await input.publisher.readBack(input.job.pageUrl);
  const grade = gradeFix({ proposed: input.job.schemaJsonLd, liveBody: live.body });
  return {
    published: sent.ok,
    grade: grade.grade,
    reason: grade.reason,
    audit: { role: 'fixer', action: sent.ok ? 'publish_sent' : 'publish_failed', detail: sent.detail },
    check: { role: 'checker', action: grade.grade, detail: grade.reason },
  };
}
