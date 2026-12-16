import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cookieParser from 'cookie-parser';
import Database from 'better-sqlite3';
import {
  securityHeaders,
  corsMiddleware,
  apiLimiter,
  aiCoachLimiter,
  adminPinLimiter,
  sanitizeStudentText,
  verifyAdminPin,
  signSessionToken,
  verifySessionToken,
  cookieOptions,
  requireAdmin,
  requireStudent,
  extractStudentAuth,
} from './middleware/security.js';
import { runSocraticCoach, runAiPeerSimulator } from './services/geminiGuard.js';
import { createPeerQueueService } from './services/peerQueue.js';
import { createQuestionStore } from './services/questionStore.js';
import {
  computeEditRatio,
  detectSimilarityClusters,
  evaluateQcFlags,
  computeTrafficLight,
  computeSpcStats,
} from './services/qcEngine.js';
import {
  backupSessionToSheets,
  isSheetsWebhookConfigured,
  isSheetsSecretConfigured,
  pushRowsToSheets,
} from './services/sheetsBackup.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_PATH = path.resolve(__dirname, './db/schema.sql');

const DEFAULT_ROOMS = [
  { room: 'ม.4 วช1', codePrefix: 'S1', capacity: 29 },
  { room: 'ม.4 วช2', codePrefix: 'S2', capacity: 28 },
];

function stripRubricForStudent(question) {
  if (!question) return null;
  const { cer_rubric: _rubric, ...safeQuestion } = question;
  return safeQuestion;
}

function safeJsonParse(str, fallback) {
  try {
    return str ? JSON.parse(str) : fallback;
  } catch {
    return fallback;
  }
}

function csvCell(value) {
  const str = String(value ?? '').replace(/\r?\n/g, ' ');
  return `"${str.replace(/"/g, '""')}"`;
}

function tsvCell(value) {
  return String(value ?? '').replace(/[\t\r\n]+/g, ' ').trim();
}

function ensureColumnMigrations(db) {
  const sessionCols = new Set(db.prepare('PRAGMA table_info(sessions)').all().map((c) => c.name));
  if (!sessionCols.has('draft_1_locked_at')) db.exec("ALTER TABLE sessions ADD COLUMN draft_1_locked_at TEXT");
  if (!sessionCols.has('draft_2')) db.exec("ALTER TABLE sessions ADD COLUMN draft_2 TEXT DEFAULT ''");
  if (!sessionCols.has('draft2_action')) db.exec("ALTER TABLE sessions ADD COLUMN draft2_action TEXT DEFAULT 'pending'");
  if (!sessionCols.has('sheets_synced_at')) db.exec("ALTER TABLE sessions ADD COLUMN sheets_synced_at TEXT");

  const qcCols = new Set(db.prepare('PRAGMA table_info(telemetry_qc)').all().map((c) => c.name));
  if (!qcCols.has('edit_ratio_d1_d2')) db.exec('ALTER TABLE telemetry_qc ADD COLUMN edit_ratio_d1_d2 REAL DEFAULT 0');
  if (!qcCols.has('edit_ratio_d2_d3')) db.exec('ALTER TABLE telemetry_qc ADD COLUMN edit_ratio_d2_d3 REAL DEFAULT 0');
}

export function createApp({
  dbPath = path.resolve(__dirname, process.env.SQLITE_PATH || './data/biology_car.sqlite'),
  questionsPath,
  staleLockMs = 180_000,
} = {}) {
  const app = express();
  app.set('trust proxy', 1);
  if (process.env.NODE_ENV !== 'test') {
    app.use((req, res, next) => {
      res.on('finish', () => {
        console.log(`[api] ${req.method} ${req.originalUrl} -> ${res.statusCode} (origin=${req.headers.origin || '-'})`);
      });
      next();
    });
  }
  app.use(corsMiddleware);
  app.options('*', corsMiddleware);
  app.use(securityHeaders);
  app.use(cookieParser());
  app.use(express.json({ limit: '200kb' }));
  app.use('/api', apiLimiter);

  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new Database(dbPath);
  db.exec(fs.readFileSync(SCHEMA_PATH, 'utf-8'));
  ensureColumnMigrations(db);

  const peerQueue = createPeerQueueService(db, { staleLockMs });
  const questionStore = createQuestionStore(db, questionsPath);

  // Pre-seed default 57 student slots (ม.4 วช1: 29, ม.4 วช2: 28) if empty
  function ensureDefaultRoster() {
    const count = db.prepare('SELECT COUNT(*) AS c FROM students').get().c;
    if (count > 0) return;
    const insertStudent = db.prepare(`
      INSERT OR IGNORE INTO students (student_id, student_code, room, student_no, display_name)
      VALUES (?, ?, ?, ?, ?)
    `);
    const tx = db.transaction(() => {
      for (const r of DEFAULT_ROOMS) {
        for (let no = 1; no <= r.capacity; no++) {
          const code = `${r.codePrefix}-${String(no).padStart(2, '0')}`;
          insertStudent.run(`stu_${code}`, code, r.room, no, `นักเรียน ${code}`);
        }
      }
    });
    tx();
  }
  ensureDefaultRoster();

  function getOrCreateSession(studentId, questionId) {
    let session = db
      .prepare('SELECT * FROM sessions WHERE student_id = ? AND question_id = ?')
      .get(studentId, questionId);

    if (!session) {
      const sessionId = `ses_${crypto.randomUUID().slice(0, 12)}`;
      const nowIso = new Date().toISOString();
      db.prepare(`
        INSERT INTO sessions (session_id, student_id, question_id, step_timestamps, current_step)
        VALUES (?, ?, ?, ?, 1)
      `).run(sessionId, studentId, questionId, JSON.stringify({ step1_start: nowIso }));

      db.prepare('INSERT OR IGNORE INTO telemetry_qc (session_id) VALUES (?)').run(sessionId);
      session = db.prepare('SELECT * FROM sessions WHERE session_id = ?').get(sessionId);
    }
    return session;
  }

  function hydrateSession(row) {
    if (!row) return null;
    const qc = db.prepare('SELECT * FROM telemetry_qc WHERE session_id = ?').get(row.session_id);
    return {
      session_id: row.session_id,
      student_id: row.student_id,
      question_id: row.question_id,
      draft_1: row.draft_1 || '',
      draft_1_locked_at: row.draft_1_locked_at || null,
      draft_2: row.draft_2 || '',
      draft2_action: row.draft2_action || 'pending',
      ai_chat_log: safeJsonParse(row.ai_chat_log, []),
      ai_turns: row.ai_turns || 0,
      critique_given: safeJsonParse(row.critique_given, null),
      critique_received: safeJsonParse(row.critique_received, null),
      critique_source: row.critique_source || 'pending',
      final_draft: row.final_draft || '',
      step_timestamps: safeJsonParse(row.step_timestamps, {}),
      current_step: row.current_step || 1,
      paper_synced: Boolean(row.paper_synced),
      sheets_synced_at: row.sheets_synced_at || null,
      completed_at: row.completed_at,
      telemetry: qc
        ? {
            paste_blocked: qc.paste_blocked,
            tab_blur_count: qc.tab_blur_count,
            total_blur_sec: qc.total_blur_sec,
            step_durations: safeJsonParse(qc.step_durations_json, {}),
            edit_ratio_d1_d2: qc.edit_ratio_d1_d2 || 0,
            edit_ratio_d2_d3: qc.edit_ratio_d2_d3 || 0,
            edit_distance_ratio: qc.edit_distance_ratio || 0,
            max_similarity_score: qc.max_similarity_score || 0,
            similarity_cluster_id: qc.similarity_cluster_id,
            qc_flags: safeJsonParse(qc.qc_flags, []),
            traffic_light: qc.traffic_light || 'green',
          }
        : null,
    };
  }

  function recomputeQuestionSimilarityAndQc(questionId) {
    const rows = db.prepare(`
      SELECT s.session_id, st.student_code, s.draft_1, s.draft_2, s.final_draft, s.completed_at,
             q.paste_blocked, q.tab_blur_count, q.total_blur_sec, q.step_durations_json
      FROM sessions s
      JOIN students st ON s.student_id = st.student_id
      LEFT JOIN telemetry_qc q ON s.session_id = q.session_id
      WHERE s.question_id = ?
    `).all(questionId);

    const submissions = rows.map((r) => ({
      session_id: r.session_id,
      student_code: r.student_code,
      text:
        (r.final_draft && r.final_draft.trim().length >= 30)
          ? r.final_draft
          : ((r.draft_2 && r.draft_2.trim().length >= 30) ? r.draft_2 : (r.draft_1 || '')),
    }));

    const { bySession } = detectSimilarityClusters(submissions, 0.80);

    const updateQcStmt = db.prepare(`
      INSERT INTO telemetry_qc (
        session_id, edit_ratio_d1_d2, edit_ratio_d2_d3, edit_distance_ratio,
        max_similarity_score, similarity_cluster_id, qc_flags, traffic_light, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(session_id) DO UPDATE SET
        edit_ratio_d1_d2 = excluded.edit_ratio_d1_d2,
        edit_ratio_d2_d3 = excluded.edit_ratio_d2_d3,
        edit_distance_ratio = excluded.edit_distance_ratio,
        max_similarity_score = excluded.max_similarity_score,
        similarity_cluster_id = excluded.similarity_cluster_id,
        qc_flags = excluded.qc_flags,
        traffic_light = excluded.traffic_light,
        updated_at = CURRENT_TIMESTAMP
    `);

    const tx = db.transaction(() => {
      for (const r of rows) {
        const durations = safeJsonParse(r.step_durations_json, {});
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
          pasteBlocked: r.paste_blocked || 0,
          tabBlurCount: r.tab_blur_count || 0,
          totalBlurSec: r.total_blur_sec || 0,
          editRatio: hasFinal ? ratioTotal : undefined,
          maxSimilarity: simInfo.maxSimilarity,
        });
        const light = computeTrafficLight(flags);
        updateQcStmt.run(
          r.session_id,
          ratioD1D2,
          ratioD2D3,
          ratioTotal,
          simInfo.maxSimilarity,
          simInfo.clusterId,
          JSON.stringify(flags),
          light,
        );
      }
    });
    tx();
  }

  function buildSheetsPayloadRows(questionId = '') {
    const rows = db.prepare(`
      SELECT
        s.session_id, st.room, st.student_code, s.question_id,
        qu.cycle, qu.sub_unit, s.current_step, s.ai_turns,
        s.draft_1, s.draft2_action, s.draft_2, s.final_draft,
        s.critique_source, s.critique_given, s.critique_received,
        s.paper_synced, s.completed_at,
        q.paste_blocked, q.tab_blur_count, q.total_blur_sec, q.step_durations_json,
        q.edit_ratio_d1_d2, q.edit_ratio_d2_d3, q.edit_distance_ratio,
        q.max_similarity_score, q.similarity_cluster_id, q.qc_flags, q.traffic_light
      FROM sessions s
      JOIN students st ON s.student_id = st.student_id
      LEFT JOIN questions qu ON s.question_id = qu.question_id
      LEFT JOIN telemetry_qc q ON s.session_id = q.session_id
      ${questionId ? 'WHERE s.question_id = ?' : ''}
      ORDER BY s.question_id ASC, st.room ASC, st.student_no ASC
    `).all(...(questionId ? [questionId] : []));

    const scoreStmt = db.prepare(`
      SELECT draft_stage, rater_id, claim_level, evidence_level, reasoning_level, overall_level
      FROM cer_scores WHERE session_id = ?
    `);

    return rows.map((r) => {
      const scores = scoreStmt.all(r.session_id);
      const r1 = Object.fromEntries(scores.filter((sc) => sc.rater_id === 'rater_1').map((sc) => [sc.draft_stage, sc]));
      const critRec = safeJsonParse(r.critique_received, null);
      const durations = safeJsonParse(r.step_durations_json, {});
      return {
        session_id: r.session_id,
        room: r.room,
        student_code: r.student_code,
        cycle: r.cycle || '',
        sub_unit: r.sub_unit || '',
        question_id: r.question_id,
        current_step: r.current_step,
        ai_turns: r.ai_turns,
        draft_1: r.draft_1 || '',
        draft2_action: r.draft2_action || 'pending',
        draft_2: r.draft_2 || '',
        draft_3: r.final_draft || '',
        edit_ratio_d1_d2: r.edit_ratio_d1_d2 || 0,
        edit_ratio_d2_d3: r.edit_ratio_d2_d3 || 0,
        edit_distance_ratio: r.edit_distance_ratio || 0,
        critique_source: r.critique_source || 'pending',
        peer_strength: critRec?.strength || '',
        peer_gap: critRec?.gap || '',
        paper_synced: Boolean(r.paper_synced),
        traffic_light: r.traffic_light || 'green',
        qc_flags: safeJsonParse(r.qc_flags, []).join(', '),
        paste_blocked: r.paste_blocked || 0,
        tab_blur_count: r.tab_blur_count || 0,
        step1_sec: durations.step1 ?? '',
        step2_sec: durations.step2 ?? '',
        step4_sec: durations.step4 ?? '',
        max_similarity_score: r.max_similarity_score || 0,
        similarity_cluster_id: r.similarity_cluster_id || '',
        d1_cer_level: r1.draft_1?.overall_level ?? '',
        d2_cer_level: r1.draft_2?.overall_level ?? '',
        d3_cer_level: r1.draft_3?.overall_level ?? '',
        completed_at: r.completed_at || '',
      };
    });
  }

  // =========================================================================
  // 1. PUBLIC HEALTH & ZERO-HARDCODE QUESTION ENDPOINTS
  // =========================================================================
  app.get('/api/health', (_req, res) => {
    const active = questionStore.getActive();
    const key = process.env.GEMINI_API_KEY || '';
    const liveGemini = Boolean(key && !key.startsWith('your_') && key.length > 15);
    res.json({
      status: 'ok',
      mode: 'zero-hardcode-car-3draft',
      activeQuestionId: active.question?.question_id || null,
      geminiMode: liveGemini ? 'live' : 'socratic-demo',
      sheetsWebhookConfigured: isSheetsWebhookConfigured(),
      sheetsSecretConfigured: isSheetsSecretConfigured(),
    });
  });

  app.get('/api/rooms', (_req, res) => {
    const rows = db.prepare(`
      SELECT room, COUNT(*) AS student_count, MIN(student_no) AS min_no, MAX(student_no) AS max_no
      FROM students
      GROUP BY room
      ORDER BY room ASC
    `).all();
    res.json({ rooms: rows });
  });

  app.get('/api/questions/active', (_req, res) => {
    const active = questionStore.getActive();
    res.json({
      unit: active.unit,
      cycles: active.cycles,
      question: stripRubricForStudent(active.question),
    });
  });

  // =========================================================================
  // 2. STUDENT AUTH & SESSION LIFECYCLE (PDPA Pseudonymized)
  // =========================================================================
  app.post('/api/students/login', (req, res) => {
    const room = sanitizeStudentText(req.body?.room || '', 40);
    const studentNo = Number(req.body?.studentNo);
    const displayName = sanitizeStudentText(req.body?.displayName || '', 80);

    if (!room || !Number.isInteger(studentNo) || studentNo < 1 || studentNo > 60) {
      return res.status(400).json({ error: 'กรุณาเลือกห้องเรียนและเลขที่ (1–60) ให้ถูกต้อง' });
    }

    let student = db
      .prepare('SELECT * FROM students WHERE room = ? AND student_no = ?')
      .get(room, studentNo);

    if (!student) {
      const prefix = room.includes('2') ? 'S2' : 'S1';
      const code = `${prefix}-${String(studentNo).padStart(2, '0')}`;
      const studentId = `stu_${code}_${crypto.randomBytes(2).toString('hex')}`;
      db.prepare(`
        INSERT INTO students (student_id, student_code, room, student_no, display_name)
        VALUES (?, ?, ?, ?, ?)
      `).run(studentId, code, room, studentNo, displayName || `นักเรียน ${code}`);
      student = db.prepare('SELECT * FROM students WHERE student_id = ?').get(studentId);
    } else if (displayName && displayName !== student.display_name) {
      db.prepare('UPDATE students SET display_name = ? WHERE student_id = ?').run(displayName, student.student_id);
      student = db.prepare('SELECT * FROM students WHERE student_id = ?').get(student.student_id);
    }

    const active = questionStore.getActive();
    if (!active.question) {
      return res.status(500).json({ error: 'ไม่พบโจทย์ที่เปิดใช้งานในระบบ' });
    }

    const session = getOrCreateSession(student.student_id, active.question.question_id);
    const token = signSessionToken({
      role: 'student',
      studentId: student.student_id,
      studentCode: student.student_code,
      room: student.room,
      studentNo: student.student_no,
    });

    res.cookie('cer_student_session', token, cookieOptions());
    return res.json({
      student: {
        student_id: student.student_id,
        student_code: student.student_code,
        room: student.room,
        student_no: student.student_no,
        display_name: student.display_name,
      },
      session: hydrateSession(session),
      question: stripRubricForStudent(active.question),
      unit: active.unit,
      token,
    });
  });

  app.post('/api/students/logout', (_req, res) => {
    res.clearCookie('cer_student_session', { path: '/' });
    res.json({ ok: true });
  });

  app.get('/api/sessions/me', (req, res) => {
    const studentAuth = extractStudentAuth(req);
    if (!studentAuth) return res.json({ authenticated: false });
    const active = questionStore.getActive();
    if (!active.question) return res.status(404).json({ error: 'ไม่มีโจทย์ที่เปิดใช้งาน' });
    const student = db.prepare('SELECT * FROM students WHERE student_id = ?').get(studentAuth.studentId);
    if (!student) return res.json({ authenticated: false });

    const session = getOrCreateSession(student.student_id, active.question.question_id);
    return res.json({
      authenticated: true,
      student: {
        student_id: student.student_id,
        student_code: student.student_code,
        room: student.room,
        student_no: student.student_no,
        display_name: student.display_name,
      },
      session: hydrateSession(session),
      question: stripRubricForStudent(active.question),
      unit: active.unit,
    });
  });

  app.post('/api/sessions/draft', requireStudent, (req, res) => {
    const active = questionStore.getActive();
    const session = getOrCreateSession(req.student.studentId, active.question.question_id);
    const cleanDraft = sanitizeStudentText(req.body?.draft || '', 1500);
    // Preserve locked Draft 1 once AI coaching has started; autosave into Draft 2 instead!
    if (session.draft_1_locked_at) {
      db.prepare('UPDATE sessions SET draft_2 = ?, updated_at = CURRENT_TIMESTAMP WHERE session_id = ?')
        .run(cleanDraft, session.session_id);
    } else {
      db.prepare('UPDATE sessions SET draft_1 = ?, updated_at = CURRENT_TIMESTAMP WHERE session_id = ?')
        .run(cleanDraft, session.session_id);
    }
    res.json({ ok: true, length: cleanDraft.length, target: session.draft_1_locked_at ? 'draft_2' : 'draft_1' });
  });

  // =========================================================================
  // 3. STEP 1 — LOCK DRAFT 1 + AI SOCRATIC COACH (Server-Side 2-Turn Cap) + DRAFT 2
  // =========================================================================
  app.post('/api/coach', aiCoachLimiter, async (req, res) => {
    try {
      const studentAuth = extractStudentAuth(req);
      const clean = sanitizeStudentText(req.body?.draft || '', 1500);
      if (clean.length < 40) {
        return res.status(400).json({ error: 'กรุณาเขียนคำตอบอย่างน้อย 40 ตัวอักษร' });
      }

      const active = questionStore.getActive();
      const questionConfig = active.question;
      if (!questionConfig) {
        return res.status(500).json({ error: 'ไม่พบโจทย์ที่เปิดใช้งาน' });
      }

      if (studentAuth) {
        const session = getOrCreateSession(studentAuth.studentId, questionConfig.question_id);
        if (session.ai_turns >= 2) {
          return res.status(429).json({
            error: 'ครบโควตาการปรึกษาโค้ช AI สูงสุด 2 รอบแล้ว กรุณาเลือกบันทึก Draft 2 เพื่อไปขั้นวิจารณ์เพื่อน',
            code: 'MAX_TURNS_EXCEEDED',
          });
        }
        const nextTurn = session.ai_turns + 1;
        const priorLog = safeJsonParse(session.ai_chat_log, []);

        const feedback = await runSocraticCoach({
          studentCode: studentAuth.studentCode,
          questionConfig,
          studentDraft: clean,
          turnNumber: nextTurn,
          previousHistory: priorLog,
        });

        const nowIso = new Date().toISOString();
        const updatedLog = [
          ...priorLog,
          {
            turn: nextTurn,
            student_draft_snapshot: clean,
            coach_reply: feedback,
            timestamp: nowIso,
          },
        ];

        // Lock Draft 1 permanently on Turn 1; store working revision in Draft 2 on Turn 2
        if (nextTurn === 1) {
          db.prepare(`
            UPDATE sessions
            SET draft_1 = ?, draft_1_locked_at = ?, draft_2 = ?, ai_chat_log = ?, ai_turns = ?, updated_at = CURRENT_TIMESTAMP
            WHERE session_id = ?
          `).run(clean, nowIso, clean, JSON.stringify(updatedLog), nextTurn, session.session_id);
        } else {
          db.prepare(`
            UPDATE sessions
            SET draft_2 = ?, ai_chat_log = ?, ai_turns = ?, updated_at = CURRENT_TIMESTAMP
            WHERE session_id = ?
          `).run(clean, JSON.stringify(updatedLog), nextTurn, session.session_id);
        }

        const refreshed = db.prepare('SELECT * FROM sessions WHERE session_id = ?').get(session.session_id);
        return res.json({
          turnNumber: nextTurn,
          remainingTurns: Math.max(0, 2 - nextTurn),
          feedback,
          chatLog: updatedLog,
          session: hydrateSession(refreshed),
        });
      }

      const requestedTurn = Number(req.body?.turnNumber || 1);
      const studentCode = sanitizeStudentText(req.body?.studentCode || 'S0-00', 20);
      const feedback = await runSocraticCoach({
        studentCode,
        questionConfig,
        studentDraft: clean,
        turnNumber: requestedTurn,
      });
      return res.json({
        turnNumber: requestedTurn,
        remainingTurns: Math.max(0, 2 - requestedTurn),
        feedback,
      });
    } catch (err) {
      const status = err.message === 'MAX_TURNS_EXCEEDED' ? 429 : 500;
      return res.status(status).json({ error: err.message });
    }
  });

  // =========================================================================
  // 4. STEP 2 & 3 — HYBRID DRAFT 2 LOCK -> PEER QUEUE + AI PEER-SIMULATOR
  // =========================================================================
  app.post('/api/peer/enqueue', requireStudent, (req, res) => {
    const active = questionStore.getActive();
    const questionId = active.question.question_id;
    const session = getOrCreateSession(req.student.studentId, questionId);

    if (session.ai_turns < 1) {
      return res.status(400).json({ error: 'กรุณาส่งร่างแรก (Draft 1) ให้โค้ช AI ช่วยตั้งคำถามอย่างน้อย 1 รอบก่อนเข้าขั้นวิจารณ์เพื่อน' });
    }

    const lockedDraft1 = session.draft_1 || sanitizeStudentText(req.body?.draft || '', 1500);
    if (lockedDraft1.length < 40) {
      return res.status(400).json({ error: 'Draft 1 ต้องมีอย่างน้อย 40 ตัวอักษร' });
    }

    const requestedAction = req.body?.draft2Action === 'kept_as_is' ? 'kept_as_is' : 'revised';
    const candidateDraft2 = sanitizeStudentText(req.body?.draft2 ?? req.body?.draft ?? session.draft_2 ?? lockedDraft1, 1500);
    if (candidateDraft2.length < 40) {
      return res.status(400).json({ error: 'Draft 2 ต้องมีอย่างน้อย 40 ตัวอักษร' });
    }

    const finalDraft2 = requestedAction === 'kept_as_is' ? lockedDraft1 : candidateDraft2;
    const effectiveAction = finalDraft2.trim() === lockedDraft1.trim() ? 'kept_as_is' : 'revised';

    const timestamps = safeJsonParse(session.step_timestamps, {});
    const nowIso = new Date().toISOString();
    if (!timestamps.draft2_locked_at) timestamps.draft2_locked_at = nowIso;
    if (!timestamps.step2_start) timestamps.step2_start = nowIso;

    db.prepare(`
      UPDATE sessions
      SET draft_2 = ?, draft2_action = ?, current_step = CASE WHEN current_step < 2 THEN 2 ELSE current_step END,
          step_timestamps = ?, updated_at = CURRENT_TIMESTAMP
      WHERE session_id = ?
    `).run(finalDraft2, effectiveAction, JSON.stringify(timestamps), session.session_id);

    const step1Sec = Number(req.body?.step1Sec);
    if (Number.isFinite(step1Sec) && step1Sec >= 0) {
      const qcRow = db.prepare('SELECT step_durations_json FROM telemetry_qc WHERE session_id = ?').get(session.session_id);
      const durations = safeJsonParse(qcRow?.step_durations_json, {});
      durations.step1 = Math.round(step1Sec);
      db.prepare('UPDATE telemetry_qc SET step_durations_json = ?, updated_at = CURRENT_TIMESTAMP WHERE session_id = ?')
        .run(JSON.stringify(durations), session.session_id);
    }

    peerQueue.enqueue(session.session_id, req.student.studentId, questionId);
    recomputeQuestionSimilarityAndQc(questionId);

    const updated = db.prepare('SELECT * FROM sessions WHERE session_id = ?').get(session.session_id);
    res.json({
      session: hydrateSession(updated),
      queueStats: peerQueue.getStats(questionId),
    });
  });

  app.post('/api/peer/pull', requireStudent, (req, res) => {
    const active = questionStore.getActive();
    const questionId = active.question.question_id;
    const allowFallback = Boolean(req.body?.allowFallback);

    const matchedItem = peerQueue.pullAndLock(questionId, req.student.studentId, allowFallback);
    if (!matchedItem) {
      return res.json({ matched: false, queueStats: peerQueue.getStats(questionId) });
    }
    return res.json({ matched: true, item: matchedItem, queueStats: peerQueue.getStats(questionId) });
  });

  app.post('/api/peer/submit-critique', requireStudent, (req, res) => {
    try {
      const active = questionStore.getActive();
      const questionId = active.question.question_id;
      const session = getOrCreateSession(req.student.studentId, questionId);

      const queueId = Number(req.body?.queueId);
      const strength = sanitizeStudentText(req.body?.strength || '', 600);
      const gap = sanitizeStudentText(req.body?.gap || '', 600);
      const selectedChips = Array.isArray(req.body?.selectedChips)
        ? req.body.selectedChips.map((c) => sanitizeStudentText(c, 200)).filter(Boolean).slice(0, 5)
        : [];

      if (!Number.isInteger(queueId) || queueId < 1) {
        return res.status(400).json({ error: 'ไม่พบรหัสคิวงานของเพื่อน' });
      }
      if (strength.length < 10 || gap.length < 10) {
        return res.status(400).json({ error: 'กรุณาเขียนทั้งจุดเด่นและข้อเสนอแนะอย่างน้อยช่องละ 10 ตัวอักษร' });
      }

      const result = peerQueue.completeReview(queueId, req.student.studentId, session.session_id, {
        strength,
        gap,
        selected_chips: selectedChips,
      });

      const timestamps = safeJsonParse(session.step_timestamps, {});
      timestamps.step3_start = timestamps.step3_start || new Date().toISOString();
      db.prepare('UPDATE sessions SET step_timestamps = ? WHERE session_id = ?')
        .run(JSON.stringify(timestamps), session.session_id);

      const step2Sec = Number(req.body?.step2Sec);
      if (Number.isFinite(step2Sec) && step2Sec >= 0) {
        const qcRow = db.prepare('SELECT step_durations_json FROM telemetry_qc WHERE session_id = ?').get(session.session_id);
        const durations = safeJsonParse(qcRow?.step_durations_json, {});
        durations.step2 = Math.round(step2Sec);
        db.prepare('UPDATE telemetry_qc SET step_durations_json = ?, updated_at = CURRENT_TIMESTAMP WHERE session_id = ?')
          .run(JSON.stringify(durations), session.session_id);
      }

      recomputeQuestionSimilarityAndQc(questionId);
      const updated = db.prepare('SELECT * FROM sessions WHERE session_id = ?').get(session.session_id);
      return res.json({ ok: true, reviewResult: result, session: hydrateSession(updated) });
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
  });

  app.get('/api/peer/feedback-status', requireStudent, async (req, res) => {
    try {
      const active = questionStore.getActive();
      const questionConfig = active.question;
      const session = getOrCreateSession(req.student.studentId, questionConfig.question_id);

      if (session.critique_received && session.critique_source !== 'pending') {
        return res.json({
          ready: true,
          source: session.critique_source,
          critique: safeJsonParse(session.critique_received, null),
        });
      }

      const allowAiFallback = req.query.allowAiFallback === 'true';
      if (!allowAiFallback) {
        return res.json({ ready: false, source: 'pending', critique: null });
      }

      // 30-second Deadlock-Free Fallback: invoke AI Peer-Simulator on Draft 2 (or Draft 1)
      const simulated = await runAiPeerSimulator({
        studentCode: req.student.studentCode,
        questionConfig,
        studentDraft: (session.draft_2 && session.draft_2.trim()) ? session.draft_2 : (session.draft_1 || ''),
      });

      db.prepare(`
        UPDATE sessions
        SET critique_received = ?, critique_source = 'ai_peer_sim', updated_at = CURRENT_TIMESTAMP
        WHERE session_id = ? AND critique_source = 'pending'
      `).run(JSON.stringify(simulated), session.session_id);

      const refreshed = db.prepare('SELECT * FROM sessions WHERE session_id = ?').get(session.session_id);
      return res.json({
        ready: true,
        source: refreshed.critique_source,
        critique: safeJsonParse(refreshed.critique_received, simulated),
      });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  // =========================================================================
  // 5. STEP 4 — SPLIT-VIEW DRAFT 3 FINAL REVISION, PAPER SYNC & TELEMETRY
  // =========================================================================
  app.post('/api/sessions/step', requireStudent, (req, res) => {
    const active = questionStore.getActive();
    const session = getOrCreateSession(req.student.studentId, active.question.question_id);
    const targetStep = Number(req.body?.step);
    if (![1, 2, 3, 4].includes(targetStep)) {
      return res.status(400).json({ error: 'Invalid step' });
    }
    const timestamps = safeJsonParse(session.step_timestamps, {});
    const key = `step${targetStep}_start`;
    if (!timestamps[key]) timestamps[key] = new Date().toISOString();

    db.prepare(`
      UPDATE sessions
      SET current_step = CASE WHEN ? > current_step THEN ? ELSE current_step END,
          step_timestamps = ?, updated_at = CURRENT_TIMESTAMP
      WHERE session_id = ?
    `).run(targetStep, targetStep, JSON.stringify(timestamps), session.session_id);

    const updated = db.prepare('SELECT * FROM sessions WHERE session_id = ?').get(session.session_id);
    res.json({ session: hydrateSession(updated) });
  });

  app.post('/api/sessions/final', requireStudent, (req, res) => {
    const active = questionStore.getActive();
    const questionId = active.question.question_id;
    const session = getOrCreateSession(req.student.studentId, questionId);

    const finalDraft = sanitizeStudentText(req.body?.finalDraft || '', 2000);
    if (finalDraft.length < 40) {
      return res.status(400).json({ error: 'กรุณาเขียนคำตอบ Draft 3 (ฉบับปรับปรุง) อย่างน้อย 40 ตัวอักษร' });
    }

    const nowIso = new Date().toISOString();
    const timestamps = safeJsonParse(session.step_timestamps, {});
    timestamps.completed_at = nowIso;

    db.prepare(`
      UPDATE sessions
      SET final_draft = ?, current_step = 4, step_timestamps = ?,
          completed_at = ?, updated_at = CURRENT_TIMESTAMP
      WHERE session_id = ?
    `).run(finalDraft, JSON.stringify(timestamps), nowIso, session.session_id);

    const step4Sec = Number(req.body?.step4Sec);
    if (Number.isFinite(step4Sec) && step4Sec >= 0) {
      const qcRow = db.prepare('SELECT step_durations_json FROM telemetry_qc WHERE session_id = ?').get(session.session_id);
      const durations = safeJsonParse(qcRow?.step_durations_json, {});
      durations.step4 = Math.round(step4Sec);
      db.prepare('UPDATE telemetry_qc SET step_durations_json = ? WHERE session_id = ?')
        .run(JSON.stringify(durations), session.session_id);
    }

    recomputeQuestionSimilarityAndQc(questionId);

    const updated = db.prepare('SELECT * FROM sessions WHERE session_id = ?').get(session.session_id);
    const hydrated = hydrateSession(updated);

    // Non-blocking PDPA-safe real-time sync to Google Sheets Backend Review
    const singleRow = buildSheetsPayloadRows(questionId).find((row) => row.session_id === hydrated.session_id);
    if (singleRow) {
      backupSessionToSheets(singleRow)
        .then((result) => {
          if (result?.ok) {
            db.prepare('UPDATE sessions SET sheets_synced_at = CURRENT_TIMESTAMP WHERE session_id = ?')
              .run(hydrated.session_id);
          }
        })
        .catch(() => {});
    }

    res.json({ session: hydrated });
  });

  app.post('/api/sessions/paper-sync', requireStudent, (req, res) => {
    const active = questionStore.getActive();
    const session = getOrCreateSession(req.student.studentId, active.question.question_id);
    db.prepare('UPDATE sessions SET paper_synced = 1, updated_at = CURRENT_TIMESTAMP WHERE session_id = ?')
      .run(session.session_id);
    const updated = db.prepare('SELECT * FROM sessions WHERE session_id = ?').get(session.session_id);
    res.json({ session: hydrateSession(updated) });
  });

  app.post('/api/telemetry/beacon', requireStudent, (req, res) => {
    const active = questionStore.getActive();
    const questionId = active.question.question_id;
    const session = getOrCreateSession(req.student.studentId, questionId);

    const pasteBlocked = Math.max(0, Math.min(500, Number(req.body?.pasteBlocked || 0)));
    const tabBlurCount = Math.max(0, Math.min(500, Number(req.body?.tabBlurCount || 0)));
    const totalBlurSec = Math.max(0, Math.min(3600, Number(req.body?.totalBlurSec || 0)));
    const stepDurations = req.body?.stepDurations && typeof req.body.stepDurations === 'object'
      ? req.body.stepDurations
      : null;

    const existing = db.prepare('SELECT * FROM telemetry_qc WHERE session_id = ?').get(session.session_id);
    const mergedDurations = {
      ...safeJsonParse(existing?.step_durations_json, {}),
      ...(stepDurations || {}),
    };

    db.prepare(`
      INSERT INTO telemetry_qc (session_id, paste_blocked, tab_blur_count, total_blur_sec, step_durations_json, updated_at)
      VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(session_id) DO UPDATE SET
        paste_blocked = MAX(telemetry_qc.paste_blocked, excluded.paste_blocked),
        tab_blur_count = MAX(telemetry_qc.tab_blur_count, excluded.tab_blur_count),
        total_blur_sec = MAX(telemetry_qc.total_blur_sec, excluded.total_blur_sec),
        step_durations_json = excluded.step_durations_json,
        updated_at = CURRENT_TIMESTAMP
    `).run(session.session_id, pasteBlocked, tabBlurCount, totalBlurSec, JSON.stringify(mergedDurations));

    recomputeQuestionSimilarityAndQc(questionId);
    const refreshed = db.prepare('SELECT * FROM telemetry_qc WHERE session_id = ?').get(session.session_id);
    res.json({
      ok: true,
      qc_flags: safeJsonParse(refreshed?.qc_flags, []),
      traffic_light: refreshed?.traffic_light || 'green',
    });
  });

  // =========================================================================
  // 6. TEACHER iPAD ADMIN + PROFESSOR SHOWCASE + GOOGLE SHEETS SYNC CENTER
  // =========================================================================
  app.post('/api/admin/login', adminPinLimiter, (req, res) => {
    const ok = verifyAdminPin(req.body?.pin);
    if (!ok) return res.status(401).json({ error: 'PIN ไม่ถูกต้อง' });
    const token = signSessionToken({ role: 'admin', loginAt: Date.now() }, 60 * 60 * 12);
    res.cookie('cer_admin_session', token, cookieOptions(12 * 60 * 60 * 1000));
    return res.json({ authenticated: true, token });
  });

  app.post('/api/admin/logout', (_req, res) => {
    res.clearCookie('cer_admin_session', { path: '/' });
    res.json({ ok: true });
  });

  app.get('/api/admin/me', (req, res) => {
    const cookieToken = req.cookies?.cer_admin_session;
    const authHeader = req.headers.authorization?.startsWith('Bearer ')
      ? req.headers.authorization.slice(7)
      : null;
    const verified = verifySessionToken(cookieToken || authHeader);
    res.json({ authenticated: Boolean(verified && verified.role === 'admin') });
  });

  app.get('/api/admin/overview', requireAdmin, (req, res) => {
    const active = questionStore.getActive();
    const questionId = sanitizeStudentText(req.query.questionId || active.question?.question_id || '', 50);
    const roomFilter = sanitizeStudentText(req.query.room || '', 40);

    const params = [questionId];
    let roomClause = '';
    if (roomFilter && roomFilter !== 'ALL') {
      roomClause = 'AND st.room = ?';
      params.push(roomFilter);
    }

    const rows = db.prepare(`
      SELECT
        s.session_id, st.student_code, st.room, st.student_no, st.display_name,
        s.question_id, s.current_step, s.ai_turns, s.critique_source,
        s.paper_synced, s.sheets_synced_at, s.completed_at,
        s.draft_1, s.draft_2, s.draft2_action, s.final_draft,
        s.ai_chat_log, s.critique_received,
        q.paste_blocked, q.tab_blur_count, q.total_blur_sec,
        q.step_durations_json, q.edit_ratio_d1_d2, q.edit_ratio_d2_d3, q.edit_distance_ratio,
        q.max_similarity_score, q.similarity_cluster_id, q.qc_flags, q.traffic_light
      FROM sessions s
      JOIN students st ON s.student_id = st.student_id
      LEFT JOIN telemetry_qc q ON s.session_id = q.session_id
      WHERE s.question_id = ? ${roomClause}
      ORDER BY st.room ASC, st.student_no ASC
    `).all(...params);

    const totalStudents = roomFilter && roomFilter !== 'ALL'
      ? db.prepare('SELECT COUNT(*) AS c FROM students WHERE room = ?').get(roomFilter).c
      : db.prepare('SELECT COUNT(*) AS c FROM students').get().c;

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

    const scoreStmt = db.prepare(`
      SELECT draft_stage, rater_id, claim_level, evidence_level, reasoning_level, overall_level, notes
      FROM cer_scores WHERE session_id = ? AND rater_id = 'rater_1'
    `);

    const transitionMatrix = {
      L1: { L1: 0, L2: 0, L3: 0 },
      L2: { L1: 0, L2: 0, L3: 0 },
      L3: { L1: 0, L2: 0, L3: 0 },
    };
    const stageScoreSums = { draft_1: [], draft_2: [], draft_3: [] };

    const studentsView = rows.map((r) => {
      const durations = safeJsonParse(r.step_durations_json, {});
      const flags = safeJsonParse(r.qc_flags, []);
      const light = r.traffic_light || 'green';
      const scoresList = scoreStmt.all(r.session_id);
      const scoresByStage = Object.fromEntries(scoresList.map((sc) => [sc.draft_stage, sc]));

      if (scoresByStage.draft_1) stageScoreSums.draft_1.push(scoresByStage.draft_1.overall_level);
      if (scoresByStage.draft_2) stageScoreSums.draft_2.push(scoresByStage.draft_2.overall_level);
      if (scoresByStage.draft_3) stageScoreSums.draft_3.push(scoresByStage.draft_3.overall_level);
      if (scoresByStage.draft_1 && scoresByStage.draft_3) {
        const fromKey = `L${scoresByStage.draft_1.overall_level}`;
        const toKey = `L${scoresByStage.draft_3.overall_level}`;
        if (transitionMatrix[fromKey]?.[toKey] !== undefined) {
          transitionMatrix[fromKey][toKey]++;
        }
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

      if (typeof durations.step1 === 'number') step1Durations.push(durations.step1);
      if (typeof durations.step2 === 'number') step2Durations.push(durations.step2);
      if (r.draft2_action && r.draft2_action !== 'pending') editD1D2.push(r.edit_ratio_d1_d2 || 0);
      if (r.completed_at) {
        editD2D3.push(r.edit_ratio_d2_d3 || 0);
        editTotal.push(r.edit_distance_ratio || 0);
      }

      if (r.similarity_cluster_id) {
        if (!clusters[r.similarity_cluster_id]) clusters[r.similarity_cluster_id] = [];
        clusters[r.similarity_cluster_id].push({
          student_code: r.student_code,
          room: r.room,
          similarity: r.max_similarity_score,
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
        sheets_synced_at: r.sheets_synced_at || null,
        ai_turns: r.ai_turns,
        critique_source: r.critique_source,
        draft_1: r.draft_1 || '',
        draft_2: r.draft_2 || '',
        draft2_action: r.draft2_action || 'pending',
        final_draft: r.final_draft || '',
        ai_chat_log: safeJsonParse(r.ai_chat_log, []),
        critique_received: safeJsonParse(r.critique_received, null),
        paste_blocked: r.paste_blocked || 0,
        tab_blur_count: r.tab_blur_count || 0,
        total_blur_sec: r.total_blur_sec || 0,
        step_durations: durations,
        edit_ratio_d1_d2: r.edit_ratio_d1_d2 || 0,
        edit_ratio_d2_d3: r.edit_ratio_d2_d3 || 0,
        edit_distance_ratio: r.edit_distance_ratio || 0,
        max_similarity_score: r.max_similarity_score || 0,
        similarity_cluster_id: r.similarity_cluster_id,
        qc_flags: flags,
        traffic_light: light,
        cer_scores: scoresByStage,
      };
    });

    const avg = (arr) => (arr.length ? Number((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(3)) : 0);

    // Longitudinal 3-PAOR-Cycle Progression across all cycles in SQLite
    const cycleRows = db.prepare(`
      SELECT qu.cycle, qu.question_id, qu.sub_unit,
             COUNT(DISTINCT s.session_id) AS n_sessions,
             SUM(CASE WHEN s.completed_at IS NOT NULL THEN 1 ELSE 0 END) AS n_completed,
             AVG(CASE WHEN s.completed_at IS NOT NULL THEN q.edit_ratio_d1_d2 END) AS avg_d1_d2,
             AVG(CASE WHEN s.completed_at IS NOT NULL THEN q.edit_ratio_d2_d3 END) AS avg_d2_d3,
             AVG(CASE WHEN s.completed_at IS NOT NULL THEN q.edit_distance_ratio END) AS avg_total_edit,
             AVG(CASE WHEN cs.draft_stage = 'draft_1' THEN cs.overall_level END) AS avg_l_d1,
             AVG(CASE WHEN cs.draft_stage = 'draft_2' THEN cs.overall_level END) AS avg_l_d2,
             AVG(CASE WHEN cs.draft_stage = 'draft_3' THEN cs.overall_level END) AS avg_l_d3
      FROM questions qu
      LEFT JOIN sessions s ON qu.question_id = s.question_id
      LEFT JOIN telemetry_qc q ON s.session_id = q.session_id
      LEFT JOIN cer_scores cs ON s.session_id = cs.session_id AND cs.rater_id = 'rater_1'
      GROUP BY qu.cycle, qu.question_id, qu.sub_unit
      ORDER BY qu.cycle ASC, qu.question_id ASC
    `).all();

    res.json({
      questionId,
      totalRegisteredStudents: totalStudents,
      activeSessions: rows.length,
      sheetsWebhookConfigured: isSheetsWebhookConfigured(),
      sheetsSecretConfigured: isSheetsSecretConfigured(),
      funnel,
      trafficLights,
      critiqueSources,
      draft2Actions,
      queueStats: peerQueue.getStats(questionId),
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
      paorCycles: cycleRows.map((c) => ({
        cycle: c.cycle,
        question_id: c.question_id,
        sub_unit: c.sub_unit,
        n_sessions: c.n_sessions || 0,
        n_completed: c.n_completed || 0,
        avg_d1_d2: c.avg_d1_d2 ? Number(c.avg_d1_d2.toFixed(3)) : 0,
        avg_d2_d3: c.avg_d2_d3 ? Number(c.avg_d2_d3.toFixed(3)) : 0,
        avg_total_edit: c.avg_total_edit ? Number(c.avg_total_edit.toFixed(3)) : 0,
        avg_l_d1: c.avg_l_d1 ? Number(c.avg_l_d1.toFixed(2)) : 0,
        avg_l_d2: c.avg_l_d2 ? Number(c.avg_l_d2.toFixed(2)) : 0,
        avg_l_d3: c.avg_l_d3 ? Number(c.avg_l_d3.toFixed(2)) : 0,
      })),
      duplicateClusters: clusters,
      students: studentsView,
    });
  });

  // Built-in Teacher / Co-Rater CER 3-Level Rubric Scoring Endpoint
  app.post('/api/admin/scores', requireAdmin, (req, res) => {
    const sessionId = sanitizeStudentText(req.body?.sessionId || '', 60);
    const raterId = sanitizeStudentText(req.body?.raterId || 'rater_1', 30);
    const draftStage = req.body?.draftStage;
    const claimLevel = Number(req.body?.claimLevel);
    const evidenceLevel = Number(req.body?.evidenceLevel);
    const reasoningLevel = Number(req.body?.reasoningLevel);
    const overallLevel = Number(req.body?.overallLevel || Math.round((claimLevel + evidenceLevel + reasoningLevel) / 3));
    const notes = sanitizeStudentText(req.body?.notes || '', 400);

    if (!sessionId || !['draft_1', 'draft_2', 'draft_3'].includes(draftStage)) {
      return res.status(400).json({ error: 'Invalid sessionId or draftStage' });
    }
    for (const lvl of [claimLevel, evidenceLevel, reasoningLevel, overallLevel]) {
      if (![1, 2, 3].includes(lvl)) {
        return res.status(400).json({ error: 'CER Levels must be 1, 2, or 3' });
      }
    }

    db.prepare(`
      INSERT INTO cer_scores (
        session_id, rater_id, draft_stage, claim_level, evidence_level, reasoning_level, overall_level, notes, scored_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(session_id, rater_id, draft_stage) DO UPDATE SET
        claim_level = excluded.claim_level,
        evidence_level = excluded.evidence_level,
        reasoning_level = excluded.reasoning_level,
        overall_level = excluded.overall_level,
        notes = excluded.notes,
        scored_at = CURRENT_TIMESTAMP
    `).run(sessionId, raterId, draftStage, claimLevel, evidenceLevel, reasoningLevel, overallLevel, notes);

    return res.json({ ok: true, sessionId, draftStage, overallLevel });
  });

  app.get('/api/admin/questions', requireAdmin, (_req, res) => {
    res.json({
      ...questionStore.getUnitMeta(),
      questions: questionStore.listAll(),
    });
  });

  app.post('/api/admin/questions/activate', requireAdmin, (req, res) => {
    try {
      const questionId = sanitizeStudentText(req.body?.questionId || '', 60);
      const activated = questionStore.activate(questionId);
      res.json({ ok: true, activeQuestion: activated });
    } catch (err) {
      res.status(404).json({ error: err.message });
    }
  });

  app.post('/api/admin/questions/upsert', requireAdmin, (req, res) => {
    try {
      const saved = questionStore.upsert(req.body?.question);
      res.json({ ok: true, question: saved });
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message });
    }
  });

  // Google Sheets Backend Review Bulk Sync
  app.post('/api/admin/sheets/sync', requireAdmin, async (req, res) => {
    const questionId = sanitizeStudentText(req.body?.questionId || '', 60);
    const records = buildSheetsPayloadRows(questionId);
    const result = await pushRowsToSheets(records, { mode: 'upsert' });
    if (result.ok && records.length > 0) {
      const markSynced = db.prepare('UPDATE sessions SET sheets_synced_at = CURRENT_TIMESTAMP WHERE session_id = ?');
      const tx = db.transaction((items) => {
        for (const item of items) markSynced.run(item.session_id);
      });
      tx(records);
    }
    res.json({ ...result, totalRecords: records.length });
  });

  app.get('/api/admin/export/csv', requireAdmin, (req, res) => {
    const questionId = sanitizeStudentText(req.query.questionId || '', 60);
    const records = buildSheetsPayloadRows(questionId);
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

    const bomCsv = `\uFEFF${lines.join('\n')}`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="car_3draft_coding_${questionId || 'all'}.csv"`);
    res.send(bomCsv);
  });

  app.get('/api/admin/export/tsv', requireAdmin, (req, res) => {
    const questionId = sanitizeStudentText(req.query.questionId || '', 60);
    const records = buildSheetsPayloadRows(questionId);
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

  // Comprehensive 3-Draft + 3-PAOR-Cycle Demo Seeder for Professor Meeting
  app.post('/api/admin/demo/seed', requireAdmin, (_req, res) => {
    const nowIso = new Date().toISOString();

    const cycle2Cases = [
      {
        qId: 'BIO4-92-Q1', room: 'ม.4 วช1', no: 1, step: 4, completed: true, paper: 1, aiTurns: 2, source: 'peer_human',
        paste: 0, blur: 0, s1: 145, s2: 92, d2Act: 'revised',
        d1: 'พื้นที่นี้น่าจะเป็นไบโอมป่าดิบชื้น พบในภาคใต้ของประเทศไทยเพราะมีต้นไม้ใหญ่และเฟิร์น',
        d2: 'พื้นที่นี้อยู่ในไบโอมป่าเขตร้อน (ป่าดิบชื้น) พบมากในภาคใต้ของไทย อ้างอิงจากใบงานที่พบไม้พื้นล่างอย่างเฟิร์น มอส หวาย และไม้ต้นขนาดใหญ่เช่นยางนา ตะเคียนที่เป็นไม้ใบกว้างไม่ผลัดใบ',
        d3: 'พื้นที่นี้อยู่ในไบโอมป่าเขตร้อน (ป่าดิบชื้น) และพบมากในภาคใต้หรือภาคตะวันออกของไทย โดยอ้างอิงหลักฐานจากตารางที่มีปริมาณน้ำฝนเฉลี่ยสูงกว่า 2,000 มม./ปี ตลอดทั้งปี ร่วมกับพืชเด่นยางนา ตะเคียน เฟิร์น มอส หวาย ซึ่งเป็นไม้ใบกว้างไม่ผลัดใบ เนื่องจากอุณหภูมิสูงและฝนตกชุกดินจึงชื้นตลอดปี พืชไม่ต้องผลัดใบเพื่อลดการคายน้ำและเกิดความหลากหลายทางชีวภาพสูง',
        scores: { draft_1: [2, 1, 1, 1], draft_2: [3, 2, 2, 2], draft_3: [3, 3, 3, 3] },
      },
      {
        qId: 'BIO4-92-Q1', room: 'ม.4 วช1', no: 2, step: 4, completed: true, paper: 1, aiTurns: 2, source: 'peer_human',
        paste: 0, blur: 1, s1: 128, s2: 76, d2Act: 'revised',
        d1: 'คิดว่าเป็นป่าเขตร้อนภาคใต้ของไทย เพราะพบต้นยางนา ตะเคียน และมีสัตว์หลายชนิด',
        d2: 'สรุปได้ว่าเป็นไบโอมป่าเขตร้อน (ป่าดิบชื้น) ภาคใต้และภาคตะวันออกของไทย เพราะมีปริมาณน้ำฝนรายเดือนสูงสม่ำเสมอและพบพืชใบกว้างไม่ผลัดใบ เช่น ยางนา ตะเคียน เฟิร์น มอส',
        d3: 'สรุปได้ว่าเป็นไบโอมป่าเขตร้อน (ป่าดิบชื้น) บริเวณภาคใต้และภาคตะวันออกของไทย หลักฐานคือข้อมูลปริมาณน้ำฝนรายเดือนในใบงานที่สูงสม่ำเสมอตลอดปีร่วมกับไม้พื้นล่างอย่างเฟิร์น มอส หวาย เหตุผลทางชีววิทยาคือความชื้นและแสงแดดที่สม่ำเสมอเอื้อให้พืชไม่ผลัดใบเพื่อรักษาการสังเคราะห์ด้วยแสงและสร้างเรือนยอดหลายชั้นรองรับนกและสัตว์เลี้ยงลูกด้วยน้ำนมหลากหลายชนิด',
        scores: { draft_1: [2, 2, 1, 1], draft_2: [3, 2, 2, 2], draft_3: [3, 3, 3, 3] },
      },
      {
        qId: 'BIO4-92-Q1', room: 'ม.4 วช1', no: 3, step: 4, completed: true, paper: 1, aiTurns: 1, source: 'ai_peer_sim',
        paste: 0, blur: 0, s1: 38, s2: 65, d2Act: 'kept_as_is', // Yellow FLAG_FAST_S1 + kept_as_is
        d1: 'พื้นที่นี้คือป่าดิบชื้น พบในภาคใต้ของไทยเพราะมีฝนตกมากและต้นไม้ไม่ผลัดใบ',
        d2: 'พื้นที่นี้คือป่าดิบชื้น พบในภาคใต้ของไทยเพราะมีฝนตกมากและต้นไม้ไม่ผลัดใบ',
        d3: 'พื้นที่นี้คือไบโอมป่าดิบชื้นในภาคใต้ของประเทศไทย เนื่องจากมีหลักฐานจากตารางน้ำฝนที่มีฝนตกชุกตลอดปีและพบพืชใบกว้างไม่ผลัดใบ เช่น ยางนา ตะเคียน ทำให้พืชได้รับน้ำเพียงพอจึงไม่จำเป็นต้องผลัดใบเพื่อลดการคายน้ำ',
        scores: { draft_1: [2, 1, 1, 1], draft_2: [2, 1, 1, 1], draft_3: [3, 2, 2, 2] },
      },
      {
        qId: 'BIO4-92-Q1', room: 'ม.4 วช1', no: 4, step: 4, completed: true, paper: 0, aiTurns: 2, source: 'peer_human',
        paste: 3, blur: 4, s1: 110, s2: 50, d2Act: 'revised', // Red: Paste + Blur + Dup
        d1: 'พื้นที่นี้คือไบโอมป่าดิบชื้นในภาคใต้เพราะมีฝนตกตลอดปีและมียางนา ตะเคียน เฟิร์น มอส หวาย',
        d2: 'พื้นที่นี้คือไบโอมป่าเขตร้อนแบบป่าดิบชื้นในภาคใต้ของไทย เพราะตารางปริมาณน้ำฝนสูงตลอดปีและมีพืชเด่นคือยางนา ตะเคียน',
        d3: 'พื้นที่นี้คือไบโอมป่าเขตร้อนแบบป่าดิบชื้นในภาคใต้ของไทย เพราะตารางปริมาณน้ำฝนสูงตลอดปีและมีพืชเด่นคือยางนา ตะเคียน เฟิร์น มอส หวาย ไม่ผลัดใบเพราะอากาศชื้นตลอดปี',
        scores: { draft_1: [2, 2, 1, 2], draft_2: [2, 2, 2, 2], draft_3: [3, 2, 2, 2] },
      },
      {
        qId: 'BIO4-92-Q1', room: 'ม.4 วช1', no: 5, step: 4, completed: true, paper: 0, aiTurns: 1, source: 'peer_human',
        paste: 2, blur: 2, s1: 95, s2: 55, d2Act: 'revised', // Duplicate with S1-04 (DUP-01)
        d1: 'พื้นที่นี้คือไบโอมป่าดิบชื้นในภาคใต้เพราะมีฝนตกตลอดปีและมียางนา ตะเคียน เฟิร์น มอส',
        d2: 'พื้นที่นี้คือไบโอมป่าเขตร้อนในภาคใต้ของไทยเพราะมีฝนตกตลอดปีและพืชเด่นยางนา ตะเคียน',
        d3: 'พื้นที่นี้คือไบโอมป่าเขตร้อนแบบป่าดิบชื้นในภาคใต้ของไทย เพราะตารางปริมาณน้ำฝนสูงตลอดปีและมีพืชเด่นคือยางนา ตะเคียน เฟิร์น มอส หวาย ไม่ผลัดใบเพราะอากาศชื้นตลอดปี',
        scores: { draft_1: [2, 2, 1, 2], draft_2: [2, 2, 1, 2], draft_3: [3, 2, 2, 2] },
      },
      {
        qId: 'BIO4-92-Q1', room: 'ม.4 วช2', no: 1, step: 4, completed: true, paper: 1, aiTurns: 2, source: 'peer_human',
        paste: 0, blur: 0, s1: 102, s2: 70, d2Act: 'kept_as_is', // Red FLAG_NO_REV
        d1: 'พื้นที่นี้อยู่ในไบโอมป่าดิบชื้นภาคใต้เพราะพบต้นยางนา ตะเคียน เฟิร์น มอส หวาย และฝนตกชุก',
        d2: 'พื้นที่นี้อยู่ในไบโอมป่าดิบชื้นภาคใต้เพราะพบต้นยางนา ตะเคียน เฟิร์น มอส หวาย และฝนตกชุก',
        d3: 'พื้นที่นี้อยู่ในไบโอมป่าดิบชื้นภาคใต้เพราะพบต้นยางนา ตะเคียน เฟิร์น มอส หวาย และฝนตกชุก',
        scores: { draft_1: [2, 2, 1, 2], draft_2: [2, 2, 1, 2], draft_3: [2, 2, 1, 2] },
      },
      {
        qId: 'BIO4-92-Q1', room: 'ม.4 วช2', no: 2, step: 2, completed: false, paper: 0, aiTurns: 1, source: 'pending',
        paste: 0, blur: 0, s1: 120, s2: null, d2Act: 'revised',
        d1: 'พื้นที่นี้น่าจะอยู่ในไบโอมป่าเขตร้อนภาคใต้ของไทย เพราะมีไม้พื้นล่างเช่นเฟิร์น มอส และต้นยางนาที่ไม่ผลัดใบแสดงว่าฝนตกมาก',
        d2: 'พื้นที่นี้อยู่ในไบโอมป่าเขตร้อนภาคใต้ของไทย มีหลักฐานคือเฟิร์น มอส ยางนา ตะเคียน และตารางน้ำฝนสูงตลอดปีทำให้ดินชื้นและพืชไม่ผลัดใบ',
        d3: '',
        scores: null,
      },
    ];

    // Longitudinal Cycle 1 (9.1) & Cycle 3 (9.3) seeded comparison sessions for the Professor's PAOR chart
    const longitudinalCases = [
      {
        qId: 'BIO4-91-Q1', room: 'ม.4 วช1', no: 1, step: 4, completed: true, paper: 1, aiTurns: 2, source: 'peer_human',
        paste: 0, blur: 0, s1: 155, s2: 88, d2Act: 'revised',
        d1: 'นกกระยางได้พลังงานน้อยสุดและมีสารพิษมากสุด ปลาช่อนจะลดลง',
        d2: 'นกกระยางได้รับพลังงานน้อยที่สุดตามกฎ 10% จาก 10,000 kcal แต่สะสมสารพิษสูงสุดเพราะกินต่อกันเป็นทอดๆ',
        d3: 'นกกระยางได้รับพลังงานน้อยที่สุดราว 1 kcal จากพลังงานตั้งต้น 10,000 kcal ตามกฎ 10% ที่สูญเสียพลังงานเป็นความร้อนทุกขั้น แต่สะสมสารพิษออร์กาโนคลอรีนเข้มข้นสูงสุดจาก Biomagnification และเมื่อแพลงก์ตอนสัตว์ลดลง 60% ปลาเล็กขาดอาหารส่งผลแบบ Bottom-up ให้ประชากรปลาช่อนลดลง',
        scores: { draft_1: [2, 1, 1, 1], draft_2: [2, 2, 2, 2], draft_3: [3, 3, 2, 2] },
      },
      {
        qId: 'BIO4-91-Q1', room: 'ม.4 วช1', no: 2, step: 4, completed: true, paper: 1, aiTurns: 1, source: 'ai_peer_sim',
        paste: 0, blur: 1, s1: 130, s2: 75, d2Act: 'revised',
        d1: 'นกกระยางสะสมสารพิษสูงสุดเพราะอยู่บนสุดของสายใยอาหาร',
        d2: 'นกกระยางได้พลังงานน้อยที่สุดตามกฎ 10% และสะสมสารพิษเข้มข้นสูงสุดจากสารตั้งต้น 0.002 ppm',
        d3: 'นกกระยางได้รับพลังงานน้อยที่สุดเพราะสูญเสียพลังงาน 90% ในแต่ละลำดับขั้นการกิน แต่เกิดการเพิ่มความเข้มข้นทางชีวภาพของสารพิษ 0.002 ppm ส่วนปลาช่อนจะลดลงเนื่องจากแพลงก์ตอนสัตว์ลดลง 60% ทำให้ปลาเล็กที่เป็นเหยื่อลดลงตาม',
        scores: { draft_1: [1, 1, 1, 1], draft_2: [2, 2, 1, 2], draft_3: [3, 2, 2, 2] },
      },
      {
        qId: 'BIO4-93-Q1', room: 'ม.4 วช1', no: 1, step: 4, completed: true, paper: 1, aiTurns: 2, source: 'peer_human',
        paste: 0, blur: 0, s1: 140, s2: 82, d2Act: 'revised',
        d1: 'พื้นที่ A เป็นปฐมภูมิ พื้นที่ B เป็นทุติยภูมิ และ B ฟื้นตัวเร็วกว่าเพราะมีดินอยู่แล้ว',
        d2: 'พื้นที่ A เกิดการเปลี่ยนแปลงแทนที่แบบปฐมภูมิบนลานหินภูเขาไฟเริ่มจากไลเคนและมอส 1-10 ปี ส่วนพื้นที่ B เป็นแบบทุติยภูมิพบหญ้าใน 2 ปีและไม้พุ่มใน 5 ปีเพราะมีดินและเมล็ดพืชเดิม',
        d3: 'พื้นที่ A เกิดการเปลี่ยนแปลงแทนที่แบบปฐมภูมิ (Primary Succession) บนลานหินที่ไม่มีดิน โดยสิ่งมีชีวิตบุกเบิกอย่างไลเคนและมอสต้องใช้เวลา 1–10 ปีในการผุพังหินและสะสมฮิวมัสสร้างชั้นดินก่อน ส่วนพื้นที่ B เป็นแบบทุติยภูมิ (Secondary Succession) ที่ยังคงมีชั้นดิน อินทรียวัตถุ จุลินทรีย์ และคลังเมล็ดพืชเดิมจึงเกิดหญ้าใน 2 ปีและไม้พุ่มใน 5 ปี เข้าสู่สังคมสมบูรณ์ได้เร็วกว่ามาก',
        scores: { draft_1: [2, 1, 2, 2], draft_2: [3, 3, 2, 3], draft_3: [3, 3, 3, 3] },
      },
      {
        qId: 'BIO4-93-Q1', room: 'ม.4 วช1', no: 2, step: 4, completed: true, paper: 1, aiTurns: 2, source: 'peer_human',
        paste: 0, blur: 0, s1: 122, s2: 79, d2Act: 'revised',
        d1: 'A เป็นการเปลี่ยนแปลงแทนที่แบบปฐมภูมิ B เป็นทุติยภูมิเพราะหลังไฟป่ายังมีดินเหลืออยู่',
        d2: 'A เป็นแบบปฐมภูมิเริ่มจากหินภูเขาไฟและไลเคน 1-10 ปี ส่วน B เป็นทุติยภูมิพบหญ้าใน 2 ปี ไม้พุ่ม 5 ปีเพราะมีชั้นดินและคลังเมล็ดพืชใต้ดิน',
        d3: 'พื้นที่ A คือการเปลี่ยนแปลงแทนที่แบบปฐมภูมิซึ่งไม่มีดินและเมล็ดพืช ไลเคนและมอสจึงต้องผุพังหินสร้างดินและฮิวมัสทีละน้อยนาน 1–10 ปี ขณะที่พื้นที่ B คือแบบทุติยภูมิหลังไฟป่าที่ยังมีดิน ธาตุอาหาร และคลังเมล็ดพืชเดิม จึงข้ามขั้นตอนการสร้างดินและเจริญเป็นหญ้าใน 2 ปีและไม้พุ่มใน 5 ปีจนเข้าสู่ Climax Community ได้เร็วกว่าอย่างชัดเจน',
        scores: { draft_1: [2, 2, 2, 2], draft_2: [3, 3, 2, 3], draft_3: [3, 3, 3, 3] },
      },
    ];

    const allCases = [...cycle2Cases, ...longitudinalCases];
    const touchedQuestions = new Set();

    const insertScore = db.prepare(`
      INSERT INTO cer_scores (session_id, rater_id, draft_stage, claim_level, evidence_level, reasoning_level, overall_level)
      VALUES (?, 'rater_1', ?, ?, ?, ?, ?)
      ON CONFLICT(session_id, rater_id, draft_stage) DO UPDATE SET
        claim_level = excluded.claim_level,
        evidence_level = excluded.evidence_level,
        reasoning_level = excluded.reasoning_level,
        overall_level = excluded.overall_level
    `);

    const tx = db.transaction(() => {
      for (const c of allCases) {
        const st = db.prepare('SELECT * FROM students WHERE room = ? AND student_no = ?').get(c.room, c.no);
        if (!st) continue;
        touchedQuestions.add(c.qId);
        const ses = getOrCreateSession(st.student_id, c.qId);

        const chatLog = Array.from({ length: c.aiTurns }, (_, idx) => ({
          turn: idx + 1,
          student_draft_snapshot: idx === 0 ? c.d1 : c.d2,
          coach_reply: `รอบ ${idx + 1}: ชื่นชมข้อสรุปเริ่มต้น ลองตรวจสอบหลักฐานตัวเลข/ข้อมูลจากใบงานและอธิบายกลไกทางชีววิทยาเชื่อมโยงให้ครบ C-E-R`,
          timestamp: nowIso,
        }));
        const critique = c.source !== 'pending'
          ? JSON.stringify({
              strength: 'ระบุข้อกล่าวอ้าง (Claim) และข้อมูลตั้งต้นจากใบงานได้ชัดเจน',
              gap: 'ควรเพิ่มตัวเลขหลักฐานจากตาราง/กราฟในใบงาน และขยายกลไกทางชีววิทยา (Reasoning) ให้เชื่อมโยงครบถ้วน',
              source: c.source,
            })
          : null;

        db.prepare(`
          UPDATE sessions
          SET draft_1 = ?, draft_1_locked_at = ?, draft_2 = ?, draft2_action = ?,
              ai_chat_log = ?, ai_turns = ?, critique_received = ?, critique_source = ?,
              final_draft = ?, current_step = ?, paper_synced = ?, completed_at = ?,
              updated_at = CURRENT_TIMESTAMP
          WHERE session_id = ?
        `).run(
          c.d1, nowIso, c.d2, c.d2Act,
          JSON.stringify(chatLog), c.aiTurns, critique, c.source,
          c.d3, c.step, c.paper, c.completed ? nowIso : null, ses.session_id,
        );

        const durations = {};
        if (c.s1 != null) durations.step1 = c.s1;
        if (c.s2 != null) durations.step2 = c.s2;

        db.prepare(`
          INSERT INTO telemetry_qc (session_id, paste_blocked, tab_blur_count, total_blur_sec, step_durations_json)
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(session_id) DO UPDATE SET
            paste_blocked = excluded.paste_blocked,
            tab_blur_count = excluded.tab_blur_count,
            total_blur_sec = excluded.total_blur_sec,
            step_durations_json = excluded.step_durations_json
        `).run(ses.session_id, c.paste, c.blur, c.blur * 14, JSON.stringify(durations));

        if (c.scores) {
          for (const [stage, [cl, ev, re, ov]] of Object.entries(c.scores)) {
            insertScore.run(ses.session_id, stage, cl, ev, re, ov);
          }
        }

        if (c.step === 2) {
          peerQueue.enqueue(ses.session_id, st.student_id, c.qId);
        }
      }
    });
    tx();

    for (const qId of touchedQuestions) {
      recomputeQuestionSimilarityAndQc(qId);
    }

    res.json({ ok: true, seeded: allCases.length, cyclesSeeded: ['Cycle 1', 'Cycle 2', 'Cycle 3'] });
  });

  app.use((err, _req, res, _next) => {
    if (err.message === 'CORS_BLOCKED') {
      return res.status(403).json({ error: 'Origin not allowed by CORS policy' });
    }
    return res.status(500).json({ error: 'Internal server error' });
  });

  app.locals.db = db;
  app.locals.peerQueue = peerQueue;
  app.locals.questionStore = questionStore;

  return app;
}
