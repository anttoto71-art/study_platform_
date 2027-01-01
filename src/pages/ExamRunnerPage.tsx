import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Link, useNavigate, useParams} from 'react-router-dom';
import {ArrowDown, ArrowUp, Bookmark, CheckCircle2, Clock, Flag, Lock, Mic, MicOff, Save, Timer} from 'lucide-react';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {db, makeSafeId} from '../lib/firebase';
import {useApp} from '../contexts/AppContext';
import {
  getExamTypeLabel,
  getGradeName,
  type AttemptItem,
  type Exam,
  type ExamAttempt,
  type ExamQuestion,
  type QuestionReportReason,
} from '../types';
import {formatCountdown, normalizeArabicSearch} from '../utils/arabic';
import {clearLocalDraft, getLocalDraft, setLocalDraft} from '../utils/storage';
import {useSEO} from '../utils/seo';
import {triggerPushToAdmin, triggerPushToSelf} from '../utils/browserNotifications';
import {seededShuffle} from '../utils/insights';
import {
  isQuotaErrorMessage,
  isQuotaExhaustedNow,
  markQuotaExhausted,
  recordFirestoreUsage,
} from '../utils/firestoreUsageTracker';
import {
  computeAttemptScoreSummary,
  computeRandomBackoffDelayMs,
  processAttemptEssayGrading,
  syncLeaderboardFromCompletedAttempts,
} from '../utils/essayGrading';
import {enqueueOfflineAttempt, isLikelyNetworkError} from '../utils/offlineExamQueue';
import {GuestTrialExam} from '../components/GuestTrialExam';
import {TeacherExamPreview} from '../components/TeacherExamPreview';

interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  onresult: (ev: {results: ArrayLike<ArrayLike<{transcript: string}>>}) => void;
  onerror: () => void;
  onend: () => void;
  start: () => void;
  stop: () => void;
}

export const ExamRunnerPage: React.FC = () => {
  const {examId} = useParams<{examId: string}>();
  const navigate = useNavigate();
  const {user, authReady, profile, needsProfileCompletion, isAdmin, isFullAdmin, isTeacher, settings, loginWithGoogle, showToast, isViewAsSandbox} = useApp();
  const isTeacherOrAdmin = isTeacher || isAdmin;

  const [exam, setExam] = useState<Exam | null>(null);
  const [loading, setLoading] = useState(true);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [openedAtMs, setOpenedAtMs] = useState<number | null>(null);
  const [remainingSeconds, setRemainingSeconds] = useState<number | null>(null);
  const [saveState, setSaveState] = useState<'idle' | 'local' | 'saving' | 'saved'>('idle');
  const [submitting, setSubmitting] = useState(false);
  const [listeningQid, setListeningQid] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [showUnansweredOnly, setShowUnansweredOnly] = useState(false);
  const [flaggedQids, setFlaggedQids] = useState<Set<string>>(new Set());
  const [showFlaggedOnly, setShowFlaggedOnly] = useState(false);
  const [showSubmitConfirm, setShowSubmitConfirm] = useState(false);
  const [adminPreviewResult, setAdminPreviewResult] = useState<{
    objectiveScore: number;
    maxScore: number;
    essayCount: number;
  } | null>(null);
  const [timedGate, setTimedGate] = useState<
    | null
    | {kind: 'upcoming'}
    | {kind: 'expired'}
    | {kind: 'already_entered'}
    | {kind: 'already_attempted'; attemptId: string}
    | {kind: 'confirm'}
  >(null);
  const [startingTimed, setStartingTimed] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [reportingQid, setReportingQid] = useState<string | null>(null);
  const [reportReason, setReportReason] = useState<QuestionReportReason>('typo');
  const [reportNote, setReportNote] = useState('');
  const [sendingReport, setSendingReport] = useState(false);
  const [reportedQids, setReportedQids] = useState<Set<string>>(new Set());

  const handleSubmitQuestionReport = useCallback(
    async (q: ExamQuestion) => {
      if (!user || !exam || isAdmin || sendingReport) return;
      if (isViewAsSandbox) {
        showToast('وضع المحاكاة (حساب جديد): لا يتم إرسال أو حفظ أي بلاغات عند الخروج.', 'info');
        setReportingQid(null);
        setReportNote('');
        return;
      }
      if (!user.emailVerified) {
        showToast('يجب توثيق بريدك الإلكتروني أولًا لإرسال بلاغ.', 'error');
        return;
      }
      setSendingReport(true);
      try {
        const ref = doc(collection(db, 'questionReports'));
        const payload: Record<string, unknown> = {
          uid: user.uid,
          studentName: (profile?.displayName || user.displayName || 'طالب').trim().slice(0, 100),
          gradeId: profile?.gradeId ?? exam.gradeId,
          examId: exam.id,
          examTitle: exam.title.slice(0, 180),
          ...(exam.createdBy ? {examCreatedBy: exam.createdBy} : {}),
          questionId: q.id,
          questionPrompt: q.prompt.slice(0, 600),
          reason: reportReason,
          status: 'open',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        const cleanNote = reportNote.trim().slice(0, 400);
        if (cleanNote) payload.note = cleanNote;
        await setDoc(ref, payload);
        recordFirestoreUsage('writes', 1, 'questionReports');
        triggerPushToAdmin({
          title: `بلاغ عن سؤال من ${String(payload.studentName)}`,
          body: `${exam.title}: ${cleanNote || 'تم الإبلاغ عن خطأ في أحد الأسئلة.'}`.slice(0, 180),
          url: '/admin?tab=reports',
          tag: `report-${ref.id}`,
        });
        setReportedQids((prev) => new Set(prev).add(q.id));
        setReportingQid(null);
        setReportNote('');
        setReportReason('typo');
        showToast('تم إرسال البلاغ للإدارة بنجاح، شكرًا لتنبيهك!', 'success');
      } catch (err) {
        console.error('Question report submit error:', err);
        showToast('تعذر إرسال البلاغ حاليًا، حاول مرة أخرى.', 'error');
      } finally {
        setSendingReport(false);
      }
    },
    [user, exam, isAdmin, sendingReport, profile, reportReason, reportNote, showToast],
  );

  const submittedRef = useRef(false);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const draftDirtyRef = useRef(false);
  const draftSyncInFlightRef = useRef(false);
  const hasCloudDraftRef = useRef(false);
  const latestAnswersRef = useRef<Record<string, string>>({});

  useSEO({
    title: exam ? `امتحان: ${exam.title}` : 'تأدية الامتحان',
    description: exam ? `امتحان ${exam.subject} لطلاب ${getGradeName(exam.gradeId)} بمؤقت فعلي وتصحيح تلقائي.` : 'واجهة حل الامتحانات الإلكترونية.',
    path: examId ? `/exams/${examId}` : '/exams',
  });

  // Load exam + server-anchored start time + draft answers
  useEffect(() => {
    if (!examId || !authReady) return;
    let active = true;
    setLoading(true);
    setErrorText(null);

    (async () => {
      try {
        const snap = await getDoc(doc(db, 'exams', examId));
        recordFirestoreUsage('reads', 1, 'exams_runner');
        if (!snap.exists()) {
          if (active) setErrorText('لم يتم العثور على هذا الامتحان.');
          return;
        }
        const raw = snap.data() as Omit<Exam, 'id'>;
        const seedBase = `${user?.uid || 'guest'}_${snap.id}`;
        let safeQuestions: ExamQuestion[] = Array.isArray(raw.questions)
          ? raw.questions.map((q, idx) => {
              const qid = q?.id || `q_${idx + 1}`;
              const qtype = q?.type || 'essay';
              const rawOptions = Array.isArray(q?.options) ? q.options.map((o) => String(o ?? '')).filter(Boolean) : [];
              const options =
                !isTeacherOrAdmin && raw.shuffleOptions && qtype === 'mcq' && rawOptions.length > 1
                  ? seededShuffle(rawOptions, `${seedBase}_opt_${qid}`)
                  : rawOptions;
              return {
                id: qid,
                type: qtype,
                prompt: String(q?.prompt || '').trim(),
                options,
                correctAnswer: String(q?.correctAnswer ?? ''),
                marks: Math.max(0.5, Number(q?.marks) || 1),
                section: q?.section ? String(q.section) : '',
                ...(q?.explanation ? {explanation: String(q.explanation)} : {}),
              };
            })
          : [];
        if (!isTeacherOrAdmin && raw.shuffleQuestions && safeQuestions.length > 1) {
          safeQuestions = seededShuffle(safeQuestions, `${seedBase}_qs`);
        }
        const ex: Exam = {id: snap.id, ...raw, questions: safeQuestions};
        if (!active) return;
        if (!isTeacherOrAdmin && ex.isPublished === false) {
          setErrorText('هذا الامتحان غير منشور حاليًا.');
          return;
        }
        if (user && !isTeacherOrAdmin && profile && ex.gradeId !== profile.gradeId) {
          setErrorText(
            `هذا الامتحان مخصص لـ ${getGradeName(ex.gradeId)} وليس لصفّك الدراسي (${getGradeName(profile.gradeId)}).`,
          );
          return;
        }
        setExam(ex);

        // Initialize order questions default list
        const localDraft = isTeacherOrAdmin ? {} : getLocalDraft(examId);
        let mergedAnswers: Record<string, string> = {...localDraft};

        if (isTeacherOrAdmin) {
          if (active) {
            setTimedGate(null);
            setOpenedAtMs(null);
          }
          return;
        }

        if (user?.emailVerified && !needsProfileCompletion && !isAdmin) {
          const openKey = makeSafeId(`${user.uid}_${examId}`);
          const draftKey = makeSafeId(`${user.uid}_${examId}`);
          const isTimedExam = ex.examType === 'timed';

          if (isTimedExam) {
            // 1. Check if student already submitted an attempt (strict single attempt)
            try {
              const attSnap = await getDocs(
                query(collection(db, 'attempts'), where('uid', '==', user.uid), limit(100)),
              );
              recordFirestoreUsage('reads', attSnap.size || 1, 'attempts_check');
              const existingAttempt = attSnap.docs.find((d) => String(d.data().examId) === examId);
              if (existingAttempt) {
                if (active) setTimedGate({kind: 'already_attempted', attemptId: existingAttempt.id});
                return;
              }
            } catch {
              // continue to examOpens check
            }

            // 2. Check if student already entered this timed exam even once
            try {
              const openSnap = await getDoc(doc(db, 'examOpens', openKey));
              recordFirestoreUsage('reads', 1, 'examOpens');
              if (openSnap.exists()) {
                if (active) setTimedGate({kind: 'already_entered'});
                return;
              }
            } catch {
              // continue to window check
            }

            // 3. Check availability window [availableFromMs, availableUntilMs)
            const nowCheck = Date.now();
            if (typeof ex.availableFromMs === 'number' && nowCheck < ex.availableFromMs) {
              if (active) setTimedGate({kind: 'upcoming'});
              return;
            }
            if (typeof ex.availableUntilMs === 'number' && nowCheck >= ex.availableUntilMs) {
              if (active) setTimedGate({kind: 'expired'});
              return;
            }

            // 4. Show single-entry confirmation screen (do NOT write examOpens until student clicks Start!)
            if (active) setTimedGate({kind: 'confirm'});
            for (const q of ex.questions) {
              if (q.type === 'order' && !mergedAnswers[q.id] && q.options.length > 0) {
                mergedAnswers[q.id] = q.options.join(' | ');
              }
            }
            latestAnswersRef.current = mergedAnswers;
            hasCloudDraftRef.current = false;
            draftDirtyRef.current = false;
            if (active) setAnswers(mergedAnswers);
            return;
          }

          // Standard non-timed exams: anchor exam start time once on Firestore (non-fatal if blocked)
          try {
            const openRef = doc(db, 'examOpens', openKey);
            const openSnap = await getDoc(openRef);
            recordFirestoreUsage('reads', 1, 'examOpens');
            if (openSnap.exists()) {
              const ms = Number(openSnap.data().openedAtMs) || Date.now();
              if (active) setOpenedAtMs(ms);
            } else {
              const nowMs = Date.now();
              if (!isViewAsSandbox) {
                await setDoc(openRef, {
                  uid: user.uid,
                  examId,
                  durationMinutes: Math.round(Math.max(5, Math.min(300, Number(ex.durationMinutes) || 30))),
                  openedAtMs: nowMs,
                  createdAt: serverTimestamp(),
                });
                recordFirestoreUsage('writes', 1, 'examOpens');
              }
              if (active) setOpenedAtMs(nowMs);
            }
          } catch (timerErr) {
            console.warn('examOpens fallback to local timer:', timerErr);
            if (active) setOpenedAtMs(Date.now());
          }

          // Load cloud draft if any (non-fatal if missing/blocked)
          try {
            const draftSnap = await getDoc(doc(db, 'examDrafts', draftKey));
            recordFirestoreUsage('reads', 1, 'examDrafts');
            if (draftSnap.exists()) {
              hasCloudDraftRef.current = true;
              const cloudAnswers = (draftSnap.data().answers || {}) as Record<string, string>;
              mergedAnswers = {...cloudAnswers, ...mergedAnswers};
            } else {
              hasCloudDraftRef.current = false;
            }
          } catch (draftErr) {
            console.warn('examDrafts unavailable, using local draft:', draftErr);
          }
        } else {
          if (active) {
            setTimedGate(null);
            setOpenedAtMs(Date.now());
          }
        }

        // Fill initial shuffled/original order values if missing
        for (const q of ex.questions) {
          if (q.type === 'order' && !mergedAnswers[q.id] && q.options.length > 0) {
            mergedAnswers[q.id] = q.options.join(' | ');
          }
        }

        latestAnswersRef.current = mergedAnswers;
        draftDirtyRef.current = false;
        if (active) setAnswers(mergedAnswers);
      } catch (err) {
        console.error('Failed to load exam:', err);
        if (active) setErrorText('تعذر تحميل الامتحان حاليًا. تأكد من صلاحية الوصول واتصالك بالإنترنت.');
      } finally {
        if (active) setLoading(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [examId, authReady, user, isAdmin, isTeacherOrAdmin, profile, needsProfileCompletion]);

  // Warn before leaving page with active answers
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!submittedRef.current && Object.keys(answers).length > 0) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [answers]);

  const examIsOpen = timedGate === null;

  // Flush dirty answers to Firestore (used every 60s and on tab hide/close/unmount)
  const flushCloudDraft = useCallback(async () => {
    if (
      !examId ||
      !user?.emailVerified ||
      isAdmin ||
      !examIsOpen ||
      submittedRef.current ||
      !draftDirtyRef.current ||
      draftSyncInFlightRef.current ||
      isQuotaExhaustedNow() ||
      isViewAsSandbox
    ) {
      return;
    }

    const snapshotAnswers = latestAnswersRef.current;
    draftSyncInFlightRef.current = true;
    draftDirtyRef.current = false;
    setSaveState('saving');

    try {
      const draftKey = makeSafeId(`${user.uid}_${examId}`);
      await setDoc(doc(db, 'examDrafts', draftKey), {
        uid: user.uid,
        examId,
        answers: snapshotAnswers,
        updatedAt: serverTimestamp(),
      });
      hasCloudDraftRef.current = true;
      recordFirestoreUsage('writes', 1, 'examDrafts');
      setSaveState('saved');
    } catch (err) {
      if (isQuotaErrorMessage(err)) {
        markQuotaExhausted(err instanceof Error ? err.message : String(err));
      }
      draftDirtyRef.current = true;
      setSaveState('local');
    } finally {
      draftSyncInFlightRef.current = false;
    }
  }, [examId, user, isAdmin, examIsOpen, isViewAsSandbox]);

  // Sync dirty draft to Firestore every 60 seconds, and flush once when tab hides/closes/unmounts
  useEffect(() => {
    if (!examId || !user?.emailVerified || isAdmin || !examIsOpen) return;

    const intervalId = setInterval(() => {
      void flushCloudDraft();
    }, 60_000);

    const onVisibilityChange = () => {
      if (document.hidden) {
        void flushCloudDraft();
      }
    };
    const onPageHide = () => {
      void flushCloudDraft();
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);

    return () => {
      clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
      void flushCloudDraft();
    };
  }, [examId, user, isAdmin, examIsOpen, flushCloudDraft]);

  // Persist draft immediately to localStorage; cloud sync runs every 60s when dirty
  const updateAnswer = useCallback(
    (qId: string, val: string) => {
      if (!examId) return;
      const next = {...latestAnswersRef.current, [qId]: val};
      latestAnswersRef.current = next;
      setAnswers(next);
      setLocalDraft(examId, next);
      if (user?.emailVerified && !isAdmin) {
        draftDirtyRef.current = true;
        setSaveState('local');
      } else {
        setSaveState('saved');
      }
    },
    [examId, user, isAdmin],
  );

  // Move order item up/down
  const moveOrderItem = (q: ExamQuestion, idx: number, dir: -1 | 1) => {
    const current = (answers[q.id] || q.options.join(' | '))
      .split('|')
      .map((s) => s.trim())
      .filter(Boolean);
    const target = idx + dir;
    if (target < 0 || target >= current.length) return;
    const copy = [...current];
    [copy[idx], copy[target]] = [copy[target], copy[idx]];
    updateAnswer(q.id, copy.join(' | '));
  };

  // Voice input for essay questions (Web Speech API)
  const toggleVoice = (qId: string) => {
    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionInstance;
      webkitSpeechRecognition?: new () => SpeechRecognitionInstance;
    };
    const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!SpeechRec) {
      showToast('المتصفح الحالي لا يدعم الإدخال الصوتي.', 'error');
      return;
    }

    if (listeningQid === qId) {
      recognitionRef.current?.stop();
      setListeningQid(null);
      return;
    }

    const rec = new SpeechRec();
    rec.lang = 'ar-EG';
    rec.interimResults = false;
    rec.onresult = (ev) => {
      const transcript = ev.results[0]?.[0]?.transcript || '';
      if (transcript) {
        updateAnswer(qId, `${answers[qId] || ''} ${transcript}`.trim());
      }
    };
    rec.onerror = () => setListeningQid(null);
    rec.onend = () => setListeningQid(null);
    recognitionRef.current = rec;
    setListeningQid(qId);
    rec.start();
  };

  const handleSubmit = useCallback(
    async (isAuto = false) => {
      if (!exam || !examId || submittedRef.current || submitting) return;
      if (!user?.emailVerified) {
        showToast('يجب تسجيل الدخول بحساب Google لتسليم الامتحان وحفظ نتيجتك.', 'error');
        return;
      }

      if (isViewAsSandbox) {
        let previewObj = 0;
        let previewMax = 0;
        let previewEssay = 0;
        for (const q of exam.questions) {
          previewMax += Number(q.marks) || 0;
          if (q.type === 'essay') {
            previewEssay += 1;
          } else {
            const ans = (answers[q.id] || '').trim();
            if (ans && ans.toLowerCase() === (q.correctAnswer || '').trim().toLowerCase()) {
              previewObj += Number(q.marks) || 0;
            }
          }
        }
        setShowSubmitConfirm(false);
        setAdminPreviewResult({
          objectiveScore: Math.round(previewObj * 100) / 100,
          maxScore: Math.round(previewMax * 100) / 100,
          essayCount: previewEssay,
        });
        showToast('وضع المحاكاة (حساب جديد): تم عرض النتيجة التجريبية دون حفظ أي بيانات.', 'info');
        return;
      }

      submittedRef.current = true;
      draftDirtyRef.current = false;
      setSubmitting(true);

      const nowMs = Date.now();
      const startMs = openedAtMs ?? nowMs;
      const durationSeconds = Math.max(1, Math.min(86400, Math.round((nowMs - startMs) / 1000)));
      const graceLimitSeconds = exam.durationMinutes * 60 + 120; // 2 min grace window
      const isLate = durationSeconds > graceLimitSeconds;

      let objectiveScore = 0;
      let maxScore = 0;
      const essayQuestionsToGrade: Array<{
        questionId: string;
        prompt: string;
        modelAnswer: string;
        studentAnswer: string;
        maxMarks: number;
      }> = [];

      const gradedItems: AttemptItem[] = exam.questions.map((q) => {
        maxScore += q.marks;
        const studentAnswer = (answers[q.id] || '').trim();

        if (q.type === 'essay') {
          if (!studentAnswer) {
            return {
              questionId: q.id,
              type: q.type,
              prompt: q.prompt,
              options: q.options,
              studentAnswer: '',
              correctAnswer: q.correctAnswer,
              maxMarks: q.marks,
              earnedMarks: 0,
              feedback: 'لم تتم الإجابة على هذا السؤال.',
              source: 'local',
              isCorrect: false,
            };
          }
          essayQuestionsToGrade.push({
            questionId: q.id,
            prompt: q.prompt,
            modelAnswer: q.correctAnswer,
            studentAnswer,
            maxMarks: q.marks,
          });
          return {
            questionId: q.id,
            type: q.type,
            prompt: q.prompt,
            options: q.options,
            studentAnswer,
            correctAnswer: q.correctAnswer,
            maxMarks: q.marks,
            earnedMarks: 0,
            feedback: settings.aiGradingEnabled
              ? 'بانتظار التصحيح بالذكاء الاصطناعي (لا تُحتسب ضمن الدرجة بعد)...'
              : 'معلّق للمراجعة اليدوية (لا تُحتسب ضمن الدرجة بعد).',
            source: 'pending',
            isCorrect: false,
          };
        }

        // Local objective grading
        let isCorrect = false;
        if (q.type === 'order') {
          const normStudent = studentAnswer
            .split('|')
            .map((s) => normalizeArabicSearch(s))
            .join('|');
          const normTarget = q.correctAnswer
            .split('|')
            .map((s) => normalizeArabicSearch(s))
            .join('|');
          isCorrect = normStudent === normTarget;
        } else {
          isCorrect = normalizeArabicSearch(studentAnswer) === normalizeArabicSearch(q.correctAnswer);
        }

        const earnedMarks = isCorrect ? q.marks : 0;
        objectiveScore += earnedMarks;
        return {
          questionId: q.id,
          type: q.type,
          prompt: q.prompt,
          options: q.options,
          studentAnswer,
          correctAnswer: q.correctAnswer,
          maxMarks: q.marks,
          earnedMarks,
          feedback: isCorrect ? 'إجابة صحيحة.' : 'إجابة غير مطابقة للإجابة النموذجية.',
          source: 'local',
          isCorrect,
        };
      });

      const hasEssay = essayQuestionsToGrade.length > 0;
      const initialSummary = computeAttemptScoreSummary(gradedItems, maxScore);
      const initialStatus = hasEssay
        ? settings.aiGradingEnabled
          ? 'grading_ai'
          : 'pending'
        : 'graded';
      // Show objective-only percentage while essays are pending so students never see a fake depressed score
      const initialPct = hasEssay ? initialSummary.displayPct : initialSummary.finalPct;

      // Admins are NEVER recorded as students or in leaderboard/attempts.
      if (isAdmin) {
        clearLocalDraft(examId);
        setAdminPreviewResult({
          objectiveScore,
          maxScore: Math.max(1, maxScore),
          essayCount: essayQuestionsToGrade.length,
        });
        setSubmitting(false);
        showToast('اكتملت معاينة الامتحان (لم تُسجَّل كمحاولة طالب)', 'info');
        return;
      }

      const attemptId = makeSafeId(`att_${user.uid.slice(0, 8)}_${Date.now()}`);

      try {
        await setDoc(doc(db, 'attempts', attemptId), {
          uid: user.uid,
          studentName: (profile?.displayName || user.displayName || 'طالب').slice(0, 100),
          gradeId: profile?.gradeId ?? exam.gradeId,
          examId: exam.id,
          examTitle: exam.title.slice(0, 180),
          examType: exam.examType,
          ...(exam.createdBy ? {examCreatedBy: exam.createdBy} : {}),
          subject: exam.subject.slice(0, 80),
          items: gradedItems,
          objectiveScore,
          essayScore: 0,
          totalScore: objectiveScore,
          maxScore: Math.max(1, maxScore),
          percentage: Math.min(100, initialPct),
          hasPendingEssay: hasEssay,
          hasManualGrade: false,
          isLate,
          durationSeconds,
          gradingStatus: initialStatus,
          gradingStartedAtMs: hasEssay && settings.aiGradingEnabled ? Date.now() : 0,
          gradingNextRetryAtMs: hasEssay && settings.aiGradingEnabled ? Date.now() + computeRandomBackoffDelayMs(1) : 0,
          gradingRetryCount: 0,
          gradingLastError: '',
          gradingErrorCode: '',
          submittedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        recordFirestoreUsage('writes', 1, 'attempts');

        // Clean local draft and delete cloud draft only if one exists on Firestore
        clearLocalDraft(examId);
        if (hasCloudDraftRef.current) {
          hasCloudDraftRef.current = false;
          void deleteDoc(doc(db, 'examDrafts', makeSafeId(`${user.uid}_${examId}`)))
            .then(() => recordFirestoreUsage('writes', 1, 'examDrafts'))
            .catch(() => {});
        }

        // Log wrong objective questions to mistakeLogs for /practice (non-fatal)
        if (!isQuotaExhaustedNow()) {
          for (const item of gradedItems) {
            if (item.type !== 'essay' && !item.isCorrect) {
              try {
                const logId = makeSafeId(`${user.uid}_${exam.id}_${item.questionId}`);
                const logRef = doc(db, 'mistakeLogs', logId);
                const existing = await getDoc(logRef);
                recordFirestoreUsage('reads', 1, 'mistakeLogs');
                if (existing.exists()) {
                  await updateDoc(logRef, {
                    wrongCount: Math.min(999, (Number(existing.data().wrongCount) || 1) + 1),
                    mastered: false,
                    updatedAt: serverTimestamp(),
                  });
                } else {
                  await setDoc(logRef, {
                    uid: user.uid,
                    examId: exam.id,
                    examTitle: exam.title.slice(0, 180),
                    subject: exam.subject.slice(0, 80),
                    questionId: item.questionId.slice(0, 100),
                    prompt: item.prompt.slice(0, 600),
                    questionType: item.type,
                    options: item.options.slice(0, 10),
                    correctAnswer: item.correctAnswer.slice(0, 400),
                    wrongCount: 1,
                    mastered: false,
                    updatedAt: serverTimestamp(),
                  });
                }
                recordFirestoreUsage('writes', 1, 'mistakeLogs');
              } catch (logErr) {
                if (isQuotaErrorMessage(logErr)) {
                  markQuotaExhausted(logErr instanceof Error ? logErr.message : String(logErr));
                  break;
                }
                console.warn('mistakeLogs write skipped:', logErr);
              }
            }
          }
        }

        // Only include completed attempts in the leaderboard (pending essays never lower student rank!)
        const studentNameSafe = (profile?.displayName || user.displayName || 'طالب').slice(0, 100);
        const targetGrade = profile?.gradeId ?? exam.gradeId;
        if (!hasEssay) {
          await syncLeaderboardFromCompletedAttempts({
            uid: user.uid,
            fallbackName: studentNameSafe,
            fallbackGradeId: targetGrade,
            hideInLeaderboard: Boolean(profile?.hideInLeaderboard),
          });
        }
        triggerPushToAdmin({
          title: `تسليم امتحان جديد: ${studentNameSafe.slice(0, 60)}`,
          body: hasEssay
            ? `${exam.title} — ${getGradeName(targetGrade)} (مقالي قيد التصحيح)`
            : `${exam.title} — ${getGradeName(targetGrade)} (${initialPct}%)`,
          url: '/admin?tab=results',
          tag: `attempt-${attemptId}`,
        });

        // Background fault-tolerant batched AI essay grading (automatically retried by EssayAutoRetryWorker if interrupted!)
        if (hasEssay && settings.aiGradingEnabled) {
          const initialAttemptObj: ExamAttempt = {
            id: attemptId,
            uid: user.uid,
            studentName: studentNameSafe,
            gradeId: targetGrade,
            examId: exam.id,
            examTitle: exam.title.slice(0, 180),
            examType: exam.examType,
            ...(exam.createdBy ? {examCreatedBy: exam.createdBy} : {}),
            subject: exam.subject.slice(0, 80),
            items: gradedItems,
            objectiveScore,
            essayScore: 0,
            totalScore: objectiveScore,
            maxScore: Math.max(1, maxScore),
            percentage: Math.min(100, initialPct),
            hasPendingEssay: true,
            hasManualGrade: false,
            isLate,
            durationSeconds,
            gradingStatus: 'grading_ai',
            gradingStartedAtMs: Date.now(),
            gradingRetryCount: 0,
          };
          void processAttemptEssayGrading({
            attempt: initialAttemptObj,
            actorUid: user.uid,
            isManualTrigger: false,
          }).then(async (res) => {
            if (res.status === 'graded') {
              await setDoc(doc(collection(db, 'notifications')), {
                target: `user_${user.uid}`,
                targetUid: user.uid,
                title: 'اكتمل تصحيح الأسئلة المقالية',
                body: `تم تقييم امتحان "${exam.title}" بالذكاء الاصطناعي ودرجتك الحالية ${res.totalScore} من ${maxScore}.`,
                type: 'ai_graded',
                link: `/results/${attemptId}`,
                createdBy: user.uid,
                createdAt: serverTimestamp(),
              }).catch(() => {});
              recordFirestoreUsage('writes', 1, 'notifications');
              triggerPushToSelf({
                title: 'اكتمل تصحيح الأسئلة المقالية',
                body: `تم تقييم امتحان "${exam.title}" ودرجتك ${res.totalScore} من ${maxScore}.`,
                url: `/results/${attemptId}`,
                tag: `ai-graded-${attemptId}`,
              });
            }
          }).catch(() => {});
        }

        showToast(
          isAuto ? 'انتهى الوقت وتم تسليم الامتحان تلقائيًا' : 'تم تسليم الامتحان بنجاح',
          'success',
        );
        navigate(`/results/${attemptId}`);
      } catch (err) {
        if (isLikelyNetworkError(err)) {
          const studentNameSafe = (profile?.displayName || user.displayName || 'طالب').slice(0, 100);
          const targetGrade = profile?.gradeId ?? exam.gradeId;
          enqueueOfflineAttempt({
            attemptId,
            uid: user.uid,
            studentName: studentNameSafe,
            gradeId: targetGrade,
            examId: exam.id,
            examTitle: exam.title.slice(0, 180),
            examType: exam.examType,
            ...(exam.createdBy ? {examCreatedBy: exam.createdBy} : {}),
            subject: exam.subject.slice(0, 80),
            items: gradedItems,
            objectiveScore,
            essayScore: 0,
            totalScore: objectiveScore,
            maxScore: Math.max(1, maxScore),
            percentage: Math.min(100, initialPct),
            hasPendingEssay: hasEssay,
            hasManualGrade: false,
            isLate,
            durationSeconds,
            gradingStatus: initialStatus,
            gradingStartedAtMs: hasEssay && settings.aiGradingEnabled ? Date.now() : 0,
            gradingNextRetryAtMs: hasEssay && settings.aiGradingEnabled ? Date.now() + computeRandomBackoffDelayMs(1) : 0,
            gradingRetryCount: 0,
            gradingLastError: '',
            gradingErrorCode: '',
            hideInLeaderboard: Boolean(profile?.hideInLeaderboard),
            aiGradingEnabled: Boolean(settings.aiGradingEnabled),
            queuedAtMs: Date.now(),
            retryCount: 0,
          });
          clearLocalDraft(examId);
          setSubmitting(false);
          showToast(
            'انقطع الاتصال — تم حفظ تسليمك محليًا وسيُرسل تلقائيًا فور عودة الإنترنت.',
            'info',
          );
          navigate('/exams');
          return;
        }
        submittedRef.current = false;
        setSubmitting(false);
        console.error(err);
        showToast('تعذر تسليم الامتحان. تأكد من الاتصال بالإنترنت وحاول مرة أخرى.', 'error');
      }
    },
    [exam, examId, user, profile, isAdmin, answers, openedAtMs, settings.aiGradingEnabled, submitting, showToast, navigate],
  );

  // Tick waiting screen for upcoming timed exams and flip to confirm automatically when start time arrives
  useEffect(() => {
    if (!exam || timedGate?.kind !== 'upcoming') return;
    const id = setInterval(() => {
      const now = Date.now();
      setNowMs(now);
      if (typeof exam.availableFromMs === 'number' && now >= exam.availableFromMs) {
        if (typeof exam.availableUntilMs === 'number' && now >= exam.availableUntilMs) {
          setTimedGate({kind: 'expired'});
        } else {
          setTimedGate({kind: 'confirm'});
        }
      }
    }, 1000);
    return () => clearInterval(id);
  }, [exam, timedGate?.kind]);

  // Confirmed start of a timed exam (permanently creates examOpens lock on Firestore)
  const handleStartTimedExam = useCallback(async () => {
    if (!exam || !examId || !user?.emailVerified || startingTimed) return;
    const nowCheck = Date.now();
    if (typeof exam.availableFromMs === 'number' && nowCheck < exam.availableFromMs) {
      setTimedGate({kind: 'upcoming'});
      return;
    }
    if (typeof exam.availableUntilMs === 'number' && nowCheck >= exam.availableUntilMs) {
      setTimedGate({kind: 'expired'});
      return;
    }

    if (isViewAsSandbox) {
      setOpenedAtMs(nowCheck);
      setTimedGate(null);
      showToast('وضع المحاكاة (حساب جديد): بدأ الامتحان للمعاينة فقط دون تسجيل دخول.', 'info');
      return;
    }

    setStartingTimed(true);
    try {
      const openKey = makeSafeId(`${user.uid}_${examId}`);
      await setDoc(doc(db, 'examOpens', openKey), {
        uid: user.uid,
        examId,
        durationMinutes: Math.round(Math.max(5, Math.min(300, Number(exam.durationMinutes) || 30))),
        openedAtMs: nowCheck,
        createdAt: serverTimestamp(),
      });
      recordFirestoreUsage('writes', 1, 'examOpens');
      setOpenedAtMs(nowCheck);
      setTimedGate(null);
    } catch {
      // If create failed because examOpens already exists, lock immediately
      setTimedGate({kind: 'already_entered'});
      showToast('تم دخول هذا الامتحان المؤقت من قبل ولا يمكن إعادة الدخول.', 'error');
    } finally {
      setStartingTimed(false);
    }
  }, [exam, examId, user, startingTimed, showToast]);

  // Live Countdown Timer anchored to server-stored openedAtMs and hard-clamped to availableUntilMs
  useEffect(() => {
    if (!exam || openedAtMs === null || timedGate !== null || isTeacherOrAdmin) return;
    const durationDeadline = openedAtMs + exam.durationMinutes * 60 * 1000;
    const effectiveDeadline =
      exam.examType === 'timed' && typeof exam.availableUntilMs === 'number'
        ? Math.min(durationDeadline, exam.availableUntilMs)
        : durationDeadline;

    const tick = () => {
      const left = Math.ceil((effectiveDeadline - Date.now()) / 1000);
      setRemainingSeconds(left);
      if (left <= 0 && !submittedRef.current && user) {
        void handleSubmit(true);
      }
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [exam, openedAtMs, timedGate, user, handleSubmit]);

  if (loading) {
    return (
      <main className="mx-auto max-w-4xl px-4 py-12">
        <div className="h-64 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse" />
      </main>
    );
  }

  if (errorText || !exam) {
    return (
      <main className="mx-auto max-w-2xl px-4 py-16 text-center space-y-4">
        <h1 className="text-xl font-bold text-slate-900 dark:text-white">{errorText || 'الامتحان غير متاح'}</h1>
        <Link to="/exams" className="inline-block rounded-lg bg-[#0B57D0] px-5 py-2.5 text-sm font-semibold text-white">
          العودة لقائمة الامتحانات
        </Link>
      </main>
    );
  }

  if (!authReady) {
    return (
      <main className="mx-auto max-w-4xl px-4 py-12">
        <div className="h-64 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse" />
      </main>
    );
  }

  if (!user) {
    const canTrial = exam.isPublished && exam.visibility !== 'teacher_students' && exam.examType !== 'timed';
    if (canTrial) {
      return <GuestTrialExam exam={exam} onLogin={loginWithGoogle} />;
    }
    return (
      <main className="mx-auto max-w-2xl px-4 py-16 text-center space-y-5">
        <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">{exam.title}</h1>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          يجب تسجيل الدخول بحساب Google أولًا لبدء المؤقت وحفظ إجاباتك تلقائيًا على حسابك.
        </p>
        <button
          onClick={() => void loginWithGoogle()}
          className="rounded-lg bg-[#0B57D0] px-6 py-3 text-sm font-semibold text-white hover:bg-[#0842A0] cursor-pointer"
        >
          تسجيل الدخول بحساب Google
        </button>
      </main>
    );
  }

  if (user && isTeacherOrAdmin) {
    return (
      <TeacherExamPreview
        exam={exam}
        userUid={user.uid}
        teacherName={profile?.displayName || user.displayName || 'معلم'}
        isTeacher={isTeacher}
        isFullAdmin={isFullAdmin}
        isViewerOrAdmin={isAdmin}
        showToast={showToast}
      />
    );
  }

  if (timedGate && !isAdmin) {
    const startMs = exam.availableFromMs ?? nowMs;
    const endMs = exam.availableUntilMs ?? nowMs;
    const leftToStartSec = Math.max(0, Math.ceil((startMs - nowMs) / 1000));
    const formatLongLeft = (sec: number) => {
      const d = Math.floor(sec / 86400);
      const h = Math.floor((sec % 86400) / 3600);
      const m = Math.floor((sec % 3600) / 60);
      const s = sec % 60;
      const pad = (n: number) => String(n).padStart(2, '0');
      return d > 0 ? `${d}ي ${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(h)}:${pad(m)}:${pad(s)}`;
    };

    return (
      <main className="mx-auto max-w-xl px-4 py-14">
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center space-y-5 shadow-sm">
          {timedGate.kind === 'upcoming' && (
            <>
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300">
                <Clock className="h-7 w-7" />
              </div>
              <h1 className="text-xl font-extrabold text-slate-900 dark:text-white">{exam.title}</h1>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                لم يحن موعد بدء هذا الامتحان المؤقت بعد. ستُفتح صفحة البدء تلقائيًا فور انتهاء العدّ التنازلي.
              </p>
              <div className="rounded-xl border border-amber-200 bg-amber-50 dark:border-amber-800/70 dark:bg-amber-950/40 px-4 py-3 font-mono text-2xl font-extrabold tabular-nums text-amber-900 dark:text-amber-200" dir="ltr">
                {formatLongLeft(leftToStartSec)}
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                موعد البداية: {new Date(startMs).toLocaleString('ar-EG')} · مدة الحل: {exam.durationMinutes} دقيقة
              </p>
            </>
          )}

          {timedGate.kind === 'expired' && (
            <>
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-300">
                <Lock className="h-7 w-7" />
              </div>
              <h1 className="text-xl font-extrabold text-slate-900 dark:text-white">انتهى موعد الامتحان المؤقت</h1>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                انتهت فترة إتاحة امتحان «{exam.title}» بتاريخ {new Date(endMs).toLocaleString('ar-EG')}.
              </p>
              <Link to="/exams?type=timed" className="inline-block rounded-lg bg-[#0B57D0] px-5 py-2.5 text-sm font-semibold text-white">
                العودة للامتحانات
              </Link>
            </>
          )}

          {timedGate.kind === 'already_entered' && (
            <>
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                <Lock className="h-7 w-7" />
              </div>
              <h1 className="text-xl font-extrabold text-slate-900 dark:text-white">لا يمكن إعادة الدخول</h1>
              <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                لقد دخلت امتحان «{exam.title}» المؤقت من قبل. يُسمح لكل طالب بالدخول مرة واحدة فقط.
              </p>
              <div className="flex flex-wrap justify-center gap-3">
                <Link to="/results" className="rounded-lg bg-[#0B57D0] px-5 py-2.5 text-sm font-semibold text-white">
                  عرض نتائجي
                </Link>
                <Link to="/exams" className="rounded-lg border border-slate-300 dark:border-slate-700 px-5 py-2.5 text-sm font-semibold text-slate-700 dark:text-slate-200">
                  كل الامتحانات
                </Link>
              </div>
            </>
          )}

          {timedGate.kind === 'already_attempted' && (
            <>
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">
                <CheckCircle2 className="h-7 w-7" />
              </div>
              <h1 className="text-xl font-extrabold text-slate-900 dark:text-white">لقد أدّيت هذا الامتحان بالفعل</h1>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                الامتحان المؤقت متاح لمحاولة واحدة فقط وقد تم تسجيل نتيجتك بنجاح.
              </p>
              <Link
                to={`/results/${timedGate.attemptId}`}
                className="inline-block rounded-lg bg-[#0B57D0] px-5 py-2.5 text-sm font-semibold text-white"
              >
                عرض نتيجتي
              </Link>
            </>
          )}

          {timedGate.kind === 'confirm' && (
            <>
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">
                <Timer className="h-7 w-7" />
              </div>
              <h1 className="text-xl font-extrabold text-slate-900 dark:text-white">{exam.title}</h1>
              <div className="rounded-xl border border-amber-200 bg-amber-50 dark:border-amber-800/70 dark:bg-amber-950/40 p-4 text-xs leading-relaxed text-amber-950 dark:text-amber-200 text-right space-y-1">
                <div className="font-bold">تنبيه مهم قبل البدء:</div>
                <div>• مسموح بالدخول إلى هذا الامتحان المؤقت <strong>مرة واحدة فقط</strong>. بمجرد الضغط على «ابدأ الامتحان الآن» لن تتمكن من إعادة الدخول بعد إغلاق أو تحديث الصفحة.</div>
                <div>• مدة الحل: <strong>{exam.durationMinutes} دقيقة</strong> · عدد الأسئلة: <strong>{exam.questionsCount}</strong> · الدرجة الكلية: <strong>{exam.totalMarks}</strong>.</div>
                <div>• موعد الإغلاق النهائي: <strong>{new Date(endMs).toLocaleString('ar-EG')}</strong>.</div>
                <div>• إذا انتهى الوقت وأنت ما زلت تحل، يُغلق الامتحان تلقائيًا وتُسجَّل درجتك الحالية.</div>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                <button
                  type="button"
                  disabled={startingTimed}
                  onClick={() => void handleStartTimedExam()}
                  className="rounded-lg bg-emerald-700 px-6 py-3 text-sm font-bold text-white hover:bg-emerald-800 disabled:opacity-60 cursor-pointer"
                >
                  {startingTimed ? 'جاري بدء الامتحان...' : 'ابدأ الامتحان الآن (محاولة واحدة)'}
                </button>
                <Link
                  to="/exams?type=timed"
                  className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-3 text-sm font-semibold text-slate-700 dark:text-slate-200"
                >
                  العودة
                </Link>
              </div>
            </>
          )}
        </div>
      </main>
    );
  }

  const answeredCount = exam.questions.filter((q) => (answers[q.id] || '').trim().length > 0).length;
  const isUrgent = remainingSeconds !== null && remainingSeconds <= 300;

  if (adminPreviewResult) {
    return (
      <main className="mx-auto max-w-2xl px-4 py-14 space-y-6">
        <div className="rounded-2xl border border-blue-200 dark:border-blue-900 bg-white dark:bg-slate-900 p-8 text-center space-y-4">
          <div className="text-xs font-bold text-[#0B57D0] dark:text-blue-400">نتيجة معاينة الإدارة</div>
          <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">{exam.title}</h1>
          <div className="text-3xl font-extrabold font-mono tabular-nums text-[#0B57D0] dark:text-blue-400">
            {adminPreviewResult.objectiveScore} / {adminPreviewResult.maxScore}
          </div>
          <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
            تم احتساب الأسئلة الموضوعية فقط للمعاينة
            {adminPreviewResult.essayCount > 0 ? ` (يحتوي الامتحان على ${adminPreviewResult.essayCount} سؤال مقالي)` : ''}.
            لم تُسجَّل هذه المحاولة في سجل الطلاب أو لوحة الشرف لأن حساب الإدارة ليس حساب طالب.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            <Link
              to="/admin?tab=exams"
              className="rounded-lg bg-[#0B57D0] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#0842A0]"
            >
              العودة لإدارة الامتحانات
            </Link>
            <Link
              to="/exams"
              className="rounded-lg border border-slate-300 dark:border-slate-700 px-5 py-2.5 text-sm font-semibold text-slate-800 dark:text-slate-100"
            >
              قائمة الامتحانات
            </Link>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-4xl px-4 sm:px-6 py-6 sm:py-8 space-y-6">
      {isAdmin && (
        <div className="rounded-xl border border-blue-200 dark:border-blue-900 bg-blue-50/70 dark:bg-blue-950/30 px-4 py-2.5 text-xs font-semibold text-blue-900 dark:text-blue-200">
          وضع معاينة الإدارة ({getGradeName(exam.gradeId)}): يمكنك تجربة الامتحان بالكامل دون تسجيله كمحاولة طالب أو إدراجك في لوحة الشرف.
        </div>
      )}
      {/* Sticky Exam Status Bar (compact for mobile 15% cap) */}
      <div className="sticky top-14 sm:top-16 z-30 rounded-xl border border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm overflow-hidden shadow-sm">
        <div className="px-4 py-3 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="text-sm font-bold text-slate-900 dark:text-white truncate">{exam.title}</div>
            <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              تم حل {answeredCount} من {exam.questions.length} ·{' '}
              {saveState === 'saving'
                ? 'جاري المزامنة...'
                : saveState === 'local'
                  ? 'محفوظ محليًا (تزامن كل دقيقة)'
                  : saveState === 'saved'
                    ? 'تم الحفظ تلقائيًا'
                    : 'المسودة متزامنة'}
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <div
              className={`inline-flex items-center gap-1.5 font-mono text-sm sm:text-base font-bold tabular-nums px-3 py-1 rounded-lg border ${
                isUrgent
                  ? 'border-red-300 bg-red-50 text-red-700 dark:bg-red-950/40 dark:border-red-800 dark:text-red-300'
                  : 'border-slate-200 bg-slate-50 text-slate-900 dark:bg-slate-800 dark:border-slate-700 dark:text-white'
              }`}
            >
              <Clock className="w-4 h-4" />
              {remainingSeconds !== null ? formatCountdown(Math.max(0, remainingSeconds)) : '--:--'}
            </div>
          </div>
        </div>
        <div className="h-1 w-full bg-slate-100 dark:bg-slate-800">
          <div
            className="h-full bg-[#0B57D0] dark:bg-blue-400 transition-all duration-200"
            style={{
              width: `${exam.questions.length > 0 ? Math.round((answeredCount / exam.questions.length) * 100) : 0}%`,
            }}
          />
        </div>
      </div>

      {/* Exam Meta & Question Navigator */}
      <div className="space-y-3">
        <div className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-2">
          <span>{getExamTypeLabel(exam.examType)}</span>
          <span>·</span>
          <span>{exam.subject}</span>
          <span>·</span>
          <span>{getGradeName(exam.gradeId)}</span>
          <span>·</span>
          <span className="tabular-nums">الدرجة الكلية: {exam.totalMarks}</span>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold text-slate-700 dark:text-slate-200 tabular-nums">
              خريطة الأسئلة ({answeredCount}/{exam.questions.length})
              {flaggedQids.size > 0 && (
                <span className="mr-2 text-amber-700 dark:text-amber-400">
                  · {flaggedQids.size} مُعلَّم للمراجعة
                </span>
              )}
            </span>
            <div className="flex flex-wrap items-center gap-4">
              <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showUnansweredOnly}
                  onChange={(e) => {
                    setShowUnansweredOnly(e.target.checked);
                    if (e.target.checked) setShowFlaggedOnly(false);
                  }}
                  className="w-3.5 h-3.5 accent-[#0B57D0]"
                />
                غير المحلولة فقط
              </label>
              <label className="inline-flex items-center gap-2 text-xs text-amber-700 dark:text-amber-400 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showFlaggedOnly}
                  onChange={(e) => {
                    setShowFlaggedOnly(e.target.checked);
                    if (e.target.checked) setShowUnansweredOnly(false);
                  }}
                  className="w-3.5 h-3.5 accent-amber-600"
                />
                المُعلَّمة فقط ({flaggedQids.size})
              </label>
            </div>
          </div>
          <div className="flex flex-nowrap sm:flex-wrap gap-1.5 overflow-x-auto no-scrollbar pb-0.5 sm:pb-0">
            {exam.questions.map((q, idx) => {
              const isAnswered = (answers[q.id] || '').trim().length > 0;
              const isFlagged = flaggedQids.has(q.id);
              return (
                <button
                  key={`nav_${q.id}`}
                  type="button"
                  onClick={() => {
                    if (showUnansweredOnly && isAnswered) setShowUnansweredOnly(false);
                    if (showFlaggedOnly && !isFlagged) setShowFlaggedOnly(false);
                    requestAnimationFrame(() => {
                      document.getElementById(`exam-q-${idx}`)?.scrollIntoView({behavior: 'smooth', block: 'center'});
                    });
                  }}
                  className={`relative w-9 h-9 sm:w-8 sm:h-8 shrink-0 rounded-lg border text-xs font-mono font-bold tabular-nums cursor-pointer transition-colors ${
                    isFlagged
                      ? 'border-amber-400 bg-amber-100 text-amber-900 dark:border-amber-600 dark:bg-amber-950/60 dark:text-amber-200'
                      : isAnswered
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
                        : 'border-slate-200 bg-slate-50 text-slate-600 hover:border-[#0B57D0] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                  }`}
                  title={
                    isFlagged
                      ? `سؤال ${idx + 1} (مُعلَّم للمراجعة)`
                      : isAnswered
                        ? `سؤال ${idx + 1} (تمت الإجابة)`
                        : `سؤال ${idx + 1} (لم تُجب بعد)`
                  }
                >
                  {idx + 1}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Questions */}
      <div className="space-y-5">
        {exam.questions.map((q, idx) => {
          const val = answers[q.id] || '';
          const isAnswered = val.trim().length > 0;
          const isFlagged = flaggedQids.has(q.id);
          if (showUnansweredOnly && isAnswered) return null;
          if (showFlaggedOnly && !isFlagged) return null;
          const orderItems =
            q.type === 'order'
              ? (val || q.options.join(' | '))
                  .split('|')
                  .map((s) => s.trim())
                  .filter(Boolean)
              : [];

          return (
            <section
              id={`exam-q-${idx}`}
              key={q.id}
              className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 space-y-4"
            >
              <div className="flex items-start justify-between gap-4">
                <div className="space-y-1">
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    سؤال {idx + 1} ·{' '}
                    {q.type === 'mcq'
                      ? 'اختيار من متعدد'
                      : q.type === 'true_false'
                        ? 'صح أم خطأ'
                        : q.type === 'order'
                          ? 'رتّب العناصر'
                          : 'إجابة مقالية'}
                  </div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-white leading-relaxed">{q.prompt}</h2>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="text-xs font-semibold font-mono tabular-nums text-slate-500">
                    {q.marks} درجة
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setFlaggedQids((prev) => {
                        const next = new Set(prev);
                        if (next.has(q.id)) next.delete(q.id);
                        else next.add(q.id);
                        return next;
                      });
                    }}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                      isFlagged
                        ? 'border-amber-400 bg-amber-100 text-amber-900 dark:border-amber-600 dark:bg-amber-950/50 dark:text-amber-200'
                        : 'border-slate-200 text-slate-500 hover:text-amber-700 hover:border-amber-300 dark:border-slate-700 dark:text-slate-400 dark:hover:text-amber-300'
                    }`}
                    title={isFlagged ? 'إزالة علامة المراجعة' : 'تحديد للمراجعة لاحقًا'}
                  >
                    <Bookmark className={`w-3 h-3 ${isFlagged ? 'fill-current' : ''}`} />
                    <span className="hidden sm:inline">{isFlagged ? 'مُعلَّم' : 'مراجعة'}</span>
                  </button>
                  {!isAdmin && user && (
                    <button
                      type="button"
                      onClick={() => {
                        if (reportedQids.has(q.id)) return;
                        setReportingQid((curr) => (curr === q.id ? null : q.id));
                        setReportReason('typo');
                        setReportNote('');
                      }}
                      disabled={reportedQids.has(q.id)}
                      className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer disabled:cursor-default ${
                        reportedQids.has(q.id)
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300'
                          : reportingQid === q.id
                            ? 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-300'
                            : 'border-slate-200 text-slate-500 hover:text-amber-700 hover:border-amber-200 hover:bg-amber-50/70 dark:border-slate-700 dark:text-slate-400 dark:hover:text-amber-300 dark:hover:border-amber-800'
                      }`}
                      title={reportedQids.has(q.id) ? 'تم إرسال البلاغ' : 'إبلاغ عن خطأ في السؤال'}
                    >
                      <Flag className="w-3 h-3" />
                      <span className="hidden sm:inline">
                        {reportedQids.has(q.id) ? 'تم الإبلاغ' : 'إبلاغ عن خطأ'}
                      </span>
                    </button>
                  )}
                </div>
              </div>

              {!isAdmin && reportingQid === q.id && (
                <div className="rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 p-3.5 space-y-2.5">
                  <div className="text-xs font-bold text-amber-900 dark:text-amber-200 flex items-center gap-1.5">
                    <Flag className="w-3.5 h-3.5" />
                    إبلاغ الإدارة عن ملاحظة أو خطأ في هذا السؤال
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {(
                      [
                        {id: 'typo', label: 'خطأ إملائي'},
                        {id: 'wrong_answer', label: 'إجابة خاطئة'},
                        {id: 'unclear', label: 'سؤال غير واضح'},
                        {id: 'other', label: 'سبب آخر'},
                      ] as Array<{id: QuestionReportReason; label: string}>
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setReportReason(opt.id)}
                        className={`rounded-md border px-2.5 py-1 text-[11px] font-semibold cursor-pointer ${
                          reportReason === opt.id
                            ? 'border-amber-600 bg-amber-600 text-white'
                            : 'border-amber-300/70 bg-white text-amber-900 dark:border-amber-800 dark:bg-slate-900 dark:text-amber-200'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  <textarea
                    rows={2}
                    maxLength={400}
                    value={reportNote}
                    onChange={(e) => setReportNote(e.target.value)}
                    placeholder="اكتب توضيحًا مختصرًا (اختياري)..."
                    className="w-full rounded-lg border border-amber-200 dark:border-amber-800 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
                  />
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setReportingQid(null)}
                      className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                    >
                      إلغاء
                    </button>
                    <button
                      type="button"
                      disabled={sendingReport}
                      onClick={() => void handleSubmitQuestionReport(q)}
                      className="rounded-lg bg-amber-600 px-3.5 py-1.5 text-[11px] font-semibold text-white hover:bg-amber-700 disabled:opacity-50 cursor-pointer"
                    >
                      {sendingReport ? 'جاري الإرسال...' : 'إرسال البلاغ'}
                    </button>
                  </div>
                </div>
              )}

              {(q.type === 'mcq' || q.type === 'true_false') && (
                q.type === 'mcq' && q.options.length === 0 ? (
                  <p className="text-xs text-amber-700 dark:text-amber-400">
                    لم تتم إضافة اختيارات لهذا السؤال بعد.
                  </p>
                ) : (
                  <div className={`grid gap-2.5 ${q.type === 'true_false' ? 'grid-cols-2' : 'grid-cols-1 sm:grid-cols-2'}`}>
                    {(q.type === 'true_false' ? (q.options.length > 0 ? q.options : ['صح', 'خطأ']) : q.options).map((opt, optIdx) => {
                      const selected = val === opt;
                      return (
                        <button
                          key={`${q.id}_${optIdx}_${opt}`}
                          type="button"
                          onClick={() => updateAnswer(q.id, opt)}
                          className={`text-right rounded-xl sm:rounded-lg border px-4 py-3.5 sm:py-3 min-h-[48px] text-sm font-medium transition-colors cursor-pointer flex items-center justify-between gap-2 active:scale-[0.99] ${
                            selected
                              ? 'border-[#0B57D0] bg-blue-50 text-[#0B57D0] dark:bg-blue-950/40 dark:border-blue-500 dark:text-blue-300 font-semibold'
                              : 'border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                          }`}
                        >
                          <span>{opt}</span>
                          {selected && <CheckCircle2 className="w-4 h-4 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                )
              )}

              {q.type === 'order' && (
                <div className="space-y-2">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    استخدم الأسهم لترتيب العناصر بالترتيب الصحيح من الأعلى للأسفل:
                  </p>
                  {orderItems.map((itemText, itemIdx) => (
                    <div
                      key={`${itemText}_${itemIdx}`}
                      className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 px-4 py-2.5"
                    >
                      <div className="flex items-center gap-3 text-sm font-medium text-slate-900 dark:text-white">
                        <span className="font-mono text-xs text-slate-500 tabular-nums">{itemIdx + 1}.</span>
                        <span>{itemText}</span>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => moveOrderItem(q, itemIdx, -1)}
                          disabled={itemIdx === 0}
                          className="inline-flex h-9 w-9 sm:h-8 sm:w-8 items-center justify-center rounded-lg border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 disabled:opacity-30 cursor-pointer"
                          aria-label="تحريك لأعلى"
                        >
                          <ArrowUp className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveOrderItem(q, itemIdx, 1)}
                          disabled={itemIdx === orderItems.length - 1}
                          className="inline-flex h-9 w-9 sm:h-8 sm:w-8 items-center justify-center rounded-lg border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 disabled:opacity-30 cursor-pointer"
                          aria-label="تحريك لأسفل"
                        >
                          <ArrowDown className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {q.type === 'essay' && (
                <div className="space-y-2">
                  <textarea
                    rows={4}
                    value={val}
                    onChange={(e) => updateAnswer(q.id, e.target.value)}
                    placeholder="اكتب إجابتك هنا بوضوح..."
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 p-3 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0B57D0]"
                  />
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => toggleVoice(q.id)}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                        listeningQid === q.id
                          ? 'border-red-500 bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300'
                          : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                    >
                      {listeningQid === q.id ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
                      {listeningQid === q.id ? 'إيقاف التسجيل الصوتي' : 'إدخال صوتي'}
                    </button>
                    <span className="text-xs text-slate-400">
                      {settings.aiGradingEnabled ? 'سيُصحَّح بالذكاء الاصطناعي فور التسليم' : 'سيُراجع يدويًا من المدرس'}
                    </span>
                  </div>
                </div>
              )}
            </section>
          );
        })}
      </div>

      {/* Empty notice when unanswered filter hides everything */}
      {showUnansweredOnly && answeredCount === exam.questions.length && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 dark:border-emerald-800 dark:bg-emerald-950/30 p-6 text-center space-y-2">
          <div className="text-sm font-bold text-emerald-800 dark:text-emerald-300">
            ممتاز! أجبت على جميع الأسئلة ({exam.questions.length}/{exam.questions.length}).
          </div>
          <button
            type="button"
            onClick={() => setShowUnansweredOnly(false)}
            className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline cursor-pointer"
          >
            مراجعة كل الإجابات قبل التسليم
          </button>
        </div>
      )}

      {showFlaggedOnly && flaggedQids.size === 0 && (
        <div className="rounded-xl border border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-800/50 p-6 text-center space-y-2">
          <div className="text-sm font-bold text-slate-700 dark:text-slate-200">
            لا توجد أسئلة مُعلَّمة للمراجعة حاليًا.
          </div>
          <button
            type="button"
            onClick={() => setShowFlaggedOnly(false)}
            className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline cursor-pointer"
          >
            عرض جميع الأسئلة
          </button>
        </div>
      )}

      {/* Submit Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-200 dark:border-slate-800 pt-6">
        <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
          <Save className="w-4 h-4 shrink-0" />
          يتم حفظ إجاباتك محليًا فورًا ومزامنتها على السحابة كل دقيقة.
        </div>
        <button
          onClick={() => setShowSubmitConfirm(true)}
          disabled={submitting}
          className="w-full sm:w-auto rounded-lg bg-[#0B57D0] px-8 py-3 min-h-[46px] text-sm font-bold text-white hover:bg-[#0842A0] disabled:opacity-60 transition-colors cursor-pointer"
        >
          {submitting ? 'جاري التسليم والتصحيح...' : 'تسليم الامتحان الآن'}
        </button>
      </div>

      {/* Submit Confirmation Modal */}
      {showSubmitConfirm && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 space-y-4">
            <h3 className="text-lg font-bold text-slate-900 dark:text-white">تأكيد تسليم الامتحان</h3>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed tabular-nums">
              أجبت على <strong>{answeredCount}</strong> من أصل <strong>{exam.questions.length}</strong> سؤال.
              {exam.questions.length - answeredCount > 0 ? (
                <span className="block mt-1 text-amber-700 dark:text-amber-400 font-semibold">
                  يتبقى {exam.questions.length - answeredCount} سؤال بدون إجابة!
                </span>
              ) : (
                <span className="block mt-1 text-emerald-700 dark:text-emerald-400 font-semibold">
                  جميع الأسئلة مجاب عنها.
                </span>
              )}
              {flaggedQids.size > 0 && (
                <span className="block mt-1 text-amber-700 dark:text-amber-400 font-semibold">
                  لديك {flaggedQids.size} سؤال مُعلَّم للمراجعة.
                </span>
              )}
            </p>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setShowSubmitConfirm(false)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-semibold cursor-pointer"
              >
                متابعة الحل
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => {
                  setShowSubmitConfirm(false);
                  void handleSubmit(false);
                }}
                className="rounded-lg bg-[#0B57D0] px-5 py-2 text-xs font-bold text-white hover:bg-[#0842A0] disabled:opacity-60 cursor-pointer"
              >
                تأكيد التسليم
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
};
