import React, { useEffect, useState } from 'react';
import { apiRequest } from '../api.js';

export default function Step2PeerCritique({
  question,
  alreadyReviewed,
  onSubmittedCritique,
}) {
  const [peerItem, setPeerItem] = useState(null);
  const [waitSec, setWaitSec] = useState(0);
  const [queueStats, setQueueStats] = useState({ waiting: 0, locked: 0, completed: 0 });
  const [selectedChips, setSelectedChips] = useState([]);
  const [strength, setStrength] = useState('');
  const [gap, setGap] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [startedAt] = useState(() => Date.now());

  const chips = Array.isArray(question?.peer_quick_chips) ? question.peer_quick_chips : [];

  // Deadlock-Free FIFO Queue Polling with 15s automatic fallback to review_count = 1
  useEffect(() => {
    if (alreadyReviewed || peerItem) return undefined;
    let active = true;

    async function pollQueue(allowFallback) {
      try {
        const res = await apiRequest('/api/peer/pull', {
          method: 'POST',
          body: { allowFallback },
        });
        if (!active) return;
        if (res.queueStats) setQueueStats(res.queueStats);
        if (res.matched && res.item) {
          setPeerItem(res.item);
        }
      } catch (err) {
        if (active) setError(err.message);
      }
    }

    pollQueue(false);
    const tick = setInterval(() => {
      setWaitSec((prev) => {
        const next = prev + 1;
        if (next % 3 === 0) {
          pollQueue(next >= 15);
        }
        return next;
      });
    }, 1000);

    return () => {
      active = false;
      clearInterval(tick);
    };
  }, [alreadyReviewed, peerItem]);

  function toggleChip(chip) {
    setSelectedChips((prev) => {
      const exists = prev.includes(chip);
      const next = exists ? prev.filter((c) => c !== chip) : [...prev, chip];
      if (!exists && !gap.includes(chip)) {
        setGap((g) => (g.trim() ? `${g.trim()} ${chip}` : chip));
      }
      return next;
    });
  }

  async function handleSubmit(e) {
    e.preventDefault();
    if (!peerItem) return;
    setSubmitting(true);
    setError('');
    try {
      const step2Sec = Math.round((Date.now() - startedAt) / 1000);
      const res = await apiRequest('/api/peer/submit-critique', {
        method: 'POST',
        body: {
          queueId: peerItem.queue_id,
          strength,
          gap,
          selectedChips,
          step2Sec,
        },
      });
      onSubmittedCritique(res.session);
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  if (alreadyReviewed) {
    return (
      <section className="card">
        <div className="banner banner-ok">คุณได้ส่งคำวิจารณ์ให้เพื่อนนิรนามเรียบร้อยแล้ว</div>
        <button type="button" className="btn btn-primary" onClick={() => onSubmittedCritique(null)}>
          ไปขั้นที่ 3: อ่านคำแนะนำที่ได้รับ →
        </button>
      </section>
    );
  }

  if (!peerItem) {
    return (
      <section className="card" aria-label="รอจับคู่งานเพื่อนนิรนาม">
        <h2 style={{ marginTop: 0, fontSize: 19 }}>ขั้นที่ 2: กำลังจับคู่งานเพื่อนนิรนามจากคิว (Rolling FIFO)</h2>
        <p className="muted">
          ระบบกำลังค้นหางานร่างแรกของเพื่อนในห้องที่ส่งเข้ามา (ไม่จับคู่กับงานของตนเอง)
          {waitSec >= 15
            ? ' — ครบ 15 วินาทีแล้ว ระบบเปิดโหมดจับคู่สำรอง (review_count = 1) อัตโนมัติเพื่อไม่ให้ติดค้าง'
            : ` — หากยังไม่มีงานว่าง ระบบจะเปิดโหมดจับคู่สำรองในอีก ${Math.max(0, 15 - waitSec)} วินาที`}
        </p>

        <div className="card-subtle row-between" style={{ marginBottom: 14 }}>
          <span className="mono">เวลารอ: {waitSec} วินาที</span>
          <span className="mono muted">
            คิวปัจจุบัน — รอตรวจ: {queueStats.waiting} | กำลังตรวจ: {queueStats.locked} | ตรวจแล้ว: {queueStats.completed}
          </span>
        </div>

        {error && <div className="banner banner-err">{error}</div>}

        <div className="row-gap">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={async () => {
              const res = await apiRequest('/api/peer/pull', {
                method: 'POST',
                body: { allowFallback: true },
              });
              if (res.matched && res.item) setPeerItem(res.item);
              if (res.queueStats) setQueueStats(res.queueStats);
            }}
          >
            ลองดึงงานเพื่อนอีกครั้ง
          </button>
          <button
            id="btn-skip-peer-empty"
            type="button"
            className="btn btn-ghost"
            onClick={() => onSubmittedCritique(null, true)}
          >
            ยังเป็นคนแรกในห้อง? ข้ามไปรอรับคำแนะนำขั้นที่ 3 →
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="card" aria-label="ขั้นที่ 2 วิจารณ์งานเพื่อนนิรนาม">
      <div className="row-between" style={{ marginBottom: 12 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 19 }}>ขั้นที่ 2: วิจารณ์งานของเพื่อนนิรนามตามกรอบ CER</h2>
          <p className="muted" style={{ margin: '4px 0 0' }}>
            อ่านคำอธิบายของเพื่อนแล้วระบุ "จุดเด่น" และ "หลักฐาน/เหตุผลที่ควรเพิ่มเติม" อย่างสุภาพและสร้างสรรค์
          </p>
        </div>
        <span className="student-pill mono">{peerItem.anonymous_alias}</span>
      </div>

      <div style={{ marginBottom: 18 }}>
        <div className="field-label">คำอธิบายของเพื่อน (Draft 2 หลังปรึกษาโค้ช AI):</div>
        <div className="readonly-box">{peerItem.draft_2 || peerItem.draft_1}</div>
      </div>

      {chips.length > 0 && (
        <div>
          <div className="field-label">ตัวช่วยประเด็นชี้แนะ (Quick Chips — กดเพื่อเติมลงช่องข้อเสนอแนะได้)</div>
          <div className="chip-list">
            {chips.map((chip) => (
              <button
                key={chip}
                type="button"
                className={`chip ${selectedChips.includes(chip) ? 'selected' : ''}`}
                onClick={() => toggleChip(chip)}
              >
                {selectedChips.includes(chip) ? '✓ ' : '+ '}
                {chip}
              </button>
            ))}
          </div>
        </div>
      )}

      {error && <div className="banner banner-err">{error}</div>}

      <form onSubmit={handleSubmit}>
        <div style={{ marginBottom: 14 }}>
          <label className="field-label" htmlFor="peer-strength">
            1. จุดเด่นที่เพื่อนอธิบายได้ชัดเจนแล้ว (อย่างน้อย 10 ตัวอักษร)
          </label>
          <textarea
            id="peer-strength"
            className="textarea"
            style={{ minHeight: 88 }}
            rows={3}
            maxLength={600}
            placeholder="เช่น เพื่อนระบุชื่อไบโอมและภูมิภาคได้ชัดเจนตรงประเด็นแล้ว..."
            value={strength}
            onChange={(e) => setStrength(e.target.value)}
          />
        </div>

        <div style={{ marginBottom: 16 }}>
          <label className="field-label" htmlFor="peer-gap">
            2. จุดที่ยังขาดหลักฐาน (Evidence) หรือเหตุผลทางชีววิทยา (Reasoning) (อย่างน้อย 10 ตัวอักษร)
          </label>
          <textarea
            id="peer-gap"
            className="textarea"
            style={{ minHeight: 96 }}
            rows={3}
            maxLength={600}
            placeholder="เช่น ลองอ้างอิงตัวเลขปริมาณน้ำฝนจากตารางในใบงานและอธิบายเหตุผลที่พืชไม่ผลัดใบเพิ่ม..."
            value={gap}
            onChange={(e) => setGap(e.target.value)}
          />
        </div>

        <button
          id="btn-submit-critique"
          type="submit"
          className="btn btn-primary"
          disabled={strength.trim().length < 10 || gap.trim().length < 10 || submitting}
        >
          {submitting ? 'กำลังส่งคำวิจารณ์...' : 'ส่งคำวิจารณ์ให้เพื่อนและไปขั้นที่ 3 →'}
        </button>
      </form>
    </section>
  );
}
