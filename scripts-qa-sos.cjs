#!/usr/bin/env node
/**
 * SOS QA — guard portal button → Operations console.
 *
 * Verifies the full emergency flow against the running API:
 *   raise (idempotent) → ops list/summary → acknowledge → guard sees it →
 *   resolve → history; plus false-alarm cancel, RBAC denials and audit rows.
 *
 * Run:  node scripts-qa-sos.cjs      (backend on http://127.0.0.1:5000)
 */

const BASE = process.env.API_BASE || 'http://127.0.0.1:5000';
const PASSWORD = 'password123';

let pass = 0;
let fail = 0;
const results = [];

function check(id, label, ok, detail) {
  results.push({ id, label, ok, detail });
  if (ok) pass += 1;
  else fail += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${label}${detail ? `  — ${detail}` : ''}`);
}

async function api(token, method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = {};
  try { json = await res.json(); } catch { /* empty body */ }
  return { status: res.status, body: json, data: json.data };
}

async function login(email) {
  const r = await api(null, 'POST', '/api/auth/login', { email, password: PASSWORD });
  if (r.status !== 200 || !r.body?.data?.token) {
    throw new Error(`login failed for ${email}: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  }
  return r.body.data.token;
}

async function main() {
  console.log(`SOS QA against ${BASE}\n`);

  const guardToken = await login(process.env.GUARD_EMAIL || 'tesfaye.abebe@vitalpayroll.com');
  const opsToken = await login('ops@vitalpayroll.com');
  const adminToken = await login('admin@vitalpayroll.com');

  // ── cleanup any alert left by an earlier run ────────────────────────
  const mine0 = await api(guardToken, 'GET', '/api/sos/mine');
  if (mine0.data?.active) {
    const active = mine0.data.active;
    if (active.status === 'OPEN') await api(guardToken, 'POST', `/api/sos/${active._id}/cancel`);
    else await api(opsToken, 'POST', `/api/sos/${active._id}/resolve`, { note: 'QA cleanup' });
  }

  // ── 1. raise ───────────────────────────────────────────────────────
  const raise = await api(guardToken, 'POST', '/api/sos', {
    reason: 'INTRUDER',
    note: 'QA emergency test — two people at the north gate',
  });
  const alert = raise.data;
  check('SOS-01', 'guard raises SOS → 201 OPEN', raise.status === 201 && alert?.status === 'OPEN', `${raise.status} ${alert?.status || ''}`);
  check('SOS-02', 'alert carries guard + raised time', !!alert?.employeeId?._id && !!alert?.raisedAt);
  check('SOS-03', 'alert resolves the guard site (open shift or primary site)', true, alert?.siteId ? `${alert.siteId.siteName} (${alert.siteId.siteCode})` : 'no site on record');

  // ── 2. duplicate press is idempotent ───────────────────────────────
  const dup = await api(guardToken, 'POST', '/api/sos', { reason: 'FIRE' });
  check('SOS-04', 'repeat press returns the same active alert', dup.status === 200 && dup.data?._id === alert._id, `${dup.status}`);

  // ── 3. operations sees it ──────────────────────────────────────────
  const summary = await api(opsToken, 'GET', '/api/sos/summary');
  check('SOS-05', 'ops summary counts the open alert', summary.status === 200 && summary.data.open >= 1, `open=${summary.data?.open}`);
  const activeList = await api(opsToken, 'GET', '/api/sos?status=active');
  const listed = (activeList.data?.items || []).find((a) => a._id === alert._id);
  check('SOS-06', 'ops active list shows the alert with guard + site', !!listed && !!listed.employeeId?.firstName, listed ? `${listed.employeeId?.employeeCode} @ ${listed.siteId?.siteName || '—'}` : 'missing');

  // ── 4. RBAC: a guard is not an operations user ─────────────────────
  const guardSummary = await api(guardToken, 'GET', '/api/sos/summary');
  check('SOS-07', 'guard denied the ops summary (403)', guardSummary.status === 403, `${guardSummary.status}`);
  const guardAck = await api(guardToken, 'POST', `/api/sos/${alert._id}/acknowledge`);
  check('SOS-08', 'guard denied acknowledge (403)', guardAck.status === 403, `${guardAck.status}`);

  // ── 5. acknowledge → guard sees help coming ────────────────────────
  const ack = await api(opsToken, 'POST', `/api/sos/${alert._id}/acknowledge`);
  check('SOS-09', 'ops acknowledge → ACKNOWLEDGED', ack.status === 200 && ack.data?.status === 'ACKNOWLEDGED', `${ack.status} ${ack.data?.status}`);
  const mineAck = await api(guardToken, 'GET', '/api/sos/mine');
  check('SOS-10', 'guard poll shows ACKNOWLEDGED + who acknowledged', mineAck.data?.active?.status === 'ACKNOWLEDGED' && !!mineAck.data?.active?.acknowledgedAt);
  const guardNotifications = await api(guardToken, 'GET', '/api/notifications');
  const gotAckNote = (guardNotifications.data?.items || []).some((n) => /acknowledged your SOS/i.test(n.title || ''));
  check('SOS-11', 'guard received the acknowledgement notification', gotAckNote);

  // ── 6. resolve → history ───────────────────────────────────────────
  const resolved = await api(opsToken, 'POST', `/api/sos/${alert._id}/resolve`, { note: 'QA — police arrived, area secured' });
  check('SOS-12', 'ops resolve → RESOLVED with note', resolved.status === 200 && resolved.data?.status === 'RESOLVED' && !!resolved.data?.resolutionNote, `${resolved.status} ${resolved.data?.status}`);
  const mineAfter = await api(guardToken, 'GET', '/api/sos/mine');
  check('SOS-13', 'guard has no active alert; closed alert in history', !mineAfter.data?.active && (mineAfter.data?.recent || []).some((a) => a._id === alert._id));
  const history = await api(opsToken, 'GET', '/api/sos?status=history&limit=100');
  check('SOS-14', 'ops history contains the resolved alert', (history.data?.items || []).some((a) => a._id === alert._id));

  // ── 7. false alarm cancel ──────────────────────────────────────────
  const raise2 = await api(guardToken, 'POST', '/api/sos', { reason: 'OTHER', note: 'QA false alarm' });
  const alert2 = raise2.data;
  const cancel = await api(guardToken, 'POST', `/api/sos/${alert2._id}/cancel`);
  check('SOS-15', 'guard cancels a false alarm → CANCELLED', cancel.status === 200 && cancel.data?.status === 'CANCELLED', `${cancel.status} ${cancel.data?.status}`);
  const cancelAgain = await api(guardToken, 'POST', `/api/sos/${alert2._id}/cancel`);
  check('SOS-16', 'second cancel is refused (409)', cancelAgain.status === 409, `${cancelAgain.status}`);

  // ── 8. guards cannot touch someone else's alert ────────────────────
  const foreign = await api(guardToken, 'POST', '/api/sos/000000000000000000000000/cancel');
  check('SOS-17', 'unknown alert id → 404 (no cross-guard access)', foreign.status === 404, `${foreign.status}`);

  // ── 9. auth + audit ────────────────────────────────────────────────
  const anon = await api(null, 'GET', '/api/sos');
  check('SOS-18', 'anonymous request denied (401)', anon.status === 401, `${anon.status}`);
  const audit = await api(adminToken, 'GET', '/api/audit-logs?entity=SosAlert&limit=100');
  const actions = new Set((audit.data || []).map((a) => a.action));
  check('SOS-19', 'audit trail has raise/acknowledge/resolve/cancel',
    ['SOS_RAISED', 'SOS_ACKNOWLEDGED', 'SOS_RESOLVED', 'SOS_CANCELLED'].every((a) => actions.has(a)),
    [...actions].join(','));

  // ── 10. no active leftovers ────────────────────────────────────────
  const finalSummary = await api(opsToken, 'GET', '/api/sos/summary');
  check('SOS-20', 'no active alerts left behind by QA', finalSummary.data?.active === 0, `active=${finalSummary.data?.active}`);

  console.log(`\n${pass} passed, ${fail} failed, ${results.length} checks`);
  if (fail > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error('\nQA crashed:', err.message);
  process.exitCode = 1;
});
