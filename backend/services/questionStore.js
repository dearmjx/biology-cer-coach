import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_QUESTIONS_PATH = path.resolve(__dirname, '../../research-config/questions.json');
const VALID_CYCLES = new Set(['Cycle 1', 'Cycle 2', 'Cycle 3']);

export function validateQuestionObject(q) {
  const errors = [];
  if (!q || typeof q !== 'object') return ['Question must be an object'];
  const requiredTop = [
    'question_id', 'cycle', 'sub_unit', 'is_active',
    'scenario', 'prompt_text', 'cer_rubric', 'peer_quick_chips',
  ];
  for (const field of requiredTop) {
    if (q[field] === undefined || q[field] === null) errors.push(`Missing required field: ${field}`);
  }
  if (typeof q.question_id !== 'string' || !q.question_id.trim()) errors.push('question_id must be a non-empty string');
  if (!VALID_CYCLES.has(q.cycle)) errors.push('cycle must be Cycle 1, Cycle 2, or Cycle 3');
  if (typeof q.is_active !== 'boolean') errors.push('is_active must be boolean');
  if (!q.cer_rubric || typeof q.cer_rubric !== 'object') {
    errors.push('cer_rubric must be an object');
  } else {
    for (const k of ['claim', 'evidence', 'reasoning', 'counter_argument_focus']) {
      if (typeof q.cer_rubric[k] !== 'string') errors.push(`cer_rubric.${k} must be a string`);
    }
  }
  if (!Array.isArray(q.peer_quick_chips)) errors.push('peer_quick_chips must be an array');
  return errors;
}

export function createQuestionStore(db, questionsPath = DEFAULT_QUESTIONS_PATH) {
  let unitTitle = 'หน่วยที่ 9 ระบบนิเวศและประชากร (ชีววิทยา 2 ม.4)';
  let cyclesList = ['Cycle 1', 'Cycle 2', 'Cycle 3'];

  const upsertStmt = db.prepare(`
    INSERT INTO questions (question_id, cycle, sub_unit, is_active, config_json, updated_at)
    VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(question_id) DO UPDATE SET
      cycle = excluded.cycle,
      sub_unit = excluded.sub_unit,
      is_active = excluded.is_active,
      config_json = excluded.config_json,
      updated_at = CURRENT_TIMESTAMP
  `);

  const listStmt = db.prepare(`
    SELECT question_id, cycle, sub_unit, is_active, config_json, updated_at
    FROM questions
    ORDER BY cycle ASC, question_id ASC
  `);

  const deactivateAllStmt = db.prepare('UPDATE questions SET is_active = 0');
  const activateOneStmt = db.prepare('UPDATE questions SET is_active = 1, updated_at = CURRENT_TIMESTAMP WHERE question_id = ?');

  const insertIgnoreStmt = db.prepare(`
    INSERT OR IGNORE INTO questions (question_id, cycle, sub_unit, is_active, config_json, updated_at)
    VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
  `);

  function syncFromJsonFile() {
    if (!fs.existsSync(questionsPath)) return;
    const raw = JSON.parse(fs.readFileSync(questionsPath, 'utf-8'));
    if (raw.unit) unitTitle = raw.unit;
    if (Array.isArray(raw.cycles)) cyclesList = raw.cycles;

    if (Array.isArray(raw.questions)) {
      const hasAnyActive = db.prepare('SELECT COUNT(*) AS c FROM questions WHERE is_active = 1').get().c > 0;
      const tx = db.transaction((items) => {
        for (const q of items) {
          const activeFlag = hasAnyActive ? 0 : (q.is_active ? 1 : 0);
          insertIgnoreStmt.run(q.question_id, q.cycle, q.sub_unit, activeFlag, JSON.stringify(q));
        }
      });
      tx(raw.questions);
    }
  }

  function listAll() {
    const rows = listStmt.all();
    return rows.map((r) => {
      const parsed = JSON.parse(r.config_json);
      return { ...parsed, is_active: Boolean(r.is_active) };
    });
  }

  function getActive() {
    const all = listAll();
    const active = all.find((q) => q.is_active) || all[0] || null;
    return { unit: unitTitle, cycles: cyclesList, question: active };
  }

  function getById(questionId) {
    const row = db.prepare('SELECT is_active, config_json FROM questions WHERE question_id = ?').get(questionId);
    if (!row) return null;
    return { ...JSON.parse(row.config_json), is_active: Boolean(row.is_active) };
  }

  const activate = db.transaction((questionId) => {
    const target = getById(questionId);
    if (!target) throw new Error('QUESTION_NOT_FOUND');
    deactivateAllStmt.run();
    activateOneStmt.run(questionId);
    return getById(questionId);
  });

  const upsert = db.transaction((questionObj) => {
    const errors = validateQuestionObject(questionObj);
    if (errors.length > 0) {
      const err = new Error(`INVALID_QUESTION_SCHEMA: ${errors.join('; ')}`);
      err.status = 400;
      throw err;
    }
    if (questionObj.is_active) {
      deactivateAllStmt.run();
    }
    upsertStmt.run(
      questionObj.question_id,
      questionObj.cycle,
      questionObj.sub_unit,
      questionObj.is_active ? 1 : 0,
      JSON.stringify(questionObj),
    );
    return getById(questionObj.question_id);
  });

  syncFromJsonFile();

  return {
    getUnitMeta: () => ({ unit: unitTitle, cycles: cyclesList }),
    listAll,
    getActive,
    getById,
    activate,
    upsert,
  };
}
