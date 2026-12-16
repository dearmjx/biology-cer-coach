# Google Sheets Easy Backend Review — 3-Minute Setup Guide

Use Google Sheets as a zero-maintenance, professor-friendly review & rubric-scoring backend alongside SQLite. Only **PDPA-pseudonymized** `student_code` values (e.g., `S1-01`) are ever pushed to Google Sheets — never student full names.

## Step 1: Create the Review Workbook
1. Open [sheets.new](https://sheets.new) and rename the spreadsheet to **`Biology CER Coach — CAR Review (ม.4)`**.
2. Click **Extensions → Apps Script**.
3. Delete any placeholder `myFunction()` code and paste the entire contents of [`Code.gs`](./Code.gs).
4. Click **Save** (Ctrl+S / Cmd+S).

## Step 2: Initialize the 4 Formatted Tabs
1. In the Apps Script toolbar, select `setupWorkbook` from the function dropdown and click **Run**.
2. Approve the Google Workspace permissions prompt (one-time).
3. Return to your spreadsheet — you will see 4 color-coded tabs:
   - **`Live_Drafts_1_2_3`**: Full Draft 1 → Draft 2 → Draft 3 text, isolated edit ratios (`Δ1→2 AI`, `Δ2→3 Peer`, `Total`), Paper Sync, and conditional-formatted **Traffic Light** (`green` / `yellow` / `red`).
   - **`CER_Scoring_Sheet`**: Side-by-side drafts with validated **Level 1–3 dropdowns** for Rater 1 & Rater 2 (20% IRR blind coding) + automatic `R1_Gain` and `IRR_Match_D3` formulas.
   - **`Peer_Critiques`**: Human Peer vs. AI Peer-Simulator strength/gap feedback log.
   - **`QC_SPC_Log`**: Paste blocks, tab blurs, step durations, Jaccard similarity, and Duplicate Cluster IDs (`DUP-01`).

## Step 3: Deploy the Webhook URL
1. In Apps Script, click **Deploy → New deployment**.
2. Click the gear icon → choose **Web app**.
3. Set:
   - **Description:** `Biology CER Coach Webhook v1`
   - **Execute as:** `Me`
   - **Who has access:** `Anyone`
4. Click **Deploy** and copy the Web App URL (`https://script.google.com/macros/s/.../exec`).

## Step 4: Connect to `biology-cer-coach`
1. Open `backend/.env` (or your Render/Railway Environment Variables) and set:
   ```env
   SHEETS_WEBHOOK_URL=https://script.google.com/macros/s/YOUR_DEPLOY_ID/exec
   ```
2. Restart the backend server.
3. Open **Teacher iPad Admin (`/#admin`) → Tab 5: Google Sheets Review**:
   - Click **"Push ข้อมูลทั้งหมดขึ้น Google Sheets"** to sync all existing/demo sessions immediately.
   - Every new student completion of Draft 3 will also push automatically in real time!
   - *(No-setup shortcut)* You can also click **"Copy ตาราง (TSV)"** in Tab 5 and press `Ctrl+V` directly into cell `A1` of any Google Sheet!
