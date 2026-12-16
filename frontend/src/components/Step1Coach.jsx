import React, { useState } from 'react';

export default function Step1Coach({
  draft1,
  draft1Locked,
  draft2,
  onChangeDraft1,
  onChangeDraft2,
  chatLog,
  aiTurns,
  onPasteBlocked,
  onAskCoach,
  onConfirmToPeer,
  busy,
  error,
}) {
  const [pasteNotice, setPasteNotice] = useState(false);
  const activeText = draft1Locked ? draft2 : draft1;
  const trimmedLen = activeText.trim().length;
  const meetsMin = trimmedLen >= 40;
  const remainingTurns = Math.max(0, 2 - aiTurns);
  const hasRevisedDraft2 = draft1Locked && draft2.trim() !== draft1.trim();

  function handlePaste(e) {
    e.preventDefault();
    setPasteNotice(true);
    onPasteBlocked();
    setTimeout(() => setPasteNotice(false), 4000);
  }

  return (
    <section className="card" aria-label="ขั้นที่ 1 เขียน Draft 1 คุยกับโค้ช AI และสร้าง Draft 2">
      <div className="row-between" style={{ marginBottom: 12 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 19 }}>
            ขั้นที่ 1: เขียน Draft 1 → ปรึกษาโค้ช AI → ปรับเป็น Draft 2
          </h2>
          <p className="muted" style={{ margin: '4px 0 0' }}>
            {!draft1Locked
              ? 'เขียน Draft 1 ด้วยความคิดของตนเองก่อนอย่างน้อย 40 ตัวอักษร ระบบจะล็อก Draft 1 ไว้เป็นฐานก่อนโค้ช AI ตั้งคำถาม (สูงสุด 2 รอบ ไม่เฉลย)'
              : 'Draft 1 ถูกล็อกไว้เปรียบเทียบผลแล้ว คุณสามารถปรับปรุงเป็น Draft 2 ตามคำถามของโค้ช AI หรือคง Draft 1 เพื่อส่งให้เพื่อนวิจารณ์'}
          </p>
        </div>
        <span className="student-pill mono">โควตาโค้ช AI: {aiTurns}/2 รอบ</span>
      </div>

      <div className="cer-cues">
        <div className="cer-cue">
          <strong>C — Claim (ข้อกล่าวอ้าง)</strong>
          ระบุคำตอบหรือข้อสรุปที่ตอบคำถามหลักให้ชัด
        </div>
        <div className="cer-cue">
          <strong>E — Evidence (หลักฐาน)</strong>
          อ้างอิงตัวเลข ตาราง หรือลักษณะพืช/สัตว์จากใบงาน
        </div>
        <div className="cer-cue">
          <strong>R — Reasoning (เหตุผล)</strong>
          อธิบายกลไกทางชีววิทยาที่เชื่อมหลักฐานเข้ากับข้อสรุป
        </div>
      </div>

      {pasteNotice && (
        <div className="banner banner-warn">
          ระบบปิดการวางข้อความ (Paste) เพื่อให้ได้ฝึกเรียบเรียงคำอธิบายเชิงวิทยาศาสตร์ด้วยตนเอง
        </div>
      )}

      {error && <div className="banner banner-err">{error}</div>}

      {!draft1Locked ? (
        <>
          <label className="field-label" htmlFor="draft1-textarea">
            คำอธิบายร่างแรก (Draft 1 — ฐานก่อนรับคำแนะนำจาก AI)
          </label>
          <textarea
            id="draft1-textarea"
            className="textarea"
            rows={6}
            maxLength={1500}
            placeholder="พิมพ์คำอธิบายตามกรอบ Claim – Evidence – Reasoning ของคุณที่นี่ (อย่างน้อย 40 ตัวอักษร)..."
            value={draft1}
            onChange={(e) => onChangeDraft1(e.target.value)}
            onPaste={handlePaste}
          />
          <div className="meter-bar" aria-hidden="true">
            <div
              className="meter-fill"
              style={{
                width: `${Math.min(100, Math.round((trimmedLen / 40) * 100))}%`,
                background: meetsMin ? 'var(--green)' : 'var(--primary)',
              }}
            />
          </div>
          <div className="row-between" style={{ marginTop: 10 }}>
            <small className="muted mono">
              {trimmedLen} / 1,500 ตัวอักษร {meetsMin ? '(พร้อมล็อก Draft 1 และส่งให้โค้ช AI)' : `(ต้องการอีก ${40 - trimmedLen} ตัวอักษร)`}
            </small>
            <button
              id="btn-ask-coach"
              type="button"
              className="btn btn-primary"
              disabled={!meetsMin || busy}
              onClick={() => onAskCoach(draft1)}
            >
              {busy ? 'โค้ช AI กำลังอ่านร่างของคุณ...' : 'ล็อก Draft 1 และถามโค้ช AI (รอบที่ 1/2)'}
            </button>
          </div>
        </>
      ) : (
        <>
          {/* Locked Draft 1 baseline */}
          <div style={{ marginBottom: 16 }}>
            <div className="row-between" style={{ marginBottom: 6 }}>
              <span className="field-label" style={{ marginBottom: 0 }}>
                Draft 1 ของคุณ (ถูกล็อกเป็นฐานก่อนคุยกับ AI ✓)
              </span>
              <span className="mono muted">{draft1.trim().length} ตัวอักษร</span>
            </div>
            <div className="readonly-box">{draft1}</div>
          </div>

          {/* AI Socratic Coach dialog */}
          <div className="ai-thread" style={{ marginTop: 0, marginBottom: 18 }}>
            {chatLog.map((entry) => (
              <article className="ai-bubble" key={entry.turn}>
                <div className="ai-bubble-header">
                  <span>AI Socratic Coach — คู่สนทนาเชิงโต้แย้ง</span>
                  <span className="mono">รอบที่ {entry.turn}/2</span>
                </div>
                <div className="ai-bubble-body">{entry.coach_reply}</div>
              </article>
            ))}
          </div>

          {/* Hybrid Optional Draft 2 Editor */}
          <div className="row-between" style={{ marginBottom: 6 }}>
            <label className="field-label" htmlFor="draft2-textarea" style={{ marginBottom: 0, color: 'var(--primary)' }}>
              Draft 2 (ปรับแก้หลังได้ยินคำถามจากโค้ช AI — ก่อนส่งให้เพื่อนวิจารณ์)
            </label>
            <small className="mono muted">
              {hasRevisedDraft2 ? 'มีการปรับปรุงจาก Draft 1 ✓' : 'ยังเหมือน Draft 1 (สามารถแก้เพิ่มหรือคงเดิมได้)'}
            </small>
          </div>
          <textarea
            id="draft2-textarea"
            className="textarea"
            rows={5}
            maxLength={1500}
            placeholder="ลองเพิ่มหลักฐานจากตารางในใบงาน หรือขยายเหตุผลทางชีววิทยาตามคำถามแย้งของโค้ช AI..."
            value={draft2}
            onChange={(e) => onChangeDraft2(e.target.value)}
            onPaste={handlePaste}
          />

          <div className="row-between" style={{ marginTop: 12 }}>
            <small className="muted mono">{trimmedLen} / 1,500 ตัวอักษร</small>
            <div className="row-gap">
              {remainingTurns > 0 && (
                <button
                  id="btn-ask-coach"
                  type="button"
                  className="btn btn-secondary"
                  disabled={!meetsMin || busy}
                  onClick={() => onAskCoach(draft2)}
                >
                  {busy ? 'โค้ช AI กำลังอ่าน...' : 'ให้โค้ช AI ช่วยดู Draft 2 (รอบที่ 2/2)'}
                </button>
              )}
              <button
                id="btn-keep-draft1"
                type="button"
                className="btn btn-ghost"
                disabled={busy}
                onClick={() => onConfirmToPeer({ draft2: draft1, draft2Action: 'kept_as_is' })}
              >
                คง Draft 1 เป็น Draft 2 →
              </button>
              <button
                id="btn-go-step2"
                type="button"
                className="btn btn-primary"
                disabled={!meetsMin || busy}
                onClick={() => onConfirmToPeer({
                  draft2,
                  draft2Action: hasRevisedDraft2 ? 'revised' : 'kept_as_is',
                })}
              >
                {hasRevisedDraft2
                  ? 'บันทึก Draft 2 และส่งให้เพื่อนวิจารณ์ →'
                  : 'ยืนยัน Draft 2 และไปขั้นวิจารณ์เพื่อน →'}
              </button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
