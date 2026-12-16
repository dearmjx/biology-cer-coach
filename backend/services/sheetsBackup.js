/**
 * Google Sheets Easy Backend Review Webhook (PDPA-Compliant + Shared Secret)
 * Sends strictly pseudonymized student_code and 3-Draft CER research records — never display_name.
 * Includes optional SHEETS_WEBHOOK_SECRET in JSON payload for defense-in-depth verification
 * in integrations/google-sheets/Code.gs (stored in Apps Script Properties).
 */
export function isSheetsWebhookConfigured() {
  const url = process.env.SHEETS_WEBHOOK_URL || '';
  return Boolean(url && url.startsWith('https://') && !url.includes('YOUR_DEPLOY_ID'));
}

export function isSheetsSecretConfigured() {
  const sec = process.env.SHEETS_WEBHOOK_SECRET || '';
  return Boolean(sec && !sec.startsWith('replace_with_') && !sec.startsWith('your_') && sec.length >= 16);
}

export async function pushRowsToSheets(rows, { mode = 'upsert', fetchImpl = fetch } = {}) {
  if (!isSheetsWebhookConfigured()) {
    return {
      configured: false,
      secretConfigured: isSheetsSecretConfigured(),
      skipped: true,
      syncedCount: 0,
      message: 'SHEETS_WEBHOOK_URL is not configured in backend/.env (see integrations/google-sheets/SETUP_GUIDE.md)',
    };
  }

  const url = process.env.SHEETS_WEBHOOK_URL;
  const payload = {
    secret: process.env.SHEETS_WEBHOOK_SECRET || '',
    mode,
    pushed_at: new Date().toISOString(),
    records: Array.isArray(rows) ? rows : [rows],
  };

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    const res = await fetchImpl(url, {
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

    // Apps Script always returns HTTP 200 even on JSON { ok: false, error: 'Unauthorized' }
    const appOk = res.ok && (parsed === null || parsed.ok !== false);
    return {
      configured: true,
      secretConfigured: isSheetsSecretConfigured(),
      ok: appOk,
      status: res.status,
      syncedCount: appOk ? payload.records.length : 0,
      error: !appOk ? (parsed?.error || `HTTP ${res.status}`) : undefined,
      response: parsed || text.slice(0, 200),
    };
  } catch (err) {
    return {
      configured: true,
      secretConfigured: isSheetsSecretConfigured(),
      ok: false,
      syncedCount: 0,
      error: err.message,
    };
  }
}

export async function backupSessionToSheets(record) {
  return pushRowsToSheets([record], { mode: 'upsert' });
}
