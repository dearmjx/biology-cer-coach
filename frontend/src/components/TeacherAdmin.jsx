import React, { useCallback, useEffect, useState } from 'react';
import { API_BASE, apiRequest, setAdminToken } from '../api.js';

const LIGHT_LABELS = {
  green: 'ปกติ (Green)',
  yellow: 'เฝ้าระวัง (Yellow)',
  red: 'ตรวจสอบ QC (Red)',
};

const STAGE_LABELS = {
  draft_1: 'Draft 1 (ก่อน AI)',
  draft_2: 'Draft 2 (หลัง AI)',
  draft_3: 'Draft 3 (หลังเพื่อน)',
};

export default function TeacherAdmin({ onQuestionChanged }) {
  const [authed, setAuthed] = useState(false);
  const [pin, setPin] = useState('');
  const [authError, setAuthError] = useState('');
  const [tab, setTab] = useState('monitor'); // 'monitor' | 'diff' | 'duplicates' | 'questions' | 'sheets'
  const [roomFilter, setRoomFilter] = useState('ALL');
  const [selectedQuestionId, setSelectedQuestionId] = useState('');
  const [overview, setOverview] = useState(null);
  const [questions, setQuestions] = useState([]);
  const [selectedSessionId, setSelectedSessionId] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [jsonInput, setJsonInput] = useState('');

  // Local rubric scorer state
  const [scoreStage, setScoreStage] = useState('draft_3');
  const [claimLvl, setClaimLvl] = useState(3);
  const [evidenceLvl, setEvidenceLvl] = useState(2);
  const [reasoningLvl, setReasoningLvl] = useState(2);
  const [overallLvl, setOverallLvl] = useState(2);

  const loadOverview = useCallback(async () => {
    try {
      const qsParams = new URLSearchParams();
      if (roomFilter !== 'ALL') qsParams.set('room', roomFilter);
      if (selectedQuestionId) qsParams.set('questionId', selectedQuestionId);
      const qStr = qsParams.toString() ? `?${qsParams.toString()}` : '';

      const [ov, qs] = await Promise.all([
        apiRequest(`/api/admin/overview${qStr}`, { admin: true }),
        apiRequest('/api/admin/questions', { admin: true }),
      ]);
      setOverview(ov);
      setQuestions(qs.questions || []);
      if (!selectedQuestionId && ov.questionId) setSelectedQuestionId(ov.questionId);
      if (ov.students?.length > 0 && !ov.students.some((s) => s.session_id === selectedSessionId)) {
        setSelectedSessionId(ov.students[0].session_id);
      }
    } catch (err) {
      if (err.status === 401) {
        setAuthed(false);
        setAdminToken('');
      }
    }
  }, [roomFilter, selectedQuestionId, selectedSessionId]);

  useEffect(() => {
    apiRequest('/api/admin/me', { admin: true })
      .then((res) => setAuthed(Boolean(res.authenticated)))
      .catch(() => setAuthed(false));
  }, []);

  useEffect(() => {
    if (!authed) return undefined;
    loadOverview();
    const timer = setInterval(loadOverview, 10000);
    return () => clearInterval(timer);
  }, [authed, loadOverview]);

  const inspectedStudent = overview?.students?.find((s) => s.session_id === selectedSessionId) || overview?.students?.[0] || null;

  useEffect(() => {
    if (!inspectedStudent) return;
    const existing = inspectedStudent.cer_scores?.[scoreStage];
    if (existing) {
      setClaimLvl(existing.claim_level);
      setEvidenceLvl(existing.evidence_level);
      setReasoningLvl(existing.reasoning_level);
      setOverallLvl(existing.overall_level);
    } else {
      setClaimLvl(2);
      setEvidenceLvl(2);
      setReasoningLvl(2);
      setOverallLvl(2);
    }
  }, [inspectedStudent, scoreStage]);

  async function handleLogin(e) {
    e.preventDefault();
    setAuthError('');
    setBusy(true);
    try {
      const res = await apiRequest('/api/admin/login', {
        method: 'POST',
        body: { pin },
      });
      if (res.token) setAdminToken(res.token);
      setAuthed(true);
      setPin('');
    } catch (err) {
      setAuthError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleLogout() {
    await apiRequest('/api/admin/logout', { method: 'POST', admin: true }).catch(() => {});
    setAdminToken('');
    setAuthed(false);
    setOverview(null);
  }

  async function handleSeedDemo() {
    setBusy(true);
    setNotice('');
    try {
      const res = await apiRequest('/api/admin/demo/seed', { method: 'POST', admin: true });
      setNotice(`จำลองข้อมูลตัวอย่างครบทั้ง 3 PAOR Cycles (${res.seeded} ชุดงาน พร้อม Draft 1→2→3, คะแนน CER และคู่ซ้ำ DUP-01) เรียบร้อยแล้ว`);
      await loadOverview();
    } catch (err) {
      setNotice(`เกิดข้อผิดพลาด: ${err.message}`);
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveScore(e) {
    e.preventDefault();
    if (!inspectedStudent) return;
    setBusy(true);
    setNotice('');
    try {
      await apiRequest('/api/admin/scores', {
        method: 'POST',
        admin: true,
        body: {
          sessionId: inspectedStudent.session_id,
          raterId: 'rater_1',
          draftStage: scoreStage,
          claimLevel: claimLvl,
          evidenceLevel: evidenceLvl,
          reasoningLevel: reasoningLvl,
          overallLevel: overallLvl,
        },
      });
      setNotice(`บันทึกคะแนน CER 3 ระดับของ ${inspectedStudent.student_code} (${STAGE_LABELS[scoreStage]}) → Level ${overallLvl} แล้ว`);
      await loadOverview();
    } catch (err) {
      setNotice(`บันทึกคะแนนไม่สำเร็จ: ${err.message}`);
    } finally {
      setBusy(false);
    }
  }

  async function handleActivateQuestion(questionId) {
    setBusy(true);
    setNotice('');
    try {
      await apiRequest('/api/admin/questions/activate', {
        method: 'POST',
        body: { questionId },
        admin: true,
      });
      setSelectedQuestionId(questionId);
      setNotice(`สลับโจทย์ที่เปิดใช้งานเป็น ${questionId} แล้ว (Hot-Reload)`);
      await loadOverview();
      onQuestionChanged?.();
    } catch (err) {
      setNotice(`สลับโจทย์ไม่สำเร็จ: ${err.message}`);
    } finally {
      setBusy(false);
    }
  }

  async function handleUpsertQuestion(e) {
    e.preventDefault();
    setBusy(true);
    setNotice('');
    try {
      const parsed = JSON.parse(jsonInput);
      await apiRequest('/api/admin/questions/upsert', {
        method: 'POST',
        body: { question: parsed },
        admin: true,
      });
      setNotice(`บันทึกและ Hot-Reload โจทย์ ${parsed.question_id} เรียบร้อยแล้ว`);
      setJsonInput('');
      await loadOverview();
      onQuestionChanged?.();
    } catch (err) {
      setNotice(`ตรวจสอบ JSON Schema ไม่ผ่าน: ${err.message}`);
    } finally {
      setBusy(false);
    }
  }

  async function handlePushGoogleSheets() {
    setBusy(true);
    setNotice('');
    try {
      const res = await apiRequest('/api/admin/sheets/sync', {
        method: 'POST',
        admin: true,
        body: { questionId: selectedQuestionId },
      });
      if (!res.configured) {
        setNotice(res.message);
      } else if (res.ok) {
        setNotice(`ส่งข้อมูล ${res.syncedCount} แถวขึ้น Google Sheets สำเร็จแล้ว ✓`);
        await loadOverview();
      } else {
        setNotice(`ซิงก์ Google Sheets ไม่สำเร็จ: ${res.error || res.status}`);
      }
    } catch (err) {
      setNotice(`เกิดข้อผิดพลาด: ${err.message}`);
    } finally {
      setBusy(false);
    }
  }

  async function handleCopyTsvForSheets() {
    const q = selectedQuestionId ? `?questionId=${encodeURIComponent(selectedQuestionId)}` : '';
    const token = sessionStorage.getItem('cer_admin_token') || '';
    const res = await fetch(`${API_BASE}/api/admin/export/tsv${q}`, {
      credentials: 'include',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    const tsv = await res.text();
    try {
      await navigator.clipboard.writeText(tsv);
      setNotice('คัดลอกตาราง (TSV) แล้ว! เปิด Google Sheets กด Ctrl+V / Cmd+V ลงช่อง A1 ได้ทันที');
    } catch {
      setNotice('คัดลอกอัตโนมัติไม่รองรับในเบราว์เซอร์นี้ กรุณาใช้ปุ่ม Download CSV แทน');
    }
  }

  async function handleDownloadCsv() {
    const q = selectedQuestionId ? `?questionId=${encodeURIComponent(selectedQuestionId)}` : '';
    const token = sessionStorage.getItem('cer_admin_token') || '';
    const res = await fetch(`${API_BASE}/api/admin/export/csv${q}`, {
      credentials: 'include',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `car_3draft_coding_${selectedQuestionId || 'all'}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  if (!authed) {
    return (
      <div className="card gate-card">
        <div className="scenario-kicker">Teacher iPad Overview & Professor Research Showcase</div>
        <h2 style={{ margin: '4px 0 8px', fontSize: 22 }}>เข้าสู่ระบบครูผู้สอน / อาจารย์ที่ปรึกษา</h2>
        <p className="muted" style={{ marginTop: 0 }}>
          ปกป้องด้วย scrypt PIN + Brute-Force Lockout (5 ครั้ง/15 นาที) สำหรับติดตาม Draft 1→2→3, ให้คะแนน CER 3 ระดับ, ดู SPC Traffic Light และซิงก์ Google Sheets
        </p>

        {authError && <div className="banner banner-err">{authError}</div>}

        <form onSubmit={handleLogin}>
          <label className="field-label" htmlFor="admin-pin-input">รหัส Admin PIN</label>
          <input
            id="admin-pin-input"
            type="password"
            className="input mono"
            placeholder="กรอกรหัส PIN (โหมด Dev ตั้งต้น: 2569)"
            value={pin}
            onChange={(e) => setPin(e.target.value)}
            autoComplete="current-password"
          />
          <button
            id="btn-admin-login"
            type="submit"
            className="btn btn-primary"
            style={{ width: '100%', marginTop: 14 }}
            disabled={busy || pin.length < 4}
          >
            {busy ? 'กำลังตรวจสอบ PIN...' : 'เข้าสู่แดชบอร์ดครู & อาจารย์ที่ปรึกษา'}
          </button>
        </form>
      </div>
    );
  }

  const clusterEntries = Object.entries(overview?.duplicateClusters || {});
  const tm = overview?.cerProgression?.transitionMatrix;

  return (
    <div className="shell-wide">
      <div className="card">
        <div className="row-between">
          <div>
            <div className="scenario-kicker">Teacher iPad Overview · 3-Draft CER Research & Google Sheets Backend</div>
            <h2 style={{ margin: '2px 0 0', fontSize: 20 }}>
              กำลังดูข้อมูลโจทย์: <span className="mono">{overview?.questionId || '...'}</span>
            </h2>
          </div>
          <div className="row-gap">
            <select
              aria-label="เลือกโจทย์/วงจร PAOR"
              className="select"
              style={{ width: 'auto', padding: '8px 12px' }}
              value={selectedQuestionId}
              onChange={(e) => setSelectedQuestionId(e.target.value)}
            >
              {questions.map((q) => (
                <option key={q.question_id} value={q.question_id}>
                  {q.cycle} — {q.sub_unit} {q.is_active ? '(Active)' : ''}
                </option>
              ))}
            </select>
            <select
              aria-label="กรองห้องเรียน"
              className="select"
              style={{ width: 'auto', padding: '8px 12px' }}
              value={roomFilter}
              onChange={(e) => setRoomFilter(e.target.value)}
            >
              <option value="ALL">ทุกห้อง (ม.4 วช1 + วช2)</option>
              <option value="ม.4 วช1">เฉพาะ ม.4 วช1</option>
              <option value="ม.4 วช2">เฉพาะ ม.4 วช2</option>
            </select>
            <button id="btn-seed-demo" type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={handleSeedDemo}>
              จำลองข้อมูล 3 Cycles (Demo)
            </button>
            <button id="btn-export-csv" type="button" className="btn btn-primary btn-sm" onClick={handleDownloadCsv}>
              Export CSV (3-Draft)
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={handleLogout}>
              ออก
            </button>
          </div>
        </div>
        {notice && <div className="banner banner-info" style={{ marginTop: 14, marginBottom: 0 }}>{notice}</div>}
      </div>

      {/* KPI Strip — Isolated AI vs Peer Effects + Traffic Light */}
      {overview && (
        <div className="kpi-grid">
          <div className="kpi-card">
            <div className="kpi-label">ส่งครบ 3 Drafts / เข้าทำ</div>
            <div className="kpi-value">
              {overview.funnel.completed} / {overview.activeSessions}
            </div>
            <div className="kpi-sub">
              Paper Sync: {overview.funnel.paperSynced} | ปรับแก้ D2: {overview.draft2Actions?.revised || 0} / คง D1: {overview.draft2Actions?.kept_as_is || 0}
            </div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">แยกผล AI (Δ1→2) vs เพื่อน (Δ2→3)</div>
            <div className="kpi-value" style={{ fontSize: 21 }}>
              AI {Math.round((overview.spc.avgEditD1D2 || 0) * 100)}% · Peer {Math.round((overview.spc.avgEditD2D3 || 0) * 100)}%
            </div>
            <div className="kpi-sub">
              รวม D1→D3: {Math.round((overview.spc.avgEditRatio || 0) * 100)}% | Peer จริง: {overview.critiqueSources.peer_human} · AI-Sim: {overview.critiqueSources.ai_peer_sim}
            </div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">ค่าเฉลี่ยระดับ CER (Level 1–3)</div>
            <div className="kpi-value" style={{ fontSize: 21 }}>
              D1 {overview.cerProgression?.meanLevels?.draft_1 || '-'} → D2 {overview.cerProgression?.meanLevels?.draft_2 || '-'} → D3 {overview.cerProgression?.meanLevels?.draft_3 || '-'}
            </div>
            <div className="kpi-sub">
              ให้คะแนนแล้ว {overview.cerProgression?.scoredCounts?.draft_3 || 0} คน (จาก 3-Level Rubric)
            </div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">ไฟจราจร QC & SPC เวลาขั้น 1</div>
            <div className="row-gap" style={{ marginTop: 4 }}>
              <span className="light-badge light-green"><span className="light-dot" />{overview.trafficLights.green}</span>
              <span className="light-badge light-yellow"><span className="light-dot" />{overview.trafficLights.yellow}</span>
              <span className="light-badge light-red"><span className="light-dot" />{overview.trafficLights.red}</span>
            </div>
            <div className="kpi-sub mono">
              S1 Mean {overview.spc.step1Sec.mean}s (LCL {overview.spc.step1Sec.lcl}–UCL {overview.spc.step1Sec.ucl}s)
            </div>
          </div>
        </div>
      )}

      {/* Admin Tabs */}
      <div className="card">
        <div className="tabs">
          <button type="button" className={`tab ${tab === 'monitor' ? 'active' : ''}`} onClick={() => setTab('monitor')}>
            1. ติดตามห้องเรียน ({overview?.students?.length || 0})
          </button>
          <button id="tab-diff-rubric" type="button" className={`tab ${tab === 'diff' ? 'active' : ''}`} onClick={() => setTab('diff')}>
            2. Draft 1→2→3 Diff & ให้คะแนน CER
          </button>
          <button type="button" className={`tab ${tab === 'duplicates' ? 'active' : ''}`} onClick={() => setTab('duplicates')}>
            3. คำตอบซ้ำ &gt;=80% ({clusterEntries.length})
          </button>
          <button type="button" className={`tab ${tab === 'questions' ? 'active' : ''}`} onClick={() => setTab('questions')}>
            4. คลังโจทย์ 3 Cycles ({questions.length})
          </button>
          <button id="tab-google-sheets" type="button" className={`tab ${tab === 'sheets' ? 'active' : ''}`} onClick={() => setTab('sheets')}>
            5. Google Sheets Review
          </button>
        </div>

        {/* TAB 1: Live Classroom Monitor */}
        {tab === 'monitor' && (
          <div>
            {(!overview || overview.students.length === 0) ? (
              <div className="card-subtle">
                ยังไม่มีข้อมูลนักเรียนสำหรับโจทย์นี้ กดปุ่ม <strong>"จำลองข้อมูล 3 Cycles (Demo)"</strong> ด้านบนเพื่อดูตาราง SPC, Draft 1→2→3 Diff และ 3×3 Transition Matrix สำหรับนำเสนออาจารย์ที่ปรึกษาได้ทันที
              </div>
            ) : (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>รหัสนิรนาม</th>
                      <th>ห้อง</th>
                      <th>สถานะ</th>
                      <th>Draft 2</th>
                      <th>AI Δ1→2</th>
                      <th>Peer Δ2→3</th>
                      <th>CER (D1→D2→D3)</th>
                      <th>QC Traffic Light</th>
                      <th>ตรวจสอบ</th>
                    </tr>
                  </thead>
                  <tbody>
                    {overview.students.map((st) => (
                      <tr key={st.session_id}>
                        <td className="mono" style={{ fontWeight: 600 }}>{st.student_code}</td>
                        <td>{st.room}</td>
                        <td>
                          {st.completed ? (
                            <span className="light-badge light-green">
                              ครบ 3 Drafts {st.paper_synced ? '· Paper ✓' : ''}
                            </span>
                          ) : (
                            <span className="mono">Step {st.current_step}/4</span>
                          )}
                        </td>
                        <td>
                          <span className="flag-tag">
                            {st.draft2_action === 'revised' ? 'ปรับแก้ D2' : st.draft2_action === 'kept_as_is' ? 'คง D1' : 'รอ'}
                          </span>
                        </td>
                        <td className="mono">{Math.round((st.edit_ratio_d1_d2 || 0) * 100)}%</td>
                        <td className="mono">{Math.round((st.edit_ratio_d2_d3 || 0) * 100)}%</td>
                        <td className="mono">
                          {st.cer_scores?.draft_1?.overall_level || '-'} → {st.cer_scores?.draft_2?.overall_level || '-'} → {st.cer_scores?.draft_3?.overall_level || '-'}
                        </td>
                        <td>
                          <span className={`light-badge light-${st.traffic_light}`}>
                            <span className="light-dot" />
                            {LIGHT_LABELS[st.traffic_light] || st.traffic_light}
                          </span>
                          {st.qc_flags.length > 0 && (
                            <div style={{ marginTop: 4 }}>
                              {st.qc_flags.map((f) => <span key={f} className="flag-tag">{f}</span>)}
                            </div>
                          )}
                        </td>
                        <td>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => {
                              setSelectedSessionId(st.session_id);
                              setTab('diff');
                            }}
                          >
                            ดู Diff / ให้คะแนน
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* TAB 2: Professor Showcase — Draft 1->2->3 Diff Inspector + CER 3-Level Scorer + 3x3 Transition Matrix + 3 PAOR Cycles */}
        {tab === 'diff' && (
          <div>
            {/* Longitudinal 3-PAOR-Cycle & 3x3 Transition Matrix Summary */}
            <div className="split" style={{ marginBottom: 20 }}>
              <div className="card-subtle">
                <h3 style={{ margin: '0 0 8px', fontSize: 15 }}>3×3 CER Transition Matrix (Draft 1 → Draft 3)</h3>
                {tm ? (
                  <div className="table-wrap" style={{ background: '#fff' }}>
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Draft 1 \ Draft 3</th>
                          <th>Level 1 (Beginning)</th>
                          <th>Level 2 (Developing)</th>
                          <th>Level 3 (Proficient)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {['L1', 'L2', 'L3'].map((rowKey) => (
                          <tr key={rowKey}>
                            <th className="mono">{rowKey}</th>
                            {['L1', 'L2', 'L3'].map((colKey) => {
                              const val = tm[rowKey][colKey];
                              const improved = Number(colKey[1]) > Number(rowKey[1]) && val > 0;
                              return (
                                <td
                                  key={colKey}
                                  className="mono"
                                  style={improved ? { background: 'var(--green-bg)', color: 'var(--green)', fontWeight: 700 } : undefined}
                                >
                                  {val}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="muted">ยังไม่มีคะแนน CER</p>
                )}
              </div>

              <div className="card-subtle">
                <h3 style={{ margin: '0 0 8px', fontSize: 15 }}>ความก้าวหน้าข้ามวงจร PAOR (Cycle 1 → 2 → 3)</h3>
                <div className="table-wrap" style={{ background: '#fff' }}>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Cycle / หน่วยย่อย</th>
                        <th>ส่งครบ</th>
                        <th>AI Δ1→2</th>
                        <th>Peer Δ2→3</th>
                        <th>CER (D1→D3)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(overview?.paorCycles || []).map((c) => (
                        <tr key={c.question_id}>
                          <td>
                            <strong>{c.cycle}</strong>
                            <div className="muted" style={{ fontSize: 12 }}>{c.sub_unit}</div>
                          </td>
                          <td className="mono">{c.n_completed}</td>
                          <td className="mono">{Math.round(c.avg_d1_d2 * 100)}%</td>
                          <td className="mono">{Math.round(c.avg_d2_d3 * 100)}%</td>
                          <td className="mono" style={{ fontWeight: 600, color: 'var(--primary)' }}>
                            {c.avg_l_d1 || '-'} → {c.avg_l_d3 || '-'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            {/* Per-Student Draft 1 -> Draft 2 -> Draft 3 Inspector & Rubric Scorer */}
            {!inspectedStudent ? (
              <div className="card-subtle">ยังไม่มีนักเรียนให้ตรวจสอบ กรุณากด "จำลองข้อมูล 3 Cycles (Demo)" ก่อน</div>
            ) : (
              <div>
                <div className="row-between" style={{ marginBottom: 14 }}>
                  <div className="row-gap">
                    <label className="field-label" htmlFor="student-diff-select" style={{ marginBottom: 0 }}>
                      เลือกนักเรียนเพื่อดูพัฒนาการ Draft 1 → Draft 2 → Draft 3:
                    </label>
                    <select
                      id="student-diff-select"
                      className="select mono"
                      style={{ width: 'auto', padding: '7px 12px' }}
                      value={inspectedStudent.session_id}
                      onChange={(e) => setSelectedSessionId(e.target.value)}
                    >
                      {overview.students.map((st) => (
                        <option key={st.session_id} value={st.session_id}>
                          {st.student_code} ({st.room}) — AI {Math.round(st.edit_ratio_d1_d2 * 100)}% / Peer {Math.round(st.edit_ratio_d2_d3 * 100)}%
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="row-gap mono" style={{ fontSize: 13 }}>
                    <span className="flag-tag">AI Turns: {inspectedStudent.ai_turns}/2</span>
                    <span className="flag-tag">Peer: {inspectedStudent.critique_source}</span>
                    <span className={`light-badge light-${inspectedStudent.traffic_light}`}>
                      {LIGHT_LABELS[inspectedStudent.traffic_light]}
                    </span>
                  </div>
                </div>

                {/* 3-Column Draft 1 -> Draft 2 -> Draft 3 Timeline */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 14, marginBottom: 16 }}>
                  <div className="card-subtle">
                    <div className="row-between" style={{ marginBottom: 6 }}>
                      <strong>Draft 1 (ก่อน AI)</strong>
                      <span className="flag-tag">
                        CER L{inspectedStudent.cer_scores?.draft_1?.overall_level || '?'}
                      </span>
                    </div>
                    <div style={{ fontSize: 14, whiteSpace: 'pre-wrap' }}>{inspectedStudent.draft_1 || '-'}</div>
                  </div>
                  <div className="card-subtle" style={{ background: 'var(--ai-bg)', borderColor: 'var(--ai-border)' }}>
                    <div className="row-between" style={{ marginBottom: 6 }}>
                      <strong>Draft 2 (หลัง AI Coach)</strong>
                      <span className="flag-tag">
                        Δ1→2: {Math.round(inspectedStudent.edit_ratio_d1_d2 * 100)}% · L{inspectedStudent.cer_scores?.draft_2?.overall_level || '?'}
                      </span>
                    </div>
                    <div style={{ fontSize: 14, whiteSpace: 'pre-wrap' }}>{inspectedStudent.draft_2 || '-'}</div>
                  </div>
                  <div className="card-subtle" style={{ background: '#F3FBF6', borderColor: '#B7E4C7' }}>
                    <div className="row-between" style={{ marginBottom: 6 }}>
                      <strong>Draft 3 (หลัง Peer Critique)</strong>
                      <span className="flag-tag">
                        Δ2→3: {Math.round(inspectedStudent.edit_ratio_d2_d3 * 100)}% · L{inspectedStudent.cer_scores?.draft_3?.overall_level || '?'}
                      </span>
                    </div>
                    <div style={{ fontSize: 14, whiteSpace: 'pre-wrap' }}>{inspectedStudent.final_draft || '-'}</div>
                  </div>
                </div>

                {/* Interactive CER 3-Level Rubric Scorer */}
                <form onSubmit={handleSaveScore} className="card-subtle">
                  <div className="row-between" style={{ marginBottom: 10 }}>
                    <strong>ให้คะแนน CER 3-Level Rubric ({inspectedStudent.student_code})</strong>
                    <div className="row-gap">
                      {(['draft_1', 'draft_2', 'draft_3']).map((stg) => (
                        <button
                          key={stg}
                          type="button"
                          className={`btn btn-sm ${scoreStage === stg ? 'btn-primary' : 'btn-secondary'}`}
                          onClick={() => setScoreStage(stg)}
                        >
                          {STAGE_LABELS[stg]}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 12, marginBottom: 12 }}>
                    {[
                      ['Claim (1–3)', claimLvl, setClaimLvl],
                      ['Evidence (1–3)', evidenceLvl, setEvidenceLvl],
                      ['Reasoning (1–3)', reasoningLvl, setReasoningLvl],
                      ['Overall CER (1–3)', overallLvl, setOverallLvl],
                    ].map(([label, val, setter]) => (
                      <div key={label}>
                        <label className="field-label">{label}</label>
                        <select className="select" value={val} onChange={(e) => setter(Number(e.target.value))}>
                          <option value={1}>Level 1 — Beginning</option>
                          <option value={2}>Level 2 — Developing</option>
                          <option value={3}>Level 3 — Proficient</option>
                        </select>
                      </div>
                    ))}
                  </div>
                  <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
                    บันทึกคะแนน {STAGE_LABELS[scoreStage]} ลง SQLite
                  </button>
                </form>
              </div>
            )}
          </div>
        )}

        {/* TAB 3: Duplicate Clusters */}
        {tab === 'duplicates' && (
          <div>
            {clusterEntries.length === 0 ? (
              <div className="banner banner-ok" style={{ marginBottom: 0 }}>
                ไม่พบคู่คำตอบที่คล้ายคลึงกันผิดปกติ (Thai Character 3-gram Jaccard &gt;= 0.80)
              </div>
            ) : (
              clusterEntries.map(([clusterId, members]) => (
                <div key={clusterId} className="card-subtle" style={{ marginBottom: 14, borderColor: '#FCA5A5' }}>
                  <div className="row-between" style={{ marginBottom: 10 }}>
                    <strong className="mono" style={{ color: 'var(--red)' }}>
                      กลุ่มความคล้ายคลึง {clusterId} ({members.length} คน)
                    </strong>
                    <span className="light-badge light-red">Thai 3-gram Jaccard &gt;= 80%</span>
                  </div>
                  <div className="split">
                    {members.map((m) => (
                      <div key={m.student_code} className="card" style={{ marginBottom: 0, padding: 14 }}>
                        <div className="row-between" style={{ marginBottom: 6 }}>
                          <strong className="mono">{m.student_code} ({m.room})</strong>
                          <span className="mono" style={{ color: 'var(--red)' }}>
                            {Math.round(m.similarity * 100)}% match
                          </span>
                        </div>
                        <div style={{ fontSize: 14 }}>{m.excerpt}...</div>
                      </div>
                    ))}
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* TAB 4: Zero-Hardcode Question Bank */}
        {tab === 'questions' && (
          <div>
            <p className="muted" style={{ marginTop: 0 }}>
              คลังโจทย์ Zero-Hardcode ครบทั้ง 3 วงจร PAOR (สลับ Active ได้ทันที หรือนำเข้าจากใบงาน `.docx` ผ่าน <code>factory/ingest_worksheet.py</code>)
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 20 }}>
              {questions.map((q) => (
                <div
                  key={q.question_id}
                  className="card-subtle row-between"
                  style={q.is_active ? { borderColor: 'var(--primary)', background: 'var(--ai-bg)' } : undefined}
                >
                  <div style={{ maxWidth: '75%' }}>
                    <div className="row-gap" style={{ marginBottom: 4 }}>
                      <strong className="mono">{q.question_id}</strong>
                      <span className="flag-tag">{q.cycle}</span>
                      <span className="flag-tag">{q.sub_unit}</span>
                      {q.is_active && <span className="light-badge light-green">Active</span>}
                    </div>
                    <div style={{ fontSize: 14.5 }}>{q.prompt_text}</div>
                  </div>
                  <button
                    type="button"
                    className={q.is_active ? 'btn btn-secondary btn-sm' : 'btn btn-primary btn-sm'}
                    disabled={q.is_active || busy}
                    onClick={() => handleActivateQuestion(q.question_id)}
                  >
                    {q.is_active ? 'กำลังใช้งาน' : 'เปิดใช้งานโจทย์นี้'}
                  </button>
                </div>
              ))}
            </div>

            <form onSubmit={handleUpsertQuestion}>
              <label className="field-label" htmlFor="question-json-input">
                เพิ่มหรือแก้ไขโจทย์แบบ Hot-Reload (วาง Question JSON Object ตาม Schema)
              </label>
              <textarea
                id="question-json-input"
                className="textarea mono"
                style={{ fontSize: 13 }}
                rows={6}
                placeholder='{"question_id":"BIO4-94-Q2","cycle":"Cycle 3","sub_unit":"9.4 ประชากร","is_active":false,"scenario":"...","prompt_text":"...","cer_rubric":{"claim":"...","evidence":"...","reasoning":"...","counter_argument_focus":"..."},"peer_quick_chips":["..."]}'
                value={jsonInput}
                onChange={(e) => setJsonInput(e.target.value)}
              />
              <button
                type="submit"
                className="btn btn-primary"
                style={{ marginTop: 10 }}
                disabled={busy || !jsonInput.trim()}
              >
                ตรวจสอบ Schema และ Hot-Reload โจทย์
              </button>
            </form>
          </div>
        )}

        {/* TAB 5: Google Sheets Easy Backend Review */}
        {tab === 'sheets' && (
          <div>
            <div className="row-between" style={{ marginBottom: 14 }}>
              <div>
                <h3 style={{ margin: '0 0 4px', fontSize: 17 }}>Google Sheets — Easy Backend Review สำหรับอาจารย์และผู้ร่วมวิจัย</h3>
                <p className="muted" style={{ margin: 0 }}>
                  ซิงก์ข้อมูล Draft 1 → Draft 2 → Draft 3, คะแนน CER, คำวิจารณ์เพื่อน และ QC Flags แบบ PDPA นิรนามขึ้น Google Sheets อัตโนมัติ 4 แท็บ (ไม่ส่งชื่อจริงนักเรียน)
                </p>
              </div>
              <div className="row-gap">
                <span className={`light-badge ${overview?.sheetsWebhookConfigured ? 'light-green' : 'light-yellow'}`}>
                  <span className="light-dot" />
                  {overview?.sheetsWebhookConfigured ? 'Webhook เชื่อมต่อแล้ว' : 'ยังไม่ตั้งค่า SHEETS_WEBHOOK_URL'}
                </span>
                <span className={`light-badge ${overview?.sheetsSecretConfigured ? 'light-green' : 'light-yellow'}`}>
                  <span className="light-dot" />
                  {overview?.sheetsSecretConfigured ? 'Secret Verified' : 'Secret Optional (แนะนำ)'}
                </span>
              </div>
            </div>

            <div className="row-gap" style={{ marginBottom: 18 }}>
              <button
                id="btn-push-sheets"
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={handlePushGoogleSheets}
              >
                Push ข้อมูลทั้งหมดขึ้น Google Sheets
              </button>
              <button
                id="btn-copy-tsv"
                type="button"
                className="btn btn-secondary"
                onClick={handleCopyTsvForSheets}
              >
                Copy ตาราง (TSV) วางลง Google Sheets ทันที
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={handleDownloadCsv}
              >
                Download CSV (UTF-8 BOM)
              </button>
            </div>

            <div className="card-subtle">
              <strong>วิธีตั้งค่า Google Sheets Webhook ภายใน 3 นาที (ดูไฟล์ <code>integrations/google-sheets/SETUP_GUIDE.md</code>):</strong>
              <ol style={{ margin: '8px 0 0', paddingLeft: 20, fontSize: 14.5 }}>
                <li>สร้าง Google Sheet เปล่า → เมนู <strong>Extensions → Apps Script</strong> แล้ววางโค้ดจาก <code>integrations/google-sheets/Code.gs</code></li>
                <li>ตั้งค่า <strong>Project Settings → Script Properties</strong> เพิ่มคีย์ <code>SHEETS_WEBHOOK_SECRET</code> (สุ่มด้วย <code>openssl rand -hex 32</code>)</li>
                <li>รัน <code>setupWorkbook()</code> 1 ครั้ง เพื่อสร้าง 4 แท็บ (<code>Live_Drafts_1_2_3</code>, <code>CER_Scoring_Sheet</code>, <code>Peer_Critiques</code>, <code>QC_SPC_Log</code>)</li>
                <li>กด <strong>Deploy → New deployment → Web app</strong> (Execute as: Me, Access: Anyone) แล้วนำ URL + Secret ไปใส่ใน <code>backend/.env</code></li>
              </ol>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
