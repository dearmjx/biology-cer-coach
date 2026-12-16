# Old Progress Log — Biology CER Coach (`dearmjx/biology-cer-coach`)

Compact record of all milestones completed from initial `P0` archive through `v2.5`.

---

## Completed Milestones

### 1. Repository & CI/CD Foundation
- Created public GitHub repository: `https://github.com/dearmjx/biology-cer-coach` (branch `main`).
- Added automated GitHub Actions pipeline (`.github/workflows/ci.yml`) running:
  - Backend Node 22 test suite (`npm --prefix backend test`)
  - Frontend Vite production build (`npm --prefix frontend run build`)
  - Python Read-Only MCP & Content Factory tests (`python3 -m unittest discover -s tests -v`)
- Strict `.gitignore` secret isolation: `**/.env`, `**/*.sqlite*`, `exports/*.csv`, `node_modules/`, `frontend/dist/` excluded from Git.

### 2. Backend API, SQLite Schema & OWASP 2025–2026 Security (`backend/`)
- Upgraded `backend/db/schema.sql` with 6 tables: `students` (57 pre-seeded PDPA slots for `ม.4 วช1` & `ม.4 วช2`), `questions`, `sessions` (3-Draft pipeline), `peer_queue`, `telemetry_qc` (isolated edit ratios + traffic light), and `cer_scores` (3-Level C/E/R rubric ratings).
- Implemented `backend/middleware/security.js`: Helmet CSP + `crossOriginResourcePolicy: cross-origin`, strict CORS allowlist, per-route rate limiters (6 AI/min, 5 Admin PIN/15 min), OWASP LLM01 zero-width/bidi/Unicode-tag sanitizer, timing-safe `scrypt` Admin PIN verification (`backend/scripts/hash-pin.js`), and signed HMAC-SHA256 HttpOnly session cookies.
- Upgraded `backend/services/geminiGuard.js`: server-side SQLite 2-turn hard cap (`MAX_TURNS_EXCEEDED`), `<student_draft>` XML delimiters, PDPA anonymized `student_code` only, live `@google/genai` (`gemini-2.5-flash`) + smart offline Socratic Demo Mode + 30-second AI Peer-Simulator (`prompts/ai_peer_simulator.txt`).
- Upgraded `backend/services/peerQueue.js`: atomic SQLite Rolling FIFO queue preventing self-review, serving `draft_2`, with 15s fallback (`review_count = 1`) and 180s stale lock auto-release.
- Upgraded `backend/services/qcEngine.js`: true Wagner-Fischer Levenshtein edit distance ratio (`edit_ratio_d1_d2`, `edit_ratio_d2_d3`, `edit_distance_ratio`), Thai 3-gram Jaccard similarity + connected-component duplicate clustering (`>= 0.80` -> `DUP-01`), SPC `Mean ± 2SD` (`LCL`/`UCL`), and Traffic-Light classification (`green`/`yellow`/`red`).
- Added `backend/services/questionStore.js` (Zero-Hardcode SQLite sync + schema validation + hot-reload) and `backend/services/sheetsBackup.js` (real-time + bulk Google Sheets sync with `SHEETS_WEBHOOK_SECRET` payload authentication).

### 3. 3-Draft Student UI & Professor/Teacher iPad Console (`frontend/`)
- Built complete scientific-notebook design system (`frontend/src/styles/theme.css`) + optimized **WebP** hero illustration (`frontend/public/assets/biology-ecosystem-banner.webp`, 158 KB, 1200×675) + SVG favicon + Vite `/api` proxy (`frontend/vite.config.js`).
- **Student 4-Step / 3-Draft Mini-ADI Flow:**
  - `StudentGate.jsx` (PDPA room + number login, WebP hero banner, active prompt preview)
  - `Step1Coach.jsx` (Locked **Draft 1** baseline → 1–2 AI Socratic turns → Hybrid Optional **Draft 2** `revised` vs `kept_as_is`, paste disabled)
  - `Step2PeerCritique.jsx` (Deadlock-free FIFO polling, peer Draft 2 card, dynamic `peer_quick_chips`, Strength & Gap form)
  - `Step3FeedbackReview.jsx` (AI Coach + Peer Critique synthesis + 30s AI Peer-Simulator safety net)
  - `Step4FinalRevision.jsx` (Split-View Draft 1/2 toggle vs. **Draft 3** editor + 3-column **Paper Sync** summary showing `AI Δ1→2`, `Peer Δ2→3`, `Total D1→D3`)
- **Teacher iPad Admin & Professor Showcase (`TeacherAdmin.jsx`):**
  - 5 tabs: (1) Live Traffic-Light QC Monitor, (2) Draft 1→2→3 Diff Inspector + Built-in CER 3-Level Rubric Scorer + live 3×3 Transition Matrix + 3-PAOR-Cycle table, (3) Duplicate Cluster Inspector (`>= 0.80`), (4) Zero-Hardcode Question Bank (Hot-Reload across 3 cycles), (5) Google Sheets Review Sync Center (Push All, Copy TSV, Download UTF-8 BOM CSV, webhook + secret status badges).
  - 1-click **3-PAOR-Cycle Demo Seeder** (`POST /api/admin/demo/seed`).

### 4. Zero-Hardcode Question Bank, Google Sheets Backend, Research Tools & Thesis Blueprint
- Populated IOC-ready prompts for all 3 PAOR Cycles in `research-config/questions.json` (`BIO4-91-Q1`, `BIO4-92-Q1` [active], `BIO4-93-Q1`, `BIO4-94-Q1`).
- Built 4-tab Google Apps Script backend (`integrations/google-sheets/Code.gs`) with `SHEETS_WEBHOOK_SECRET` check (`PropertiesService`), conditional-formatted Traffic Lights, CER Level 1–3 dropdowns, and live Gain/IRR formulas + `integrations/google-sheets/SETUP_GUIDE.md`.
- Upgraded `factory/ingest_worksheet.py` (paragraphs + tables extraction, schema validation, idempotent `--merge`) and `mcp-research-analyzer/server.py` (strict `?mode=ro` Read-Only SQLite, 3-level CAR analytics, 3×3 Transition Matrix, 20% stratified IRR sampler, exact Cohen's Kappa).
- Authored Dual-Track Thai CAR 5-Chapter Thesis + Scopus Q1 Manuscript blueprint in `docs/THESIS_BLUEPRINT.md`.

### 5. Verification Status
- Backend Node tests (`backend/tests/core.test.js`): passing (security, webhook secret, QC engine, 10-step E2E 3-Draft workflow).
- Python tests (`tests/test_python_tools.py`): passing (Read-Only `?mode=ro` write block, 3-level analytics, Cohen's Kappa, Content Factory).
- Frontend production build (`vite build`): passing cleanly.
- Prior live browser verification on `http://localhost:5173`: passed all 8 end-to-end steps with 0 console/network errors (final local testing with real `.env` secrets deferred to user's VS Code machine per request).
