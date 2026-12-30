import React, {useEffect, useMemo, useState} from 'react';
import {Link} from 'react-router-dom';
import {
  ArrowRight,
  BarChart3,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Eye,
  EyeOff,
  Lock,
  Pencil,
  QrCode,
  Users,
} from 'lucide-react';
import {
  collection,
  doc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {db, makeSafeId} from '../lib/firebase';
import {
  getExamTypeLabel,
  getGradeName,
  type Exam,
  type ExamAttempt,
  type ExamQuestion,
  type ExamTeacherView,
  type QuestionType,
} from '../types';
import {normalizeArabicSearch} from '../utils/arabic';
import {recordFirestoreUsage} from '../utils/firestoreUsageTracker';
import {QrShareModal} from './QrShareModal';

interface Props {
  exam: Exam;
  userUid: string;
  teacherName: string;
  isTeacher: boolean;
  isFullAdmin: boolean;
  isViewerOrAdmin: boolean;
  showToast: (text: string, tone?: 'info' | 'success' | 'error') => void;
}

const QUESTION_TYPE_LABELS: Record<QuestionType, string> = {
  mcq: 'اختيار من متعدد',
  true_false: 'صح أو خطأ',
  order: 'ترتيب',
  essay: 'مقالي',
};

function isMatchingOption(option: string, correctAnswer: string): boolean {
  const a = normalizeArabicSearch(option || '');
  const b = normalizeArabicSearch(correctAnswer || '');
  return Boolean(a && b && a === b);
}

function formatViewDate(val: unknown): string {
  try {
    if (!val) return '';
    if (typeof val === 'object' && val !== null && 'toDate' in val && typeof (val as {toDate: () => Date}).toDate === 'function') {
      return (val as {toDate: () => Date}).toDate().toLocaleDateString('ar-EG', {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    }
    return '';
  } catch {
    return '';
  }
}

export const TeacherExamPreview: React.FC<Props> = ({
  exam,
  userUid,
  teacherName,
  isTeacher,
  isFullAdmin,
  isViewerOrAdmin,
  showToast,
}) => {
  const isCreator = exam.createdBy === userUid;
  const isAssignedTeacher = Boolean(exam.teacherUid) && exam.teacherUid === userUid;
  const isOwner = isViewerOrAdmin || isCreator || isAssignedTeacher;
  const canToggleSharing = isFullAdmin || isCreator || isAssignedTeacher;
  const canLoadAttempts = isViewerOrAdmin || isCreator;
  const canSeeAnswers = isOwner || exam.shareAnswersWithTeachers === true;

  const [shareAnswers, setShareAnswers] = useState<boolean>(exam.shareAnswersWithTeachers === true);
  const [savingShare, setSavingShare] = useState(false);
  const [attempts, setAttempts] = useState<ExamAttempt[]>([]);
  const [teacherViews, setTeacherViews] = useState<ExamTeacherView[]>([]);
  const [loadingStats, setLoadingStats] = useState<boolean>(isOwner);
  const [showViewersList, setShowViewersList] = useState(false);
  const [qrOpen, setQrOpen] = useState(false);

  useEffect(() => {
    setShareAnswers(exam.shareAnswersWithTeachers === true);
  }, [exam.id, exam.shareAnswersWithTeachers]);

  // Record deduplicated teacher view for non-owner teachers viewing another teacher's exam
  useEffect(() => {
    if (isOwner || !isTeacher || !exam.id || !exam.createdBy || !userUid) return;
    let active = true;
    const viewDocId = makeSafeId(`${exam.id}_${userUid}`);
    const payload: Record<string, unknown> = {
      examId: exam.id,
      examCreatedBy: exam.createdBy,
      teacherUid: userUid,
      teacherName: (teacherName || 'معلم').trim().slice(0, 120) || 'معلم',
      viewedAt: serverTimestamp(),
    };
    if (exam.teacherUid) {
      payload.examTeacherUid = exam.teacherUid;
    }
    setDoc(doc(db, 'examTeacherViews', viewDocId), payload)
      .then(() => {
        if (active) recordFirestoreUsage('writes', 1, 'examTeacherViews');
      })
      .catch(() => {
        // Non-blocking: view telemetry should never interrupt previewing an exam
      });
    return () => {
      active = false;
    };
  }, [isOwner, isTeacher, exam.id, exam.createdBy, exam.teacherUid, userUid, teacherName]);

  // Load owner analytics: student attempts + other teachers who viewed the exam
  useEffect(() => {
    if (!isOwner) {
      setLoadingStats(false);
      return;
    }
    let active = true;
    setLoadingStats(true);

    (async () => {
      const tasks: Promise<void>[] = [];

      if (canLoadAttempts) {
        tasks.push(
          (async () => {
            try {
              const q = isViewerOrAdmin
                ? query(collection(db, 'attempts'), where('examId', '==', exam.id), limit(300))
                : query(
                    collection(db, 'attempts'),
                    where('examId', '==', exam.id),
                    where('examCreatedBy', '==', userUid),
                    limit(300),
                  );
              const snap = await getDocs(q);
              recordFirestoreUsage('reads', snap.size || 1, 'attempts_teacher_preview');
              if (!active) return;
              const rows: ExamAttempt[] = snap.docs.map((d) => ({
                id: d.id,
                ...(d.data() as Omit<ExamAttempt, 'id'>),
              }));
              setAttempts(rows);
            } catch {
              if (active) setAttempts([]);
            }
          })(),
        );
      } else {
        setAttempts([]);
      }

      tasks.push(
        (async () => {
          try {
            const q = isViewerOrAdmin
              ? query(collection(db, 'examTeacherViews'), where('examId', '==', exam.id), limit(200))
              : isCreator
                ? query(
                    collection(db, 'examTeacherViews'),
                    where('examId', '==', exam.id),
                    where('examCreatedBy', '==', userUid),
                    limit(200),
                  )
                : query(
                    collection(db, 'examTeacherViews'),
                    where('examId', '==', exam.id),
                    where('examTeacherUid', '==', userUid),
                    limit(200),
                  );
            const snap = await getDocs(q);
            recordFirestoreUsage('reads', snap.size || 1, 'examTeacherViews_read');
            if (!active) return;
            const rows: ExamTeacherView[] = snap.docs
              .map((d) => ({
                id: d.id,
                ...(d.data() as Omit<ExamTeacherView, 'id'>),
              }))
              .filter((v) => v.teacherUid !== exam.createdBy && (!exam.teacherUid || v.teacherUid !== exam.teacherUid));
            setTeacherViews(rows);
          } catch {
            if (active) setTeacherViews([]);
          }
        })(),
      );

      await Promise.all(tasks);
      if (active) setLoadingStats(false);
    })();

    return () => {
      active = false;
    };
  }, [isOwner, canLoadAttempts, isViewerOrAdmin, isCreator, exam.id, exam.createdBy, exam.teacherUid, userUid]);

  const analytics = useMemo(() => {
    const uniqueStudents = new Set(attempts.map((a) => a.uid)).size;
    const byQuestion = new Map<string, {answered: number; correct: number; pending: number}>();
    let totalAnsweredItems = 0;
    let totalCorrectItems = 0;

    for (const a of attempts) {
      for (const it of a.items || []) {
        const prev = byQuestion.get(it.questionId) ?? {answered: 0, correct: 0, pending: 0};
        if (it.source === 'pending') {
          prev.pending += 1;
        } else {
          prev.answered += 1;
          totalAnsweredItems += 1;
          if (it.isCorrect) {
            prev.correct += 1;
            totalCorrectItems += 1;
          }
        }
        byQuestion.set(it.questionId, prev);
      }
    }

    const overallAccuracy =
      totalAnsweredItems > 0 ? Math.round((totalCorrectItems / totalAnsweredItems) * 100) : null;

    return {
      uniqueStudents,
      totalAttempts: attempts.length,
      byQuestion,
      overallAccuracy,
    };
  }, [attempts]);

  const handleToggleShareAnswers = async () => {
    if (!canToggleSharing || savingShare) return;
    const nextVal = !shareAnswers;
    setShareAnswers(nextVal);
    setSavingShare(true);
    try {
      await updateDoc(doc(db, 'exams', makeSafeId(exam.id)), {
        shareAnswersWithTeachers: nextVal,
        updatedAt: serverTimestamp(),
      });
      recordFirestoreUsage('writes', 1, 'exams_share_answers');
      showToast(
        nextVal
          ? 'أصبحت الإجابات النموذجية ظاهرة للمعلمين الآخرين.'
          : 'تم إخفاء الإجابات النموذجية عن المعلمين الآخرين.',
        'success',
      );
    } catch {
      setShareAnswers(!nextVal);
      showToast('تعذر تحديث إعداد مشاركة الإجابات حاليًا.', 'error');
    } finally {
      setSavingShare(false);
    }
  };

  const renderOptions = (q: ExamQuestion) => {
    const opts =
      q.type === 'true_false'
        ? q.options.length > 0
          ? q.options
          : ['صح', 'خطأ']
        : q.options;
    if (!opts.length) return null;

    return (
      <div className={q.type === 'true_false' ? 'grid grid-cols-1 sm:grid-cols-2 gap-2.5' : 'space-y-2'}>
        {opts.map((opt, idx) => {
          const isCorrectOpt = canSeeAnswers && (q.type === 'mcq' || q.type === 'true_false') && isMatchingOption(opt, q.correctAnswer);
          return (
            <div
              key={`${q.id}_opt_${idx}`}
              className={`flex items-center justify-between gap-2.5 rounded-lg border px-3.5 py-2.5 text-sm ${
                isCorrectOpt
                  ? 'border-emerald-500 bg-emerald-50/70 dark:border-emerald-600 dark:bg-emerald-950/30 text-emerald-950 dark:text-emerald-100 font-semibold'
                  : 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 text-slate-800 dark:text-slate-200'
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold text-slate-600 dark:text-slate-300 tabular-nums">
                  {idx + 1}
                </span>
                <span className="break-words">{opt}</span>
              </div>
              {isCorrectOpt && (
                <span className="inline-flex items-center gap-1 text-xs font-bold text-emerald-700 dark:text-emerald-400 shrink-0 whitespace-nowrap">
                  <CheckCircle2 className="w-4 h-4" />
                  صحيحة
                </span>
              )}
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <main className="mx-auto max-w-4xl px-4 py-6 sm:py-8 space-y-6">
      {/* Top Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          to="/exams"
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-600 dark:text-slate-300 hover:text-[#0B57D0] dark:hover:text-blue-400 whitespace-nowrap shrink-0"
        >
          <ArrowRight className="w-4 h-4" />
          العودة لقائمة الامتحانات
        </Link>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setQrOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:border-[#0B57D0] hover:text-[#0B57D0] transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <QrCode className="w-4 h-4" />
            مشاركة QR
          </button>
          {canToggleSharing && (
            <Link
              to="/admin?tab=exams"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:border-[#0B57D0] hover:text-[#0B57D0] transition-colors whitespace-nowrap shrink-0"
            >
              <Pencil className="w-3.5 h-3.5" />
              إدارة الامتحانات
            </Link>
          )}
        </div>
      </div>

      {/* Exam Header */}
      <header className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-slate-500 dark:text-slate-400">
          <span>
            {getExamTypeLabel(exam.examType)} · {exam.subject} · {getGradeName(exam.gradeId)}
            {exam.teacherName ? ` · أ/ ${exam.teacherName}` : ''}
          </span>
          <span className="inline-flex items-center gap-1 text-slate-700 dark:text-slate-200">
            <BookOpen className="w-3.5 h-3.5 text-[#0B57D0] dark:text-blue-400" />
            وضع عرض المعلم
          </span>
        </div>

        <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white leading-snug break-words">
          {exam.title}
        </h1>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-300 tabular-nums">
          <span className="inline-flex items-center gap-1">
            <Clock className="w-3.5 h-3.5" />
            {exam.durationMinutes} دقيقة
          </span>
          <span>{exam.questions.length} سؤال</span>
          <span>{exam.totalMarks} درجة</span>
          <span className={exam.isPublished ? 'text-emerald-700 dark:text-emerald-400 font-semibold' : 'text-amber-700 dark:text-amber-400 font-semibold'}>
            {exam.isPublished ? 'منشور للطلاب' : 'مسودة غير منشورة'}
          </span>
        </div>
      </header>

      {/* Owner Summary Strip & Sharing Toggle */}
      {isOwner ? (
        <section className="space-y-3">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-1">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500 dark:text-slate-400">
                <Users className="w-3.5 h-3.5 text-[#0B57D0] dark:text-blue-400 shrink-0" />
                <span>طلاب دخلوا الامتحان</span>
              </div>
              {loadingStats ? (
                <div className="h-7 w-16 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" />
              ) : !canLoadAttempts ? (
                <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 pt-1">
                  متاح لمنشئ الامتحان والإدارة
                </p>
              ) : (
                <>
                  <div className="text-2xl font-extrabold text-slate-900 dark:text-white tabular-nums">
                    {analytics.uniqueStudents}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                    {analytics.totalAttempts} محاولة مسجّلة
                  </div>
                </>
              )}
            </div>

            <button
              type="button"
              onClick={() => teacherViews.length > 0 && setShowViewersList((v) => !v)}
              className={`rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-1 text-right transition-colors ${
                teacherViews.length > 0 ? 'hover:border-[#0B57D0] cursor-pointer' : 'cursor-default'
              }`}
            >
              <div className="flex items-center justify-between gap-1 text-xs font-semibold text-slate-500 dark:text-slate-400">
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  <Eye className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                  <span className="truncate">معلمون غيرك شاهدوه</span>
                </span>
                {teacherViews.length > 0 &&
                  (showViewersList ? (
                    <ChevronUp className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                  ))}
              </div>
              {loadingStats ? (
                <div className="h-7 w-14 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" />
              ) : (
                <>
                  <div className="text-2xl font-extrabold text-slate-900 dark:text-white tabular-nums">
                    {teacherViews.length}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    {teacherViews.length > 0 ? 'اضغط لعرض الأسماء' : 'لا توجد مشاهدات بعد'}
                  </div>
                </>
              )}
            </button>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-1">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500 dark:text-slate-400">
                <BarChart3 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span>متوسط الدقة العام</span>
              </div>
              {loadingStats ? (
                <div className="h-7 w-16 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" />
              ) : !canLoadAttempts ? (
                <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 pt-1">
                  —
                </p>
              ) : (
                <>
                  <div className="text-2xl font-extrabold text-slate-900 dark:text-white tabular-nums">
                    {analytics.overallAccuracy !== null ? `${analytics.overallAccuracy}%` : '—'}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    {analytics.overallAccuracy !== null ? 'للأسئلة المصحّحة' : 'بانتظار حلول الطلاب'}
                  </div>
                </>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-1">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500 dark:text-slate-400">
                <BookOpen className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
                <span>الأسئلة والدرجات</span>
              </div>
              <div className="text-2xl font-extrabold text-slate-900 dark:text-white tabular-nums">
                {exam.questions.length}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                إجمالي {exam.totalMarks} درجة
              </div>
            </div>
          </div>

          {/* Expandable list of other teachers who viewed this exam */}
          {showViewersList && teacherViews.length > 0 && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2">
              <div className="text-xs font-bold text-slate-700 dark:text-slate-200">
                المعلمون الذين شاهدوا هذا الامتحان ({teacherViews.length})
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {teacherViews.map((v) => (
                  <div
                    key={v.id}
                    className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 dark:bg-slate-800/60 px-3 py-2 text-xs"
                  >
                    <span className="font-semibold text-slate-800 dark:text-slate-100 truncate">
                      أ/ {v.teacherName}
                    </span>
                    <span className="text-slate-500 dark:text-slate-400 shrink-0 tabular-nums">
                      {formatViewDate(v.viewedAt)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Share Answers with Other Teachers Toggle */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3.5">
            <div className="flex items-center gap-2.5 min-w-0">
              {shareAnswers ? (
                <Eye className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              ) : (
                <EyeOff className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0" />
              )}
              <div className="min-w-0">
                <div className="text-sm font-bold text-slate-900 dark:text-white">
                  إظهار الإجابات النموذجية للمعلمين الآخرين
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  {shareAnswers
                    ? 'يمكن لأي معلم آخر يفتح هذا الامتحان رؤية الأسئلة مع الإجابات النموذجية.'
                    : 'المعلمون الآخرون يشاهدون الأسئلة فقط بدون الإجابات النموذجية.'}
                </div>
              </div>
            </div>
            {canToggleSharing && (
              <button
                type="button"
                disabled={savingShare}
                onClick={() => void handleToggleShareAnswers()}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-60 ${
                  shareAnswers
                    ? 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                    : 'border-slate-300 bg-slate-50 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
                }`}
              >
                {shareAnswers ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                {savingShare ? 'جاري الحفظ...' : shareAnswers ? 'ظاهرة للمعلمين' : 'مخفية عن المعلمين'}
              </button>
            )}
          </div>
        </section>
      ) : (
        <section
          className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-xs sm:text-sm ${
            canSeeAnswers
              ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200'
              : 'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-800 dark:bg-slate-900/70 dark:text-slate-300'
          }`}
        >
          {canSeeAnswers ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
          ) : (
            <Lock className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0 mt-0.5" />
          )}
          <p className="leading-relaxed">
            {canSeeAnswers
              ? 'صاحب الامتحان أتاح الإجابات النموذجية للمعلمين — تظهر أسفل كل سؤال.'
              : 'تصفح الأسئلة فقط: الإجابات النموذجية غير مُتاحة للمعلمين الآخرين من إعدادات صاحب الامتحان.'}
          </p>
        </section>
      )}

      {/* Questions List */}
      <section className="space-y-4">
        {exam.questions.map((q, index) => {
          const stat = analytics.byQuestion.get(q.id);
          const answeredCount = stat?.answered ?? 0;
          const correctCount = stat?.correct ?? 0;
          const pendingCount = stat?.pending ?? 0;
          const pctCorrect = answeredCount > 0 ? Math.round((correctCount / answeredCount) * 100) : null;

          return (
            <article
              key={q.id || `q_${index}`}
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                  <span className="font-extrabold text-slate-900 dark:text-white text-sm tabular-nums">
                    سؤال {index + 1}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{QUESTION_TYPE_LABELS[q.type] || q.type}</span>
                  {q.section && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{q.section}</span>
                    </>
                  )}
                </div>
                <span className="text-xs font-bold text-[#0B57D0] dark:text-blue-400 tabular-nums shrink-0 whitespace-nowrap">
                  {q.marks} {q.marks === 1 ? 'درجة' : 'درجات'}
                </span>
              </div>

              <h2 className="text-base font-bold text-slate-900 dark:text-white leading-relaxed whitespace-pre-wrap break-words">
                {q.prompt}
              </h2>

              {renderOptions(q)}

              {/* Model Answer (owner always sees; other teachers only if owner enabled shareAnswersWithTeachers) */}
              {canSeeAnswers && (
                <div className="rounded-lg border border-emerald-200 dark:border-emerald-900/70 bg-emerald-50/60 dark:bg-emerald-950/25 p-3.5 space-y-1.5">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-emerald-800 dark:text-emerald-300">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    الإجابة النموذجية
                  </div>
                  <p className="text-sm text-emerald-950 dark:text-emerald-100 leading-relaxed whitespace-pre-wrap break-words">
                    {q.correctAnswer?.trim()
                      ? q.correctAnswer
                      : 'لم تُضَف إجابة نموذجية لهذا السؤال بعد.'}
                  </p>
                  {q.explanation?.trim() && (
                    <p className="pt-1 text-xs text-slate-700 dark:text-slate-300 leading-relaxed border-t border-emerald-200/70 dark:border-emerald-900/50">
                      <span className="font-bold">توضيح: </span>
                      {q.explanation}
                    </p>
                  )}
                </div>
              )}

              {/* Per-question accuracy percentage (owner & admins only) */}
              {isOwner && canLoadAttempts && (
                <div className="pt-1 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-slate-600 dark:text-slate-300 inline-flex items-center gap-1.5">
                      <BarChart3 className="w-3.5 h-3.5 text-slate-400" />
                      نسبة من أجابوا صح
                    </span>
                    {loadingStats ? (
                      <span className="text-slate-400">جاري الحساب...</span>
                    ) : pctCorrect !== null ? (
                      <span className="font-bold text-slate-900 dark:text-white tabular-nums">
                        {pctCorrect}% ({correctCount} من {answeredCount})
                        {pendingCount > 0 ? ` · ${pendingCount} قيد التصحيح` : ''}
                      </span>
                    ) : pendingCount > 0 ? (
                      <span className="text-amber-700 dark:text-amber-400 font-semibold tabular-nums">
                        {pendingCount} محاولة قيد التصحيح
                      </span>
                    ) : (
                      <span className="text-slate-500 dark:text-slate-400">
                        لا توجد محاولات طلابية بعد
                      </span>
                    )}
                  </div>
                  {pctCorrect !== null && (
                    <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                      <div
                        className={`h-full rounded-full transition-all ${
                          pctCorrect >= 70
                            ? 'bg-emerald-600 dark:bg-emerald-500'
                            : pctCorrect >= 40
                              ? 'bg-amber-500'
                              : 'bg-red-500'
                        }`}
                        style={{width: `${Math.max(2, pctCorrect)}%`}}
                      />
                    </div>
                  )}
                </div>
              )}
            </article>
          );
        })}
      </section>

      {qrOpen && (
        <QrShareModal
          url={`${window.location.origin}/exams/${encodeURIComponent(exam.id)}`}
          title={exam.title}
          subtitle={`${getExamTypeLabel(exam.examType)} · ${exam.subject} · ${getGradeName(exam.gradeId)}`}
          onClose={() => setQrOpen(false)}
        />
      )}
    </main>
  );
};
