/**
 * Staging chain for the Suite and LSI link. Prints status codes only, never secret values.
 * Exit 2 when a required name is missing. The rendered audit step needs the hosted browser flag and key on staging.
 *
 * Simulated mode (default). This process signs Suite redeem and handoff with SUITE_LSI_INBOUND_SECRET.
 * A pass talks only to Suite. It does not prove LSI.
 *
 * Real LSI mode. Set STAGING_LSI_SESSION (the Authorization value for an LSI owner).
 * STAGING_LSI_ORIGIN is optional and defaults to https://staging.luminarasi.app.
 * The script then posts the Suite code to POST /api/v1/orgs/:orgId/suite/link
 * and the handoff to POST /api/v1/orgs/:orgId/suite/handoff.
 * Setting STAGING_LSI_ORIGIN without STAGING_LSI_SESSION exits 2.
 *
 * A create that returns 409 ALREADY_LINKED unlinks that org and creates again, so a run
 * that linked and then failed can be repeated. Real mode does the same for an LSI 409.
 *
 * Required in both modes:
 * STAGING_SUITE_ORIGIN
 * STAGING_SESSION_COOKIE   (Authorization value, for example "Bearer ...")
 * STAGING_LSI_ORG          (the same id on Suite and LSI, for example org_harbour)
 *
 * Required only in simulated mode:
 * SUITE_LSI_INBOUND_SECRET  (same as LSI SUITE_BRIDGE_OUTBOUND_SECRET, at least 32 characters)
 * SUITE_LSI_OUTBOUND_SECRET (same as LSI SUITE_BRIDGE_INBOUND_SECRET, at least 32 characters)
 *
 * Real mode only:
 * STAGING_LSI_SESSION
 * STAGING_LSI_ORIGIN        (optional https origin)
 */
const realLsi = Boolean(String(process.env.STAGING_LSI_SESSION || '').trim());
const required = ['STAGING_SUITE_ORIGIN', 'STAGING_SESSION_COOKIE', 'STAGING_LSI_ORG'];
if (!realLsi) required.push('SUITE_LSI_INBOUND_SECRET', 'SUITE_LSI_OUTBOUND_SECRET');
if (!realLsi && String(process.env.STAGING_LSI_ORIGIN || '').trim()) {
  console.log('STAGING_LSI_ORIGIN is set without STAGING_LSI_SESSION. Set the session, or unset the origin.');
  process.exit(2);
}
const missing = required.filter((name) => !String(process.env[name] || '').trim());
if (missing.length) {
  console.log(`Missing ${missing.join(', ')}. Set those names. This script does not print their values.`);
  process.exit(2);
}

const origin = String(process.env.STAGING_SUITE_ORIGIN).replace(/\/+$/, '');
const session = String(process.env.STAGING_SESSION_COOKIE);
const inbound = String(process.env.SUITE_LSI_INBOUND_SECRET || '');
const outbound = String(process.env.SUITE_LSI_OUTBOUND_SECRET || '');
const org = String(process.env.STAGING_LSI_ORG);
const lsiSession = String(process.env.STAGING_LSI_SESSION || '');
const lsiOrigin = httpsOrigin(String(process.env.STAGING_LSI_ORIGIN || 'https://staging.luminarasi.app').trim());
if (realLsi && !lsiOrigin) {
  console.log('STAGING_LSI_ORIGIN must be an https origin with no userinfo. This script does not print the value.');
  process.exit(2);
}

function httpsOrigin(raw) {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}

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

async function unlinkSuite(id) {
  const res = await fetch(`${origin}/api/lsi/links/${id}/unlink`, { method: 'POST', headers: { authorization: session } });
  console.log(`unlink ${res.status}`);
  await res.text();
  if (!res.ok) process.exit(1);
}

async function createSuiteLink() {
  const post = () => fetch(`${origin}/api/lsi/links`, {
    method: 'POST',
    headers: { authorization: session, 'content-type': 'application/json' },
    body: JSON.stringify({ lsiOrgId: org }),
  });
  let res = await post();
  let body = await res.json().catch(() => ({}));
  console.log(`create ${res.status}`);
  if (res.status === 409 && body.code === 'ALREADY_LINKED') {
    const listed = await fetch(`${origin}/api/lsi/links`, { headers: { authorization: session } });
    console.log(`list ${listed.status}`);
    const listBody = await listed.json().catch(() => ({}));
    if (!listed.ok) process.exit(1);
    const live = (Array.isArray(listBody.links) ? listBody.links : []).filter(
      (link) => link && link.lsiOrgId === org && link.status !== 'revoked' && typeof link.id === 'string',
    );
    if (!live.length) process.exit(1);
    for (const link of live) await unlinkSuite(link.id);
    res = await post();
    body = await res.json().catch(() => ({}));
    console.log(`create ${res.status}`);
  }
  if (!res.ok || typeof body.id !== 'string' || typeof body.code !== 'string') process.exit(1);
  return body;
}

async function lsiCall(name, path, payload) {
  const res = await fetch(`${lsiOrigin}/api/v1/orgs/${encodeURIComponent(org)}${path}`, {
    method: 'POST',
    headers: { authorization: lsiSession, 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  console.log(`${name} ${res.status}`);
  const body = await res.json().catch(() => ({}));
  return { res, body };
}

let replayHandoff = '';
const createdBody = await createSuiteLink();
const consent = await step(
  'consent',
  await fetch(`${origin}/api/lsi/links/${createdBody.id}/consent`, { method: 'POST', headers: { authorization: session } }),
);
await consent.text();

if (realLsi) {
  let linked = await lsiCall('lsi_link', '/suite/link', { code: createdBody.code, consent: true });
  if (linked.res.status === 409) {
    const unlinked = await lsiCall('lsi_unlink', '/suite/unlink', {});
    if (!unlinked.res.ok) process.exit(1);
    linked = await lsiCall('lsi_link', '/suite/link', { code: createdBody.code, consent: true });
  }
  if (!linked.res.ok || linked.body.status !== 'linked') process.exit(1);
  const handoff = await lsiCall('lsi_handoff', '/suite/handoff', {
    subject: 'Staging handoff',
    summary: 'A staging handoff. Nothing is published.',
  });
  console.log(`receipt ${handoff.body.status === 'receipt' ? 'present' : 'missing'}`);
  if (!handoff.res.ok || handoff.body.status !== 'receipt') process.exit(1);
} else {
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
  replayHandoff = handoff;
}

const audit = await fetch(`${origin}/api/browser/rendered-audit`, {
  method: 'POST',
  headers: { authorization: session, 'content-type': 'application/json' },
  body: JSON.stringify({ url: 'https://example.com/' }),
});
const auditJson = await audit.json().catch(() => ({}));
console.log(`hosted_audit ${audit.status} ${auditJson.source || auditJson.code || 'no_source'} cited=${auditJson.cited === true ? 'yes' : 'no'}`);
if (audit.status !== 200 || auditJson.source !== 'hosted_api') process.exit(1);

await unlinkSuite(createdBody.id);
if (realLsi) {
  const unlinked = await lsiCall('lsi_unlink', '/suite/unlink', {});
  if (!unlinked.res.ok) process.exit(1);
  const refused = await lsiCall('unlinked_call', '/suite/handoff', {
    subject: 'Staging handoff',
    summary: 'A staging handoff. Nothing is published.',
  });
  if (refused.res.status !== 403) process.exit(1);
} else {
  const refused = await fetch(`${origin}/api/lsi/events`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'X-Luminara-Signature': await hmac(inbound, replayHandoff) },
    body: replayHandoff,
  });
  console.log(`unlinked_call ${refused.status}`);
  await refused.text();
  if (refused.status !== 403) process.exit(1);
}
console.log(realLsi ? 'suite_lsi_chain real ok' : 'suite_lsi_chain ok');
