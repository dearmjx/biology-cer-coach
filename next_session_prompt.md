# Next Session Continuity Prompt (`next_session_prompt.md`)

Copy and paste the block below at the start of your next AI coding / thesis session to resume immediately with full context.

---

```markdown
You are continuing work on `biology-cer-coach` (GitHub: `dearmjx/biology-cer-coach`), a full-stack Grade 10 Biology Classroom Action Research (CAR) web app and research pipeline.

First, read these 3 files to restore exact state before making changes:
1. `P0_MASTER_INTENT.md` — non-negotiable pedagogical, OWASP 2025–2026, and PDPA guardrails
2. `oldprogress.md` — everything already built and verified through v2.5
3. `docs/THESIS_BLUEPRINT.md` — dual-track Thai 5-Chapter CAR Thesis + Scopus Q1 manuscript design

Key Architectural Facts (DO NOT VIOLATE):
- **Zero-Hardcode Rule:** Never hardcode Biology questions, rubrics, or AI prompts in React or Express. All content loads dynamically from `research-config/questions.json`, SQLite `questions`, and `prompts/*.txt`.
- **3-Draft Causal Pipeline:** `Draft 1` (locked independent baseline, >=40 chars, paste disabled) -> AI Socratic Coach (max 2 turns enforced in SQLite, zero spoilers, `<student_draft>` XML wrapper) -> Hybrid Optional `Draft 2` (`revised` or `kept_as_is`, enters Rolling FIFO Peer Queue) -> Anonymous Peer Critique (15s fallback, 30s AI Peer-Simulator) -> Split-View `Draft 3` (final revision + Paper Sync).
- **Secrets & PDPA:** Secrets (`GEMINI_API_KEY`, `SESSION_SECRET`, `ADMIN_PIN_HASH`, `SHEETS_WEBHOOK_URL`, `SHEETS_WEBHOOK_SECRET`) stay strictly in `backend/.env` (never `frontend/.env`, never Git). Only pseudonymized `student_code` (e.g., `S1-01`) leaves the server.
- **Read-Only Analytics:** `mcp-research-analyzer/server.py` must always open SQLite with `?mode=ro`.

Current Goal for This Session:
[PICK ONE OR EDIT BELOW]
- Option A: Ingest my real `.docx` Biology worksheets via `factory/ingest_worksheet.py` and refine `cer_rubric` + `peer_quick_chips` for IOC expert review.
- Option B: Deploy Frontend (Vercel/Cloudflare Pages) + Backend (Render/Railway with Persistent Disk) and run a 57-student load/concurrency stress test before the Dec 31, 2026 dev freeze.
- Option C: Draft Thesis Chapter 1–3 (Thai CAR format) + IOC expert evaluation forms + IRB/PDPA parent consent & student assent documents from `docs/THESIS_BLUEPRINT.md`.
- Option D: Polish specific UI/UX or professor feedback after my local live test.
```
