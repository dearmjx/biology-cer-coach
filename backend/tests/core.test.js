import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  sanitizeStudentText,
  hashAdminPin,
  verifyAdminPin,
  signSessionToken,
  verifySessionToken,
} from '../middleware/security.js';
import {
  levenshteinDistance,
  computeEditRatio,
  jaccard3GramSimilarity,
  detectSimilarityClusters,
  evaluateQcFlags,
  computeTrafficLight,
  computeSpcStats,
} from '../services/qcEngine.js';
import { createApp } from '../app.js';
import { pushRowsToSheets } from '../services/sheetsBackup.js';

function startTestServer(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

async function api(baseUrl, path, { method = 'GET', body, token, adminToken } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['x-student-token'] = token;
  if (adminToken) headers.Authorization = `Bearer ${adminToken}`;
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* CSV or plain text */ }
  return { status: res.status, json, text, headers: res.headers };
}

test('OWASP LLM01 sanitizer strips zero-width & Unicode tag chars and enforces length cap', () => {
  const dirty = '  สวัสดี\u200B\u200D\uFEFF\u{E0041}\u{E0042}ชีววิทยา  ';
  assert.equal(sanitizeStudentText(dirty, 1500), 'สวัสดีชีววิทยา');
  assert.equal(sanitizeStudentText('ก'.repeat(2000), 1500).length, 1500);
});

test('Timing-safe scrypt PIN hashing and HMAC session tokens', () => {
  const hashed = hashAdminPin('2569');
  process.env.ADMIN_PIN_HASH = hashed;
  assert.equal(verifyAdminPin('2569'), true);
  assert.equal(verifyAdminPin('0000'), false);

  const tok = signSessionToken({ role: 'admin' }, 60);
  const parsed = verifySessionToken(tok);
  assert.equal(parsed?.role, 'admin');
  assert.equal(verifySessionToken(`${tok}tampered`), null);
});

test('Google Sheets webhook sends SHEETS_WEBHOOK_SECRET and detects Unauthorized JSON response', async () => {
  const prevUrl = process.env.SHEETS_WEBHOOK_URL;
  const prevSecret = process.env.SHEETS_WEBHOOK_SECRET;
  try {
    process.env.SHEETS_WEBHOOK_URL = 'https://script.google.com/macros/s/TEST_DEPLOY_123/exec';
    process.env.SHEETS_WEBHOOK_SECRET = '0123456789abcdef0123456789abcdef';

    let capturedBody = null;
    const okRes = await pushRowsToSheets([{ session_id: 'ses_test' }], {
      fetchImpl: async (_url, opts) => {
        capturedBody = JSON.parse(opts.body);
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, synced: 1 }) };
      },
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.secretConfigured, true);
    assert.equal(capturedBody.secret, '0123456789abcdef0123456789abcdef');
    assert.equal(capturedBody.records.length, 1);

    const rejectedRes = await pushRowsToSheets([{ session_id: 'ses_test' }], {
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: false, error: 'Unauthorized' }),
      }),
    });
    assert.equal(rejectedRes.ok, false);
    assert.equal(rejectedRes.error, 'Unauthorized');
    assert.equal(rejectedRes.syncedCount, 0);
  } finally {
    if (prevUrl === undefined) delete process.env.SHEETS_WEBHOOK_URL;
    else process.env.SHEETS_WEBHOOK_URL = prevUrl;
    if (prevSecret === undefined) delete process.env.SHEETS_WEBHOOK_SECRET;
    else process.env.SHEETS_WEBHOOK_SECRET = prevSecret;
  }
});

test('QC Engine: Levenshtein edit ratio, Thai 3-gram Jaccard clustering & SPC traffic lights', () => {
  assert.equal(levenshteinDistance('ป่าดิบชื้น', 'ป่าดิบชื้น'), 0);
  assert.equal(computeEditRatio('พื้นที่นี้เป็นป่าดิบชื้น', 'พื้นที่นี้เป็นป่าดิบชื้น'), 0);
  assert.ok(computeEditRatio('ป่าดิบชื้น', 'ไบโอมป่าเขตร้อนในภาคใต้เพราะมีน้ำฝนเฉลี่ยสูงกว่า 2000 มม. ต่อปี') > 0.7);

  const textA = 'พื้นที่นี้อยู่ในไบโอมป่าดิบชื้นในภาคใต้ของประเทศไทยเพราะมีฝนตกชุกตลอดปีและพบต้นยางนา ตะเคียน เฟิร์น มอส';
  const textB = 'พื้นที่นี้อยู่ในไบโอมป่าดิบชื้นในภาคใต้ของประเทศไทยเพราะมีฝนตกชุกตลอดปีและพบต้นยางนา ตะเคียน เฟิร์น';
  const textC = 'ไบโอมทุนดรามีอุณหภูมิต่ำมากและพื้นดินเป็นน้ำแข็งถาวรพบเฉพาะมอสและไลเคนในเขตขั้วโลกเหนือ';

  assert.ok(jaccard3GramSimilarity(textA, textB) >= 0.80);
  assert.ok(jaccard3GramSimilarity(textA, textC) < 0.30);

  const { bySession } = detectSimilarityClusters([
    { session_id: 's1', student_code: 'S1-01', text: textA },
    { session_id: 's2', student_code: 'S1-02', text: textB },
    { session_id: 's3', student_code: 'S1-03', text: textC },
  ]);
  assert.equal(bySession.get('s1').clusterId, 'DUP-01');
  assert.equal(bySession.get('s2').clusterId, 'DUP-01');
  assert.equal(bySession.get('s3').clusterId, null);

  const redFlags = evaluateQcFlags({ step1Sec: 30, pasteBlocked: 2, editRatio: 0.02, maxSimilarity: 0.91 });
  assert.deepEqual(redFlags, ['FLAG_FAST_S1', 'FLAG_PASTE', 'FLAG_NO_REV', 'FLAG_DUP']);
  assert.equal(computeTrafficLight(redFlags), 'red');
  assert.equal(computeTrafficLight(['FLAG_FAST_S1']), 'yellow');
  assert.equal(computeTrafficLight([]), 'green');

  const spc = computeSpcStats([60, 80, 100, 120]);
  assert.equal(spc.n, 4);
  assert.equal(spc.mean, 90);
});

test('End-to-End CAR Workflow: Student Auth, 2-Turn Guardrail, Peer Queue, AI Peer-Sim, Duplicate QC & Admin Console', async () => {
  process.env.ADMIN_PIN_HASH = hashAdminPin('2569');
  delete process.env.GEMINI_API_KEY; // Exercise deterministic Socratic offline mode

  const app = createApp({ dbPath: ':memory:', staleLockMs: 50 });
  const { server, baseUrl } = await startTestServer(app);

  try {
    // 1. Public active question strips cer_rubric spoilers
    const activeQ = await api(baseUrl, '/api/questions/active');
    assert.equal(activeQ.status, 200);
    assert.equal(activeQ.json.question.question_id, 'BIO4-92-Q1');
    assert.equal(activeQ.json.question.cer_rubric, undefined);

    // 2. Student A & Student B login (PDPA pseudonymized)
    const loginA = await api(baseUrl, '/api/students/login', {
      method: 'POST',
      body: { room: 'ม.4 วช1', studentNo: 1 },
    });
    assert.equal(loginA.status, 200);
    assert.equal(loginA.json.student.student_code, 'S1-01');
    const tokA = loginA.json.token;

    const loginB = await api(baseUrl, '/api/students/login', {
      method: 'POST',
      body: { room: 'ม.4 วช1', studentNo: 2 },
    });
    assert.equal(loginB.json.student.student_code, 'S1-02');
    const tokB = loginB.json.token;

    // 3. Human-first minimum 40 chars guardrail
    const shortRes = await api(baseUrl, '/api/coach', {
      method: 'POST',
      token: tokA,
      body: { draft: 'ป่าดิบชื้น' },
    });
    assert.equal(shortRes.status, 400);

    // 4. AI Socratic Coach: Turn 1 OK, Turn 2 OK, Turn 3 BLOCKED (429 in SQLite)
    const draftA = 'พื้นที่นี้น่าจะเป็นไบโอมป่าดิบชื้นในภาคใต้ของประเทศไทยเพราะมีต้นยางนา ตะเคียน เฟิร์น และมอสขึ้นหนาแน่น';
    const turn1 = await api(baseUrl, '/api/coach', { method: 'POST', token: tokA, body: { draft: draftA } });
    assert.equal(turn1.status, 200);
    assert.equal(turn1.json.turnNumber, 1);
    assert.equal(turn1.json.remainingTurns, 1);

    const turn2 = await api(baseUrl, '/api/coach', { method: 'POST', token: tokA, body: { draft: `${draftA} และฝนตกมาก` } });
    assert.equal(turn2.status, 200);
    assert.equal(turn2.json.turnNumber, 2);
    assert.equal(turn2.json.remainingTurns, 0);

    const turn3 = await api(baseUrl, '/api/coach', { method: 'POST', token: tokA, body: { draft: draftA } });
    assert.equal(turn3.status, 429);
    assert.equal(turn3.json.code, 'MAX_TURNS_EXCEEDED');

    // 5. Enqueue Student A with revised Draft 2, verify Student A cannot self-review & Draft 1 stayed locked
    const draftA2 = `${draftA} โดยมีปริมาณน้ำฝนเฉลี่ยสูงกว่า 2,000 มม. ต่อปีจากตารางในใบงาน`;
    const enqA = await api(baseUrl, '/api/peer/enqueue', {
      method: 'POST',
      token: tokA,
      body: { draft2: draftA2, draft2Action: 'revised', step1Sec: 110 },
    });
    assert.equal(enqA.status, 200);
    assert.equal(enqA.json.session.draft_1, draftA);
    assert.equal(enqA.json.session.draft_2, draftA2);
    assert.equal(enqA.json.session.draft2_action, 'revised');
    assert.ok(enqA.json.session.telemetry.edit_ratio_d1_d2 > 0.1);

    const selfPull = await api(baseUrl, '/api/peer/pull', {
      method: 'POST',
      token: tokA,
      body: { allowFallback: true },
    });
    assert.equal(selfPull.json.matched, false);

    // 6. Student B completes Turn 1, enqueues (keeping Draft 1 as Draft 2), pulls Student A's Draft 2 & submits critique
    const draftB = 'สรุปได้ว่าเป็นไบโอมป่าเขตร้อนแบบป่าดิบชื้นทางภาคใต้เพราะพบไม้ใบกว้างไม่ผลัดใบและสัตว์หลากหลายชนิด';
    await api(baseUrl, '/api/coach', { method: 'POST', token: tokB, body: { draft: draftB } });
    const enqB = await api(baseUrl, '/api/peer/enqueue', {
      method: 'POST',
      token: tokB,
      body: { draft2: draftB, draft2Action: 'kept_as_is', step1Sec: 95 },
    });
    assert.equal(enqB.json.session.draft2_action, 'kept_as_is');

    const pullB = await api(baseUrl, '/api/peer/pull', { method: 'POST', token: tokB, body: { allowFallback: false } });
    assert.equal(pullB.json.matched, true);
    assert.ok(pullB.json.item.anonymous_alias.startsWith('เพื่อนนิรนาม'));
    assert.equal(pullB.json.item.draft_2, draftA2);

    const critB = await api(baseUrl, '/api/peer/submit-critique', {
      method: 'POST',
      token: tokB,
      body: {
        queueId: pullB.json.item.queue_id,
        strength: 'เพื่อนระบุชื่อไบโอมและพืชเด่นจากใบงานได้ชัดเจนดีแล้ว',
        gap: 'ควรเพิ่มหลักฐานตัวเลขปริมาณน้ำฝนจากตารางและเหตุผลทางชีววิทยาที่ไม่ผลัดใบ',
        step2Sec: 60,
      },
    });
    assert.equal(critB.status, 200);

    // 7. Student A receives Human Peer critique
    const statusA = await api(baseUrl, '/api/peer/feedback-status?allowAiFallback=false', { token: tokA });
    assert.equal(statusA.json.ready, true);
    assert.equal(statusA.json.source, 'peer_human');

    // 8. Student B triggers 30s AI Peer-Simulator fallback (no human reviewed B yet)
    const statusB = await api(baseUrl, '/api/peer/feedback-status?allowAiFallback=true', { token: tokB });
    assert.equal(statusB.json.ready, true);
    assert.equal(statusB.json.source, 'ai_peer_sim');
    assert.ok(statusB.json.critique.strength.length > 5);

    // 9. Submit identical Final Drafts (Draft 3) for A and B to verify Duplicate Cluster >= 0.80 & isolated edit ratios
    const sharedFinal = 'พื้นที่นี้อยู่ในไบโอมป่าเขตร้อนแบบป่าดิบชื้นภาคใต้ของไทย อ้างอิงตารางปริมาณน้ำฝนสูงกว่า 2000 มม. ต่อปี และพืชเด่นยางนา ตะเคียน เฟิร์น มอส ไม่ผลัดใบเพราะความชื้นสูงตลอดปี';
    const finA = await api(baseUrl, '/api/sessions/final', {
      method: 'POST',
      token: tokA,
      body: { finalDraft: sharedFinal, step4Sec: 120 },
    });
    assert.equal(finA.status, 200);
    assert.ok(finA.json.session.telemetry.edit_ratio_d2_d3 > 0.1);

    const finB = await api(baseUrl, '/api/sessions/final', {
      method: 'POST',
      token: tokB,
      body: { finalDraft: sharedFinal, step4Sec: 120 },
    });
    assert.equal(finB.status, 200);
    assert.ok(finB.json.session.telemetry.qc_flags.includes('FLAG_DUP'));
    assert.equal(finB.json.session.telemetry.similarity_cluster_id, 'DUP-01');
    assert.equal(finB.json.session.telemetry.traffic_light, 'red');

    // 10. Teacher Admin login, CER 3-Level Rubric Scorer, 3x3 Transition Matrix, CSV/TSV & Sheets Sync
    const badAdmin = await api(baseUrl, '/api/admin/login', { method: 'POST', body: { pin: '9999' } });
    assert.equal(badAdmin.status, 401);

    const goodAdmin = await api(baseUrl, '/api/admin/login', { method: 'POST', body: { pin: '2569' } });
    assert.equal(goodAdmin.status, 200);
    const adminTok = goodAdmin.json.token;

    const scoreD1 = await api(baseUrl, '/api/admin/scores', {
      method: 'POST',
      adminToken: adminTok,
      body: {
        sessionId: finA.json.session.session_id,
        draftStage: 'draft_1',
        claimLevel: 2,
        evidenceLevel: 1,
        reasoningLevel: 1,
        overallLevel: 1,
      },
    });
    assert.equal(scoreD1.status, 200);

    const scoreD3 = await api(baseUrl, '/api/admin/scores', {
      method: 'POST',
      adminToken: adminTok,
      body: {
        sessionId: finA.json.session.session_id,
        draftStage: 'draft_3',
        claimLevel: 3,
        evidenceLevel: 3,
        reasoningLevel: 3,
        overallLevel: 3,
      },
    });
    assert.equal(scoreD3.status, 200);

    const overview = await api(baseUrl, '/api/admin/overview', { adminToken: adminTok });
    assert.equal(overview.status, 200);
    assert.equal(overview.json.funnel.completed, 2);
    assert.equal(Object.keys(overview.json.duplicateClusters).length, 1);
    assert.equal(overview.json.cerProgression.transitionMatrix.L1.L3, 1);
    assert.ok(overview.json.paorCycles.length >= 4);

    const csvRawRes = await fetch(`${baseUrl}/api/admin/export/csv`, {
      headers: { Authorization: `Bearer ${adminTok}` },
    });
    assert.equal(csvRawRes.status, 200);
    const csvBuf = Buffer.from(await csvRawRes.arrayBuffer());
    assert.deepEqual(Array.from(csvBuf.subarray(0, 3)), [0xef, 0xbb, 0xbf]);
    const csvText = csvBuf.subarray(3).toString('utf-8');
    assert.ok(csvText.startsWith('Record_ID,Room,Student_Code'));
    assert.ok(csvText.includes('Edit_D1_D2_AI'));

    const tsvRes = await api(baseUrl, '/api/admin/export/tsv', { adminToken: adminTok });
    assert.equal(tsvRes.status, 200);
    assert.ok(tsvRes.text.includes('Draft_1\tDraft_2\tDraft_3_Final'));

    const sheetsSync = await api(baseUrl, '/api/admin/sheets/sync', {
      method: 'POST',
      adminToken: adminTok,
      body: {},
    });
    assert.equal(sheetsSync.status, 200);
    assert.equal(sheetsSync.json.totalRecords, 2);
  } finally {
    server.close();
    app.locals.db.close();
  }
});
