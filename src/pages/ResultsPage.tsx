import React, {useEffect, useState} from 'react';
import {Link, useParams} from 'react-router-dom';
import {useVisibleInterval} from '../hooks/useVisibleInterval';
import {ArrowRight, Award, CheckCircle2, Clock, Flag, Lightbulb, Loader2, Lock, Printer, RefreshCw, Share2, TrendingUp, XCircle} from 'lucide-react';
import {collection, doc, getDoc, getDocs, limit, onSnapshot, orderBy, query, serverTimestamp, setDoc, where} from 'firebase/firestore';
import {db, handleFirestoreError, makeSafeId, OperationType} from '../lib/firebase';
import {useApp} from '../contexts/AppContext';
import {getExamTypeLabel, getGradeName, type AttemptItem, type Exam, type ExamAttempt, type MistakeLog} from '../types';
import {formatArabicDate} from '../utils/arabic';
import {useSEO} from '../utils/seo';
import {StudentInsightsPanel} from '../components/StudentInsightsPanel';
import {AchievementCertificate} from '../components/AchievementCertificate';
import {
  computeAttemptScoreSummary,
  getEssayErrorLabel,
  isAttemptPendingOrStuck,
  MAX_AUTO_RETRIES,
  processAttemptEssayGrading,
} from '../utils/essayGrading';

function statusLabel(a: ExamAttempt): {text: string; cls: string} {
  if (a.gradingStatus === 'grading_ai') return {text: 'جاري التصحيح بالذكاء الاصطناعي', cls: 'text-[#0B57D0] dark:text-blue-400'};
  if (a.gradingStatus === 'pending' || a.hasPendingEssay) return {text: 'معلّق للمراجعة اليدوية', cls: 'text-amber-700 dark:text-amber-400'};
  if (a.hasManualGrade || a.gradingStatus === 'manual') return {text: 'مراجَع يدويًا', cls: 'text-emerald-700 dark:text-emerald-400'};
  return {text: 'مُصحَّح', cls: 'text-emerald-700 dark:text-emerald-400'};
}

function formatDurationExact(totalSec: number): string {
  const safe = Math.max(0, Math.round(totalSec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  if (m === 0) return `${s} ثانية`;
  if (s === 0) return `${m} دقيقة`;
  return `${m} دقيقة و${s} ثانية`;
}

export const ResultsPage: React.FC = () => {
  const {attemptId} = useParams<{attemptId?: string}>();
  const {user, authReady, profile, settings, loginWithGoogle, showToast} = useApp();
  const [attempts, setAttempts] = useState<ExamAttempt[]>([]);
  const [mistakes, setMistakes] = useState<MistakeLog[]>([]);
  const [detail, setDetail] = useState<ExamAttempt | null>(null);
  const [explanations, setExplanations] = useState<Record<string, string>>({});
  const [compareStats, setCompareStats] = useState<{
    examBestPct: number;
    examAttemptsCount: number;
    subjectAvgPct: number;
    subjectAttemptsCount: number;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [showCertificate, setShowCertificate] = useState(false);
  const [reviewFilter, setReviewFilter] = useState<'all' | 'wrong' | 'essay' | 'pending'>('all');
  const [retryingAi, setRetryingAi] = useState(false);
  const [requestingReviewQid, setRequestingReviewQid] = useState<string | null>(null);
  const [requestedReviewIds, setRequestedReviewIds] = useState<Set<string>>(() => new Set());
  const [nowTickMs, setNowTickMs] = useState(() => Date.now());

  useSEO({
    title: attemptId ? 'تفاصيل النتيجة' : 'نتائجي',
    description: 'تابع نتائج امتحاناتك وتفاصيل تصحيح كل سؤال وملاحظات التصحيح الذكي واليدوي.',
    path: attemptId ? `/results/${attemptId}` : '/results',
  });

  // Detail live listener (auto-updates when background AI essay grading completes!)
  useEffect(() => {
    if (!authReady || !user || !attemptId) {
      setDetail(null);
      return;
    }
    setLoading(true);
    const ref = doc(db, 'attempts', attemptId);
    const unsub = onSnapshot(
      ref,
      (snap) => {
        if (snap.exists()) {
          setDetail({id: snap.id, ...(snap.data() as Omit<ExamAttempt, 'id'>)});
        } else {
          setDetail(null);
        }
        setLoading(false);
      },
      (err) => {
        setLoading(false);
        handleFirestoreError(err, OperationType.GET, `attempts/${attemptId}`);
      },
    );
    return unsub;
  }, [authReady, user, attemptId]);

  // One-time load of exam explanations + student's comparison stats on detail view
  const detailExamId = detail?.examId ?? null;
  const detailSubject = detail?.subject ?? null;
  const userUid = user?.uid ?? null;
  useEffect(() => {
    if (!authReady || !userUid || !attemptId || !detailExamId) {
      setExplanations({});
      setCompareStats(null);
      return;
    }
    let cancelled = false;
    void getDoc(doc(db, 'exams', detailExamId))
      .then((snap) => {
        if (cancelled || !snap.exists()) return;
        const data = snap.data() as Partial<Exam>;
        const map: Record<string, string> = {};
        if (Array.isArray(data.questions)) {
          for (const q of data.questions) {
            if (q?.id && typeof q.explanation === 'string' && q.explanation.trim()) {
              map[q.id] = q.explanation.trim();
            }
          }
        }
        setExplanations(map);
      })
      .catch(() => {
        if (!cancelled) setExplanations({});
      });

    void getDocs(query(collection(db, 'attempts'), where('uid', '==', userUid), limit(100)))
      .then((snap) => {
        if (cancelled) return;
        const all = snap.docs.map((d) => d.data() as Omit<ExamAttempt, 'id'>);
        const sameExam = all.filter((a) => a.examId === detailExamId);
        const sameSubject = all.filter((a) => a.subject === detailSubject);
        const examBestPct = sameExam.length > 0 ? Math.round(Math.max(...sameExam.map((a) => Number(a.percentage) || 0))) : 0;
        const subjectAvgPct =
          sameSubject.length > 0
            ? Math.round(sameSubject.reduce((s, a) => s + (Number(a.percentage) || 0), 0) / sameSubject.length)
            : 0;
        setCompareStats({
          examBestPct,
          examAttemptsCount: sameExam.length,
          subjectAvgPct,
          subjectAttemptsCount: sameSubject.length,
        });
      })
      .catch(() => {
        if (!cancelled) setCompareStats(null);
      });

    return () => {
      cancelled = true;
    };
  }, [authReady, userUid, attemptId, detailExamId, detailSubject]);
  useEffect(() => {
    if (!authReady || !userUid || attemptId) return;
    setLoading(true);
    const unsub = onSnapshot(
      query(
        collection(db, 'attempts'),
        where('uid', '==', userUid),
        orderBy('submittedAt', 'desc'),
        limit(50),
      ),
      (snap) => {
        setAttempts(snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<ExamAttempt, 'id'>)})));
        setLoading(false);
      },
      () => {
        setAttempts([]);
        setLoading(false);
      },
    );
    return unsub;
  }, [authReady, userUid, attemptId]);

  // One-time load of student's mistakeLogs for insights, mastery count & study plan
  useEffect(() => {
    if (!authReady || !userUid || attemptId) return;
    let cancelled = false;
    void getDocs(query(collection(db, 'mistakeLogs'), where('uid', '==', userUid), limit(200)))
      .then((snap) => {
        if (!cancelled) {
          setMistakes(snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<MistakeLog, 'id'>)})));
        }
      })
      .catch(() => {
        if (!cancelled) setMistakes([]);
      });
    return () => {
      cancelled = true;
    };
  }, [authReady, userUid, attemptId]);

  // Lightweight countdown tick only when viewing an attempt waiting for automatic retry
  const hasActiveCountdown = Boolean(
    detail && isAttemptPendingOrStuck(detail) && (Number(detail.gradingNextRetryAtMs) || 0) > Date.now(),
  );
  useVisibleInterval(() => setNowTickMs(Date.now()), hasActiveCountdown ? 5_000 : null);

  const handleRetryAiGrading = async () => {
    if (!detail || !user || retryingAi) return;
    setRetryingAi(true);
    try {
      const res = await processAttemptEssayGrading({
        attempt: detail,
        actorUid: user.uid,
        isManualTrigger: true,
      });
      if (res.status === 'graded') {
        showToast('اكتمل تصحيح الأسئلة المقالية وتم تحديث درجتك بنجاح!', 'success');
      } else if (res.status === 'partial') {
        showToast(`تم تصحيح جزء من الأسئلة، وتبقى ${res.remainingPendingCount} سؤال قيد إعادة المحاولة التلقائية.`, 'info');
      } else if (res.status === 'exhausted') {
        showToast('تم تحويل المحاولة للمراجعة اليدوية من المعلم أو الإدارة.', 'info');
      } else {
        showToast(res.errorMessage || 'تعذر التصحيح الآن — تمت جدولة إعادة محاولة تلقائية قريبًا.', 'info');
      }
    } catch {
      showToast('تعذر الاتصال حاليًا — سيُعاد التصحيح تلقائيًا قريبًا.', 'error');
    } finally {
      setRetryingAi(false);
    }
  };

  const handleRequestTeacherReview = async (it: AttemptItem) => {
    if (!detail || !user || requestingReviewQid || requestedReviewIds.has(it.questionId)) return;
    setRequestingReviewQid(it.questionId);
    try {
      const reportId = makeSafeId(`rev_${user.uid.slice(0, 6)}_${detail.id.slice(-8)}_${it.questionId.slice(0, 12)}`);
      await setDoc(doc(db, 'questionReports', reportId), {
        uid: user.uid,
        studentName: (profile?.displayName || user.displayName || 'طالب').slice(0, 100),
        gradeId: detail.gradeId,
        examId: detail.examId,
        examTitle: detail.examTitle.slice(0, 180),
        ...(detail.examCreatedBy ? {examCreatedBy: detail.examCreatedBy} : {}),
        questionId: it.questionId.slice(0, 100),
        questionPrompt: it.prompt.slice(0, 600),
        reason: 'wrong_answer',
        note: `طلب مراجعة تصحيح سؤال مقالي (الدرجة الحالية: ${it.earnedMarks}/${it.maxMarks})`.slice(0, 400),
        status: 'open',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setRequestedReviewIds((prev) => new Set(prev).add(it.questionId));
      showToast('تم إرسال طلب مراجعة السؤال للمعلم والإدارة بنجاح.', 'success');
    } catch {
      showToast('تعذر إرسال طلب المراجعة حاليًا.', 'error');
    } finally {
      setRequestingReviewQid(null);
    }
  };

  if (!authReady) {
    return (
      <main className="mx-auto max-w-4xl px-4 sm:px-6 py-8 sm:py-10 space-y-6">
        <div className="h-10 w-40 rounded-lg bg-slate-200 dark:bg-slate-800 animate-pulse" />
        <div className="h-52 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse" />
      </main>
    );
  }

  if (!user) {
    return (
      <main className="mx-auto max-w-2xl px-4 py-16 text-center space-y-4">
        <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">نتائجي</h1>
        <p className="text-sm text-slate-600 dark:text-slate-300">سجّل الدخول لعرض سجل محاولاتك وتفاصيل التصحيح.</p>
        <button
          onClick={() => void loginWithGoogle()}
          className="rounded-lg bg-[#0B57D0] px-6 py-2.5 text-sm font-semibold text-white cursor-pointer"
        >
          تسجيل الدخول بحساب Google
        </button>
      </main>
    );
  }

  // Detail View
  if (attemptId) {
    if (loading) {
      return (
        <main className="mx-auto max-w-4xl px-4 py-12">
          <div className="h-64 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse" />
        </main>
      );
    }
    if (!detail) {
      return (
        <main className="mx-auto max-w-2xl px-4 py-16 text-center space-y-4">
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">لم يتم العثور على هذه المحاولة</h1>
          <Link to="/results" className="text-sm font-semibold text-[#0B57D0] hover:underline">
            العودة إلى نتائجي
          </Link>
        </main>
      );
    }

    const st = statusLabel(detail);
    const exactDuration = formatDurationExact(detail.durationSeconds);
    const wrongObjectiveCount = detail.items.filter((it) => it.type !== 'essay' && !it.isCorrect).length;
    const scoreSummary = computeAttemptScoreSummary(detail.items, detail.maxScore);
    const isPendingEssayAttempt = isAttemptPendingOrStuck(detail);
    const nextRetrySec =
      isPendingEssayAttempt && (Number(detail.gradingNextRetryAtMs) || 0) > nowTickMs
        ? Math.max(1, Math.ceil(((Number(detail.gradingNextRetryAtMs) || 0) - nowTickMs) / 1000))
        : 0;

    return (
      <main className="mx-auto max-w-4xl px-4 sm:px-6 py-5 sm:py-8 space-y-5 sm:space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3 no-print">
          <Link
            to="/results"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-400 hover:text-[#0B57D0]"
          >
            <ArrowRight className="w-3.5 h-3.5" />
            العودة لكل النتائج
          </Link>

          <div className="flex flex-wrap items-center gap-2">
            {detail.percentage >= 75 && (
              <button
                type="button"
                onClick={() => setShowCertificate(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 dark:border-amber-700 dark:bg-amber-950/30 px-3 py-1.5 text-xs font-bold text-amber-800 dark:text-amber-300 hover:bg-amber-100 cursor-pointer"
              >
                <Award className="w-3.5 h-3.5" />
                شهادة التقدير
              </button>
            )}
            <Link
              to={`/library?subject=${encodeURIComponent(detail.subject)}`}
              className="rounded-lg border border-blue-200 dark:border-blue-800 px-3 py-1.5 text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/30"
            >
              ذاكر {detail.subject}
            </Link>
            {wrongObjectiveCount > 0 && (
              <Link
                to="/practice"
                className="rounded-lg border border-amber-300 dark:border-amber-700 px-3 py-1.5 text-xs font-semibold text-amber-800 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/30"
              >
                تدرّب على أخطاءك ({wrongObjectiveCount})
              </Link>
            )}
            <button
              type="button"
              onClick={async () => {
                const msg = `نتيجة امتحان «${detail.examTitle}» (${detail.subject})\nالطالب: ${detail.studentName}\nالدرجة: ${detail.totalScore} / ${detail.maxScore} (${Math.round(detail.percentage)}%)`;
                try {
                  if (navigator.share) {
                    await navigator.share({title: detail.examTitle, text: msg});
                    return;
                  }
                } catch {
                  // fall back to clipboard
                }
                try {
                  await navigator.clipboard.writeText(msg);
                  showToast('تم نسخ ملخص النتيجة للمشاركة', 'success');
                } catch {
                  showToast('تعذر نسخ النتيجة.', 'error');
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              <Share2 className="w-3.5 h-3.5" />
              مشاركة النتيجة
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              طباعة النتيجة
            </button>
          </div>
        </div>

        <section className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 space-y-4 sm:space-y-5">
          <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-800/60 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200">
            <Lock className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            <span>نسخة مراجعة دائمة (للقراءة فقط — غير قابلة للتعديل ومتاحة معك دائمًا بدرجتك الحقيقية ووقت الحل).</span>
          </div>

          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1">
              <div className="text-xs text-slate-500 dark:text-slate-400">
                {getExamTypeLabel(detail.examType)} · {detail.subject} · {getGradeName(detail.gradeId)}
              </div>
              <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">{detail.examTitle}</h1>
              <div className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-2 pt-1 tabular-nums">
                <span>{formatArabicDate(detail.submittedAt)}</span>
                <span>·</span>
                <span className="inline-flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5" />
                  المدة المستغرقة: {exactDuration}
                </span>
                {detail.isLate && (
                  <>
                    <span>·</span>
                    <span className="font-semibold text-amber-700 dark:text-amber-400">تسليم متأخر</span>
                  </>
                )}
              </div>
            </div>

            <div className="text-left">
              <div className="text-3xl font-extrabold font-mono tabular-nums text-slate-900 dark:text-white">
                {isPendingEssayAttempt
                  ? `${scoreSummary.totalScore} / ${detail.maxScore - scoreSummary.essayMax + scoreSummary.gradedEssayCount > 0 ? scoreSummary.objectiveMax + detail.items.filter((i) => i.type === 'essay' && i.source !== 'pending').reduce((s, i) => s + i.maxMarks, 0) : detail.maxScore}`
                  : `${detail.totalScore} / ${detail.maxScore}`}
              </div>
              <div className="text-sm font-semibold tabular-nums text-[#0B57D0] dark:text-blue-400">
                {isPendingEssayAttempt ? `${scoreSummary.displayPct}% (من المصحَّح فقط)` : `${Math.round(detail.percentage)}%`}
              </div>
            </div>
          </div>

          <div className="border-t border-slate-100 dark:border-slate-800 pt-4 flex flex-wrap items-center justify-between gap-3 text-xs">
            <span className={`inline-flex items-center gap-1.5 font-semibold ${st.cls}`}>
              {detail.gradingStatus === 'grading_ai' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {st.text}
            </span>
            <span className="text-slate-500 dark:text-slate-400 tabular-nums">
              الموضوعي: {detail.objectiveScore} · المقالي: {isPendingEssayAttempt ? `${scoreSummary.pendingEssayCount} بانتظار التصحيح` : detail.essayScore}
            </span>
          </div>

          {isPendingEssayAttempt && (
            <div className="rounded-xl border border-amber-200 dark:border-amber-800/80 bg-amber-50/70 dark:bg-amber-950/30 p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="space-y-1 min-w-0">
                <div className="font-bold text-amber-900 dark:text-amber-200">
                  الأسئلة المقالية المتبقية ({scoreSummary.pendingEssayCount}) غير محتسبة بعد ضمن نتيجتك ولا تؤثر على ترتيبك في لوحة الشرف.
                </div>
                <div className="text-amber-800/90 dark:text-amber-300/90 tabular-nums">
                  {detail.gradingErrorCode
                    ? `السبب: ${getEssayErrorLabel(detail.gradingErrorCode, detail.gradingLastError)}`
                    : 'يعمل النظام على تصحيحها وحفظ النتيجة فور اكتمالها.'}
                  {nextRetrySec > 0 && ` · ستتم إعادة المحاولة تلقائيًا خلال ${nextRetrySec} ث`}
                  {(Number(detail.gradingRetryCount) || 0) >= MAX_AUTO_RETRIES && ' · تم تحويلها للمراجعة اليدوية من المعلم.'}
                </div>
              </div>
              {settings.aiGradingEnabled && !detail.hasManualGrade && (
                <button
                  type="button"
                  disabled={retryingAi}
                  onClick={() => void handleRetryAiGrading()}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#0B57D0] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#0842A0] disabled:opacity-60 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${retryingAi ? 'animate-spin' : ''}`} />
                  {retryingAi ? 'جاري إعادة التصحيح...' : 'إعادة محاولة التصحيح الآن'}
                </button>
              )}
            </div>
          )}

          {compareStats && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
              <div className="rounded-lg border border-blue-100 bg-blue-50/60 dark:border-blue-900/50 dark:bg-blue-950/20 px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
                  <Award className="w-4 h-4 text-[#0B57D0] dark:text-blue-400" />
                  أفضل محاولة لك في هذا الامتحان ({compareStats.examAttemptsCount})
                </span>
                <span className="font-mono font-bold tabular-nums text-[#0B57D0] dark:text-blue-400">
                  {compareStats.examBestPct}%
                </span>
              </div>
              <div className="rounded-lg border border-emerald-100 bg-emerald-50/60 dark:border-emerald-900/50 dark:bg-emerald-950/20 px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
                  <TrendingUp className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
                  متوسطك في مادة {detail.subject} ({compareStats.subjectAttemptsCount})
                </span>
                <span className="font-mono font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
                  {compareStats.subjectAvgPct}%
                </span>
              </div>
            </div>
          )}
        </section>

        {/* Per-question Breakdown with quick review filters */}
        <section className="space-y-4">
          {(() => {
            const wrongItemsCount = detail.items.filter((it) => !it.isCorrect && it.source !== 'pending').length;
            const essayItemsCount = detail.items.filter((it) => it.type === 'essay').length;
            const pendingItemsCount = detail.items.filter((it) => it.source === 'pending').length;
            const filterTabs: Array<{id: 'all' | 'wrong' | 'essay' | 'pending'; label: string; count: number}> = [
              {id: 'all', label: 'كل الأسئلة', count: detail.items.length},
              {id: 'wrong', label: 'الأخطاء فقط', count: wrongItemsCount},
              ...(essayItemsCount > 0 ? [{id: 'essay' as const, label: 'المقالية', count: essayItemsCount}] : []),
              ...(pendingItemsCount > 0 ? [{id: 'pending' as const, label: 'قيد المراجعة', count: pendingItemsCount}] : []),
            ];
            const visibleItems = detail.items
              .map((it, idx) => ({it, idx}))
              .filter(({it}) => {
                if (reviewFilter === 'wrong') return !it.isCorrect && it.source !== 'pending';
                if (reviewFilter === 'essay') return it.type === 'essay';
                if (reviewFilter === 'pending') return it.source === 'pending';
                return true;
              });

            return (
              <>
                <div className="flex flex-wrap items-center justify-between gap-3 no-print">
                  <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                    {filterTabs.map((ft) => (
                      <button
                        key={ft.id}
                        type="button"
                        onClick={() => setReviewFilter(ft.id)}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[34px] rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                          reviewFilter === ft.id
                            ? 'bg-white dark:bg-slate-800 text-[#0B57D0] dark:text-blue-400 shadow-xs font-bold'
                            : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                        }`}
                      >
                        <span>{ft.label}</span>
                        <span className="font-mono tabular-nums text-[11px] opacity-80">{ft.count}</span>
                      </button>
                    ))}
                  </div>
                </div>
                {visibleItems.length === 0 ? (
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-sm text-slate-600 dark:text-slate-400">
                    لا توجد أسئلة مطابقة لهذا التصنيف.
                  </div>
                ) : (
                  visibleItems.map(({it, idx}) => (
            <div
              key={`${it.questionId}_${idx}`}
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3"
            >
              <div className="flex items-start justify-between gap-4">
                <div className="space-y-1">
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    سؤال {idx + 1} ·{' '}
                    {it.source === 'ai'
                      ? 'تصحيح ذكاء اصطناعي'
                      : it.source === 'manual'
                        ? 'مراجعة يدوية'
                        : it.source === 'pending'
                          ? 'بانتظار التصحيح'
                          : 'تصحيح فوري'}
                  </div>
                  <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white leading-relaxed">
                    {it.prompt}
                  </h2>
                </div>
                <div className="flex items-center gap-1.5 shrink-0 font-mono text-sm font-bold tabular-nums">
                  {it.source === 'pending' ? (
                    <span className="text-amber-700 dark:text-amber-400 text-xs font-sans font-semibold">
                      بانتظار التصحيح · غير محتسب ({it.maxMarks} د)
                    </span>
                  ) : !String(it.studentAnswer || '').trim() ? (
                    <>
                      <span className="text-xs font-sans font-semibold text-slate-500 dark:text-slate-400">لم يُجب</span>
                      <span className="text-slate-500 dark:text-slate-400">
                        {it.earnedMarks} / {it.maxMarks}
                      </span>
                    </>
                  ) : it.isCorrect ? (
                    <>
                      <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                      <span className="text-slate-900 dark:text-white">
                        {it.earnedMarks} / {it.maxMarks}
                      </span>
                    </>
                  ) : (
                    <>
                      <XCircle className="w-4 h-4 text-red-600" />
                      <span className="text-slate-900 dark:text-white">
                        {it.earnedMarks} / {it.maxMarks}
                      </span>
                    </>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm pt-2 border-t border-slate-100 dark:border-slate-800">
                <div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 mb-1">إجابتك</div>
                  <div className="text-slate-900 dark:text-slate-100 font-medium leading-relaxed">
                    {it.studentAnswer || 'لم تتم الإجابة'}
                  </div>
                </div>
                {settings.showModelAnswers && (
                  <div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mb-1">الإجابة النموذجية</div>
                    <div className="text-emerald-800 dark:text-emerald-300 font-medium leading-relaxed">
                      {it.correctAnswer || '—'}
                    </div>
                  </div>
                )}
              </div>

              {it.feedback && (
                <div className="text-xs text-slate-600 dark:text-slate-300 pt-1">
                  <strong className="text-slate-800 dark:text-slate-100">ملاحظة: </strong>
                  {it.feedback}
                </div>
              )}

              {settings.showModelAnswers && explanations[it.questionId] && (
                <div className="rounded-lg border border-amber-200 bg-amber-50/70 dark:border-amber-800/60 dark:bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-950 dark:text-amber-100 flex items-start gap-2 leading-relaxed">
                  <Lightbulb className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <strong className="font-bold">تفسير الإجابة: </strong>
                    {explanations[it.questionId]}
                  </div>
                </div>
              )}

              {it.type === 'essay' && it.source === 'ai' && (
                <div className="pt-1 flex justify-end no-print">
                  <button
                    type="button"
                    disabled={requestingReviewQid === it.questionId || requestedReviewIds.has(it.questionId)}
                    onClick={() => void handleRequestTeacherReview(it)}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-[#0B57D0] dark:hover:text-blue-400 disabled:opacity-60 cursor-pointer"
                  >
                    <Flag className="w-3.5 h-3.5" />
                    {requestedReviewIds.has(it.questionId)
                      ? 'تم إرسال طلب المراجعة للمعلم'
                      : requestingReviewQid === it.questionId
                        ? 'جاري الإرسال...'
                        : 'طلب مراجعة المعلم'}
                  </button>
                </div>
              )}
            </div>
                  ))
                )}
              </>
            );
          })()}
        </section>

        {showCertificate && (
          <AchievementCertificate
            studentName={detail.studentName}
            examTitle={detail.examTitle}
            subject={detail.subject}
            gradeId={detail.gradeId}
            score={detail.totalScore}
            maxScore={detail.maxScore}
            percentage={detail.percentage}
            dateLabel={formatArabicDate(detail.submittedAt)}
            onClose={() => setShowCertificate(false)}
          />
        )}
      </main>
    );
  }

  // List View
  return (
    <main className="mx-auto max-w-6xl px-4 sm:px-6 py-8 sm:py-10 space-y-6">
      <div className="space-y-1.5">
        <h1 className="text-3xl font-extrabold text-slate-900 dark:text-white">نتائجي</h1>
        <p className="text-sm text-slate-600 dark:text-slate-400">
          جميع محاولاتك في الامتحانات مع النسبة المئوية وحالة تصحيح الأسئلة المقالية.
        </p>
      </div>

      {loading ? (
        <div className="h-52 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse" />
      ) : attempts.length === 0 ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-12 text-center space-y-3">
          <h2 className="text-base font-bold text-slate-900 dark:text-white">لا توجد محاولات مسجّلة حتى الآن</h2>
          <Link to="/exams" className="inline-block rounded-lg bg-[#0B57D0] px-5 py-2.5 text-sm font-semibold text-white">
            ابدأ أول امتحان لك
          </Link>
        </div>
      ) : (
        <div className="space-y-6">
          <StudentInsightsPanel
            attempts={attempts}
            mistakes={mistakes}
            studentName={profile?.displayName || user.displayName || 'طالب'}
            gradeId={profile?.gradeId ?? attempts[0]?.gradeId ?? null}
            onNotify={showToast}
          />
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
          <table className="w-full text-sm text-right">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                <th className="py-3 px-4 font-semibold whitespace-nowrap">الامتحان</th>
                <th className="py-3 px-4 font-semibold whitespace-nowrap">المادة</th>
                <th className="py-3 px-4 font-semibold whitespace-nowrap">الدرجة</th>
                <th className="py-3 px-4 font-semibold whitespace-nowrap">النسبة</th>
                <th className="py-3 px-4 font-semibold whitespace-nowrap">الحالة</th>
                <th className="py-3 px-4 font-semibold whitespace-nowrap">التاريخ</th>
                <th className="py-3 px-4 font-semibold"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {attempts.map((a) => {
                const st = statusLabel(a);
                return (
                  <tr key={a.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="py-3.5 px-4 font-semibold text-slate-900 dark:text-white">
                      {a.examTitle}
                      {a.isLate && (
                        <span className="mr-2 text-xs font-medium text-amber-700 dark:text-amber-400">(متأخر)</span>
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-slate-600 dark:text-slate-300">{a.subject}</td>
                    <td className="py-3.5 px-4 font-mono tabular-nums text-slate-900 dark:text-white">
                      {a.totalScore} / {a.maxScore}
                    </td>
                    <td className="py-3.5 px-4 font-mono tabular-nums font-bold text-[#0B57D0] dark:text-blue-400">
                      {Math.round(a.percentage)}%
                    </td>
                    <td className={`py-3.5 px-4 text-xs font-semibold ${st.cls}`}>{st.text}</td>
                    <td className="py-3.5 px-4 text-xs text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
                      {formatArabicDate(a.submittedAt)}
                    </td>
                    <td className="py-3.5 px-4 text-left whitespace-nowrap">
                      <Link
                        to={`/results/${a.id}`}
                        className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline"
                      >
                        التفاصيل
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        </div>
      )}
    </main>
  );
};
