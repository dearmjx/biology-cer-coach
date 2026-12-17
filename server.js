import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { sanitizeStudentText } from './backend/middleware/security.js';
import { runSocraticCoach, runAiPeerSimulator, resolveAiProvider } from './backend/services/geminiGuard.js';
import {
  computeEditRatio,
  detectSimilarityClusters,
  evaluateQcFlags,
  computeTrafficLight,
  computeSpcStats,
} from './backend/services/qcEngine.js';
import {
  backupSessionToSheets,
  isSheetsWebhookConfigured,
  isSheetsSecretConfigured,
  pushRowsToSheets,
} from './backend/services/sheetsBackup.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIREBASE_CONFIG = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'firebase-applet-config.json'), 'utf-8'),
);
const QUESTIONS_JSON_PATH = path.join(__dirname, 'research-config', 'questions.json');
const FRONTEND_DIST = path.join(__dirname, 'frontend', 'dist');

const TEACHER_EMAILS = new Set(
  (process.env.TEACHER_EMAILS || 'hatairat.mjinxin@gmail.com')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
);

const VALID_CYCLES = new Set(['Cycle 1', 'Cycle 2', 'Cycle 3']);
const STALE_LOCK_MS = 180_000;

const adminApp = getApps().length
  ? getApps()[0]
  : initializeApp({ projectId: FIREBASE_CONFIG.projectId });
const adminAuth = getAuth(adminApp);
const db = getFirestore(adminApp, FIREBASE_CONFIG.firestoreDatabaseId);

const app = express();
app.set('trust proxy', 1);

app.use(cors({ origin: true, credentials: true }));
app.use(helmet({
  crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", 'https://apis.google.com', 'https://*.firebaseapp.com'],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com'],
      imgSrc: ["'self'", 'data:', 'blob:', 'https://*.googleusercontent.com'],
      connectSrc: [
        "'self'",
        'https://*.googleapis.com',
        'https://*.firebaseapp.com',
        'https://firestore.googleapis.com',
        'https://identitytoolkit.googleapis.com',
        'https://securetoken.googleapis.com',
      ],
      frameSrc: ["'self'", 'https://*.firebaseapp.com', 'https://accounts.google.com'],
    },
  },
}));
app.use(express.json({ limit: '200kb' }));

const apiLimiter = rateLimit({ windowMs: 60 * 1000, max: 180, standardHeaders: true, legacyHeaders: false });
const aiCoachLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 6,
  message: { error: 'เรียกโค้ช AI ถี่เกินไป กรุณารอสักครู่แล้วลองใหม่' },
});
app.use('/api', apiLimiter);

function csvCell(value) {
  const str = String(value ?? '').replace(/\r?\n/g, ' ');
  return `"${str.replace(/"/g, '""')}"`;
}

function tsvCell(value) {
  return String(value ?? '').replace(/[\t\r\n]+/g, ' ').trim();
}

function validateQuestionObject(q) {
  const errors = [];
  if (!q || typeof q !== 'object') return ['Question must be an object'];
  for (const field of ['question_id', 'cycle', 'sub_unit', 'is_active', 'scenario', 'prompt_text', 'cer_rubric', 'peer_quick_chips']) {
    if (q[field] === undefined || q[field] === null) errors.push(`Missing required field: ${field}`);
  }
  if (!VALID_CYCLES.has(q.cycle)) errors.push('cycle must be Cycle 1, Cycle 2, or Cycle 3');
  if (typeof q.is_active !== 'boolean') errors.push('is_active must be boolean');
  if (!q.cer_rubric || typeof q.cer_rubric !== 'object') errors.push('cer_rubric must be an object');
  if (!Array.isArray(q.peer_quick_chips)) errors.push('peer_quick_chips must be an array');
  return errors;
}

// =========================================================================
// ZERO-HARDCODE QUESTION SEEDER (research-config/questions.json -> Firestore)
// =========================================================================
let unitMeta = { unit: 'หน่วยที่ 9 ระบบนิเวศและประชากร (ชีววิทยา 2 ม.4)', cycles: ['Cycle 1', 'Cycle 2', 'Cycle 3'] };
let questionsSeeded = false;

async function ensureQuestionsSeeded() {
  if (questionsSeeded) return;
  const raw = JSON.parse(fs.readFileSync(QUESTIONS_JSON_PATH, 'utf-8'));
  if (raw.unit) unitMeta.unit = raw.unit;
  if (Array.isArray(raw.cycles)) unitMeta.cycles = raw.cycles;

  const snap = await db.collection('questions').limit(1).get();
  if (snap.empty && Array.isArray(raw.questions)) {
    const batch = db.batch();
    for (const q of raw.questions) {
      const { cer_rubric: rubric, ...publicQ } = q;
      batch.set(db.collection('questions').doc(q.question_id), {
        ...publicQ,
        updated_at: new Date().toISOString(),
      });
      batch.set(db.collection('questionRubrics').doc(q.question_id), {
        question_id: q.question_id,
        ...(rubric || {}),
        updated_at: new Date().toISOString(),
      });
    }
    await batch.commit();
  }
  questionsSeeded = true;
}

async function getActiveQuestion({ includeRubric = false } = {}) {
  await ensureQuestionsSeeded();
  const activeSnap = await db.collection('questions').where('is_active', '==', true).limit(1).get();
  let qDoc = activeSnap.docs[0];
  if (!qDoc) {
    const firstSnap = await db.collection('questions').limit(1).get();
    qDoc = firstSnap.docs[0];
  }
  if (!qDoc) return null;
  const qData = qDoc.data();
  if (!includeRubric) return qData;
  const rubDoc = await db.collection('questionRubrics').doc(qData.question_id).get();
  return { ...qData, cer_rubric: rubDoc.exists ? rubDoc.data() : {} };
}

// =========================================================================
// FIREBASE ADMIN AUTH MIDDLEWARE (ID Token Verification)
// =========================================================================
async function verifyBearerToken(req) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  if (!token) return null;
  try {
    return await adminAuth.verifyIdToken(token);
  } catch {
    return null;
  }
}

async function requireAuth(req, res, next) {
  const decoded = await verifyBearerToken(req);
  if (!decoded) {
    return res.status(401).json({ error: 'กรุณาลงชื่อเข้าใช้ด้วยบัญชี Google ก่อนใช้งาน' });
  }
  req.user = decoded;
  return next();
}

async function isTeacherUser(decoded) {
  if (!decoded) return false;
  if (decoded.email && TEACHER_EMAILS.has(decoded.email.toLowerCase())) return true;
  const profile = await db.collection('users').doc(decoded.uid).get();
  return profile.exists && profile.data()?.role === 'teacher';
}

async function requireTeacher(req, res, next) {
  const decoded = await verifyBearerToken(req);
  if (!decoded) return res.status(401).json({ error: 'กรุณาลงชื่อเข้าใช้ด้วยบัญชี Google ก่อน' });
  const ok = await isTeacherUser(decoded);
  if (!ok) return res.status(403).json({ error: 'บัญชีนี้ไม่มีสิทธิ์เข้าถึงหน้าสำหรับครูผู้สอน' });
  req.user = decoded;
  return next();
}

async function getOrCreateUserProfile(uid, email, overrides = null) {
  const ref = db.collection('users').doc(uid);
  const snap = await ref.get();
  const isTeacher = Boolean(email && TEACHER_EMAILS.has(email.toLowerCase()));
  if (snap.exists && !overrides) {
    const existing = snap.data();
    if (isTeacher && existing.role !== 'teacher') {
      await ref.update({ role: 'teacher', updated_at: new Date().toISOString() });
      return { ...existing, role: 'teacher' };
    }
    return existing;
  }
  const room = overrides?.room || snap.data()?.room || 'ม.4 วช1';
  const studentNo = overrides?.studentNo || snap.data()?.student_no || 1;
  const prefix = room.includes('2') ? 'S2' : 'S1';
  const studentCode = `${prefix}-${String(studentNo).padStart(2, '0')}`;
  const role = isTeacher ? 'teacher' : (snap.data()?.role || 'student');
  const profile = {
    uid,
    room,
    student_no: studentNo,
    student_code: studentCode,
    role,
    updated_at: new Date().toISOString(),
  };
  await ref.set(profile, { merge: true });
  return profile;
}

async function getOrCreateSession(profile, questionId) {
  const sessionId = `${profile.uid}_${questionId}`;
  const ref = db.collection('sessions').doc(sessionId);
  const snap = await ref.get();
  if (snap.exists) {
    // Keep student_code/room synced if student changed room/number
    const data = snap.data();
    if (data.student_code !== profile.student_code || data.room !== profile.room) {
      await ref.update({
        student_code: profile.student_code,
        room: profile.room,
        student_no: profile.student_no,
        updated_at: new Date().toISOString(),
      });
      return { ...data, student_code: profile.student_code, room: profile.room, student_no: profile.student_no };
    }
    return data;
  }

  const nowIso = new Date().toISOString();
  const fresh = {
    session_id: sessionId,
    ownerId: profile.uid,
    student_code: profile.student_code,
    room: profile.room,
    student_no: profile.student_no,
    question_id: questionId,
    draft_1: '',
    draft_1_locked_at: null,
    draft_2: '',
    draft2_action: 'pending',
    ai_chat_log: [],
    ai_turns: 0,
    peer_target_session_id: null,
    critique_given: null,
    critique_received: null,
    critique_source: 'pending',
    final_draft: '',
    step_timestamps: { step1_start: nowIso },
    current_step: 1,
    paper_synced: false,
    sheets_synced_at: null,
    completed_at: null,
    cer_scores: {},
    telemetry: {
      paste_blocked: 0,
      tab_blur_count: 0,
      total_blur_sec: 0,
      step_durations: {},
      edit_ratio_d1_d2: 0,
      edit_ratio_d2_d3: 0,
      edit_distance_ratio: 0,
      max_similarity_score: 0,
      similarity_cluster_id: null,
      qc_flags: [],
      traffic_light: 'green',
    },
    updated_at: nowIso,
  };
  await ref.set(fresh);
  return fresh;
}

async function recomputeQuestionQc(questionId) {
  const snap = await db.collection('sessions').where('question_id', '==', questionId).get();
  const docs = snap.docs.map((d) => ({ ref: d.ref, data: d.data() }));
  const submissions = docs.map(({ data: r }) => ({
    session_id: r.session_id,
    student_code: r.student_code,
    text:
      (r.final_draft && r.final_draft.trim().length >= 30)
        ? r.final_draft
        : ((r.draft_2 && r.draft_2.trim().length >= 30) ? r.draft_2 : (r.draft_1 || '')),
  }));
  const { bySession } = detectSimilarityClusters(submissions, 0.80);

  const batch = db.batch();
  for (const { ref, data: r } of docs) {
    const tel = r.telemetry || {};
    const durations = tel.step_durations || {};
    const d1 = r.draft_1 || '';
    const d2 = (r.draft_2 && r.draft_2.trim().length > 0) ? r.draft_2 : d1;
    const hasDraft2 = Boolean(r.draft_2 && r.draft_2.trim().length > 0);
    const hasFinal = Boolean(r.completed_at && (r.final_draft || '').trim().length > 0);

    const ratioD1D2 = hasDraft2 ? computeEditRatio(d1, d2) : 0;
    const ratioD2D3 = hasFinal ? computeEditRatio(d2, r.final_draft) : 0;
    const ratioTotal = hasFinal ? computeEditRatio(d1, r.final_draft) : 0;
    const simInfo = bySession.get(r.session_id) || { maxSimilarity: 0, clusterId: null };

    const flags = evaluateQcFlags({
      step1Sec: durations.step1,
      step2Sec: durations.step2,
      pasteBlocked: tel.paste_blocked || 0,
      tabBlurCount: tel.tab_blur_count || 0,
      totalBlurSec: tel.total_blur_sec || 0,
      editRatio: hasFinal ? ratioTotal : undefined,
      maxSimilarity: simInfo.maxSimilarity,
    });
    const light = computeTrafficLight(flags);

    batch.update(ref, {
      'telemetry.edit_ratio_d1_d2': ratioD1D2,
      'telemetry.edit_ratio_d2_d3': ratioD2D3,
      'telemetry.edit_distance_ratio': ratioTotal,
      'telemetry.max_similarity_score': simInfo.maxSimilarity,
      'telemetry.similarity_cluster_id': simInfo.clusterId,
      'telemetry.qc_flags': flags,
      'telemetry.traffic_light': light,
      updated_at: new Date().toISOString(),
    });
  }
  await batch.commit();
}

async function buildSheetsRows(questionId = '') {
  const qSnap = await db.collection('questions').get();
  const qMap = Object.fromEntries(qSnap.docs.map((d) => [d.id, d.data()]));

  const snap = questionId
    ? await db.collection('sessions').where('question_id', '==', questionId).get()
    : await db.collection('sessions').get();

  return snap.docs.map((d) => {
    const r = d.data();
    const qu = qMap[r.question_id] || {};
    const tel = r.telemetry || {};
    const dur = tel.step_durations || {};
    const scores = r.cer_scores || {};
    return {
      session_id: r.session_id,
      room: r.room,
      student_code: r.student_code,
      cycle: qu.cycle || '',
      sub_unit: qu.sub_unit || '',
      question_id: r.question_id,
      current_step: r.current_step,
      ai_turns: r.ai_turns || 0,
      draft_1: r.draft_1 || '',
      draft2_action: r.draft2_action || 'pending',
      draft_2: r.draft_2 || '',
      draft_3: r.final_draft || '',
      edit_ratio_d1_d2: tel.edit_ratio_d1_d2 || 0,
      edit_ratio_d2_d3: tel.edit_ratio_d2_d3 || 0,
      edit_distance_ratio: tel.edit_distance_ratio || 0,
      critique_source: r.critique_source || 'pending',
      peer_strength: r.critique_received?.strength || '',
      peer_gap: r.critique_received?.gap || '',
      paper_synced: Boolean(r.paper_synced),
      traffic_light: tel.traffic_light || 'green',
      qc_flags: (tel.qc_flags || []).join(', '),
      paste_blocked: tel.paste_blocked || 0,
      tab_blur_count: tel.tab_blur_count || 0,
      step1_sec: dur.step1 ?? '',
      step2_sec: dur.step2 ?? '',
      step4_sec: dur.step4 ?? '',
      max_similarity_score: tel.max_similarity_score || 0,
      similarity_cluster_id: tel.similarity_cluster_id || '',
      d1_cer_level: scores.draft_1?.overall_level ?? '',
      d2_cer_level: scores.draft_2?.overall_level ?? '',
      d3_cer_level: scores.draft_3?.overall_level ?? '',
      completed_at: r.completed_at || '',
    };
  });
}

// =========================================================================
// 1. PUBLIC HEALTH & ZERO-HARDCODE ACTIVE QUESTION
// =========================================================================
app.get('/api/health', async (_req, res) => {
  try {
    const active = await getActiveQuestion();
    res.json({
      status: 'ok',
      activeQuestionId: active?.question_id || null,
      aiProvider: resolveAiProvider(),
      sheetsWebhookConfigured: isSheetsWebhookConfigured(),
      sheetsSecretConfigured: isSheetsSecretConfigured(),
    });
  } catch (err) {
    res.status(500).json({ status: 'error', error: err.message });
  }
});

app.get('/api/questions/active', async (_req, res) => {
  try {
    const active = await getActiveQuestion({ includeRubric: false });
    res.json({ unit: unitMeta.unit, cycles: unitMeta.cycles, question: active });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// =========================================================================
// 2. AUTHENTICATED STUDENT SESSION & 3-DRAFT PIPELINE
// =========================================================================
app.get('/api/sessions/me', async (req, res) => {
  try {
    const decoded = await verifyBearerToken(req);
    if (!decoded) return res.json({ authenticated: false });
    const active = await getActiveQuestion({ includeRubric: false });
    const profile = await getOrCreateUserProfile(decoded.uid, decoded.email);
    const session = active ? await getOrCreateSession(profile, active.question_id) : null;
    return res.json({
      authenticated: true,
      isTeacher: profile.role === 'teacher',
      student: profile,
      session,
      question: active,
      unit: unitMeta.unit,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

app.post('/api/students/profile', requireAuth, async (req, res) => {
  try {
    const room = sanitizeStudentText(req.body?.room || '', 40);
    const studentNo = Number(req.body?.studentNo);
    if (!room || !Number.isInteger(studentNo) || studentNo < 1 || studentNo > 60) {
      return res.status(400).json({ error: 'กรุณาเลือกห้องเรียนและเลขที่ (1–60) ให้ถูกต้อง' });
    }
    const active = await getActiveQuestion({ includeRubric: false });
    const profile = await getOrCreateUserProfile(req.user.uid, req.user.email, { room, studentNo });
    const session = await getOrCreateSession(profile, active.question_id);
    return res.json({
      student: profile,
      isTeacher: profile.role === 'teacher',
      session,
      question: active,
      unit: unitMeta.unit,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

app.post('/api/sessions/draft', requireAuth, async (req, res) => {
  try {
    const active = await getActiveQuestion();
    const profile = await getOrCreateUserProfile(req.user.uid, req.user.email);
    const session = await getOrCreateSession(profile, active.question_id);
    const cleanDraft = sanitizeStudentText(req.body?.draft || '', 1500);
    const field = session.draft_1_locked_at ? 'draft_2' : 'draft_1';
    await db.collection('sessions').doc(session.session_id).update({
      [field]: cleanDraft,
      updated_at: new Date().toISOString(),
    });
    res.json({ ok: true, length: cleanDraft.length, target: field });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/coach', requireAuth, aiCoachLimiter, async (req, res) => {
  try {
    const clean = sanitizeStudentText(req.body?.draft || '', 1500);
    if (clean.length < 40) {
      return res.status(400).json({ error: 'กรุณาเขียนคำตอบอย่างน้อย 40 ตัวอักษร' });
    }
    const questionConfig = await getActiveQuestion({ includeRubric: true });
    const profile = await getOrCreateUserProfile(req.user.uid, req.user.email);
    const session = await getOrCreateSession(profile, questionConfig.question_id);

    if ((session.ai_turns || 0) >= 2) {
      return res.status(429).json({
        error: 'ครบโควตาการปรึกษาโค้ช AI สูงสุด 2 รอบแล้ว กรุณาเลือกบันทึก Draft 2 เพื่อไปขั้นวิจารณ์เพื่อน',
        code: 'MAX_TURNS_EXCEEDED',
      });
    }

    const nextTurn = (session.ai_turns || 0) + 1;
    const priorLog = Array.isArray(session.ai_chat_log) ? session.ai_chat_log : [];

    const feedback = await runSocraticCoach({
      studentCode: profile.student_code,
      questionConfig,
      studentDraft: clean,
      turnNumber: nextTurn,
      previousHistory: priorLog,
    });

    const nowIso = new Date().toISOString();
    const updatedLog = [
      ...priorLog,
      { turn: nextTurn, student_draft_snapshot: clean, coach_reply: feedback, timestamp: nowIso },
    ];

    const patch = nextTurn === 1
      ? { draft_1: clean, draft_1_locked_at: nowIso, draft_2: clean, ai_chat_log: updatedLog, ai_turns: nextTurn, updated_at: nowIso }
      : { draft_2: clean, ai_chat_log: updatedLog, ai_turns: nextTurn, updated_at: nowIso };

    const ref = db.collection('sessions').doc(session.session_id);
    await ref.update(patch);
    const updated = (await ref.get()).data();

    return res.json({
      turnNumber: nextTurn,
      remainingTurns: Math.max(0, 2 - nextTurn),
      feedback,
      chatLog: updatedLog,
      session: updated,
    });
  } catch (err) {
    const status = err.message === 'MAX_TURNS_EXCEEDED' ? 429 : 500;
    return res.status(status).json({ error: err.message });
  }
});

// =========================================================================
// 3. DEADLOCK-FREE ROLLING FIFO PEER QUEUE + AI PEER-SIMULATOR (FIRESTORE)
// =========================================================================
app.post('/api/peer/enqueue', requireAuth, async (req, res) => {
  try {
    const active = await getActiveQuestion();
    const profile = await getOrCreateUserProfile(req.user.uid, req.user.email);
    const session = await getOrCreateSession(profile, active.question_id);

    if ((session.ai_turns || 0) < 1) {
      return res.status(400).json({ error: 'กรุณาส่งร่างแรก (Draft 1) ให้โค้ช AI อย่างน้อย 1 รอบก่อนเข้าขั้นวิจารณ์เพื่อน' });
    }

    const lockedDraft1 = session.draft_1 || '';
    const requestedAction = req.body?.draft2Action === 'kept_as_is' ? 'kept_as_is' : 'revised';
    const candidateDraft2 = sanitizeStudentText(req.body?.draft2 ?? session.draft_2 ?? lockedDraft1, 1500);
    if (candidateDraft2.length < 40) {
      return res.status(400).json({ error: 'Draft 2 ต้องมีอย่างน้อย 40 ตัวอักษร' });
    }

    const finalDraft2 = requestedAction === 'kept_as_is' ? lockedDraft1 : candidateDraft2;
    const effectiveAction = finalDraft2.trim() === lockedDraft1.trim() ? 'kept_as_is' : 'revised';
    const nowIso = new Date().toISOString();
    const step1Sec = Number(req.body?.step1Sec);

    const ref = db.collection('sessions').doc(session.session_id);
    const updatePayload = {
      draft_2: finalDraft2,
      draft2_action: effectiveAction,
      current_step: Math.max(session.current_step || 1, 2),
      'step_timestamps.draft2_locked_at': session.step_timestamps?.draft2_locked_at || nowIso,
      'step_timestamps.step2_start': session.step_timestamps?.step2_start || nowIso,
      updated_at: nowIso,
    };
    if (Number.isFinite(step1Sec) && step1Sec >= 0) {
      updatePayload['telemetry.step_durations.step1'] = Math.round(step1Sec);
    }
    await ref.update(updatePayload);

    // Enqueue idempotently in peerQueue/{session_id}
    const qRef = db.collection('peerQueue').doc(session.session_id);
    const qSnap = await qRef.get();
    if (!qSnap.exists) {
      await qRef.set({
        session_id: session.session_id,
        author_uid: req.user.uid,
        question_id: active.question_id,
        status: 'waiting',
        reviewer_uid: null,
        locked_at: null,
        enqueued_at: Date.now(),
        review_count: 0,
        draft_1: lockedDraft1,
        draft_2: finalDraft2,
      });
    } else {
      await qRef.update({ draft_2: finalDraft2 });
    }

    await recomputeQuestionQc(active.question_id);
    const updated = (await ref.get()).data();
    const qAll = await db.collection('peerQueue').where('question_id', '==', active.question_id).get();
    const queueStats = { waiting: 0, locked: 0, completed: 0 };
    qAll.docs.forEach((d) => {
      const st = d.data().status;
      if (queueStats[st] !== undefined) queueStats[st]++;
    });
    res.json({ session: updated, queueStats });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/peer/pull', requireAuth, async (req, res) => {
  try {
    const active = await getActiveQuestion();
    const allowFallback = Boolean(req.body?.allowFallback);
    const reviewerUid = req.user.uid;
    const now = Date.now();

    const matched = await db.runTransaction(async (tx) => {
      const qSnap = await tx.get(
        db.collection('peerQueue').where('question_id', '==', active.question_id),
      );
      const items = qSnap.docs.map((d) => ({ ref: d.ref, id: d.id, ...d.data() }));

      // Release stale locks (> 180s)
      for (const item of items) {
        if (item.status === 'locked' && item.locked_at && (now - item.locked_at) > STALE_LOCK_MS) {
          tx.update(item.ref, { status: 'waiting', reviewer_uid: null, locked_at: null });
          item.status = 'waiting';
          item.reviewer_uid = null;
        }
      }

      // Idempotent existing lock
      const existing = items.find((i) => i.status === 'locked' && i.reviewer_uid === reviewerUid);
      if (existing) return existing;

      // Oldest waiting (not self)
      const waiting = items
        .filter((i) => i.status === 'waiting' && i.author_uid !== reviewerUid)
        .sort((a, b) => a.enqueued_at - b.enqueued_at);

      let chosen = waiting[0] || null;
      if (!chosen && allowFallback) {
        const fallbacks = items
          .filter((i) => i.status === 'completed' && i.review_count === 1 && i.author_uid !== reviewerUid && i.reviewer_uid !== reviewerUid)
          .sort((a, b) => a.enqueued_at - b.enqueued_at);
        chosen = fallbacks[0] || null;
      }
      if (!chosen) return null;

      tx.update(chosen.ref, { status: 'locked', reviewer_uid: reviewerUid, locked_at: now });
      return chosen;
    });

    const qAll = await db.collection('peerQueue').where('question_id', '==', active.question_id).get();
    const queueStats = { waiting: 0, locked: 0, completed: 0 };
    qAll.docs.forEach((d) => {
      const st = d.data().status;
      if (queueStats[st] !== undefined) queueStats[st]++;
    });

    if (!matched) return res.json({ matched: false, queueStats });
    return res.json({
      matched: true,
      queueStats,
      item: {
        queue_id: matched.session_id,
        session_id: matched.session_id,
        draft_1: matched.draft_1,
        draft_2: matched.draft_2 || matched.draft_1,
        anonymous_alias: `เพื่อนนิรนาม #${matched.session_id.slice(-4).toUpperCase()}`,
      },
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

app.post('/api/peer/submit-critique', requireAuth, async (req, res) => {
  try {
    const active = await getActiveQuestion();
    const profile = await getOrCreateUserProfile(req.user.uid, req.user.email);
    const reviewerSession = await getOrCreateSession(profile, active.question_id);

    const queueId = sanitizeStudentText(String(req.body?.queueId || ''), 128);
    const strength = sanitizeStudentText(req.body?.strength || '', 600);
    const gap = sanitizeStudentText(req.body?.gap || '', 600);
    const selectedChips = Array.isArray(req.body?.selectedChips)
      ? req.body.selectedChips.map((c) => sanitizeStudentText(c, 200)).filter(Boolean).slice(0, 5)
      : [];

    if (!queueId) return res.status(400).json({ error: 'ไม่พบรหัสคิวงานของเพื่อน' });
    if (strength.length < 10 || gap.length < 10) {
      return res.status(400).json({ error: 'กรุณาเขียนทั้งจุดเด่นและข้อเสนอแนะอย่างน้อยช่องละ 10 ตัวอักษร' });
    }

    const nowIso = new Date().toISOString();
    const critiquePayload = { strength, gap, selected_chips: selectedChips, source: 'peer_human', submitted_at: nowIso };
    const step2Sec = Number(req.body?.step2Sec);

    await db.runTransaction(async (tx) => {
      const qRef = db.collection('peerQueue').doc(queueId);
      const qSnap = await tx.get(qRef);
      if (!qSnap.exists) throw new Error('QUEUE_ITEM_NOT_FOUND');
      const row = qSnap.data();
      if (row.author_uid === req.user.uid) throw new Error('SELF_REVIEW_FORBIDDEN');

      const authorSesRef = db.collection('sessions').doc(row.session_id);
      const authorSes = await tx.get(authorSesRef);
      const revSesRef = db.collection('sessions').doc(reviewerSession.session_id);

      tx.update(qRef, {
        status: 'completed',
        review_count: (row.review_count || 0) + 1,
        locked_at: null,
      });

      if (authorSes.exists) {
        const src = authorSes.data().critique_source;
        if (src === 'pending' || src === 'ai_peer_sim') {
          tx.update(authorSesRef, {
            critique_received: critiquePayload,
            critique_source: 'peer_human',
            updated_at: nowIso,
          });
        }
      }

      const revPatch = {
        peer_target_session_id: row.session_id,
        critique_given: critiquePayload,
        current_step: Math.max(reviewerSession.current_step || 1, 3),
        'step_timestamps.step3_start': reviewerSession.step_timestamps?.step3_start || nowIso,
        updated_at: nowIso,
      };
      if (Number.isFinite(step2Sec) && step2Sec >= 0) {
        revPatch['telemetry.step_durations.step2'] = Math.round(step2Sec);
      }
      tx.update(revSesRef, revPatch);
    });

    await recomputeQuestionQc(active.question_id);
    const updated = (await db.collection('sessions').doc(reviewerSession.session_id).get()).data();
    return res.json({ ok: true, session: updated });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

app.get('/api/peer/feedback-status', requireAuth, async (req, res) => {
  try {
    const questionConfig = await getActiveQuestion({ includeRubric: true });
    const profile = await getOrCreateUserProfile(req.user.uid, req.user.email);
    const session = await getOrCreateSession(profile, questionConfig.question_id);

    if (session.critique_received && session.critique_source !== 'pending') {
      return res.json({ ready: true, source: session.critique_source, critique: session.critique_received });
    }

    if (req.query.allowAiFallback !== 'true') {
      return res.json({ ready: false, source: 'pending', critique: null });
    }

    const simulated = await runAiPeerSimulator({
      studentCode: profile.student_code,
      questionConfig,
      studentDraft: (session.draft_2 && session.draft_2.trim()) ? session.draft_2 : (session.draft_1 || ''),
    });

    const ref = db.collection('sessions').doc(session.session_id);
    await ref.update({
      critique_received: simulated,
      critique_source: 'ai_peer_sim',
      updated_at: new Date().toISOString(),
    });
    return res.json({ ready: true, source: 'ai_peer_sim', critique: simulated });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// =========================================================================
// 4. STEP 4 — SPLIT-VIEW DRAFT 3, PAPER SYNC & TELEMETRY
// =========================================================================
app.post('/api/sessions/step', requireAuth, async (req, res) => {
  try {
    const active = await getActiveQuestion();
    const profile = await getOrCreateUserProfile(req.user.uid, req.user.email);
    const session = await getOrCreateSession(profile, active.question_id);
    const targetStep = Number(req.body?.step);
    if (![1, 2, 3, 4].includes(targetStep)) return res.status(400).json({ error: 'Invalid step' });

    const nowIso = new Date().toISOString();
    const ref = db.collection('sessions').doc(session.session_id);
    await ref.update({
      current_step: Math.max(session.current_step || 1, targetStep),
      [`step_timestamps.step${targetStep}_start`]: session.step_timestamps?.[`step${targetStep}_start`] || nowIso,
      updated_at: nowIso,
    });
    res.json({ session: (await ref.get()).data() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/sessions/final', requireAuth, async (req, res) => {
  try {
    const active = await getActiveQuestion();
    const profile = await getOrCreateUserProfile(req.user.uid, req.user.email);
    const session = await getOrCreateSession(profile, active.question_id);

    const finalDraft = sanitizeStudentText(req.body?.finalDraft || '', 2000);
    if (finalDraft.length < 40) {
      return res.status(400).json({ error: 'กรุณาเขียนคำตอบ Draft 3 (ฉบับปรับปรุง) อย่างน้อย 40 ตัวอักษร' });
    }

    const nowIso = new Date().toISOString();
    const step4Sec = Number(req.body?.step4Sec);
    const ref = db.collection('sessions').doc(session.session_id);
    const patch = {
      final_draft: finalDraft,
      current_step: 4,
      'step_timestamps.completed_at': nowIso,
      completed_at: nowIso,
      updated_at: nowIso,
    };
    if (Number.isFinite(step4Sec) && step4Sec >= 0) {
      patch['telemetry.step_durations.step4'] = Math.round(step4Sec);
    }
    await ref.update(patch);
    await recomputeQuestionQc(active.question_id);

    const updated = (await ref.get()).data();
    const rows = await buildSheetsRows(active.question_id);
    const mine = rows.find((r) => r.session_id === updated.session_id);
    if (mine) {
      backupSessionToSheets(mine)
        .then((r) => {
          if (r?.ok) ref.update({ sheets_synced_at: new Date().toISOString() }).catch(() => {});
        })
        .catch(() => {});
    }

    res.json({ session: updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/sessions/paper-sync', requireAuth, async (req, res) => {
  try {
    const active = await getActiveQuestion();
    const profile = await getOrCreateUserProfile(req.user.uid, req.user.email);
    const session = await getOrCreateSession(profile, active.question_id);
    const ref = db.collection('sessions').doc(session.session_id);
    await ref.update({ paper_synced: true, updated_at: new Date().toISOString() });
    res.json({ session: (await ref.get()).data() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/telemetry/beacon', requireAuth, async (req, res) => {
  try {
    const active = await getActiveQuestion();
    const profile = await getOrCreateUserProfile(req.user.uid, req.user.email);
    const session = await getOrCreateSession(profile, active.question_id);
    const tel = session.telemetry || {};

    const pasteBlocked = Math.max(tel.paste_blocked || 0, Math.min(500, Number(req.body?.pasteBlocked || 0)));
    const tabBlurCount = Math.max(tel.tab_blur_count || 0, Math.min(500, Number(req.body?.tabBlurCount || 0)));
    const totalBlurSec = Math.max(tel.total_blur_sec || 0, Math.min(3600, Number(req.body?.totalBlurSec || 0)));

    const ref = db.collection('sessions').doc(session.session_id);
    await ref.update({
      'telemetry.paste_blocked': pasteBlocked,
      'telemetry.tab_blur_count': tabBlurCount,
      'telemetry.total_blur_sec': totalBlurSec,
      updated_at: new Date().toISOString(),
    });
    await recomputeQuestionQc(active.question_id);
    const refreshed = (await ref.get()).data();
    res.json({
      ok: true,
      qc_flags: refreshed.telemetry?.qc_flags || [],
      traffic_light: refreshed.telemetry?.traffic_light || 'green',
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// =========================================================================
// 5. TEACHER / PROFESSOR iPAD CONSOLE (FIREBASE AUTH ROLE-GATED)
// =========================================================================
app.get('/api/admin/me', async (req, res) => {
  const decoded = await verifyBearerToken(req);
  if (!decoded) return res.json({ authenticated: false, isTeacher: false });
  const ok = await isTeacherUser(decoded);
  return res.json({ authenticated: true, isTeacher: ok, email: decoded.email || null });
});

app.get('/api/admin/overview', requireTeacher, async (req, res) => {
  try {
    await ensureQuestionsSeeded();
    const active = await getActiveQuestion();
    const questionId = sanitizeStudentText(req.query.questionId || active?.question_id || '', 60);
    const roomFilter = sanitizeStudentText(req.query.room || '', 40);

    const [allSessionsSnap, allQuestionsSnap, queueSnap] = await Promise.all([
      db.collection('sessions').get(),
      db.collection('questions').get(),
      db.collection('peerQueue').where('question_id', '==', questionId).get(),
    ]);

    const allSessions = allSessionsSnap.docs.map((d) => d.data());
    const filtered = allSessions
      .filter((s) => s.question_id === questionId)
      .filter((s) => !roomFilter || roomFilter === 'ALL' || s.room === roomFilter)
      .sort((a, b) => (a.room || '').localeCompare(b.room || '') || (a.student_no || 0) - (b.student_no || 0));

    const funnel = { step1: 0, step2: 0, step3: 0, step4: 0, completed: 0, paperSynced: 0 };
    const trafficLights = { green: 0, yellow: 0, red: 0 };
    const critiqueSources = { peer_human: 0, ai_peer_sim: 0, pending: 0 };
    const draft2Actions = { revised: 0, kept_as_is: 0, pending: 0 };
    const step1Durations = [];
    const step2Durations = [];
    const editD1D2 = [];
    const editD2D3 = [];
    const editTotal = [];
    const clusters = {};

    const transitionMatrix = {
      L1: { L1: 0, L2: 0, L3: 0 },
      L2: { L1: 0, L2: 0, L3: 0 },
      L3: { L1: 0, L2: 0, L3: 0 },
    };
    const stageScoreSums = { draft_1: [], draft_2: [], draft_3: [] };

    const studentsView = filtered.map((r) => {
      const tel = r.telemetry || {};
      const dur = tel.step_durations || {};
      const flags = tel.qc_flags || [];
      const light = tel.traffic_light || 'green';
      const scores = r.cer_scores || {};

      if (scores.draft_1) stageScoreSums.draft_1.push(scores.draft_1.overall_level);
      if (scores.draft_2) stageScoreSums.draft_2.push(scores.draft_2.overall_level);
      if (scores.draft_3) stageScoreSums.draft_3.push(scores.draft_3.overall_level);
      if (scores.draft_1 && scores.draft_3) {
        const fk = `L${scores.draft_1.overall_level}`;
        const tk = `L${scores.draft_3.overall_level}`;
        if (transitionMatrix[fk]?.[tk] !== undefined) transitionMatrix[fk][tk]++;
      }

      if (r.completed_at) funnel.completed++;
      else if (r.current_step === 1) funnel.step1++;
      else if (r.current_step === 2) funnel.step2++;
      else if (r.current_step === 3) funnel.step3++;
      else if (r.current_step === 4) funnel.step4++;

      if (r.paper_synced) funnel.paperSynced++;
      trafficLights[light] = (trafficLights[light] || 0) + 1;
      critiqueSources[r.critique_source || 'pending'] = (critiqueSources[r.critique_source || 'pending'] || 0) + 1;
      draft2Actions[r.draft2_action || 'pending'] = (draft2Actions[r.draft2_action || 'pending'] || 0) + 1;

      if (typeof dur.step1 === 'number') step1Durations.push(dur.step1);
      if (typeof dur.step2 === 'number') step2Durations.push(dur.step2);
      if (r.draft2_action && r.draft2_action !== 'pending') editD1D2.push(tel.edit_ratio_d1_d2 || 0);
      if (r.completed_at) {
        editD2D3.push(tel.edit_ratio_d2_d3 || 0);
        editTotal.push(tel.edit_distance_ratio || 0);
      }

      if (tel.similarity_cluster_id) {
        if (!clusters[tel.similarity_cluster_id]) clusters[tel.similarity_cluster_id] = [];
        clusters[tel.similarity_cluster_id].push({
          student_code: r.student_code,
          room: r.room,
          similarity: tel.max_similarity_score,
          excerpt: (r.final_draft || r.draft_2 || r.draft_1 || '').slice(0, 140),
        });
      }

      return {
        session_id: r.session_id,
        student_code: r.student_code,
        room: r.room,
        student_no: r.student_no,
        current_step: r.current_step,
        completed: Boolean(r.completed_at),
        paper_synced: Boolean(r.paper_synced),
        ai_turns: r.ai_turns || 0,
        critique_source: r.critique_source || 'pending',
        draft_1: r.draft_1 || '',
        draft_2: r.draft_2 || '',
        draft2_action: r.draft2_action || 'pending',
        final_draft: r.final_draft || '',
        ai_chat_log: r.ai_chat_log || [],
        critique_received: r.critique_received || null,
        paste_blocked: tel.paste_blocked || 0,
        tab_blur_count: tel.tab_blur_count || 0,
        edit_ratio_d1_d2: tel.edit_ratio_d1_d2 || 0,
        edit_ratio_d2_d3: tel.edit_ratio_d2_d3 || 0,
        edit_distance_ratio: tel.edit_distance_ratio || 0,
        max_similarity_score: tel.max_similarity_score || 0,
        similarity_cluster_id: tel.similarity_cluster_id || null,
        qc_flags: flags,
        traffic_light: light,
        cer_scores: scores,
      };
    });

    const avg = (arr) => (arr.length ? Number((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(3)) : 0);

    const paorCycles = allQuestionsSnap.docs
      .map((d) => d.data())
      .sort((a, b) => (a.cycle || '').localeCompare(b.cycle || '') || (a.question_id || '').localeCompare(b.question_id || ''))
      .map((qu) => {
        const qSes = allSessions.filter((s) => s.question_id === qu.question_id);
        const done = qSes.filter((s) => s.completed_at);
        const l1 = done.map((s) => s.cer_scores?.draft_1?.overall_level).filter(Boolean);
        const l2 = done.map((s) => s.cer_scores?.draft_2?.overall_level).filter(Boolean);
        const l3 = done.map((s) => s.cer_scores?.draft_3?.overall_level).filter(Boolean);
        return {
          cycle: qu.cycle,
          question_id: qu.question_id,
          sub_unit: qu.sub_unit,
          n_sessions: qSes.length,
          n_completed: done.length,
          avg_d1_d2: avg(done.map((s) => s.telemetry?.edit_ratio_d1_d2 || 0)),
          avg_d2_d3: avg(done.map((s) => s.telemetry?.edit_ratio_d2_d3 || 0)),
          avg_total_edit: avg(done.map((s) => s.telemetry?.edit_distance_ratio || 0)),
          avg_l_d1: l1.length ? Number((l1.reduce((a, b) => a + b, 0) / l1.length).toFixed(2)) : 0,
          avg_l_d2: l2.length ? Number((l2.reduce((a, b) => a + b, 0) / l2.length).toFixed(2)) : 0,
          avg_l_d3: l3.length ? Number((l3.reduce((a, b) => a + b, 0) / l3.length).toFixed(2)) : 0,
        };
      });

    const queueStats = { waiting: 0, locked: 0, completed: 0 };
    queueSnap.docs.forEach((d) => {
      const st = d.data().status;
      if (queueStats[st] !== undefined) queueStats[st]++;
    });

    res.json({
      questionId,
      totalRegisteredStudents: 57,
      activeSessions: filtered.length,
      aiProvider: resolveAiProvider(),
      sheetsWebhookConfigured: isSheetsWebhookConfigured(),
      sheetsSecretConfigured: isSheetsSecretConfigured(),
      funnel,
      trafficLights,
      critiqueSources,
      draft2Actions,
      queueStats,
      spc: {
        step1Sec: computeSpcStats(step1Durations),
        step2Sec: computeSpcStats(step2Durations),
        avgEditD1D2: avg(editD1D2),
        avgEditD2D3: avg(editD2D3),
        avgEditRatio: avg(editTotal),
      },
      cerProgression: {
        transitionMatrix,
        meanLevels: {
          draft_1: avg(stageScoreSums.draft_1),
          draft_2: avg(stageScoreSums.draft_2),
          draft_3: avg(stageScoreSums.draft_3),
        },
        scoredCounts: {
          draft_1: stageScoreSums.draft_1.length,
          draft_2: stageScoreSums.draft_2.length,
          draft_3: stageScoreSums.draft_3.length,
        },
      },
      paorCycles,
      duplicateClusters: clusters,
      students: studentsView,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/scores', requireTeacher, async (req, res) => {
  try {
    const sessionId = sanitizeStudentText(req.body?.sessionId || '', 128);
    const draftStage = req.body?.draftStage;
    const claimLevel = Number(req.body?.claimLevel);
    const evidenceLevel = Number(req.body?.evidenceLevel);
    const reasoningLevel = Number(req.body?.reasoningLevel);
    const overallLevel = Number(req.body?.overallLevel || Math.round((claimLevel + evidenceLevel + reasoningLevel) / 3));

    if (!sessionId || !['draft_1', 'draft_2', 'draft_3'].includes(draftStage)) {
      return res.status(400).json({ error: 'Invalid sessionId or draftStage' });
    }
    for (const lvl of [claimLevel, evidenceLevel, reasoningLevel, overallLevel]) {
      if (![1, 2, 3].includes(lvl)) return res.status(400).json({ error: 'CER Levels must be 1, 2, or 3' });
    }

    await db.collection('sessions').doc(sessionId).update({
      [`cer_scores.${draftStage}`]: {
        claim_level: claimLevel,
        evidence_level: evidenceLevel,
        reasoning_level: reasoningLevel,
        overall_level: overallLevel,
        scored_by: req.user.uid,
        scored_at: new Date().toISOString(),
      },
      updated_at: new Date().toISOString(),
    });
    return res.json({ ok: true, sessionId, draftStage, overallLevel });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

app.get('/api/admin/questions', requireTeacher, async (_req, res) => {
  try {
    await ensureQuestionsSeeded();
    const [qSnap, rSnap] = await Promise.all([
      db.collection('questions').get(),
      db.collection('questionRubrics').get(),
    ]);
    const rubMap = Object.fromEntries(rSnap.docs.map((d) => [d.id, d.data()]));
    const questions = qSnap.docs
      .map((d) => ({ ...d.data(), cer_rubric: rubMap[d.id] || {} }))
      .sort((a, b) => (a.cycle || '').localeCompare(b.cycle || '') || (a.question_id || '').localeCompare(b.question_id || ''));
    res.json({ ...unitMeta, questions });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/questions/activate', requireTeacher, async (req, res) => {
  try {
    const questionId = sanitizeStudentText(req.body?.questionId || '', 60);
    const targetRef = db.collection('questions').doc(questionId);
    const targetSnap = await targetRef.get();
    if (!targetSnap.exists) return res.status(404).json({ error: 'QUESTION_NOT_FOUND' });

    const allSnap = await db.collection('questions').get();
    const batch = db.batch();
    allSnap.docs.forEach((d) => {
      batch.update(d.ref, { is_active: d.id === questionId, updated_at: new Date().toISOString() });
    });
    await batch.commit();
    return res.json({ ok: true, activeQuestion: { ...targetSnap.data(), is_active: true } });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/questions/upsert', requireTeacher, async (req, res) => {
  try {
    const q = req.body?.question;
    const errors = validateQuestionObject(q);
    if (errors.length > 0) return res.status(400).json({ error: `INVALID_QUESTION_SCHEMA: ${errors.join('; ')}` });

    const { cer_rubric: rubric, ...publicQ } = q;
    const nowIso = new Date().toISOString();
    if (q.is_active) {
      const allSnap = await db.collection('questions').get();
      const b = db.batch();
      allSnap.docs.forEach((d) => b.update(d.ref, { is_active: false }));
      await b.commit();
    }
    await db.collection('questions').doc(q.question_id).set({ ...publicQ, updated_at: nowIso });
    await db.collection('questionRubrics').doc(q.question_id).set({ question_id: q.question_id, ...rubric, updated_at: nowIso });
    return res.json({ ok: true, question: q });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

app.post('/api/admin/sheets/sync', requireTeacher, async (req, res) => {
  try {
    const questionId = sanitizeStudentText(req.body?.questionId || '', 60);
    const records = await buildSheetsRows(questionId);
    const result = await pushRowsToSheets(records, { mode: 'upsert' });
    if (result.ok && records.length > 0) {
      const batch = db.batch();
      const nowIso = new Date().toISOString();
      for (const item of records) {
        batch.update(db.collection('sessions').doc(item.session_id), { sheets_synced_at: nowIso });
      }
      await batch.commit();
    }
    res.json({ ...result, totalRecords: records.length });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/admin/export/csv', requireTeacher, async (req, res) => {
  const questionId = sanitizeStudentText(req.query.questionId || '', 60);
  const records = await buildSheetsRows(questionId);
  const header = [
    'Record_ID', 'Room', 'Student_Code', 'Cycle', 'Sub_Unit', 'Question_ID', 'Current_Step',
    'AI_Turns', 'Draft2_Action', 'Critique_Source', 'Paper_Synced', 'Traffic_Light', 'QC_Flags',
    'Paste_Blocked', 'Tab_Blurs', 'Edit_D1_D2_AI', 'Edit_D2_D3_Peer', 'Edit_Total_D1_D3',
    'Max_Similarity', 'Duplicate_Cluster', 'D1_CER_Level', 'D2_CER_Level', 'D3_CER_Level',
    'Draft_1', 'Draft_2', 'Draft_3_Final', 'Peer_Strength', 'Peer_Gap', 'Completed_At',
  ];
  const lines = [header.join(',')];
  for (const r of records) {
    lines.push([
      r.session_id, r.room, r.student_code, r.cycle, r.sub_unit, r.question_id, r.current_step,
      r.ai_turns, r.draft2_action, r.critique_source, r.paper_synced ? 1 : 0, r.traffic_light, r.qc_flags,
      r.paste_blocked, r.tab_blur_count, r.edit_ratio_d1_d2, r.edit_ratio_d2_d3, r.edit_distance_ratio,
      r.max_similarity_score, r.similarity_cluster_id, r.d1_cer_level, r.d2_cer_level, r.d3_cer_level,
      r.draft_1, r.draft_2, r.draft_3, r.peer_strength, r.peer_gap, r.completed_at,
    ].map(csvCell).join(','));
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="car_3draft_coding_${questionId || 'all'}.csv"`);
  res.send(`\uFEFF${lines.join('\n')}`);
});

app.get('/api/admin/export/tsv', requireTeacher, async (req, res) => {
  const questionId = sanitizeStudentText(req.query.questionId || '', 60);
  const records = await buildSheetsRows(questionId);
  const header = [
    'Student_Code', 'Room', 'Cycle', 'Question_ID', 'AI_Turns', 'Draft2_Action', 'Critique_Source',
    'Edit_D1_D2_AI', 'Edit_D2_D3_Peer', 'Edit_Total', 'D1_Level', 'D2_Level', 'D3_Level',
    'Traffic_Light', 'QC_Flags', 'Draft_1', 'Draft_2', 'Draft_3_Final',
  ];
  const lines = [header.join('\t')];
  for (const r of records) {
    lines.push([
      r.student_code, r.room, r.cycle, r.question_id, r.ai_turns, r.draft2_action, r.critique_source,
      r.edit_ratio_d1_d2, r.edit_ratio_d2_d3, r.edit_distance_ratio, r.d1_cer_level, r.d2_cer_level, r.d3_cer_level,
      r.traffic_light, r.qc_flags, r.draft_1, r.draft_2, r.draft_3,
    ].map(tsvCell).join('\t'));
  }
  res.setHeader('Content-Type', 'text/tab-separated-values; charset=utf-8');
  res.send(lines.join('\n'));
});

app.post('/api/admin/demo/seed', requireTeacher, async (_req, res) => {
  try {
    await ensureQuestionsSeeded();
    const nowIso = new Date().toISOString();

    const demoCases = [
      {
        qId: 'BIO4-92-Q1', room: 'ม.4 วช1', no: 1, code: 'S1-01', step: 4, completed: true, paper: true, aiTurns: 2, source: 'peer_human',
        paste: 0, blur: 0, s1: 145, s2: 92, d2Act: 'revised',
        d1: 'พื้นที่นี้น่าจะเป็นไบโอมป่าดิบชื้น พบในภาคใต้ของประเทศไทยเพราะมีต้นไม้ใหญ่และเฟิร์น',
        d2: 'พื้นที่นี้อยู่ในไบโอมป่าเขตร้อน (ป่าดิบชื้น) พบมากในภาคใต้ของไทย อ้างอิงจากใบงานที่พบไม้พื้นล่างอย่างเฟิร์น มอส หวาย และไม้ต้นขนาดใหญ่เช่นยางนา ตะเคียนที่เป็นไม้ใบกว้างไม่ผลัดใบ',
        d3: 'พื้นที่นี้อยู่ในไบโอมป่าเขตร้อน (ป่าดิบชื้น) และพบมากในภาคใต้หรือภาคตะวันออกของไทย โดยอ้างอิงหลักฐานจากตารางที่มีปริมาณน้ำฝนเฉลี่ยสูงกว่า 2,000 มม./ปี ตลอดทั้งปี ร่วมกับพืชเด่นยางนา ตะเคียน เฟิร์น มอส หวาย ซึ่งเป็นไม้ใบกว้างไม่ผลัดใบ เนื่องจากอุณหภูมิสูงและฝนตกชุกดินจึงชื้นตลอดปี พืชไม่ต้องผลัดใบเพื่อลดการคายน้ำและเกิดความหลากหลายทางชีวภาพสูง',
        scores: { draft_1: [2, 1, 1, 1], draft_2: [3, 2, 2, 2], draft_3: [3, 3, 3, 3] },
      },
      {
        qId: 'BIO4-92-Q1', room: 'ม.4 วช1', no: 2, code: 'S1-02', step: 4, completed: true, paper: true, aiTurns: 2, source: 'peer_human',
        paste: 0, blur: 1, s1: 128, s2: 76, d2Act: 'revised',
        d1: 'คิดว่าเป็นป่าเขตร้อนภาคใต้ของไทย เพราะพบต้นยางนา ตะเคียน และมีสัตว์หลายชนิด',
        d2: 'สรุปได้ว่าเป็นไบโอมป่าเขตร้อน (ป่าดิบชื้น) ภาคใต้และภาคตะวันออกของไทย เพราะมีปริมาณน้ำฝนรายเดือนสูงสม่ำเสมอและพบพืชใบกว้างไม่ผลัดใบ เช่น ยางนา ตะเคียน เฟิร์น มอส',
        d3: 'สรุปได้ว่าเป็นไบโอมป่าเขตร้อน (ป่าดิบชื้น) บริเวณภาคใต้และภาคตะวันออกของไทย หลักฐานคือข้อมูลปริมาณน้ำฝนรายเดือนในใบงานที่สูงสม่ำเสมอตลอดปีร่วมกับไม้พื้นล่างอย่างเฟิร์น มอส หวาย เหตุผลทางชีววิทยาคือความชื้นและแสงแดดที่สม่ำเสมอเอื้อให้พืชไม่ผลัดใบเพื่อรักษาการสังเคราะห์ด้วยแสงและสร้างเรือนยอดหลายชั้นรองรับนกและสัตว์เลี้ยงลูกด้วยน้ำนมหลากหลายชนิด',
        scores: { draft_1: [2, 2, 1, 1], draft_2: [3, 2, 2, 2], draft_3: [3, 3, 3, 3] },
      },
      {
        qId: 'BIO4-92-Q1', room: 'ม.4 วช1', no: 3, code: 'S1-03', step: 4, completed: true, paper: true, aiTurns: 1, source: 'ai_peer_sim',
        paste: 0, blur: 0, s1: 38, s2: 65, d2Act: 'kept_as_is',
        d1: 'พื้นที่นี้คือป่าดิบชื้น พบในภาคใต้ของไทยเพราะมีฝนตกมากและต้นไม้ไม่ผลัดใบ',
        d2: 'พื้นที่นี้คือป่าดิบชื้น พบในภาคใต้ของไทยเพราะมีฝนตกมากและต้นไม้ไม่ผลัดใบ',
        d3: 'พื้นที่นี้คือไบโอมป่าดิบชื้นในภาคใต้ของประเทศไทย เนื่องจากมีหลักฐานจากตารางน้ำฝนที่มีฝนตกชุกตลอดปีและพบพืชใบกว้างไม่ผลัดใบ เช่น ยางนา ตะเคียน ทำให้พืชได้รับน้ำเพียงพอจึงไม่จำเป็นต้องผลัดใบเพื่อลดการคายน้ำ',
        scores: { draft_1: [2, 1, 1, 1], draft_2: [2, 1, 1, 1], draft_3: [3, 2, 2, 2] },
      },
      {
        qId: 'BIO4-92-Q1', room: 'ม.4 วช1', no: 4, code: 'S1-04', step: 4, completed: true, paper: false, aiTurns: 2, source: 'peer_human',
        paste: 3, blur: 4, s1: 110, s2: 50, d2Act: 'revised',
        d1: 'พื้นที่นี้คือไบโอมป่าดิบชื้นในภาคใต้เพราะมีฝนตกตลอดปีและมียางนา ตะเคียน เฟิร์น มอส หวาย',
        d2: 'พื้นที่นี้คือไบโอมป่าเขตร้อนแบบป่าดิบชื้นในภาคใต้ของไทย เพราะตารางปริมาณน้ำฝนสูงตลอดปีและมีพืชเด่นคือยางนา ตะเคียน',
        d3: 'พื้นที่นี้คือไบโอมป่าเขตร้อนแบบป่าดิบชื้นในภาคใต้ของไทย เพราะตารางปริมาณน้ำฝนสูงตลอดปีและมีพืชเด่นคือยางนา ตะเคียน เฟิร์น มอส หวาย ไม่ผลัดใบเพราะอากาศชื้นตลอดปี',
        scores: { draft_1: [2, 2, 1, 2], draft_2: [2, 2, 2, 2], draft_3: [3, 2, 2, 2] },
      },
      {
        qId: 'BIO4-92-Q1', room: 'ม.4 วช1', no: 5, code: 'S1-05', step: 4, completed: true, paper: false, aiTurns: 1, source: 'peer_human',
        paste: 2, blur: 2, s1: 95, s2: 55, d2Act: 'revised',
        d1: 'พื้นที่นี้คือไบโอมป่าดิบชื้นในภาคใต้เพราะมีฝนตกตลอดปีและมียางนา ตะเคียน เฟิร์น มอส',
        d2: 'พื้นที่นี้คือไบโอมป่าเขตร้อนในภาคใต้ของไทยเพราะมีฝนตกตลอดปีและพืชเด่นยางนา ตะเคียน',
        d3: 'พื้นที่นี้คือไบโอมป่าเขตร้อนแบบป่าดิบชื้นในภาคใต้ของไทย เพราะตารางปริมาณน้ำฝนสูงตลอดปีและมีพืชเด่นคือยางนา ตะเคียน เฟิร์น มอส หวาย ไม่ผลัดใบเพราะอากาศชื้นตลอดปี',
        scores: { draft_1: [2, 2, 1, 2], draft_2: [2, 2, 1, 2], draft_3: [3, 2, 2, 2] },
      },
      {
        qId: 'BIO4-92-Q1', room: 'ม.4 วช2', no: 1, code: 'S2-01', step: 4, completed: true, paper: true, aiTurns: 2, source: 'peer_human',
        paste: 0, blur: 0, s1: 102, s2: 70, d2Act: 'kept_as_is',
        d1: 'พื้นที่นี้อยู่ในไบโอมป่าดิบชื้นภาคใต้เพราะพบต้นยางนา ตะเคียน เฟิร์น มอส หวาย และฝนตกชุก',
        d2: 'พื้นที่นี้อยู่ในไบโอมป่าดิบชื้นภาคใต้เพราะพบต้นยางนา ตะเคียน เฟิร์น มอส หวาย และฝนตกชุก',
        d3: 'พื้นที่นี้อยู่ในไบโอมป่าดิบชื้นภาคใต้เพราะพบต้นยางนา ตะเคียน เฟิร์น มอส หวาย และฝนตกชุก',
        scores: { draft_1: [2, 2, 1, 2], draft_2: [2, 2, 1, 2], draft_3: [2, 2, 1, 2] },
      },
      {
        qId: 'BIO4-92-Q1', room: 'ม.4 วช2', no: 2, code: 'S2-02', step: 2, completed: false, paper: false, aiTurns: 1, source: 'pending',
        paste: 0, blur: 0, s1: 120, s2: null, d2Act: 'revised',
        d1: 'พื้นที่นี้น่าจะอยู่ในไบโอมป่าเขตร้อนภาคใต้ของไทย เพราะมีไม้พื้นล่างเช่นเฟิร์น มอส และต้นยางนาที่ไม่ผลัดใบแสดงว่าฝนตกมาก',
        d2: 'พื้นที่นี้อยู่ในไบโอมป่าเขตร้อนภาคใต้ของไทย มีหลักฐานคือเฟิร์น มอส ยางนา ตะเคียน และตารางน้ำฝนสูงตลอดปีทำให้ดินชื้นและพืชไม่ผลัดใบ',
        d3: '',
        scores: null,
      },
      {
        qId: 'BIO4-91-Q1', room: 'ม.4 วช1', no: 1, code: 'S1-01', step: 4, completed: true, paper: true, aiTurns: 2, source: 'peer_human',
        paste: 0, blur: 0, s1: 155, s2: 88, d2Act: 'revised',
        d1: 'นกกระยางได้พลังงานน้อยสุดและมีสารพิษมากสุด ปลาช่อนจะลดลง',
        d2: 'นกกระยางได้รับพลังงานน้อยที่สุดตามกฎ 10% จาก 10,000 kcal แต่สะสมสารพิษสูงสุดเพราะกินต่อกันเป็นทอดๆ',
        d3: 'นกกระยางได้รับพลังงานน้อยที่สุดราว 1 kcal จากพลังงานตั้งต้น 10,000 kcal ตามกฎ 10% ที่สูญเสียพลังงานเป็นความร้อนทุกขั้น แต่สะสมสารพิษออร์กาโนคลอรีนเข้มข้นสูงสุดจาก Biomagnification และเมื่อแพลงก์ตอนสัตว์ลดลง 60% ปลาเล็กขาดอาหารส่งผลแบบ Bottom-up ให้ประชากรปลาช่อนลดลง',
        scores: { draft_1: [2, 1, 1, 1], draft_2: [2, 2, 2, 2], draft_3: [3, 3, 2, 2] },
      },
      {
        qId: 'BIO4-93-Q1', room: 'ม.4 วช1', no: 1, code: 'S1-01', step: 4, completed: true, paper: true, aiTurns: 2, source: 'peer_human',
        paste: 0, blur: 0, s1: 140, s2: 82, d2Act: 'revised',
        d1: 'พื้นที่ A เป็นปฐมภูมิ พื้นที่ B เป็นทุติยภูมิ และ B ฟื้นตัวเร็วกว่าเพราะมีดินอยู่แล้ว',
        d2: 'พื้นที่ A เกิดการเปลี่ยนแปลงแทนที่แบบปฐมภูมิบนลานหินภูเขาไฟเริ่มจากไลเคนและมอส 1-10 ปี ส่วนพื้นที่ B เป็นแบบทุติยภูมิพบหญ้าใน 2 ปีและไม้พุ่มใน 5 ปีเพราะมีดินและเมล็ดพืชเดิม',
        d3: 'พื้นที่ A เกิดการเปลี่ยนแปลงแทนที่แบบปฐมภูมิ (Primary Succession) บนลานหินที่ไม่มีดิน โดยสิ่งมีชีวิตบุกเบิกอย่างไลเคนและมอสต้องใช้เวลา 1–10 ปีในการผุพังหินและสะสมฮิวมัสสร้างชั้นดินก่อน ส่วนพื้นที่ B เป็นแบบทุติยภูมิ (Secondary Succession) ที่ยังคงมีชั้นดิน อินทรียวัตถุ จุลินทรีย์ และคลังเมล็ดพืชเดิมจึงเกิดหญ้าใน 2 ปีและไม้พุ่มใน 5 ปี เข้าสู่สังคมสมบูรณ์ได้เร็วกว่ามาก',
        scores: { draft_1: [2, 1, 2, 2], draft_2: [3, 3, 2, 3], draft_3: [3, 3, 3, 3] },
      },
    ];

    const batch = db.batch();
    const touchedQs = new Set();
    for (const c of demoCases) {
      touchedQs.add(c.qId);
      const sesId = `demo_${c.code}_${c.qId}`;
      const cerScores = {};
      if (c.scores) {
        for (const [stg, [cl, ev, re, ov]] of Object.entries(c.scores)) {
          cerScores[stg] = { claim_level: cl, evidence_level: ev, reasoning_level: re, overall_level: ov, scored_at: nowIso };
        }
      }
      const durations = {};
      if (c.s1 != null) durations.step1 = c.s1;
      if (c.s2 != null) durations.step2 = c.s2;

      batch.set(db.collection('sessions').doc(sesId), {
        session_id: sesId,
        ownerId: `demo_${c.code}`,
        student_code: c.code,
        room: c.room,
        student_no: c.no,
        question_id: c.qId,
        draft_1: c.d1,
        draft_1_locked_at: nowIso,
        draft_2: c.d2,
        draft2_action: c.d2Act,
        ai_chat_log: Array.from({ length: c.aiTurns }, (_, idx) => ({
          turn: idx + 1,
          student_draft_snapshot: idx === 0 ? c.d1 : c.d2,
          coach_reply: `รอบ ${idx + 1}: ชื่นชมข้อสรุปเริ่มต้น ลองตรวจสอบหลักฐานตัวเลข/ข้อมูลจากใบงานและอธิบายกลไกทางชีววิทยาเชื่อมโยงให้ครบ C-E-R`,
          timestamp: nowIso,
        })),
        ai_turns: c.aiTurns,
        critique_received: c.source !== 'pending'
          ? {
              strength: 'ระบุข้อกล่าวอ้าง (Claim) และข้อมูลตั้งต้นจากใบงานได้ชัดเจน',
              gap: 'ควรเพิ่มตัวเลขหลักฐานจากตาราง/กราฟในใบงาน และขยายกลไกทางชีววิทยา (Reasoning) ให้ครบถ้วน',
              source: c.source,
            }
          : null,
        critique_source: c.source,
        final_draft: c.d3,
        current_step: c.step,
        paper_synced: c.paper,
        completed_at: c.completed ? nowIso : null,
        cer_scores: cerScores,
        telemetry: {
          paste_blocked: c.paste,
          tab_blur_count: c.blur,
          total_blur_sec: c.blur * 14,
          step_durations: durations,
          edit_ratio_d1_d2: 0,
          edit_ratio_d2_d3: 0,
          edit_distance_ratio: 0,
          max_similarity_score: 0,
          similarity_cluster_id: null,
          qc_flags: [],
          traffic_light: 'green',
        },
        updated_at: nowIso,
      });

      if (c.step === 2) {
        batch.set(db.collection('peerQueue').doc(sesId), {
          session_id: sesId,
          author_uid: `demo_${c.code}`,
          question_id: c.qId,
          status: 'waiting',
          reviewer_uid: null,
          locked_at: null,
          enqueued_at: Date.now(),
          review_count: 0,
          draft_1: c.d1,
          draft_2: c.d2,
        });
      }
    }
    await batch.commit();
    for (const qId of touchedQs) await recomputeQuestionQc(qId);

    res.json({ ok: true, seeded: demoCases.length, cyclesSeeded: ['Cycle 1', 'Cycle 2', 'Cycle 3'] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// =========================================================================
// 6. STATIC SPA SERVING (built frontend/dist including WebP assets)
// =========================================================================
if (fs.existsSync(FRONTEND_DIST)) {
  app.use(express.static(FRONTEND_DIST, { maxAge: '1h' }));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api')) return next();
    return res.sendFile(path.join(FRONTEND_DIST, 'index.html'));
  });
}

const PORT = Number(process.env.PORT || 8080);
const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';

app.listen(PORT, host, () => {
  console.log(`[biology-cer-coach] listening on http://localhost:${PORT} (provider=${resolveAiProvider()})`);
});
