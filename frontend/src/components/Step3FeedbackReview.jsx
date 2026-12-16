import React, { useEffect, useState } from 'react';
import { apiRequest } from '../api.js';

export default function Step3FeedbackReview({
  chatLog,
  initialCritique,
  initialSource,
  onReceiveCritique,
  onProceedToSplitView,
}) {
  const [critique, setCritique] = useState(initialCritique);
  const [source, setSource] = useState(initialSource || 'pending');
  const [countdown, setCountdown] = useState(30);
  const [loadingSim, setLoadingSim] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (critique && source !== 'pending') return undefined;
    let active = true;

    async function checkStatus(allowAiFallback) {
      try {
        if (allowAiFallback) setLoadingSim(true);
        const res = await apiRequest(
          `/api/peer/feedback-status?allowAiFallback=${allowAiFallback ? 'true' : 'false'}`,
        );
        if (!active) return;
        if (res.ready && res.critique) {
          setCritique(res.critique);
          setSource(res.source);
          onReceiveCritique(res.critique, res.source);
        }
      } catch (err) {
        if (active) setError(err.message);
      } finally {
        if (active) setLoadingSim(false);
      }
    }

    checkStatus(false);

    const timer = setInterval(() => {
      setCountdown((prev) => {
        if (prev <= 1) {
          clearInterval(timer);
          checkStatus(true);
          return 0;
        }
        if (prev % 4 === 0) checkStatus(false);
        return prev - 1;
      });
    }, 1000);

    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [critique, source, onReceiveCritique]);

  async function triggerAiPeerNow() {
    setLoadingSim(true);
    setError('');
    try {
      const res = await apiRequest('/api/peer/feedback-status?allowAiFallback=true');
      if (res.ready && res.critique) {
        setCritique(res.critique);
        setSource(res.source);
        onReceiveCritique(res.critique, res.source);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoadingSim(false);
    }
  }

  return (
    <section className="card" aria-label="ขั้นที่ 3 อ่านคำแนะนำจากโค้ช AI และเพื่อน">
      <h2 style={{ marginTop: 0, fontSize: 19 }}>ขั้นที่ 3: ทบทวนคำแนะนำก่อนปรับแก้คำตอบ</h2>
      <p className="muted" style={{ marginTop: 4 }}>
        เปรียบเทียบคำถามแย้งจากโค้ช AI และข้อเสนอแนะจากเพื่อน เพื่อวางแผนว่าจะเพิ่มหลักฐาน (Evidence) หรือเหตุผลทางชีววิทยา (Reasoning) จุดใดบ้าง
      </p>

      {error && <div className="banner banner-err">{error}</div>}

      <div className="split" style={{ marginTop: 16 }}>
        {/* Left: AI Coach History */}
        <div>
          <h3 style={{ margin: '0 0 10px', fontSize: 15.5, color: 'var(--primary)' }}>
            คำถามชวนคิดจาก AI Socratic Coach ({chatLog.length} รอบ)
          </h3>
          {chatLog.length === 0 ? (
            <div className="card-subtle muted">ยังไม่มีบันทึกจากโค้ช AI</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {chatLog.map((c) => (
                <div className="ai-bubble" key={c.turn}>
                  <div className="ai-bubble-header">
                    <span>โค้ช AI</span>
                    <span className="mono">รอบ {c.turn}/2</span>
                  </div>
                  <div className="ai-bubble-body">{c.coach_reply}</div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Right: Peer Critique (Human or 30s AI Peer-Simulator) */}
        <div>
          <h3 style={{ margin: '0 0 10px', fontSize: 15.5, color: 'var(--peer-text)' }}>
            คำวิจารณ์จากเพื่อนร่วมชั้น
          </h3>
          {!critique ? (
            <div className="peer-card">
              <div className="peer-card-header">
                <span>กำลังรอคำวิจารณ์จากเพื่อนนิรนาม...</span>
                <span className="mono">{countdown}s</span>
              </div>
              <p style={{ margin: '0 0 12px', fontSize: 14.5 }}>
                {loadingSim
                  ? 'กำลังสร้างคำแนะนำจากเพื่อนจำลอง (AI Peer-Simulator) เพื่อไม่ให้คุณรอนาน...'
                  : 'หากยังไม่มีเพื่อนส่งคำวิจารณ์ภายใน 30 วินาที ระบบจะเรียก "เพื่อนจำลอง (AI Peer-Simulator)" อัตโนมัติเพื่อให้ทำขั้นถัดไปได้ทันที'}
              </p>
              <button
                id="btn-trigger-ai-peer"
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={loadingSim}
                onClick={triggerAiPeerNow}
              >
                {loadingSim ? 'กำลังสร้างคำวิจารณ์...' : 'เรียกเพื่อนจำลอง AI ทันที'}
              </button>
            </div>
          ) : (
            <div className="peer-card">
              <div className="peer-card-header">
                <span>
                  {source === 'peer_human'
                    ? 'คำวิจารณ์จากเพื่อนร่วมชั้นนิรนาม (Human Peer)'
                    : 'คำวิจารณ์จากเพื่อนจำลอง (AI Peer-Simulator)'}
                </span>
                <span className="mono">{source === 'peer_human' ? 'PEER' : 'AI-SIM'}</span>
              </div>
              <div style={{ marginBottom: 10 }}>
                <strong style={{ fontSize: 14 }}>จุดเด่นที่เพื่อนมองเห็น:</strong>
                <div style={{ marginTop: 4 }}>{critique.strength}</div>
              </div>
              <div>
                <strong style={{ fontSize: 14 }}>จุดที่แนะนำให้เสริมหลักฐาน/เหตุผล:</strong>
                <div style={{ marginTop: 4 }}>{critique.gap}</div>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="row-between" style={{ marginTop: 22, paddingTop: 16, borderTop: '1px solid var(--border)' }}>
        <span className="muted">
          {critique
            ? 'ได้รับคำแนะนำครบทั้งโค้ช AI และเพื่อนแล้ว พร้อมปรับปรุงคำตอบฉบับสมบูรณ์'
            : 'รอรับคำวิจารณ์ให้ครบก่อนเข้าสู่หน้าจอเปรียบเทียบ (Split View)'}
        </span>
        <button
          id="btn-go-step4"
          type="button"
          className="btn btn-primary"
          disabled={!critique}
          onClick={onProceedToSplitView}
        >
          เข้าใจคำแนะนำแล้ว ไปหน้าปรับแก้แบบ Split View →
        </button>
      </div>
    </section>
  );
}
