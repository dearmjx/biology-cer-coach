/**
 * Google Sheets Easy Backend Review Webhook (PDPA-Compliant)
 * Sends strictly pseudonymized student_code and 3-Draft CER research records — never display_name.
 * Works with integrations/google-sheets/Code.gs (Apps Script Web App).
 */
export function isSheetsWebhookConfigured() {
  const url = process.env.SHEETS_WEBHOOK_URL || '';
  return Boolean(url && url.startsWith('https://') && !url.includes('YOUR_DEPLOY_ID'));
}

export async function pushRowsToSheets(rows, { mode = 'upsert' } = {}) {
  if (!isSheetsWebhookConfigured()) {
    return {
      configured: false,
      skipped: true,
      syncedCount: 0,
      message: 'SHEETS_WEBHOOK_URL ยังไม่ได้ตั้งค่าใน backend/.env (ดูคู่มือที่ integrations/google-sheets/SETUP_GUIDE.md)',
    };
  }

  const url = process.env.SHEETS_WEBHOOK_URL;
  const payload = {
    mode,
    pushed_at: new Date().toISOString(),
    records: Array.isArray(rows) ? rows : [rows],
  };

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      redirect: 'follow',
      signal: controller.signal,
      body: JSON.stringify(payload),
    });
    clearTimeout(timer);
    const text = await res.text().catch(() => '');
    let parsed = null;
    try { parsed = JSON.parse(text); } catch { /* Apps Script HTML redirect or text */ }
    return {
      configured: true,
      ok: res.ok,
      status: res.status,
      syncedCount: res.ok ? payload.records.length : 0,
      response: parsed || text.slice(0, 200),
    };
  } catch (err) {
    return {
      configured: true,
      ok: false,
      syncedCount: 0,
      error: err.message,
    };
  }
}

export async function backupSessionToSheets(record) {
  return pushRowsToSheets([record], { mode: 'upsert' });
}
