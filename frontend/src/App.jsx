import React, { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import {
  auth,
  db,
  OperationType,
  handleFirestoreError,
  signInWithGooglePopup,
  signOutGoogle,
} from './firebase.js';
import { apiRequest } from './api.js';
import StudentGate from './components/StudentGate.jsx';
import Step1Coach from './components/Step1Coach.jsx';
import Step2PeerCritique from './components/Step2PeerCritique.jsx';
import Step3FeedbackReview from './components/Step3FeedbackReview.jsx';
import Step4FinalRevision from './components/Step4FinalRevision.jsx';
import TeacherAdmin from './components/TeacherAdmin.jsx';

const STEPS = [
  { num: 1, title: 'Draft 1 → AI → Draft 2' },
  { num: 2, title: 'วิจารณ์เพื่อน' },
  { num: 3, title: 'อ่านคำแนะนำ' },
  { num: 4, title: 'Draft 3 & Paper Sync' },
];

export default function App() {
  const [mode, setMode] = useState(() => (window.location.hash === '#admin' ? 'admin' : 'student'));
  const [unit, setUnit] = useState('');
  const [question, setQuestion] = useState(null);
  const [firebaseUser, setFirebaseUser] = useState(null);
  const [isTeacher, setIsTeacher] = useState(false);
  const [student, setStudent] = useState(null);
  const [session, setSession] = useState(null);
  const [workspaceReady, setWorkspaceReady] = useState(false);
  const [activeStep, setActiveStep] = useState(1);
  const [scenarioOpen, setScenarioOpen] = useState(true);
  const [popupBlocked, setPopupBlocked] = useState(false);

  const [draft1, setDraft1] = useState('');
  const [draft2, setDraft2] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const pasteBlockedRef = useRef(0);
  const tabBlurCountRef = useRef(0);
  const totalBlurSecRef = useRef(0);
  const hiddenAtRef = useRef(null);
  const step1StartedAtRef = useRef(Date.now());

  const loadActiveQuestion = useCallback(async () => {
    try {
      const data = await apiRequest('/api/questions/active');
      setUnit(data.unit || '');
      setQuestion(data.question || null);
    } catch {
      // ignore transient startup
    }
  }, []);

  useEffect(() => {
    loadActiveQuestion();
  }, [loadActiveQuestion]);

  // Track Firebase Auth state & attach scoped Firestore listener ONLY when authenticated
  useEffect(() => {
    let unsubSessions = null;
    const unsubAuth = onAuthStateChanged(auth, async (user) => {
      if (unsubSessions) {
        unsubSessions();
        unsubSessions = null;
      }
      setFirebaseUser(user);
      if (!user) {
        setIsTeacher(false);
        setStudent(null);
        setSession(null);
        setWorkspaceReady(false);
        return;
      }

      try {
        const me = await apiRequest('/api/sessions/me');
        if (me.authenticated) {
          setIsTeacher(Boolean(me.isTeacher));
          setStudent(me.student);
          setQuestion(me.question || question);
          setUnit(me.unit || unit);
          if (me.session) {
            setSession(me.session);
            setDraft1(me.session.draft_1 || '');
            setDraft2(me.session.draft_2 || me.session.draft_1 || '');
            setActiveStep(me.session.current_step || 1);
          }
        }
      } catch (err) {
        setError(err.message);
      }

      // Live client Firestore subscription scoped strictly to ownerId == user.uid
      const q = query(collection(db, 'sessions'), where('ownerId', '==', user.uid));
      unsubSessions = onSnapshot(
        q,
        (snap) => {
          const activeQId = question?.question_id;
          const matching = snap.docs
            .map((d) => d.data())
            .find((s) => !activeQId || s.question_id === activeQId);
          if (matching) {
            setSession(matching);
          }
        },
        (err) => {
          try {
            handleFirestoreError(err, OperationType.LIST, 'sessions');
          } catch {
            // Logged in structured FirestoreErrorInfo JSON format
          }
        },
      );
    });

    return () => {
      if (unsubSessions) unsubSessions();
      unsubAuth();
    };
  }, [question?.question_id]);

  const flushTelemetry = useCallback(() => {
    if (!firebaseUser || !workspaceReady) return;
    apiRequest('/api/telemetry/beacon', {
      method: 'POST',
      body: {
        pasteBlocked: pasteBlockedRef.current,
        tabBlurCount: tabBlurCountRef.current,
        totalBlurSec: Number(totalBlurSecRef.current.toFixed(1)),
      },
    }).catch(() => {});
  }, [firebaseUser, workspaceReady]);

  useEffect(() => {
    if (!firebaseUser || !workspaceReady) return undefined;
    const onVis = () => {
      if (document.hidden) {
        tabBlurCountRef.current += 1;
        hiddenAtRef.current = Date.now();
      } else if (hiddenAtRef.current) {
        totalBlurSecRef.current += (Date.now() - hiddenAtRef.current) / 1000;
        hiddenAtRef.current = null;
        flushTelemetry();
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [firebaseUser, workspaceReady, flushTelemetry]);

  const draft1Locked = Boolean(session?.draft_1_locked_at || (session?.ai_turns || 0) >= 1);

  // Debounced autosave to Firestore via backend
  useEffect(() => {
    if (!firebaseUser || !workspaceReady || activeStep !== 1) return undefined;
    const working = draft1Locked ? draft2 : draft1;
    const t = setTimeout(() => {
      if (working.trim().length > 0) {
        apiRequest('/api/sessions/draft', {
          method: 'POST',
          body: { draft: working },
        }).catch(() => {});
      }
    }, 1800);
    return () => clearTimeout(t);
  }, [draft1, draft2, draft1Locked, firebaseUser, workspaceReady, activeStep]);

  async function ensureGoogleSignIn() {
    setPopupBlocked(false);
    if (auth.currentUser) return auth.currentUser;
    try {
      return await signInWithGooglePopup();
    } catch (err) {
      const code = err?.code || '';
      if (
        code === 'auth/popup-blocked'
        || code === 'auth/popup-closed-by-user'
        || code === 'auth/cancelled-popup-request'
        || code === 'auth/unauthorized-domain'
      ) {
        setPopupBlocked(true);
      }
      throw err;
    }
  }

  async function handleEnterWorkspace({ room, studentNo }) {
    setBusy(true);
    setError('');
    try {
      const user = await ensureGoogleSignIn();
      if (!user) return;
      const data = await apiRequest('/api/students/profile', {
        method: 'POST',
        body: { room, studentNo },
      });
      setStudent(data.student);
      setIsTeacher(Boolean(data.isTeacher));
      setSession(data.session);
      setQuestion(data.question);
      setUnit(data.unit || '');
      setDraft1(data.session.draft_1 || '');
      setDraft2(data.session.draft_2 || data.session.draft_1 || '');
      setActiveStep(data.session.current_step || 1);
      setWorkspaceReady(true);
      step1StartedAtRef.current = Date.now();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleGoogleAdminSignIn() {
    setError('');
    try {
      await ensureGoogleSignIn();
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleSignOut() {
    await signOutGoogle();
    setStudent(null);
    setSession(null);
    setWorkspaceReady(false);
    setDraft1('');
    setDraft2('');
    setActiveStep(1);
  }

  async function handleAskCoach(submittedText) {
    setBusy(true);
    setError('');
    try {
      const res = await apiRequest('/api/coach', {
        method: 'POST',
        body: { draft: submittedText },
      });
      if (res.session) {
        setSession(res.session);
        setDraft1(res.session.draft_1 || draft1);
        setDraft2(res.session.draft_2 || submittedText);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmToPeer({ draft2: chosenDraft2, draft2Action }) {
    setBusy(true);
    setError('');
    try {
      const step1Sec = Math.round((Date.now() - step1StartedAtRef.current) / 1000);
      const res = await apiRequest('/api/peer/enqueue', {
        method: 'POST',
        body: { draft2: chosenDraft2, draft2Action, step1Sec },
      });
      setSession(res.session);
      setDraft2(res.session.draft_2 || chosenDraft2);
      setActiveStep(2);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmittedCritique(updatedSession, skippedEmpty = false) {
    if (updatedSession) {
      setSession(updatedSession);
      setActiveStep(3);
      return;
    }
    if (skippedEmpty) {
      const res = await apiRequest('/api/sessions/step', { method: 'POST', body: { step: 3 } });
      setSession(res.session);
    }
    setActiveStep(3);
  }

  const handleReceiveCritique = useCallback((critique, source) => {
    setSession((prev) => (prev ? { ...prev, critique_received: critique, critique_source: source } : prev));
  }, []);

  async function handleProceedToSplitView() {
    const res = await apiRequest('/api/sessions/step', { method: 'POST', body: { step: 4 } });
    setSession(res.session);
    setActiveStep(4);
  }

  async function handleSubmitFinal(finalDraft, step4Sec) {
    setBusy(true);
    setError('');
    try {
      const res = await apiRequest('/api/sessions/final', {
        method: 'POST',
        body: { finalDraft, step4Sec },
      });
      setSession(res.session);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmPaperSync() {
    setBusy(true);
    try {
      const res = await apiRequest('/api/sessions/paper-sync', { method: 'POST' });
      setSession(res.session);
    } finally {
      setBusy(false);
    }
  }

  function handlePasteBlocked() {
    pasteBlockedRef.current += 1;
    flushTelemetry();
  }

  function switchMode(nextMode) {
    setMode(nextMode);
    window.location.hash = nextMode === 'admin' ? '#admin' : '';
    if (nextMode === 'student') loadActiveQuestion();
  }

  return (
    <div>
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <div className="brand-mark">CER</div>
            <div>
              <h1 className="brand-title">Biology CER Coach</h1>
              <div className="brand-sub">{unit || 'ชีววิทยา ม.4 — โค้ชการเขียนเชิงวิทยาศาสตร์และวิจารณ์งานเพื่อน'}</div>
            </div>
          </div>

          <div className="topbar-actions">
            {mode === 'student' && student && workspaceReady && (
              <>
                <span className="student-pill">
                  <span>{student.room}</span>
                  <span className="mono">{student.student_code}</span>
                </span>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setWorkspaceReady(false)}>
                  เปลี่ยนเลขที่
                </button>
              </>
            )}
            {firebaseUser && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={handleSignOut}>
                ออกจากระบบ
              </button>
            )}
            <button
              id="btn-mode-toggle"
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => switchMode(mode === 'admin' ? 'student' : 'admin')}
            >
              {mode === 'admin' ? '← มุมมองนักเรียน' : 'Teacher iPad Admin'}
            </button>
          </div>
        </div>
      </header>

      {mode === 'admin' ? (
        <main>
          <TeacherAdmin
            firebaseUser={firebaseUser}
            isTeacher={isTeacher}
            onSignInGoogle={handleGoogleAdminSignIn}
            onSignOutGoogle={handleSignOut}
            popupBlocked={popupBlocked}
            onQuestionChanged={loadActiveQuestion}
          />
        </main>
      ) : (
        <main className="shell">
          {!workspaceReady ? (
            <StudentGate
              unit={unit}
              question={question}
              firebaseUser={firebaseUser}
              onEnterWorkspace={handleEnterWorkspace}
              loading={busy}
              error={error}
              popupBlocked={popupBlocked}
            />
          ) : (
            <>
              <nav className="stepper" aria-label="ขั้นตอนกิจกรรม 4 ขั้น">
                {STEPS.map((s) => {
                  const isDone = (session?.completed_at && s.num <= 4) || s.num < activeStep;
                  const isActive = s.num === activeStep && !session?.completed_at;
                  return (
                    <div
                      key={s.num}
                      className={`step-node ${isActive ? 'active' : ''} ${isDone ? 'done' : ''}`}
                    >
                      <span className="step-num">{isDone ? '✓' : s.num}</span>
                      <span>{s.title}</span>
                    </div>
                  );
                })}
              </nav>

              {question && (
                <section className="scenario-bar" aria-label="โจทย์จากใบกิจกรรม">
                  <div className="scenario-header">
                    <div>
                      <div className="scenario-kicker">
                        {question.cycle} · {question.sub_unit} · {question.source_worksheet || 'ใบกิจกรรม ม.4'}
                      </div>
                      <p className="scenario-prompt">{question.prompt_text}</p>
                    </div>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => setScenarioOpen((v) => !v)}
                    >
                      {scenarioOpen ? 'ซ่อนสถานการณ์ ▲' : 'ดูสถานการณ์ ▼'}
                    </button>
                  </div>
                  {scenarioOpen && question.scenario && (
                    <div className="scenario-body">
                      <strong>สถานการณ์จากใบงาน:</strong> {question.scenario}
                    </div>
                  )}
                </section>
              )}

              {activeStep === 1 && (
                <Step1Coach
                  draft1={draft1}
                  draft1Locked={draft1Locked}
                  draft2={draft2}
                  onChangeDraft1={setDraft1}
                  onChangeDraft2={setDraft2}
                  chatLog={session?.ai_chat_log || []}
                  aiTurns={session?.ai_turns || 0}
                  onPasteBlocked={handlePasteBlocked}
                  onAskCoach={handleAskCoach}
                  onConfirmToPeer={handleConfirmToPeer}
                  busy={busy}
                  error={error}
                />
              )}

              {activeStep === 2 && (
                <Step2PeerCritique
                  question={question}
                  alreadyReviewed={Boolean(session?.critique_given)}
                  onSubmittedCritique={handleSubmittedCritique}
                />
              )}

              {activeStep === 3 && (
                <Step3FeedbackReview
                  chatLog={session?.ai_chat_log || []}
                  initialCritique={session?.critique_received}
                  initialSource={session?.critique_source}
                  onReceiveCritique={handleReceiveCritique}
                  onProceedToSplitView={handleProceedToSplitView}
                />
              )}

              {activeStep === 4 && (
                <Step4FinalRevision
                  draft1={session?.draft_1 || draft1}
                  draft2={session?.draft_2 || draft2}
                  draft2Action={session?.draft2_action || 'kept_as_is'}
                  chatLog={session?.ai_chat_log || []}
                  critiqueReceived={session?.critique_received}
                  critiqueSource={session?.critique_source}
                  initialFinalDraft={session?.final_draft || ''}
                  completedAt={session?.completed_at}
                  paperSynced={Boolean(session?.paper_synced)}
                  telemetry={session?.telemetry}
                  onPasteBlocked={handlePasteBlocked}
                  onSubmitFinal={handleSubmitFinal}
                  onConfirmPaperSync={handleConfirmPaperSync}
                  busy={busy}
                  error={error}
                />
              )}
            </>
          )}
        </main>
      )}
    </div>
  );
}
