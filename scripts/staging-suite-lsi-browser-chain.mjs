/**
 * Staging chain for the Suite and LSI link. Prints status codes only, never secret values.
 * Exit 2 when a required name is missing. The rendered audit step needs the hosted browser flag and key on staging.
 *
 * Required names:
 * STAGING_SUITE_ORIGIN
 * STAGING_SESSION_COOKIE   (Authorization value, for example "Bearer ...")
 * SUITE_LSI_INBOUND_SECRET  (same as LSI SUITE_BRIDGE_OUTBOUND_SECRET, at least 32 characters)
 * SUITE_LSI_OUTBOUND_SECRET (same as LSI SUITE_BRIDGE_INBOUND_SECRET, at least 32 characters)
 * STAGING_LSI_ORG           (for example org_harbour)
 */
const required = [
  'STAGING_SUITE_ORIGIN',
  'STAGING_SESSION_COOKIE',
  'SUITE_LSI_INBOUND_SECRET',
  'SUITE_LSI_OUTBOUND_SECRET',
  'STAGING_LSI_ORG',
];
const missing = required.filter((name) => !String(process.env[name] || '').trim());
if (missing.length) {
  console.log(`Missing ${missing.join(', ')}. Set those names. This script does not print their values.`);
  process.exit(2);
}

const origin = String(process.env.STAGING_SUITE_ORIGIN).replace(/\/+$/, '');
const session = String(process.env.STAGING_SESSION_COOKIE);
const inbound = String(process.env.SUITE_LSI_INBOUND_SECRET);
const outbound = String(process.env.SUITE_LSI_OUTBOUND_SECRET);
const org = String(process.env.STAGING_LSI_ORG);

async function hmac(secret, body) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const t = Math.floor(Date.now() / 1000);
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${body}`));
  const hex = [...new Uint8Array(mac)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `t=${t},v1=${hex}`;
}

async function step(name, res) {
  console.log(`${name} ${res.status}`);
  if (!res.ok) process.exit(1);
  return res;
}

const created = await step(
  'create',
  await fetch(`${origin}/api/lsi/links`, {
    method: 'POST',
    headers: { authorization: session, 'content-type': 'application/json' },
    body: JSON.stringify({ lsiOrgId: org }),
  }),
);
const createdBody = await created.json();
const consent = await step(
  'consent',
  await fetch(`${origin}/api/lsi/links/${createdBody.id}/consent`, { method: 'POST', headers: { authorization: session } }),
);
await consent.text();
const redeemBody = JSON.stringify({ code: createdBody.code, lsiOrgId: org });
const redeemed = await step(
  'redeem',
  await fetch(`${origin}/api/lsi/links/redeem`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'X-Luminara-Signature': await hmac(inbound, redeemBody) },
    body: redeemBody,
  }),
);
await redeemed.text();
const eventId = `evt_stage_${Date.now()}`;
const handoff = JSON.stringify({
  spec: 'suite-lsi-events.v2',
  id: eventId,
  idempotencyKey: eventId,
  type: 'lsi.handoff',
  occurredAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
  org: { lsiOrgId: org, suiteWorkspaceId: createdBody.accountId },
  consent: { granted: true, at: '2026-12-14T00:00:00Z' },
  data: { subject: 'Staging handoff', summary: 'A signed staging handoff. Nothing is published.' },
});
const inboundRes = await step(
  'handoff',
  await fetch(`${origin}/api/lsi/events`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'X-Luminara-Signature': await hmac(inbound, handoff) },
    body: handoff,
  }),
);
const receiptHeader = inboundRes.headers.get('x-luminara-signature') || '';
const receiptBody = await inboundRes.text();
const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(outbound), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
const stamped = receiptHeader.split(',').find((part) => part.trim().startsWith('t='))?.split('=')[1];
const expectMac = [...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${stamped}.${receiptBody}`)))]
  .map((byte) => byte.toString(16).padStart(2, '0'))
  .join('');
const got = receiptHeader.split(',').find((part) => part.trim().startsWith('v1='))?.split('=')[1];
console.log(`receipt ${got === expectMac ? 'verified' : 'mismatch'}`);
if (got !== expectMac) process.exit(1);
const audit = await fetch(`${origin}/api/browser/rendered-audit`, {
  method: 'POST',
  headers: { authorization: session, 'content-type': 'application/json' },
  body: JSON.stringify({ url: 'https://example.com/' }),
});
const auditJson = await audit.json().catch(() => ({}));
console.log(`hosted_audit ${audit.status} ${auditJson.source || auditJson.code || 'no_source'}`);
if (audit.status !== 200 || auditJson.source !== 'hosted_api') process.exit(1);
const unlinked = await step(
  'unlink',
  await fetch(`${origin}/api/lsi/links/${createdBody.id}/unlink`, { method: 'POST', headers: { authorization: session } }),
);
await unlinked.text();
const refused = await fetch(`${origin}/api/lsi/events`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'X-Luminara-Signature': await hmac(inbound, handoff) },
  body: handoff,
});
console.log(`unlinked_call ${refused.status}`);
if (refused.status !== 403) process.exit(1);
console.log('suite_lsi_chain ok');
