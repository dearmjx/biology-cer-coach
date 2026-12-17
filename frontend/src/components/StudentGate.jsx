import React, { useState } from 'react';
import { getStandaloneUrl } from '../firebase.js';

const ROOM_OPTIONS = [
  { label: 'ม.4 วช1', prefix: 'S1', max: 29 },
  { label: 'ม.4 วช2', prefix: 'S2', max: 28 },
];

export default function StudentGate({
  unit,
  question,
  firebaseUser,
  onEnterWorkspace,
  loading,
  error,
  popupBlocked,
}) {
  const [room, setRoom] = useState('ม.4 วช1');
  const [studentNo, setStudentNo] = useState(1);

  const selectedRoom = ROOM_OPTIONS.find((r) => r.label === room) || ROOM_OPTIONS[0];
  const previewCode = `${selectedRoom.prefix}-${String(studentNo).padStart(2, '0')}`;
  const isEmbedded = typeof window !== 'undefined' && window.self !== window.top;

  function handleSubmit(e) {
    e.preventDefault();
    onEnterWorkspace({ room, studentNo: Number(studentNo) });
  }

  return (
    <div className="card gate-card">
      <div className="gate-hero-wrap">
        <img
          src="/assets/biology-ecosystem-banner.webp"
          alt="ภาพประกอบระบบนิเวศป่าเขตร้อนและสายใยพลังงาน ชีววิทยา ม.4"
          className="gate-hero-webp"
          width="1200"
          height="675"
          decoding="async"
        />
      </div>
      <div className="scenario-kicker">{unit || 'ชีววิทยา ม.4 — กิจกรรมเขียนคำอธิบายเชิงวิทยาศาสตร์ (CER)'}</div>
      <h2 style={{ margin: '4px 0 8px', fontSize: 22 }}>เริ่มกิจกรรมเขียนคำอธิบายเชิงวิทยาศาสตร์ (CER)</h2>
      <p className="muted" style={{ marginTop: 0 }}>
        เลือกห้องเรียนและเลขที่ของคุณ ระบบจะสร้างรหัสนิรนามสำหรับคุยกับโค้ช AI และแลกเปลี่ยนคำวิจารณ์กับเพื่อนอย่างเป็นส่วนตัว
      </p>

      {question && (
        <div className="card-subtle" style={{ marginBottom: 18 }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--primary)' }}>
            โจทย์ประจำคาบ: {question.sub_unit} ({question.cycle})
          </div>
          <div style={{ fontSize: 14.5, marginTop: 4 }}>{question.prompt_text}</div>
        </div>
      )}

      {error && <div className="banner banner-err">{error}</div>}

      {(popupBlocked || isEmbedded) && (
        <div className="banner banner-warn">
          <span>หากหน้าต่างลงชื่อเข้าใช้ Google ไม่เปิดขึ้น กรุณาเปิดในหน้าต่างเบราว์เซอร์ใหม่</span>
          <a
            href={getStandaloneUrl()}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-secondary btn-sm"
            style={{ textDecoration: 'none' }}
          >
            Open in Browser to Sign In
          </a>
        </div>
      )}

      <form onSubmit={handleSubmit}>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14, marginBottom: 16 }}>
          <div>
            <label className="field-label" htmlFor="room-select">ห้องเรียน</label>
            <select
              id="room-select"
              className="select"
              value={room}
              onChange={(e) => {
                setRoom(e.target.value);
                setStudentNo(1);
              }}
            >
              {ROOM_OPTIONS.map((r) => (
                <option key={r.label} value={r.label}>{r.label}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="field-label" htmlFor="student-no-select">เลขที่</label>
            <select
              id="student-no-select"
              className="select"
              value={studentNo}
              onChange={(e) => setStudentNo(Number(e.target.value))}
            >
              {Array.from({ length: selectedRoom.max }, (_, idx) => idx + 1).map((no) => (
                <option key={no} value={no}>เลขที่ {no}</option>
              ))}
            </select>
          </div>
        </div>

        <div className="banner banner-info" style={{ marginBottom: 18 }}>
          <span>รหัสนิรนามของคุณ (PDPA Safe):</span>
          <strong className="mono" style={{ fontSize: 16 }}>{previewCode}</strong>
        </div>

        <button
          id="btn-student-enter"
          type="submit"
          className="btn btn-primary"
          style={{ width: '100%' }}
          disabled={loading}
        >
          {loading
            ? 'กำลังเตรียมพื้นที่กิจกรรม...'
            : firebaseUser
              ? 'เริ่มทำกิจกรรม Mini-ADI (4 ขั้นตอน)'
              : 'Sign in with Google เพื่อเริ่มทำกิจกรรม (4 ขั้นตอน)'}
        </button>
      </form>

      <p className="muted" style={{ marginTop: 14, marginBottom: 0, fontSize: 13 }}>
        เตรียมใบกิจกรรมกระดาษประจำคาบไว้ข้างตัว เพื่อดูตาราง/ข้อมูลและจด Draft 3 ในขั้นสุดท้าย (Paper Sync)
      </p>
    </div>
  );
}
