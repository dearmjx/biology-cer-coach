import React, { useState } from 'react';

export default function Step4FinalRevision({
  draft1,
  draft2,
  draft2Action,
  chatLog,
  critiqueReceived,
  critiqueSource,
  initialFinalDraft,
  completedAt,
  paperSynced,
  telemetry,
  onPasteBlocked,
  onSubmitFinal,
  onConfirmPaperSync,
  busy,
  error,
}) {
  const baseDraft2 = (draft2 && draft2.trim()) ? draft2 : draft1;
  const [finalDraft, setFinalDraft] = useState(initialFinalDraft || baseDraft2 || '');
  const [pasteNotice, setPasteNotice] = useState(false);
  const [leftTab, setLeftTab] = useState('draft2'); // 'draft2' | 'draft1'
  const [showFeedback, setShowFeedback] = useState(true);
  const [startedAt] = useState(() => Date.now());

  const d1Len = draft1.trim().length;
  const d2Len = baseDraft2.trim().length;
  const d3Len = finalDraft.trim().length;
  const charDiffFromD2 = d3Len - d2Len;
  const identicalWarning = finalDraft.trim() === baseDraft2.trim() && d3Len > 0;

  function handlePaste(e) {
    e.preventDefault();
    setPasteNotice(true);
    onPasteBlocked();
    setTimeout(() => setPasteNotice(false), 4000);
  }

  if (completedAt) {
    const aiPct = Math.round((telemetry?.edit_ratio_d1_d2 || 0) * 100);
    const peerPct = Math.round((telemetry?.edit_ratio_d2_d3 || 0) * 100);
    const totalPct = Math.round((telemetry?.edit_distance_ratio || 0) * 100);

    return (
      <section className="card" aria-label="บันทึก Draft 3 ฉบับสมบูรณ์และ Paper Sync">
        <div className="banner banner-ok">
          <strong>บันทึก Draft 3 (ฉบับปรับปรุงสมบูรณ์) เรียบร้อยแล้ว!</strong>
          <span className="mono">
            AI Δ1→2: {aiPct}% | Peer Δ2→3: {peerPct}% | รวม D1→D3: {totalPct}%
          </span>
        </div>

        <h2 style={{ marginTop: 8, fontSize: 20 }}>ขั้นตอนสุดท้าย: Paper Sync — คัดลอก Draft 3 ลงใบกิจกรรมกระดาษ</h2>
        <p className="muted">
          เพื่อเชื่อมโยงการเรียนรู้แบบ Mini-ADI กรุณาเขียนคำอธิบาย Draft 3 ด้านล่างลงในช่อง "คำอธิบายหลังการอภิปราย (Final CER)" บนใบงานกระดาษของคุณ แล้วกดยืนยันด้านล่าง
        </p>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 14, marginTop: 14, marginBottom: 18 }}>
          <div>
            <div className="field-label">Draft 1 (ก่อน AI — {d1Len} ตัวอักษร)</div>
            <div className="readonly-box" style={{ fontSize: 14 }}>{draft1}</div>
          </div>
          <div>
            <div className="field-label">
              Draft 2 (หลัง AI — {draft2Action === 'kept_as_is' ? 'คงเดิม' : 'ปรับแก้'})
            </div>
            <div className="readonly-box" style={{ fontSize: 14 }}>{baseDraft2}</div>
          </div>
          <div>
            <div className="field-label" style={{ color: 'var(--primary)' }}>
              Draft 3 (หลังเพื่อน — {d3Len} ตัวอักษร)
            </div>
            <div className="readonly-box" style={{ fontSize: 14, background: 'var(--ai-bg)', borderColor: 'var(--ai-border)' }}>
              {finalDraft}
            </div>
          </div>
        </div>

        <div className="card-subtle row-between">
          <div>
            <strong>สถานะใบงานกระดาษ (Paper Sync):</strong>{' '}
            {paperSynced ? (
              <span className="light-badge light-green">ยืนยันการบันทึกลงใบงานแล้ว ✓</span>
            ) : (
              <span className="light-badge light-yellow">รอการยืนยันบันทึกลงใบงาน</span>
            )}
          </div>
          {!paperSynced && (
            <button
              id="btn-paper-sync"
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={onConfirmPaperSync}
            >
              ฉันเขียน Draft 3 ลงใบกิจกรรมกระดาษเรียบร้อยแล้ว ✓
            </button>
          )}
        </div>
      </section>
    );
  }

  return (
    <section className="card" aria-label="ขั้นที่ 4 ปรับแก้ Draft 3 แบบ Split View">
      <div className="row-between" style={{ marginBottom: 12 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 19 }}>ขั้นที่ 4: ปรับแก้เป็น Draft 3 ฉบับสมบูรณ์ (Split View)</h2>
          <p className="muted" style={{ margin: '4px 0 0' }}>
            เทียบ Draft 1 / Draft 2 และคำวิจารณ์ด้านซ้าย แล้วเขียนคำอธิบาย Draft 3 ด้านขวาให้ครบ Claim – Evidence – Reasoning
          </p>
        </div>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => setShowFeedback((v) => !v)}
        >
          {showFeedback ? 'ซ่อนคำแนะนำ' : 'แสดงคำแนะนำ AI + เพื่อน'}
        </button>
      </div>

      {pasteNotice && (
        <div className="banner banner-warn">
          ปิดการวางข้อความ (Paste) เพื่อบันทึกพัฒนาการการปรับแก้ Draft 2 → Draft 3 ที่แท้จริง
        </div>
      )}
      {identicalWarning && (
        <div className="banner banner-warn">
          Draft 3 ยังเหมือน Draft 2 ทุกประการ ลองนำข้อเสนอแนะจากเพื่อนมาเสริมหลักฐานหรือเหตุผลทางชีววิทยาเพิ่มเติมดูนะ
        </div>
      )}
      {error && <div className="banner banner-err">{error}</div>}

      <div className="split">
        {/* Left Pane: Read-Only Draft 1 / Draft 2 Toggle + Feedback */}
        <div>
          <div className="row-between" style={{ marginBottom: 6 }}>
            <div className="row-gap">
              <button
                type="button"
                className={`btn btn-sm ${leftTab === 'draft2' ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setLeftTab('draft2')}
              >
                Draft 2 (หลัง AI)
              </button>
              <button
                type="button"
                className={`btn btn-sm ${leftTab === 'draft1' ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setLeftTab('draft1')}
              >
                Draft 1 (ตั้งต้น)
              </button>
            </div>
            <small className="mono muted">
              {leftTab === 'draft2' ? `${d2Len} ตัวอักษร` : `${d1Len} ตัวอักษร`}
            </small>
          </div>
          <div className="readonly-box" style={{ marginBottom: 14 }}>
            {leftTab === 'draft2' ? baseDraft2 : draft1}
          </div>

          {showFeedback && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {critiqueReceived && (
                <div className="peer-card">
                  <div className="peer-card-header">
                    <span>{critiqueSource === 'peer_human' ? 'คำวิจารณ์จากเพื่อนร่วมชั้น' : 'คำวิจารณ์จากเพื่อนจำลอง AI'}</span>
                  </div>
                  <div style={{ fontSize: 14 }}>
                    <strong>จุดเด่น:</strong> {critiqueReceived.strength}
                    <br />
                    <strong>ควรเสริม:</strong> {critiqueReceived.gap}
                  </div>
                </div>
              )}

              {chatLog.length > 0 && (
                <div className="ai-bubble">
                  <div className="ai-bubble-header">
                    <span>สรุปคำถามจากโค้ช AI</span>
                    <span className="mono">ล่าสุด รอบ {chatLog[chatLog.length - 1].turn}</span>
                  </div>
                  <div className="ai-bubble-body" style={{ fontSize: 14 }}>
                    {chatLog[chatLog.length - 1].coach_reply}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right Pane: Draft 3 Final Revision Editor */}
        <div>
          <div className="row-between">
            <label className="field-label" htmlFor="final-draft-textarea" style={{ color: 'var(--primary)' }}>
              Draft 3 — คำอธิบายเชิงวิทยาศาสตร์ฉบับสมบูรณ์ (Final CER)
            </label>
            <small className="mono muted">
              {charDiffFromD2 >= 0 ? `+${charDiffFromD2}` : charDiffFromD2} ตัวอักษรจาก Draft 2
            </small>
          </div>
          <textarea
            id="final-draft-textarea"
            className="textarea"
            style={{ minHeight: 260 }}
            rows={10}
            maxLength={2000}
            placeholder="ปรับปรุง Draft 2 เป็น Draft 3 ให้ครบทั้ง Claim, Evidence (ตัวเลข/ข้อมูลจากใบงาน) และ Reasoning (กลไกทางชีววิทยา)..."
            value={finalDraft}
            onChange={(e) => setFinalDraft(e.target.value)}
            onPaste={handlePaste}
          />

          <div className="row-between" style={{ marginTop: 12 }}>
            <small className="muted mono">{d3Len} / 2,000 ตัวอักษร</small>
            <button
              id="btn-submit-final"
              type="button"
              className="btn btn-primary"
              disabled={d3Len < 40 || busy}
              onClick={() => {
                const step4Sec = Math.round((Date.now() - startedAt) / 1000);
                onSubmitFinal(finalDraft, step4Sec);
              }}
            >
              {busy ? 'กำลังบันทึก Draft 3...' : 'ส่ง Draft 3 ฉบับสมบูรณ์ →'}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
