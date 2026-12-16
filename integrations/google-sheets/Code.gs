/**
 * Biology CER Coach — Google Sheets Easy Backend Review (Apps Script Web App)
 *
 * Creates and maintains 4 PDPA-safe, professor-ready tabs:
 *  1. Live_Drafts_1_2_3   — Full Draft 1 -> Draft 2 -> Draft 3 progression + Traffic-Light QC
 *  2. CER_Scoring_Sheet   — Built-in Level 1–3 dropdowns for Rater 1 & Rater 2 (IRR) + live Gain/Match formulas
 *  3. Peer_Critiques      — Human Peer vs AI Peer-Simulator feedback log
 *  4. QC_SPC_Log          — Industrial QC (SPC) timing, paste/blur telemetry, and Jaccard duplicate clusters
 *
 * Setup:
 *  1. Open a blank Google Sheet -> Extensions -> Apps Script -> paste this entire file.
 *  2. Run `setupWorkbook()` once to format all 4 tabs, dropdowns, and traffic-light conditional formatting.
 *  3. Deploy -> New deployment -> Web app (Execute as: Me, Who has access: Anyone).
 *  4. Paste the Web App URL into `backend/.env` as `SHEETS_WEBHOOK_URL=...`.
 */

const TABS = {
  DRAFTS: 'Live_Drafts_1_2_3',
  SCORING: 'CER_Scoring_Sheet',
  PEERS: 'Peer_Critiques',
  QC: 'QC_SPC_Log',
};

const HEADERS = {
  [TABS.DRAFTS]: [
    'Session_ID', 'Student_Code', 'Room', 'Cycle', 'Question_ID', 'AI_Turns',
    'Draft2_Action', 'Draft_1', 'Draft_2', 'Draft_3_Final',
    'AI_Edit_D1_D2', 'Peer_Edit_D2_D3', 'Total_Edit_D1_D3',
    'Critique_Source', 'Paper_Synced', 'Traffic_Light', 'QC_Flags', 'Completed_At', 'Last_Synced_At',
  ],
  [TABS.SCORING]: [
    'Session_ID', 'Student_Code', 'Room', 'Cycle', 'Question_ID',
    'Draft_1', 'Draft_2', 'Draft_3_Final',
    'Rater1_D1', 'Rater1_D2', 'Rater1_D3',
    'Rater2_D1', 'Rater2_D2', 'Rater2_D3',
    'R1_Gain_D3_Minus_D1', 'IRR_Match_D3',
  ],
  [TABS.PEERS]: [
    'Session_ID', 'Student_Code', 'Room', 'Question_ID',
    'Critique_Source', 'Peer_Strength', 'Peer_Gap', 'Peer_Edit_D2_D3', 'Last_Synced_At',
  ],
  [TABS.QC]: [
    'Session_ID', 'Student_Code', 'Room', 'Question_ID',
    'Traffic_Light', 'QC_Flags', 'Paste_Blocked', 'Tab_Blurs',
    'Step1_Sec', 'Step2_Sec', 'Step4_Sec', 'Max_Similarity', 'Duplicate_Cluster', 'Last_Synced_At',
  ],
};

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Biology CER Coach')
    .addItem('Initialize / Format 4 Review Tabs', 'setupWorkbook')
    .addToUi();
}

function setupWorkbook() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  Object.keys(HEADERS).forEach((name) => {
    let sheet = ss.getSheetByName(name);
    if (!sheet) sheet = ss.insertSheet(name);
    const cols = HEADERS[name];
    sheet.getRange(1, 1, 1, cols.length).setValues([cols]);
    sheet.getRange(1, 1, 1, cols.length)
      .setBackground('#0F766E')
      .setFontColor('#FFFFFF')
      .setFontWeight('bold')
      .setWrap(true);
    sheet.setFrozenRows(1);
    sheet.setFrozenColumns(2);
  });

  // Format Draft text columns cleanly for professor readability
  const draftSheet = ss.getSheetByName(TABS.DRAFTS);
  draftSheet.setColumnWidths(8, 3, 300);
  draftSheet.getRange('H2:J500').setWrap(true).setVerticalAlignment('top');
  applyTrafficLightRules_(draftSheet, 'P2:P500');

  // Format Scoring Sheet with Level 1-3 dropdowns (Rater 1 & Rater 2)
  const scoreSheet = ss.getSheetByName(TABS.SCORING);
  scoreSheet.setColumnWidths(6, 3, 280);
  scoreSheet.getRange('F2:H500').setWrap(true).setVerticalAlignment('top');
  const levelRule = SpreadsheetApp.newDataValidation()
    .requireValueInList(['1', '2', '3'], true)
    .setAllowInvalid(false)
    .build();
  scoreSheet.getRange('I2:N500').setDataValidation(levelRule);

  // Format QC Sheet Traffic Lights
  const qcSheet = ss.getSheetByName(TABS.QC);
  applyTrafficLightRules_(qcSheet, 'E2:E500');
}

function applyTrafficLightRules_(sheet, rangeA1) {
  const range = sheet.getRange(rangeA1);
  const rules = [
    SpreadsheetApp.newConditionalFormatRule()
      .whenTextEqualTo('green')
      .setBackground('#DCFCE7')
      .setFontColor('#15803D')
      .setRanges([range])
      .build(),
    SpreadsheetApp.newConditionalFormatRule()
      .whenTextEqualTo('yellow')
      .setBackground('#FEF9C3')
      .setFontColor('#A16207')
      .setRanges([range])
      .build(),
    SpreadsheetApp.newConditionalFormatRule()
      .whenTextEqualTo('red')
      .setBackground('#FEE2E2')
      .setFontColor('#B91C1C')
      .setRanges([range])
      .build(),
  ];
  sheet.setConditionalFormatRules(rules);
}

function upsertBySessionId_(sheet, sessionId, rowValues, preserveColsRange) {
  const lastRow = sheet.getLastRow();
  let targetRow = -1;
  if (lastRow >= 2) {
    const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
    for (let i = 0; i < ids.length; i++) {
      if (String(ids[i][0]) === String(sessionId)) {
        targetRow = i + 2;
        break;
      }
    }
  }
  if (targetRow === -1) {
    targetRow = Math.max(2, lastRow + 1);
    sheet.getRange(targetRow, 1, 1, rowValues.length).setValues([rowValues]);
    return targetRow;
  }

  // If preserveColsRange is provided (e.g., manual rater scores), only overwrite non-rater columns
  if (preserveColsRange) {
    sheet.getRange(targetRow, 1, 1, preserveColsRange.overwriteEndCol)
      .setValues([rowValues.slice(0, preserveColsRange.overwriteEndCol)]);
  } else {
    sheet.getRange(targetRow, 1, 1, rowValues.length).setValues([rowValues]);
  }
  return targetRow;
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');

    // Defense-in-depth: validate shared secret stored in Project Settings -> Script Properties
    const expectedSecret = PropertiesService.getScriptProperties().getProperty('SHEETS_WEBHOOK_SECRET');
    if (expectedSecret && body.secret !== expectedSecret) {
      return ContentService
        .createTextOutput(JSON.stringify({ ok: false, error: 'Unauthorized' }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    lock.waitLock(10000);
    const records = Array.isArray(body.records) ? body.records : [];
    const pushedAt = body.pushed_at || new Date().toISOString();

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    if (!ss.getSheetByName(TABS.DRAFTS)) setupWorkbook();

    const draftSheet = ss.getSheetByName(TABS.DRAFTS);
    const scoreSheet = ss.getSheetByName(TABS.SCORING);
    const peerSheet = ss.getSheetByName(TABS.PEERS);
    const qcSheet = ss.getSheetByName(TABS.QC);

    records.forEach((r) => {
      if (!r.session_id) return;

      // 1. Live_Drafts_1_2_3
      upsertBySessionId_(draftSheet, r.session_id, [
        r.session_id, r.student_code, r.room, r.cycle, r.question_id, r.ai_turns,
        r.draft2_action, r.draft_1, r.draft_2, r.draft_3,
        r.edit_ratio_d1_d2, r.edit_ratio_d2_d3, r.edit_distance_ratio,
        r.critique_source, r.paper_synced ? 'YES' : 'NO', r.traffic_light, r.qc_flags,
        r.completed_at, pushedAt,
      ]);

      // 2. CER_Scoring_Sheet (preserves manual Rater 2 columns on re-sync!)
      const scoreRowIdx = upsertBySessionId_(
        scoreSheet,
        r.session_id,
        [
          r.session_id, r.student_code, r.room, r.cycle, r.question_id,
          r.draft_1, r.draft_2, r.draft_3,
          r.d1_cer_level || '', r.d2_cer_level || '', r.d3_cer_level || '',
          '', '', '', '', '',
        ],
        { overwriteEndCol: 8 },
      );
      // Populate live Gain & IRR Agreement formulas on the row
      scoreSheet.getRange(scoreRowIdx, 15).setFormula(`=IF(AND(I${scoreRowIdx}<>"",K${scoreRowIdx}<>""), K${scoreRowIdx}-I${scoreRowIdx}, "")`);
      scoreSheet.getRange(scoreRowIdx, 16).setFormula(`=IF(AND(K${scoreRowIdx}<>"",N${scoreRowIdx}<>""), IF(K${scoreRowIdx}=N${scoreRowIdx},"MATCH","DIFF"), "")`);

      // 3. Peer_Critiques
      upsertBySessionId_(peerSheet, r.session_id, [
        r.session_id, r.student_code, r.room, r.question_id,
        r.critique_source, r.peer_strength, r.peer_gap, r.edit_ratio_d2_d3, pushedAt,
      ]);

      // 4. QC_SPC_Log
      upsertBySessionId_(qcSheet, r.session_id, [
        r.session_id, r.student_code, r.room, r.question_id,
        r.traffic_light, r.qc_flags, r.paste_blocked, r.tab_blur_count,
        r.step1_sec, r.step2_sec, r.step4_sec, r.max_similarity_score,
        r.similarity_cluster_id, pushedAt,
      ]);
    });

    return ContentService
      .createTextOutput(JSON.stringify({ ok: true, synced: records.length, pushed_at: pushedAt }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService
      .createTextOutput(JSON.stringify({ ok: false, error: String(err) }))
      .setMimeType(ContentService.MimeType.JSON);
  } finally {
    lock.releaseLock();
  }
}

function doGet() {
  return ContentService
    .createTextOutput(JSON.stringify({ status: 'ok', service: 'Biology CER Coach Sheets Backend' }))
    .setMimeType(ContentService.MimeType.JSON);
}
