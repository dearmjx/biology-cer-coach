# Manual Tasks Checklist (Your Machine & Accounts)

Everything in code is pushed to `https://github.com/dearmjx/biology-cer-coach`. Below are the exact manual steps you need to do in VS Code, Google Sheets, Gemini, and your hosting dashboard.

---

## 1. Pull & Set Up Local Secrets in VS Code (5 Minutes)
1. Clone or pull the latest `main` branch:
   ```bash
   git clone https://github.com/dearmjx/biology-cer-coach.git
   # or if already cloned:
   git pull origin main
   ```
2. Install dependencies:
   ```bash
   npm run install:all
   ```
3. Copy the environment templates (git-ignored):
   ```bash
   cp backend/.env.example backend/.env
   cp frontend/.env.example frontend/.env
   ```
4. Generate strong secrets locally in your terminal:
   ```bash
   # 1) Session secret (64 hex chars)
   openssl rand -hex 32

   # 2) Google Sheets webhook shared secret (64 hex chars — save this for Step 2 below!)
   openssl rand -hex 32

   # 3) Scrypt hash for your Teacher Admin PIN (replace 2569 with your own PIN)
   npm run hash-pin 2569
   ```
5. Open `backend/.env` in VS Code and paste:
   - `GEMINI_API_KEY` (from [Google AI Studio](https://aistudio.google.com/apikey) — or leave placeholder to test in built-in offline Socratic Demo Mode)
   - `SESSION_SECRET` (from step 4.1)
   - `ADMIN_PIN_HASH` (from step 4.3; you can remove `DEV_ADMIN_PIN` once `ADMIN_PIN_HASH` is set)
   - `SHEETS_WEBHOOK_URL` & `SHEETS_WEBHOOK_SECRET` (from Section 2 below)
6. Keep `frontend/.env` with `VITE_API_BASE_URL=` empty for local dev (Vite proxies `/api` to `http://127.0.0.1:4000` automatically). **Never** put any secret or API key in `frontend/.env`.

---

## 2. Set Up Google Sheets Easy Backend Review (3 Minutes)
Full guide: [`integrations/google-sheets/SETUP_GUIDE.md`](./integrations/google-sheets/SETUP_GUIDE.md)

1. Create a blank Google Sheet at [sheets.new](https://sheets.new) → name it `Biology CER Coach — CAR Review (ม.4)`.
2. Go to **Extensions → Apps Script** → paste the entire contents of `integrations/google-sheets/Code.gs` → **Save**.
3. Click **Project Settings** (gear icon) → **Script Properties → Add script property**:
   - **Property:** `SHEETS_WEBHOOK_SECRET`
   - **Value:** *(paste the exact 64-char hex secret from Section 1.4.2)*
   - Click **Save script properties**.
4. Return to **Editor**, select `setupWorkbook`, click **Run**, and approve the one-time permission prompt (creates the 4 formatted tabs: `Live_Drafts_1_2_3`, `CER_Scoring_Sheet`, `Peer_Critiques`, `QC_SPC_Log`).
5. Click **Deploy → New deployment → Web app** (`Execute as: Me`, `Who has access: Anyone`) → copy the Web App URL (`https://script.google.com/macros/s/.../exec`) and paste it into `backend/.env` as `SHEETS_WEBHOOK_URL`.
   - *Reminder:* If you ever edit `Code.gs` later, redeploy via **Deploy → Manage deployments → Edit (pencil) → Version: New version → Deploy**.

---

## 3. Run Locally & Live-Test Before Meeting Your Professor (5 Minutes)
1. Start Backend + Frontend together:
   ```bash
   npm run dev
   ```
2. Open **`http://localhost:5173`** (Student View) and verify:
   - WebP ecosystem banner renders cleanly on the Student Gate.
   - Select room `ม.4 วช1` + a student number → test Draft 1 lock → AI Socratic Coach (live Gemini if key set) → Draft 2 (`revised` vs `kept_as_is`) → Peer Critique → AI Peer-Simulator → Split-View Draft 3 & Paper Sync.
3. Open **`http://localhost:5173/#admin`** (Teacher/Professor Console):
   - Sign in with your Admin PIN.
   - Click **"จำลองข้อมูล 3 Cycles (Demo)"** to populate sample data across Cycle 1 (`9.1`), Cycle 2 (`9.2`), and Cycle 3 (`9.3`).
   - Open **Tab 2** (`Draft 1→2→3 Diff & CER Rubric Scorer`) to test live 3×3 Transition Matrix scoring.
   - Open **Tab 5** (`Google Sheets Review`) — verify both **`Webhook เชื่อมต่อแล้ว`** and **`Secret Verified`** badges are green, then click **"Push ข้อมูลทั้งหมดขึ้น Google Sheets"** and check your 4 tabs in Google Sheets!
4. *(Optional)* Run automated tests locally to confirm everything is green on your machine:
   ```bash
   npm test
   ```

---

## 4. Academic & Pre-Classroom Tasks (Before Jan 2027 Deployment)
1. **Advisor Meeting:** Bring `docs/THESIS_BLUEPRINT.md` + run the 5-minute live demo script (Section 9 of that file) with your professor.
2. **Real Worksheets → Zero-Hardcode Factory:** Run your actual `.docx` worksheets through:
   ```bash
   python3 factory/ingest_worksheet.py path/to/worksheet.docx --cycle "Cycle 1" --unit "9.1" --merge research-config/questions.json
   ```
3. **IOC & Ethics (IRB/PDPA):** Send `research-config/questions.json` rubrics + `prompts/ai_coach_system.txt` to 3–5 experts for IOC validation ($\ge 0.50$), and collect parent consent / student assent forms before Cycle 1.
4. **Cloud Deployment (Option 4A — before Dec 31, 2026 freeze):**
   - **Backend (`backend/`):** Deploy to **Render** or **Railway** with a Persistent Disk for `SQLITE_PATH`, setting `NODE_ENV=production`, `ALLOWED_ORIGIN=https://your-frontend-domain`, `GEMINI_API_KEY`, `SESSION_SECRET`, `ADMIN_PIN_HASH`, `SHEETS_WEBHOOK_URL`, and `SHEETS_WEBHOOK_SECRET` in the host's Environment Variables dashboard.
   - **Frontend (`frontend/`):** Deploy to **Vercel** or **Cloudflare Pages** with `VITE_API_BASE_URL=https://your-backend-domain`.
