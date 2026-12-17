import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';
import { sanitizeStudentText } from '../middleware/security.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROMPTS_DIR = path.resolve(__dirname, '../../prompts');
const SYSTEM_PROMPT_PATH = path.join(PROMPTS_DIR, 'ai_coach_system.txt');
const PEER_SIM_PROMPT_PATH = path.join(PROMPTS_DIR, 'ai_peer_simulator.txt');

export function resolveAiProvider() {
  const forced = (process.env.AI_PROVIDER || '').toLowerCase().trim();
  const dsKey = process.env.DEEPSEEK_API_KEY || '';
  const gemKey = process.env.GEMINI_API_KEY || '';
  const hasDeepSeek = Boolean(dsKey && !dsKey.startsWith('your_') && !dsKey.startsWith('replace_') && dsKey.length > 12);
  const hasGemini = Boolean(gemKey && !gemKey.startsWith('your_') && !gemKey.startsWith('replace_') && gemKey.length > 15);

  if (forced === 'deepseek' && hasDeepSeek) return 'deepseek';
  if (forced === 'gemini' && hasGemini) return 'gemini';
  if (forced === 'demo') return 'demo';
  if (hasDeepSeek) return 'deepseek';
  if (hasGemini) return 'gemini';
  return 'demo';
}

/**
 * Post-Generation Socratic Output Guardrail (adapted from Learn OS safety policy):
 * Ensures every coach reply includes a guiding Socratic question and remains concise.
 */
export function enforceSocraticGuardrail(replyText, turnNumber) {
  const cleaned = sanitizeStudentText(replyText || '', 1200);
  if (!cleaned) return '';
  const hasQuestionCue = /(\?|ไหม|หรือไม่|อย่างไร|เพราะเหตุใด|ข้อใด|ส่วนใด|อะไรบ้าง)/.test(cleaned);
  if (hasQuestionCue) return cleaned;
  const suffix = turnNumber === 1
    ? '\n• ลองตรวจสอบใบงานอีกครั้งว่ามีหลักฐานตัวเลขหรือกลไกทางชีววิทยาใดที่ช่วยยืนยันข้อสรุปนี้ได้ชัดเจนขึ้น?'
    : '\n• หากเพื่อนร่วมชั้นตั้งคำถามแย้ง คุณจะเสริมหลักฐานหรือเหตุผลทางชีววิทยาส่วนใดเพื่อให้ครบ C-E-R?';
  return `${cleaned}${suffix}`;
}

async function callDeepSeekChat({ systemPrompt, userPrompt, maxTokens = 320, jsonMode = false }) {
  const baseUrl = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/$/, '');
  const model = process.env.DEEPSEEK_MODEL || 'deepseek-chat';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const body = {
      model,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      max_tokens: maxTokens,
      temperature: 0.4,
    };
    if (jsonMode) body.response_format = { type: 'json_object' };

    const res = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}`,
      },
      signal: controller.signal,
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(`DEEPSEEK_HTTP_${res.status}`);
    }
    const data = await res.json();
    return data?.choices?.[0]?.message?.content || '';
  } finally {
    clearTimeout(timer);
  }
}

function buildFallbackSocraticResponse({ questionConfig, cleanDraft, turnNumber }) {
  const hasNumbers = /\d/.test(cleanDraft);
  const hasMechanismCue = /(เพราะ|เนื่องจาก|ส่งผล|ทำให้|จึง|ความชื้น|อุณหภูมิ|พลังงาน|คายน้ำ|ปรับตัว)/.test(cleanDraft);
  const hasLongDraft = cleanDraft.length >= 120;

  if (turnNumber === 1) {
    const praise = hasLongDraft
      ? 'ชื่นชมที่คุณพยายามเรียบเรียงคำอธิบายอย่างเป็นลำดับและระบุข้อสรุปตั้งต้นได้ชัดเจน'
      : 'เยี่ยมมากที่คุณกล้าเสนอข้อสรุป (Claim) เริ่มต้นได้ตรงประเด็นกับคำถามในใบงาน';
    const q1 = hasNumbers
      ? 'ตัวเลขหรือข้อมูลที่คุณอ้างอิงจากใบงานนั้น แตกต่างจากไบโอมหรือสถานการณ์อื่นอย่างไรบ้าง?'
      : 'ลองกลับไปดูตารางข้อมูลหรือลักษณะสำคัญในใบงานอีกครั้ง มีหลักฐานเชิงประจักษ์ (Evidence) ข้อใดที่ช่วยยืนยันข้อสรุปของคุณได้ชัดเจนขึ้น?';
    const q2 = hasMechanismCue
      ? 'คุณช่วยขยายความเชื่อมโยงทางชีววิทยา (Reasoning) เพิ่มอีกนิดได้ไหมว่าปัจจัยเหล่านั้นส่งผลต่อลักษณะของสิ่งมีชีวิตอย่างไร?'
      : 'กลไกหรือหลักการทางชีววิทยาใดที่ช่วยเชื่อมโยงหลักฐานในใบงานเข้ากับข้อสรุปของคุณ?';
    return `[โค้ช AI รอบที่ 1/2]\n${praise}\n1) ${q1}\n2) ${q2}`;
  }

  const praise2 = 'ดีมากที่คุณได้ทบทวนและขยายแนวคิดเพิ่มเติมจากรอบแรก!';
  const focusHint = questionConfig?.cer_rubric?.counter_argument_focus
    ? 'ลองตรวจสอบอีกครั้งว่าคำตอบของคุณเชื่อมโยงทั้งข้อสรุป หลักฐานจากใบงาน และเหตุผลทางชีววิทยาครบทั้ง 3 ส่วน (C-E-R) แล้วหรือยัง?'
    : 'หากเพื่อนร่วมชั้นตั้งคำถามแย้งว่าหลักฐานของคุณยังไม่พอ คุณจะยกข้อมูลส่วนใดในใบงานมายืนยันเพิ่ม?';
  return `[โค้ช AI รอบที่ 2/2 — รอบสุดท้าย]\n${praise2}\n• ${focusHint}\n• เมื่อพร้อมแล้ว กดยืนยัน Draft 2 เพื่อแลกเปลี่ยนคำวิจารณ์กับเพื่อนนิรนามในขั้นถัดไปได้เลย`;
}

export async function runSocraticCoach({
  studentCode,
  questionConfig,
  studentDraft,
  turnNumber,
  previousHistory = [],
}) {
  if (turnNumber > 2 || turnNumber < 1) {
    throw new Error('MAX_TURNS_EXCEEDED');
  }

  const cleanDraft = sanitizeStudentText(studentDraft, 1500);
  const baseSystem = fs.readFileSync(SYSTEM_PROMPT_PATH, 'utf-8');
  const rubric = questionConfig.cer_rubric || {};

  const contextualSystem = [
    baseSystem,
    '\n[บริบทโจทย์ปัจจุบัน - ห้ามเฉลย]',
    `หน่วยย่อย: ${questionConfig.sub_unit || ''}`,
    `สถานการณ์: ${questionConfig.scenario || ''}`,
    `โจทย์: ${questionConfig.prompt_text || ''}`,
    `ประเด็นคำถามแย้งที่ควรโฟกัส: ${rubric.counter_argument_focus || ''}`,
  ].join('\n');

  const priorNotes = Array.isArray(previousHistory) && previousHistory.length > 0
    ? `\n[ประวัติการโค้ชรอบก่อน]\n${previousHistory.map((h) => `รอบ ${h.turn}: ${h.coach_reply}`).join('\n')}\n`
    : '';

  const userPayload = [
    `รหัสนักเรียนนิรนาม: ${studentCode} | รอบการโค้ชที่: ${turnNumber}/2`,
    priorNotes,
    '<student_draft>',
    cleanDraft,
    '</student_draft>',
    'กรุณาตอบตามโครงสร้าง 1 ประโยคชื่นชม + 1-2 คำถามแย้งแบบ Socratic (ไม่เกิน 5 บรรทัด และห้ามเฉลยคำตอบ)',
  ].join('\n');

  const provider = resolveAiProvider();
  try {
    if (provider === 'deepseek') {
      const raw = await callDeepSeekChat({
        systemPrompt: contextualSystem,
        userPrompt: userPayload,
        maxTokens: 320,
      });
      return enforceSocraticGuardrail(raw, turnNumber) || buildFallbackSocraticResponse({ questionConfig, cleanDraft, turnNumber });
    }

    if (provider === 'gemini') {
      const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
      const response = await ai.models.generateContent({
        model: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
        contents: userPayload,
        config: {
          systemInstruction: contextualSystem,
          maxOutputTokens: 320,
          temperature: 0.4,
        },
      });
      return enforceSocraticGuardrail(response.text || '', turnNumber)
        || buildFallbackSocraticResponse({ questionConfig, cleanDraft, turnNumber });
    }
  } catch (err) {
    console.warn(`[ai-coach] ${provider} call failed (${err.message}); falling back to Socratic template.`);
  }

  return buildFallbackSocraticResponse({ questionConfig, cleanDraft, turnNumber });
}

export async function runAiPeerSimulator({ studentCode, questionConfig, studentDraft }) {
  const cleanDraft = sanitizeStudentText(studentDraft, 1500);
  const baseSystem = fs.readFileSync(PEER_SIM_PROMPT_PATH, 'utf-8');
  const chips = Array.isArray(questionConfig?.peer_quick_chips) ? questionConfig.peer_quick_chips : [];

  const userPayload = [
    `รหัสนักเรียนนิรนาม: ${studentCode}`,
    `โจทย์: ${questionConfig.prompt_text || ''}`,
    '<student_draft>',
    cleanDraft,
    '</student_draft>',
    'ตอบกลับเป็น JSON ที่มีฟิลด์ "strength" และ "gap" เท่านั้น',
  ].join('\n');

  const provider = resolveAiProvider();
  try {
    let rawJson = '';
    if (provider === 'deepseek') {
      rawJson = await callDeepSeekChat({
        systemPrompt: baseSystem,
        userPrompt: userPayload,
        maxTokens: 250,
        jsonMode: true,
      });
    } else if (provider === 'gemini') {
      const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
      const response = await ai.models.generateContent({
        model: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
        contents: userPayload,
        config: {
          systemInstruction: baseSystem,
          maxOutputTokens: 250,
          temperature: 0.4,
          responseMimeType: 'application/json',
        },
      });
      rawJson = response.text || '';
    }

    if (rawJson) {
      const parsed = JSON.parse(rawJson);
      return {
        strength: sanitizeStudentText(parsed.strength || 'เพื่อนเขียนข้อสรุปเริ่มต้นได้ชัดเจนแล้ว', 400),
        gap: sanitizeStudentText(
          parsed.gap || 'ลองเพิ่มหลักฐานจากใบงานและอธิบายกลไกทางชีววิทยาเชื่อมโยงเพิ่มเติม',
          400,
        ),
        selected_chips: [],
        source: 'ai_peer_sim',
        generated_at: new Date().toISOString(),
      };
    }
  } catch (err) {
    console.warn(`[ai-peer-sim] ${provider} call failed (${err.message}); falling back to heuristic peer.`);
  }

  const hasEvidenceCue = /\d|ตาราง|กราฟ|ใบงาน|พืช|เฟิร์น|มอส|ยางนา|ตะเคียน|สายใย/.test(cleanDraft);
  const strength = hasEvidenceCue
    ? 'เพื่อนระบุข้อกล่าวอ้างได้เข้าใจง่าย และเริ่มหยิบข้อมูลจากใบงานมาประกอบคำอธิบายแล้ว'
    : 'เพื่อนเขียนข้อสรุป (Claim) ได้ชัดเจนและอ่านเข้าใจง่าย ตรงกับประเด็นที่โจทย์ถาม';
  const gap = chips[0]
    || 'ลองเพิ่มหลักฐานตัวเลขหรือข้อมูลจากตารางในใบงาน พร้อมอธิบายเหตุผลทางชีววิทยาเชื่อมโยงให้ครบทั้ง C-E-R จะสมบูรณ์ขึ้นมาก';
  return {
    strength,
    gap,
    selected_chips: chips.slice(0, 1),
    source: 'ai_peer_sim',
    generated_at: new Date().toISOString(),
  };
}
