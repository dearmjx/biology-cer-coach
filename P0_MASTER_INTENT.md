# P0_MASTER_INTENT — AI Socratic Writing Coach & Peer-Critique Web App (Biology ม.4 CAR)

## 1. Research Mission & Non-Negotiable Context
- **Context:** Classroom Action Research (CAR) in Grade 10 Biology (ชั้นมัธยมศึกษาปีที่ 4: ม.4 วช1 & ม.4 วช2, ~57 students), Semester 2, Academic Year 2569 (Classroom deployment: Jan–Feb 2027; Dev & QA freeze: Dec 31, 2026).
- **Unit & 3 Continuous PAOR Cycles:** Unit 9 ระบบนิเวศและประชากร (`9.1 ระบบนิเวศ`, `9.2 ไบโอม`, `9.3 การเปลี่ยนแปลงแทนที่`, `9.4 ประชากร`).
- **Pedagogical Model:** 50-minute **Mini-ADI** integrated with mandatory physical paper worksheets + 4-step web workflow (`Draft 1 -> AI Socratic Coach (max 2 turns) -> Anonymous Peer Critique -> Split View Final Revision -> Paper Sync`).
- **Dependent Variable:** Scientific Explanation Ability via **CER Framework (Claim–Evidence–Reasoning)** scored on a **3-Level Rubric** (Level 1 = Beginning, Level 2 = Developing, Level 3 = Proficient).

## 2. Hard Architectural & Pedagogical Guardrails
1. **ZERO-HARDCODE RULE:** Never hardcode Biology questions, rubrics, or prompts inside React or Express source code. All content MUST load dynamically from `research-config/questions.json` and SQLite (produced via `factory/`).
2. **HUMAN-FIRST & NO SPOILERS:** Students must write `Draft 1` (>= 40 chars, `onPaste` disabled) before AI responds. The AI Socratic Coach acts strictly as a *Dialogic Partner* (1 sentence praise + 1–2 counter-argument questions targeting missing Evidence/Reasoning, max 4–5 Thai lines, **max 2 turns enforced server-side**, strictly forbidden from revealing a complete model answer).
3. **DEADLOCK-FREE PEER QUEUE:** Atomic SQLite Rolling FIFO queue (`waiting -> locked -> completed`). Rules: 15s empty-pool fallback to `review_count = 1`; 30s unreviewed timeout triggers AI Peer-Simulator; 3-min stale lock auto-release.
4. **INDUSTRIAL QC (SPC) TELEMETRY:** Log step durations (LCL/UCL), blocked paste count, tab-blur count/duration, Thai character 3-gram Jaccard similarity (`>= 0.80` duplicate cluster detection), and Levenshtein `edit_distance_ratio`. Surface live traffic-light flags on Teacher iPad Overview.
5. **SECRET ISOLATION & OWASP 2025–2026 SECURITY:**
   - Secrets live strictly in `backend/.env` (never in `frontend/.env` or root).
   - OWASP LLM01/LLM08: Wrap student drafts in `<student_draft>...</student_draft>` XML delimiters; strip invisible Unicode tag/zero-width chars; enforce turn caps in SQLite.
   - OWASP LLM06: Rate limit per student/IP, enforce input length cap (1,500 chars) and `maxOutputTokens`.
   - OWASP LLM10 & Web 2025: Helmet CSP, plain-text/sanitized rendering (no `dangerouslySetInnerHTML`), 100% parameterized SQLite queries.
   - OWASP LLM03 & MCP Top 10: `mcp-research-analyzer/` opens SQLite strictly in **Read-Only (`?mode=ro`)** mode.
   - PDPA Thailand: Send only anonymized `student_code` (e.g., `S1-01`) to Gemini API; never transmit student full names.

## 3. Research Data Extraction & 3-Level Analysis (Scopus Q1 + TCI Tier 1)
- **Level 1 (Product):** Frequency & percentage of CER Levels 1–3 (`Draft 1` vs `Final Draft` + 3x3 Transition Matrix + C/E/R breakdown) and 4 Revision Operations (`Adding Evidence`, `Elaborating Reasoning`, `Clarifying/Paraphrasing`, `No Revision`).
- **Level 2 (Episode):** Feedback Uptake coding (`Accept-as-is`, `Selective acceptance`, `Modified acceptance`, `Rejection`) comparing AI Coach vs. Human Peer.
- **Level 3 (QC & Longitudinal PAOR):** SPC sensitivity check + Cross-cycle progression (Cycle 1 -> 2 -> 3) + 20% Inter-Rater Reliability (Cohen's Kappa / >= 80% agreement).
