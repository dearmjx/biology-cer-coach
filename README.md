# Biology CER Coach — AI Socratic Writing Coach & Peer-Critique Web App

[![CI — Biology CER Coach](https://github.com/dearmjx/biology-cer-coach/actions/workflows/ci.yml/badge.svg)](https://github.com/dearmjx/biology-cer-coach/actions/workflows/ci.yml)

Full-stack educational research platform built for **Grade 10 Biology Classroom Action Research (CAR)** (ชั้นมัธยมศึกษาปีที่ 4: `ม.4 วช1` & `ม.4 วช2`, Unit 9: ระบบนิเวศและประชากร, 3 PAOR Cycles) integrating a **50-minute Mini-ADI** pedagogy with the **Claim–Evidence–Reasoning (CER)** framework.

---

## System Architecture

```mermaid
flowchart LR
    S["Student Tablet / Mobile<br/>React + Vite (4-Step Mini-ADI)"] -->|HttpOnly Cookie + PDPA Code| API["Express API Server<br/>OWASP 2025-2026 Guardrails"]
    T["Teacher iPad Console<br/>SPC Traffic-Light Overview"] -->|scrypt PIN + HttpOnly Cookie| API
    API -->|XML-Wrapped Draft + Anonymized ID| GEM["Google Gemini API<br/>Socratic Coach / AI Peer-Sim"]
    API -->|Parameterized WAL Queries| DB[("SQLite DB<br/>students · sessions · peer_queue · telemetry_qc")]
    CFG["research-config/questions.json<br/>Zero-Hardcode Question Bank"] -->|Hot-Reload + Schema Check| API
    FAC["factory/ingest_worksheet.py<br/>.docx -> JSON Stubs"] --> CFG
    DB -->|Read-Only URI ?mode=ro| MCP["mcp-research-analyzer/server.py<br/>3-Level CAR Analytics & IRR"]
    API -.->|Optional PDPA-Safe Webhook| GS["Google Sheets Backup"]
```

---

## Core Pedagogical & Research Features

- **Thesis & Scopus Q1 Blueprint:** See [`docs/THESIS_BLUEPRINT.md`](./docs/THESIS_BLUEPRINT.md) for the complete dual-track Thai 5-Chapter CAR Thesis + English Scopus Q1 Manuscript design, 50-minute Mini-ADI schedule, 3-Level CER Rubric + IOC guide, and 5-minute Professor Demo Script.
- **Google Sheets Easy Backend Review:** See [`integrations/google-sheets/SETUP_GUIDE.md`](./integrations/google-sheets/SETUP_GUIDE.md) and [`Code.gs`](./integrations/google-sheets/Code.gs) for a 3-minute, 4-tab professor review & IRR scoring spreadsheet (`Live_Drafts_1_2_3`, `CER_Scoring_Sheet`, `Peer_Critiques`, `QC_SPC_Log`).

### 1. Three-Draft Mini-ADI Student Workflow (`Draft 1 → Draft 2 → Draft 3`)
1. **Step 1 — Locked Draft 1 → AI Socratic Coach → Hybrid Draft 2:**
   - Students write an independent **Draft 1** (`>= 40` chars, `onPaste` blocked) which is **locked permanently** before AI responds.
   - AI acts strictly as a *Dialogic Partner* (1 specific praise sentence + 1–2 Socratic counter-argument questions targeting missing Evidence/Reasoning, **max 2 turns enforced server-side in SQLite**, zero spoilers).
   - Students then explicitly choose **"Revise into Draft 2"** (`draft2_action = 'revised'`) or **"Keep Draft 1 as Draft 2"** (`draft2_action = 'kept_as_is'`), cleanly isolating **AI Coach Gain ($\Delta_{1\to2}$)**.
2. **Step 2 — Deadlock-Free Anonymous Peer Critique (Rolling FIFO Queue):**
   - Atomic SQLite queue (`waiting -> locked -> completed`) serves peers' **Draft 2** while preventing self-review (`author_id != reviewer_id`).
   - **15-second Last-Finisher Fallback** (`review_count = 1`) + **180-second Stale Lock Auto-Release** + dynamic `peer_quick_chips` from `research-config/questions.json`.
3. **Step 3 — Feedback Synthesis & 30-Second AI Peer-Simulator:**
   - Displays AI Socratic questions alongside received peer critique; if unreviewed after 30s, triggers **AI Peer-Simulator** (`prompts/ai_peer_simulator.txt`, `critique_source = 'ai_peer_sim'`).
4. **Step 4 — Split-View Draft 3 (Final CER) & Paper Sync:**
   - Side-by-side Draft 1 / Draft 2 toggle + AI & Peer feedback vs. **Draft 3** editor (`onPaste` blocked), isolating **Peer Critique Incremental Gain ($\Delta_{2\to3}$)** and **Total Gain ($\Delta_{1\to3}$)**.
   - Computes Levenshtein edit ratios and **Thai character 3-gram Jaccard similarity** (`>= 0.80` duplicate clusters) + **Paper Sync** confirmation for physical Mini-ADI worksheets.

### 2. Teacher iPad Admin & Professor Showcase Console (`#admin`)
- Protected by timing-safe **scrypt PIN** + brute-force lockout (5 attempts / 15 min) + signed HttpOnly session cookie.
- **Tab 1 — Live Traffic-Light QC Monitor:** Green / Yellow / Red status, Room & PAOR Cycle filters, isolated `AI Δ1→2` vs. `Peer Δ2→3` KPIs, and SPC `Mean ± 2SD` timing bounds.
- **Tab 2 — Draft 1 → Draft 2 → Draft 3 Diff Inspector & CER 3-Level Rubric Scorer:** Side-by-side 3-draft view per student, live **3×3 Transition Matrix**, **3-PAOR-Cycle Longitudinal Table** (Cycle 1 `9.1` → Cycle 2 `9.2` → Cycle 3 `9.3/9.4`), and interactive C/E/R Level 1–3 rubric scoring.
- **Tab 3 — Duplicate Cluster Inspector:** Highlights Jaccard `>= 0.80` pairs (`DUP-01`) side-by-side.
- **Tab 4 — Zero-Hardcode Question Bank (Hot-Reload):** Switch across all 3 PAOR Cycles (`BIO4-91-Q1`, `BIO4-92-Q1`, `BIO4-93-Q1`, `BIO4-94-Q1`) or paste validated JSON from `factory/ingest_worksheet.py`.
- **Tab 5 — Google Sheets Backend Review Sync Center:** 1-click **Push All to Google Sheets**, **Copy TSV for Google Sheets**, and **UTF-8 BOM CSV** export.

### 3. Read-Only Python MCP Research Analyzer (`mcp-research-analyzer/server.py`)
Opens SQLite strictly in **Read-Only URI mode (`?mode=ro`)** (verified by automated tests) and provides 3-level CAR analytics:
- **Level 1 (Product):** Step distribution, completion rate, edit ratio stats, heuristic **4 Revision Operations** (`Adding Evidence`, `Elaborating Reasoning`, `Clarifying/Paraphrasing`, `No Revision`), and **3×3 CER Transition Matrix**.
- **Level 2 (Episode):** Revision intensity comparison across `peer_human` vs. `ai_peer_sim` and AI Coach turn count (`1` vs `2` turns).
- **Level 3 (QC & IRR):** SPC Sensitivity Check (All Completed vs. QC-Clean Green only), stratified **20% random IRR sampling**, and exact **Cohen's Kappa ($\kappa$)** + percent agreement (`>= 80%` threshold check).

---

## OWASP 2025–2026 & PDPA Security Matrix

| Control | Implementation |
|---|---|
| **Secret Isolation** | Secrets stay strictly in `backend/.env` (`.gitignore`d). Frontend only sees public `VITE_API_BASE_URL`. |
| **OWASP LLM01 (Prompt Injection)** | Student drafts wrapped in `<student_draft>...</student_draft>`, zero-width/bidi/Unicode tag chars stripped (`sanitizeStudentText`). |
| **OWASP LLM06 (Unbounded Consumption)** | `express-rate-limit` (6 AI req/min, 5 Admin PIN attempts/15 min), 1,500-char input cap, `maxOutputTokens: 320`. |
| **OWASP LLM08 (Excessive Agency)** | Max 2 AI coaching turns enforced server-side in SQLite (`ai_turns >= 2 -> HTTP 429`). Rubric answers stripped from student `/api/questions/active`. |
| **OWASP LLM10 & Web 2025** | Helmet CSP headers, strict CORS allowlist, plain-text React rendering (no `dangerouslySetInnerHTML`), 100% parameterized SQLite queries. |
| **OWASP LLM03 & MCP Top 10** | `mcp-research-analyzer/server.py` enforces `?mode=ro` read-only SQLite connections. |
| **PDPA Thailand** | Only pseudonymized `student_code` (e.g., `S1-01`) is transmitted to Gemini API or external webhooks; student names stay local. |

---

## Quick Start

### 1. Environment Setup
```bash
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env

# Generate a production scrypt Admin PIN hash (example PIN: 2569)
npm run hash-pin 2569
# Paste ADMIN_PIN_HASH=... into backend/.env
```

### 2. Install & Run Development Servers
```bash
npm run install:all
npm run dev
```
- **Student Web App:** `http://localhost:5173`
- **Teacher iPad Admin Console:** `http://localhost:5173/#admin` (Dev default PIN: `2569`)
- **Backend REST API:** `http://localhost:4000/api/health`

### 3. Run All Automated Tests & Production Build
```bash
npm test          # Runs Node backend integration tests + Python Read-Only MCP & Factory tests
npm run build     # Verifies Frontend Vite production bundle
```

### 4. Zero-Hardcode Worksheet Ingestion Factory
```bash
# Extract open-ended CER questions from a .docx worksheet and merge into questions.json
python3 factory/ingest_worksheet.py path/to/worksheet.docx \
  --cycle "Cycle 2" --unit "9.2" --merge research-config/questions.json
```

### 5. Read-Only Research Analytics (CLI & MCP)
```bash
# Print full 3-level CAR analytics report (JSON)
python3 mcp-research-analyzer/server.py --report all

# Export UTF-8 BOM coding sheet for SPSS / R / Excel
python3 mcp-research-analyzer/server.py --export-csv exports/car_coding_sheet.csv

# Run as stdio MCP server (requires: pip install -r mcp-research-analyzer/requirements.txt)
python3 mcp-research-analyzer/server.py --mcp
```

---

## Cloud Deployment (Option 4A)
- **Frontend (`frontend/`):** Deploy to **Vercel** or **Cloudflare Pages** with `VITE_API_BASE_URL` pointing to your backend origin.
- **Backend (`backend/`):** Deploy to **Render** or **Railway** with a Persistent Disk mounted for `SQLITE_PATH`, `ALLOWED_ORIGIN` set to your frontend domain, and `GEMINI_API_KEY`, `SESSION_SECRET`, `ADMIN_PIN_HASH`, and `SHEETS_WEBHOOK_URL` configured as server-side environment secrets.
