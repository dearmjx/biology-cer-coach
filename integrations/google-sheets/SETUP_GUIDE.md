# Google Sheets Easy Backend Review — 3-Minute Setup Guide

Use Google Sheets as a zero-maintenance, professor-friendly review & rubric-scoring backend alongside SQLite. Only **PDPA-pseudonymized** `student_code` values (e.g., `S1-01`) are ever pushed to Google Sheets — never student full names.

## Step 1: Create the Review Workbook
1. Open [sheets.new](https://sheets.new) and rename the spreadsheet to **`Biology CER Coach — CAR Review (ม.4)`**.
2. Click **Extensions → Apps Script**.
3. Delete any placeholder `myFunction()` code and paste the entire contents of [`Code.gs`](./Code.gs).
4. Click **Save** (`Ctrl+S` / `Cmd+S`).

## Step 2: Store the Shared Secret (`SHEETS_WEBHOOK_SECRET`)
Because Apps Script Web Apps deployed with access "Anyone" rely on URL secrecy, add a shared secret for defense-in-depth:
1. Generate a 64-character hex secret on your machine:
   ```bash
   openssl rand -hex 32
   ```
2. In Apps Script, click **Project Settings** (gear icon on the left sidebar).
3. Under **Script Properties**, click **Add script property**:
   - **Property:** `SHEETS_WEBHOOK_SECRET`
   - **Value:** *(paste your generated hex secret)*
4. Click **Save script properties**.

## Step 3: Initialize the 4 Formatted Tabs
1. Return to the **Editor** (`< >` icon), select `setupWorkbook` from the function dropdown, and click **Run**.
2. Approve the one-time Google Workspace permissions prompt.
3. Verify the 4 color-coded tabs in your sheet:
   - **`Live_Drafts_1_2_3`**: Draft 1 → Draft 2 → Draft 3 text, isolated edit ratios (`Δ1→2 AI`, `Δ2→3 Peer`, `Total`), Paper Sync, and conditional-formatted **Traffic Light** (`green` / `yellow` / `red`).
   - **`CER_Scoring_Sheet`**: Validated **Level 1–3 dropdowns** for Rater 1 & Rater 2 (20% IRR blind coding) + live `R1_Gain` and `IRR_Match_D3` formulas.
   - **`Peer_Critiques`**: Human Peer vs. AI Peer-Simulator feedback log.
   - **`QC_SPC_Log`**: Paste blocks, tab blurs, step durations, Jaccard similarity, and Duplicate Cluster IDs (`DUP-01`).

## Step 4: Deploy the Webhook URL
1. Click **Deploy → New deployment** → gear icon → **Web app**.
2. Set:
   - **Description:** `Biology CER Coach Webhook v1`
   - **Execute as:** `Me`
   - **Who has access:** `Anyone`
3. Click **Deploy** and copy the Web App URL (`https://script.google.com/macros/s/.../exec`).
   > **Note:** Whenever you edit `Code.gs` later, go to **Deploy → Manage deployments → Edit (pencil) → Version: New version → Deploy**.

## Step 5: Connect in VS Code (`backend/.env`) or Production Host
1. Paste both values into `backend/.env` (never commit `.env` to Git, and never prefix with `VITE_`):
   ```env
   SHEETS_WEBHOOK_URL=https://script.google.com/macros/s/YOUR_DEPLOY_ID/exec
   SHEETS_WEBHOOK_SECRET=your_same_64_char_hex_secret
   ```
2. Restart the backend server.
3. Open **Teacher iPad Admin (`/#admin`) → Tab 5: Google Sheets Review** and click **"Push ข้อมูลทั้งหมดขึ้น Google Sheets"**.
