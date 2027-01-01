import React, {useEffect, useMemo, useState} from 'react';
import {Link, useSearchParams} from 'react-router-dom';
import {useVisibleInterval} from '../../hooks/useVisibleInterval';
import {
  CheckCircle2,
  Clock,
  ExternalLink,
  Eye,
  Lock,
  Radio,
  RotateCcw,
  Search,
  Timer,
  Trash2,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import {
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  query,
  where,
} from 'firebase/firestore';
import {AdminMessageButton} from '../../components/AdminMessageButton';
import {db, makeSafeId} from '../../lib/firebase';
import {useApp} from '../../contexts/AppContext';
import {
  getGradeName,
  getGradeShort,
  type Exam,
  type ExamAttempt,
  type StudentProfile,
  type TimestampLike,
} from '../../types';
import {formatArabicDate} from '../../utils/arabic';

interface ExamOpenDoc {
  id: string;
  uid: string;
  examId: string;
  durationMinutes: number;
  openedAtMs: number;
}

interface ExamDraftDoc {
  id: string;
  uid: string;
  examId: string;
  answers: Record<string, string>;
  updatedAt?: TimestampLike | null;
}

type MonitorRowStatus = 'finished' | 'in_progress' | 'left_without_submit' | 'not_entered';
type MonitorFilter = 'all' | MonitorRowStatus;

interface Props {
  exams: Exam[];
  students: StudentProfile[];
  isFullAdmin: boolean;
  isTeacher?: boolean;
  userUid?: string;
  onAudit: (action: string, targetType: string, targetId: string, details: string) => Promise<void>;
  onRefresh?: () => Promise<void> | void;
  showToast: (text: string, tone?: 'info' | 'success' | 'error') => void;
}

function formatDurationCompact(sec: number): string {
  const safe = Math.max(0, Math.round(sec));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (h > 0) return `${h}:${pad(m)}:${pad(s)}`;
  return `${pad(m)}:${pad(s)}`;
}

function formatWindowShort(ms?: number): string {
  if (!ms) return '—';
  return new Date(ms).toLocaleString('ar-EG', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const d = Math.floor(totalSec / 86400);
  const h = Math.floor((totalSec % 86400) / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return d > 0 ? `${d}ي ${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(h)}:${pad(m)}:${pad(s)}`;
}

export const AdminMonitorTab: React.FC<Props> = ({
  exams,
  students,
  isFullAdmin,
  isTeacher = false,
  userUid = '',
  onAudit,
  onRefresh,
  showToast,
}) => {
  const {isViewAsSandbox} = useApp();
  const [searchParams, setSearchParams] = useSearchParams();
  const examParam = searchParams.get('exam');

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [opens, setOpens] = useState<ExamOpenDoc[]>([]);
  const [drafts, setDrafts] = useState<ExamDraftDoc[]>([]);
  const [examAttempts, setExamAttempts] = useState<ExamAttempt[]>([]);
  const [loading, setLoading] = useState(false);

  const [filter, setFilter] = useState<MonitorFilter>('all');
  const [searchText, setSearchText] = useState('');
  const [confirmResetUid, setConfirmResetUid] = useState<string | null>(null);
  const [resettingUid, setResettingUid] = useState<string | null>(null);
  const [confirmDeleteExam, setConfirmDeleteExam] = useState(false);
  const [deletingExam, setDeletingExam] = useState(false);
  const [reviewAttempt, setReviewAttempt] = useState<ExamAttempt | null>(null);
  const [reviewDraft, setReviewDraft] = useState<{
    studentName: string;
    answers: Record<string, string>;
    answeredCount: number;
  } | null>(null);

  // Order timed exams: live first, then upcoming, then ended; also allow monitoring any exam
  const orderedTimedExams = useMemo(() => {
    const timed = exams.filter((e) => e.examType === 'timed');
    return timed.sort((a, b) => {
      const aLive =
        (a.availableFromMs ?? 0) <= nowMs && (a.availableUntilMs ?? 0) > nowMs ? 0 : (a.availableFromMs ?? 0) > nowMs ? 1 : 2;
      const bLive =
        (b.availableFromMs ?? 0) <= nowMs && (b.availableUntilMs ?? 0) > nowMs ? 0 : (b.availableFromMs ?? 0) > nowMs ? 1 : 2;
      if (aLive !== bLive) return aLive - bLive;
      return (b.availableFromMs ?? 0) - (a.availableFromMs ?? 0);
    });
  }, [exams, nowMs]);

  const selectableExams = orderedTimedExams.length > 0 ? orderedTimedExams : exams;

  const selectedExamId = useMemo(() => {
    if (examParam && exams.some((e) => e.id === examParam)) return examParam;
    return selectableExams[0]?.id ?? '';
  }, [examParam, exams, selectableExams]);

  const selectedExam = useMemo(
    () => exams.find((e) => e.id === selectedExamId) || null,
    [exams, selectedExamId],
  );

  const handleSelectExam = (id: string) => {
    const sp = new URLSearchParams(searchParams);
    sp.set('tab', 'monitor');
    if (id) sp.set('exam', id);
    else sp.delete('exam');
    setSearchParams(sp, {replace: true});
    setConfirmResetUid(null);
    setConfirmDeleteExam(false);
    setReviewAttempt(null);
    setReviewDraft(null);
  };

  // Live 1-second clock tick for countdowns and remaining times (pauses in background)
  useVisibleInterval(() => setNowMs(Date.now()), 1000);

  // Real-time listeners scoped strictly to the selected exam (low quota!)
  useEffect(() => {
    if (!selectedExamId) {
      setOpens([]);
      setDrafts([]);
      setExamAttempts([]);
      return;
    }

    setLoading(true);
    let doneCount = 0;
    const markDone = () => {
      doneCount += 1;
      if (doneCount >= 3) setLoading(false);
    };

    const unsubOpens = onSnapshot(
      query(collection(db, 'examOpens'), where('examId', '==', selectedExamId), limit(250)),
      (snap) => {
        setOpens(snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<ExamOpenDoc, 'id'>)})));
        markDone();
      },
      () => markDone(),
    );

    const unsubDrafts = onSnapshot(
      query(collection(db, 'examDrafts'), where('examId', '==', selectedExamId), limit(250)),
      (snap) => {
        setDrafts(snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<ExamDraftDoc, 'id'>)})));
        markDone();
      },
      () => markDone(),
    );

    const unsubAttempts = onSnapshot(
      query(collection(db, 'attempts'), where('examId', '==', selectedExamId), limit(250)),
      (snap) => {
        setExamAttempts(snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<ExamAttempt, 'id'>)})));
        markDone();
      },
      () => markDone(),
    );

    return () => {
      unsubOpens();
      unsubDrafts();
      unsubAttempts();
    };
  }, [selectedExamId]);

  // Build unified live roster for the selected exam's grade + any student who opened/attempted it
  const rows = useMemo(() => {
    if (!selectedExam) return [];

    const gradeStudents = students.filter((s) => Number(s.gradeId) === Number(selectedExam.gradeId));
    const openMap = new Map<string, ExamOpenDoc>();
    for (const o of opens) openMap.set(o.uid, o);

    const draftMap = new Map<string, ExamDraftDoc>();
    for (const d of drafts) draftMap.set(d.uid, d);

    // Keep latest attempt per student UID
    const attemptMap = new Map<string, ExamAttempt>();
    for (const a of examAttempts) {
      const prev = attemptMap.get(a.uid);
      const prevSec = prev?.submittedAt?.seconds ?? 0;
      const curSec = a.submittedAt?.seconds ?? 0;
      if (!prev || curSec >= prevSec) {
        attemptMap.set(a.uid, a);
      }
    }

    const uids = new Set<string>();
    gradeStudents.forEach((s) => uids.add(s.uid));
    openMap.forEach((_, uid) => uids.add(uid));
    draftMap.forEach((_, uid) => uids.add(uid));
    attemptMap.forEach((_, uid) => uids.add(uid));

    const stuMap = new Map<string, StudentProfile>();
    for (const s of students) stuMap.set(s.uid, s);

    const totalQ = Math.max(1, selectedExam.questionsCount || selectedExam.questions.length || 1);
    const examClosed =
      selectedExam.examType === 'timed' &&
      typeof selectedExam.availableUntilMs === 'number' &&
      nowMs >= selectedExam.availableUntilMs;

    const list = Array.from(uids).map((uid) => {
      const stu = stuMap.get(uid);
      const openDoc = openMap.get(uid) || null;
      const draftDoc = draftMap.get(uid) || null;
      const attempt = attemptMap.get(uid) || null;

      const displayName =
        stu?.displayName || attempt?.studentName || `طالب (${uid.slice(0, 5)})`;
      const answeredFromDraft = draftDoc?.answers
        ? Object.values(draftDoc.answers).filter((v) => String(v || '').trim().length > 0).length
        : 0;
      const answeredFromAttempt = attempt
        ? attempt.items.filter((it) => String(it.studentAnswer || '').trim().length > 0).length
        : 0;
      const answeredCount = attempt ? answeredFromAttempt : answeredFromDraft;

      let status: MonitorRowStatus = 'not_entered';
      let remainingSec: number | null = null;
      let elapsedSec: number | null = null;

      if (attempt) {
        status = 'finished';
        elapsedSec = attempt.durationSeconds;
      } else if (openDoc) {
        const durDeadline = openDoc.openedAtMs + selectedExam.durationMinutes * 60 * 1000;
        const hardDeadline =
          selectedExam.examType === 'timed' && typeof selectedExam.availableUntilMs === 'number'
            ? Math.min(durDeadline, selectedExam.availableUntilMs)
            : durDeadline;
        remainingSec = Math.round((hardDeadline - nowMs) / 1000);
        elapsedSec = Math.max(0, Math.round((nowMs - openDoc.openedAtMs) / 1000));
        if (remainingSec > 0 && !examClosed) {
          status = 'in_progress';
        } else {
          status = 'left_without_submit';
        }
      }

      return {
        uid,
        displayName,
        school: stu?.school || '',
        phone: stu?.phone || '',
        status,
        answeredCount,
        totalQ,
        progressPct: Math.min(100, Math.round((answeredCount / totalQ) * 100)),
        openDoc,
        draftDoc,
        attempt,
        remainingSec,
        elapsedSec,
      };
    });

    const rank: Record<MonitorRowStatus, number> = {
      in_progress: 0,
      left_without_submit: 1,
      finished: 2,
      not_entered: 3,
    };

    return list.sort((a, b) => {
      if (rank[a.status] !== rank[b.status]) return rank[a.status] - rank[b.status];
      if (a.status === 'finished' && b.status === 'finished') {
        return (b.attempt?.percentage ?? 0) - (a.attempt?.percentage ?? 0);
      }
      return a.displayName.localeCompare(b.displayName, 'ar');
    });
  }, [selectedExam, students, opens, drafts, examAttempts, nowMs]);

  const counts = useMemo(() => {
    const c = {
      total: rows.length,
      in_progress: 0,
      finished: 0,
      left_without_submit: 0,
      not_entered: 0,
    };
    for (const r of rows) {
      c[r.status] += 1;
    }
    return c;
  }, [rows]);

  const filteredRows = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return rows.filter((r) => {
      if (filter !== 'all' && r.status !== filter) return false;
      if (q) {
        const hay = `${r.displayName} ${r.school} ${r.phone}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [rows, filter, searchText]);

  // Allow student who entered by mistake / exited without submitting to re-enter
  const handleAllowReentry = async (uid: string, studentName: string, openDocId?: string) => {
    if (!isFullAdmin || !selectedExam) return;
    if (isViewAsSandbox) {
      showToast('وضع المحاكاة (حساب جديد): لا يتم حفظ أي تغييرات عند الخروج.', 'info');
      return;
    }
    setResettingUid(uid);
    try {
      const targetId = openDocId || makeSafeId(`${uid}_${selectedExam.id}`);
      await deleteDoc(doc(db, 'examOpens', targetId));
      await onAudit(
        'reset_timed_exam_entry',
        'exam_open',
        targetId,
        `السماح للطالب "${studentName}" بإعادة الدخول لامتحان "${selectedExam.title}"`,
      );
      setConfirmResetUid(null);
      showToast(`تم السماح للطالب «${studentName}» بالدخول مجددًا`, 'success');
    } catch (err) {
      console.error('Failed to reset exam entry:', err);
      showToast('تعذر إعادة فتح الدخول. تأكد من صلاحيات الإدارة.', 'error');
    } finally {
      setResettingUid(null);
    }
  };

  const canDeleteSelectedExam = Boolean(
    selectedExam &&
      (isFullAdmin ||
        (isTeacher &&
          userUid &&
          (selectedExam.createdBy === userUid ||
            (Boolean(selectedExam.teacherUid) && selectedExam.teacherUid === userUid)))),
  );

  const handleDeleteSelectedExam = async () => {
    if (!selectedExam || !canDeleteSelectedExam || deletingExam) return;
    if (isViewAsSandbox) {
      showToast('وضع المحاكاة (حساب جديد): لا يتم حذف أي امتحان عند الخروج.', 'info');
      setConfirmDeleteExam(false);
      return;
    }
    setDeletingExam(true);
    try {
      const targetExamId = selectedExam.id;
      const targetTitle = selectedExam.title;
      await deleteDoc(doc(db, 'exams', makeSafeId(targetExamId)));
      if (isFullAdmin) {
        // Best-effort cleanup of open/draft session markers for this deleted exam
        const cleanupTasks: Array<Promise<unknown>> = [];
        for (const o of opens) {
          cleanupTasks.push(deleteDoc(doc(db, 'examOpens', o.id)));
        }
        for (const d of drafts) {
          cleanupTasks.push(deleteDoc(doc(db, 'examDrafts', d.id)));
        }
        if (cleanupTasks.length > 0) {
          await Promise.allSettled(cleanupTasks);
        }
      }
      await onAudit(
        'delete_exam',
        'exam',
        targetExamId,
        `حذف ${selectedExam.examType === 'timed' ? 'الامتحان المؤقت' : 'الامتحان'} "${targetTitle}" من شاشة المراقبة`,
      );
      setConfirmDeleteExam(false);
      const sp = new URLSearchParams(searchParams);
      sp.set('tab', 'monitor');
      sp.delete('exam');
      setSearchParams(sp, {replace: true});
      showToast('تم حذف الامتحان نهائيًا', 'success');
      await onRefresh?.();
    } catch (err) {
      console.error('Failed to delete timed exam from monitor:', err);
      showToast('تعذر حذف الامتحان. تأكد من صلاحيات الحساب.', 'error');
    } finally {
      setDeletingExam(false);
    }
  };

  if (selectableExams.length === 0) {
    return (
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-12 text-center space-y-3">
        <Radio className="w-8 h-8 text-slate-400 mx-auto" />
        <h2 className="text-base font-bold text-slate-900 dark:text-white">لا توجد امتحانات للمراقبة حاليًا</h2>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          أنشئ امتحانًا من قسم «الامتحانات المؤقتة» داخل تبويب الامتحانات لتبدأ مراقبته مباشرة هنا.
        </p>
      </div>
    );
  }

  const isTimed = selectedExam?.examType === 'timed';
  const examLiveState =
    selectedExam && isTimed && selectedExam.availableFromMs && selectedExam.availableUntilMs
      ? nowMs < selectedExam.availableFromMs
        ? 'upcoming'
        : nowMs >= selectedExam.availableUntilMs
          ? 'ended'
          : 'live'
      : 'open';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Radio className={`w-5 h-5 ${examLiveState === 'live' ? 'text-emerald-600 animate-pulse' : 'text-[#0B57D0]'}`} />
            مراقبة الامتحانات المباشرة
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            تحديث فوري لكل طالب: من دخل، من لم يدخل بعد، كم سؤالًا حل، مراجعة إجابات كل طالب، والسماح بإعادة الدخول لمن خرج بالخطأ.
          </p>
        </div>

        <select
          value={selectedExamId}
          onChange={(e) => handleSelectExam(e.target.value)}
          className="w-full sm:w-auto sm:min-w-[260px] max-w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-900 dark:text-white"
        >
          {orderedTimedExams.length > 0 && (
            <optgroup label="الامتحانات المؤقتة">
              {orderedTimedExams.map((e) => {
                const st =
                  (e.availableFromMs ?? 0) <= nowMs && (e.availableUntilMs ?? 0) > nowMs
                    ? '🟢 جاري الآن'
                    : (e.availableFromMs ?? 0) > nowMs
                      ? '🟡 قادم'
                      : '⚪ انتهى';
                return (
                  <option key={e.id} value={e.id}>
                    {st} — {e.title} ({getGradeShort(e.gradeId)})
                  </option>
                );
              })}
            </optgroup>
          )}
          <optgroup label="باقي الامتحانات">
            {exams
              .filter((e) => e.examType !== 'timed')
              .map((e) => (
                <option key={e.id} value={e.id}>
                  {e.title} ({getGradeShort(e.gradeId)})
                </option>
              ))}
          </optgroup>
        </select>
      </div>

      {/* Selected Exam Status Banner */}
      {selectedExam && (
        <div
          className={`rounded-xl border p-4 flex flex-wrap items-center justify-between gap-4 ${
            examLiveState === 'live'
              ? 'border-emerald-300 bg-emerald-50 dark:border-emerald-800 dark:bg-emerald-950/40'
              : examLiveState === 'upcoming'
                ? 'border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/40'
                : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900'
          }`}
        >
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-base font-extrabold text-slate-900 dark:text-white">{selectedExam.title}</span>
              <span
                className={`rounded px-2 py-0.5 text-[11px] font-bold ${
                  examLiveState === 'live'
                    ? 'bg-emerald-700 text-white'
                    : examLiveState === 'upcoming'
                      ? 'bg-amber-600 text-white'
                      : 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                }`}
              >
                {examLiveState === 'live'
                  ? 'مراقبة نشطة الآن'
                  : examLiveState === 'upcoming'
                    ? 'لم يبدأ بعد'
                    : examLiveState === 'ended'
                      ? 'انتهى موعده'
                      : 'مفتوح'}
              </span>
            </div>
            <div className="text-xs text-slate-600 dark:text-slate-300 flex flex-wrap items-center gap-2">
              <span>{getGradeName(selectedExam.gradeId)}</span>
              <span>·</span>
              <span>{selectedExam.subject}</span>
              <span>·</span>
              <span>{selectedExam.questionsCount} سؤال</span>
              <span>·</span>
              <span>مدة الحل: {selectedExam.durationMinutes} دقيقة</span>
              {isTimed && selectedExam.availableFromMs && selectedExam.availableUntilMs && (
                <>
                  <span>·</span>
                  <span>
                    من {formatWindowShort(selectedExam.availableFromMs)} إلى {formatWindowShort(selectedExam.availableUntilMs)}
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 shrink-0">
            {isTimed && selectedExam.availableFromMs && selectedExam.availableUntilMs && examLiveState !== 'ended' && (
              <div className="rounded-lg bg-white/80 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-center">
                <div className="text-[10px] font-semibold text-slate-500">
                  {examLiveState === 'live' ? 'المتبقي على إغلاق الامتحان' : 'المتبقي على بداية الامتحان'}
                </div>
                <div className="font-mono text-lg font-extrabold tabular-nums text-slate-900 dark:text-white" dir="ltr">
                  {formatCountdown(
                    examLiveState === 'live'
                      ? selectedExam.availableUntilMs - nowMs
                      : selectedExam.availableFromMs - nowMs,
                  )}
                </div>
              </div>
            )}

            {canDeleteSelectedExam && (
              confirmDeleteExam ? (
                <div className="inline-flex items-center gap-1.5 rounded-lg border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/50 px-2.5 py-1.5">
                  <span className="text-[11px] font-bold text-red-800 dark:text-red-200">
                    حذف {isTimed ? 'الامتحان المؤقت' : 'الامتحان'} نهائيًا؟
                  </span>
                  <button
                    type="button"
                    disabled={deletingExam}
                    onClick={() => void handleDeleteSelectedExam()}
                    className="rounded-md bg-red-600 hover:bg-red-700 px-2.5 py-1 text-[11px] font-bold text-white disabled:opacity-60 cursor-pointer"
                  >
                    {deletingExam ? 'جاري الحذف...' : 'تأكيد الحذف'}
                  </button>
                  <button
                    type="button"
                    disabled={deletingExam}
                    onClick={() => setConfirmDeleteExam(false)}
                    className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-[11px] font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                  >
                    إلغاء
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDeleteExam(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 dark:border-red-900/70 bg-white dark:bg-slate-900 hover:bg-red-50 dark:hover:bg-red-950/40 px-3 py-2 text-xs font-bold text-red-600 dark:text-red-400 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{isTimed ? 'حذف الامتحان المؤقت' : 'حذف الامتحان'}</span>
                </button>
              )
            )}
          </div>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-5 gap-2.5 sm:gap-3">
        <div className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 sm:p-4 min-w-0">
          <div className="text-xs text-slate-500 flex items-center gap-1.5">
            <Users className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">إجمالي الطلاب</span>
          </div>
          <div className="text-xl sm:text-2xl font-extrabold font-mono tabular-nums text-slate-900 dark:text-white mt-1">
            {counts.total}
          </div>
        </div>
        <div className="rounded-2xl sm:rounded-xl border border-blue-200 dark:border-blue-900 bg-blue-50/60 dark:bg-blue-950/30 p-3.5 sm:p-4 min-w-0">
          <div className="text-xs text-blue-800 dark:text-blue-300 flex items-center gap-1.5">
            <Timer className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">يحلّون الآن</span>
          </div>
          <div className="text-xl sm:text-2xl font-extrabold font-mono tabular-nums text-[#0B57D0] dark:text-blue-300 mt-1">
            {counts.in_progress}
          </div>
        </div>
        <div className="rounded-2xl sm:rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/60 dark:bg-emerald-950/30 p-3.5 sm:p-4 min-w-0">
          <div className="text-xs text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">أنهوا وسلّموا</span>
          </div>
          <div className="text-xl sm:text-2xl font-extrabold font-mono tabular-nums text-emerald-700 dark:text-emerald-300 mt-1">
            {counts.finished}
          </div>
        </div>
        <div className="rounded-2xl sm:rounded-xl border border-amber-200 dark:border-amber-900 bg-amber-50/60 dark:bg-amber-950/30 p-3.5 sm:p-4 min-w-0">
          <div className="text-xs text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
            <Lock className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">دخلوا ولم يسلّموا</span>
          </div>
          <div className="text-xl sm:text-2xl font-extrabold font-mono tabular-nums text-amber-700 dark:text-amber-300 mt-1">
            {counts.left_without_submit}
          </div>
        </div>
        <div className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 sm:p-4 col-span-2 xl:col-span-1 min-w-0">
          <div className="text-xs text-slate-500 flex items-center gap-1.5">
            <Clock className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">لم يدخلوا بعد</span>
          </div>
          <div className="text-xl sm:text-2xl font-extrabold font-mono tabular-nums text-slate-700 dark:text-slate-300 mt-1">
            {counts.not_entered}
          </div>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-nowrap sm:flex-wrap items-center gap-1.5 p-1 rounded-xl sm:rounded-lg bg-slate-100 dark:bg-slate-900 w-full sm:w-auto overflow-x-auto no-scrollbar">
          {(
            [
              {id: 'all', label: `الكل (${counts.total})`},
              {id: 'in_progress', label: `يحل الآن (${counts.in_progress})`},
              {id: 'finished', label: `أنهى (${counts.finished})`},
              {id: 'left_without_submit', label: `دخل ولم يسلّم (${counts.left_without_submit})`},
              {id: 'not_entered', label: `لم يدخل (${counts.not_entered})`},
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className={`min-h-[36px] shrink-0 rounded-lg sm:rounded-md px-2.5 py-1.5 text-xs font-semibold cursor-pointer whitespace-nowrap ${
                filter === f.id
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-auto sm:min-w-[220px] min-w-0 sm:flex-1 sm:max-w-xs">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="بحث باسم الطالب أو المدرسة..."
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pr-8 pl-3 py-2 text-xs text-slate-900 dark:text-white"
          />
        </div>
      </div>

      {/* Live Student Roster Table */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
        <table className="w-full text-sm text-right">
          <thead>
            <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
              <th className="py-3 px-4">الطالب</th>
              <th className="py-3 px-4">الحالة الحية</th>
              <th className="py-3 px-4">التقدم</th>
              <th className="py-3 px-4">الدرجة</th>
              <th className="py-3 px-4">الوقت</th>
              <th className="py-3 px-4">إجراءات</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {loading && rows.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-8 text-center text-xs text-slate-500">
                  جاري تحميل حالة الطلاب المباشرة...
                </td>
              </tr>
            ) : filteredRows.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-8 text-center text-xs text-slate-500">
                  لا يوجد طلاب مطابقون للبحث أو التصفية الحالية.
                </td>
              </tr>
            ) : (
              filteredRows.map((row) => {
                const confirming = confirmResetUid === row.uid;
                return (
                  <tr key={row.uid} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-1.5">
                        <span className="font-semibold text-slate-900 dark:text-white">{row.displayName}</span>
                        {isFullAdmin && (
                          <AdminMessageButton
                            target={{
                              uid: row.uid,
                              name: row.displayName,
                              gradeId: selectedExam?.gradeId,
                              roleLabel: 'طالب',
                            }}
                          />
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {row.school || '—'}
                        {row.phone ? ` · ${row.phone}` : ''}
                      </div>
                    </td>

                    <td className="py-3 px-4 whitespace-nowrap text-xs font-bold">
                      {row.status === 'finished' && (
                        <span className="inline-flex items-center gap-1 rounded-md bg-emerald-100 px-2 py-1 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          أنهى وسلّم
                        </span>
                      )}
                      {row.status === 'in_progress' && (
                        <span className="inline-flex items-center gap-1 rounded-md bg-blue-100 px-2 py-1 text-blue-800 dark:bg-blue-950/50 dark:text-blue-300">
                          <span className="h-2 w-2 rounded-full bg-blue-600 animate-pulse" />
                          يحل الآن
                        </span>
                      )}
                      {row.status === 'left_without_submit' && (
                        <span className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-2 py-1 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300">
                          <Lock className="w-3.5 h-3.5" />
                          دخل ولم يسلّم
                        </span>
                      )}
                      {row.status === 'not_entered' && (
                        <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-1 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                          <Clock className="w-3.5 h-3.5" />
                          لم يدخل بعد
                        </span>
                      )}
                    </td>

                    <td className="py-3 px-4 min-w-[140px]">
                      {row.status === 'not_entered' ? (
                        <span className="text-xs text-slate-400">—</span>
                      ) : (
                        <div className="space-y-1">
                          <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-700 dark:text-slate-300">
                            <span>
                              {row.answeredCount} / {row.totalQ}
                            </span>
                            <span>{row.progressPct}%</span>
                          </div>
                          <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                            <div
                              className={`h-full rounded-full transition-all ${
                                row.status === 'finished' ? 'bg-emerald-600' : 'bg-[#0B57D0]'
                              }`}
                              style={{width: `${row.progressPct}%`}}
                            />
                          </div>
                        </div>
                      )}
                    </td>

                    <td className="py-3 px-4 font-mono tabular-nums text-xs whitespace-nowrap">
                      {row.attempt ? (
                        <div>
                          <span className="font-bold text-slate-900 dark:text-white">
                            {row.attempt.totalScore} / {row.attempt.maxScore}
                          </span>
                          <span className="mr-1.5 text-[#0B57D0] dark:text-blue-400 font-semibold">
                            ({Math.round(row.attempt.percentage)}%)
                          </span>
                        </div>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>

                    <td className="py-3 px-4 font-mono tabular-nums text-xs whitespace-nowrap">
                      {row.status === 'finished' && row.elapsedSec !== null && (
                        <span className="text-slate-700 dark:text-slate-300">
                          استغرق {formatDurationCompact(row.elapsedSec)}
                        </span>
                      )}
                      {row.status === 'in_progress' && row.remainingSec !== null && (
                        <span className="text-blue-700 dark:text-blue-400 font-semibold">
                          متبقٍ {formatDurationCompact(row.remainingSec)}
                        </span>
                      )}
                      {row.status === 'left_without_submit' && row.openDoc && (
                        <span className="text-amber-700 dark:text-amber-400">
                          دخل {formatWindowShort(row.openDoc.openedAtMs)}
                        </span>
                      )}
                      {row.status === 'not_entered' && <span className="text-slate-400">—</span>}
                    </td>

                    <td className="py-3 px-4 whitespace-nowrap text-xs">
                      <div className="inline-flex items-center gap-1.5">
                        {row.attempt && (
                          <button
                            type="button"
                            onClick={() => setReviewAttempt(row.attempt)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1 font-semibold text-[#0B57D0] dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/30 cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            مراجعة الإجابات
                          </button>
                        )}

                        {!row.attempt && row.draftDoc && row.answeredCount > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              setReviewDraft({
                                studentName: row.displayName,
                                answers: row.draftDoc!.answers,
                                answeredCount: row.answeredCount,
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-md border border-blue-200 dark:border-blue-800 px-2.5 py-1 font-semibold text-blue-700 dark:text-blue-300 hover:bg-blue-50 dark:hover:bg-blue-950/30 cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            معاينة الحل الحالي
                          </button>
                        )}

                        {isFullAdmin && row.openDoc && !row.attempt && (
                          confirming ? (
                            <span className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                disabled={resettingUid === row.uid}
                                onClick={() => void handleAllowReentry(row.uid, row.displayName, row.openDoc?.id)}
                                className="rounded bg-amber-600 px-2 py-1 text-[11px] font-bold text-white hover:bg-amber-700 disabled:opacity-60 cursor-pointer"
                              >
                                تأكيد الفتح
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmResetUid(null)}
                                className="rounded border border-slate-300 dark:border-slate-700 px-1.5 py-1 text-[11px] cursor-pointer"
                              >
                                إلغاء
                              </button>
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmResetUid(row.uid)}
                              className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/40 px-2.5 py-1 font-semibold text-amber-800 dark:text-amber-300 hover:bg-amber-100 cursor-pointer"
                              title="السماح للطالب بالدخول مرة أخرى إذا دخل بالخطأ وخرج"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              السماح بإعادة الدخول
                            </button>
                          )
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Modal: Review Completed Student Attempt */}
      {reviewAttempt && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="w-full max-w-3xl max-h-[88dvh] overscroll-contain flex flex-col rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 px-5 py-3.5">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  مراجعة إجابات: {reviewAttempt.studentName}
                </h3>
                <p className="text-xs text-slate-500 tabular-nums mt-0.5">
                  الدرجة: {reviewAttempt.totalScore} / {reviewAttempt.maxScore} ({Math.round(reviewAttempt.percentage)}%) ·
                  الوقت: {formatDurationCompact(reviewAttempt.durationSeconds)} · {formatArabicDate(reviewAttempt.submittedAt)}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Link
                  to={`/results/${reviewAttempt.id}`}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-semibold text-[#0B57D0] dark:text-blue-400"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  فتح الصفحة الكاملة
                </Link>
                <button
                  type="button"
                  onClick={() => setReviewAttempt(null)}
                  className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-3">
              {reviewAttempt.items.map((it, idx) => (
                <div
                  key={`${it.questionId}_${idx}`}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2 bg-slate-50/40 dark:bg-slate-950/40"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="text-sm font-bold text-slate-900 dark:text-white">
                      {idx + 1}. {it.prompt}
                    </div>
                    <span className="inline-flex items-center gap-1 shrink-0 font-mono text-xs font-bold tabular-nums">
                      {it.source === 'pending' ? (
                        <span className="text-amber-700 dark:text-amber-400">معلّق</span>
                      ) : it.isCorrect ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                      ) : (
                        <XCircle className="w-4 h-4 text-red-600" />
                      )}
                      {it.earnedMarks}/{it.maxMarks}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                    <div>
                      <span className="text-slate-500 block">إجابة الطالب:</span>
                      <span className="font-medium text-slate-900 dark:text-slate-100">
                        {it.studentAnswer || 'لم تتم الإجابة'}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">الإجابة النموذجية:</span>
                      <span className="font-medium text-emerald-700 dark:text-emerald-300">
                        {it.correctAnswer || '—'}
                      </span>
                    </div>
                  </div>
                  {it.feedback && (
                    <div className="text-[11px] text-slate-600 dark:text-slate-400">
                      ملاحظة: {it.feedback}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Modal: Live Draft Preview (Student Still Solving) */}
      {reviewDraft && selectedExam && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="w-full max-w-2xl max-h-[88dvh] overscroll-contain flex flex-col rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 px-5 py-3.5">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  معاينة الحل الحالي: {reviewDraft.studentName}
                </h3>
                <p className="text-xs text-slate-500">
                  أجاب حتى الآن على {reviewDraft.answeredCount} من {selectedExam.questionsCount} سؤال (لم يسلّم بعد)
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReviewDraft(null)}
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-5 space-y-3">
              {selectedExam.questions.map((q, idx) => {
                const ans = (reviewDraft.answers[q.id] || '').trim();
                return (
                  <div
                    key={q.id}
                    className="rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 space-y-1 bg-slate-50/40 dark:bg-slate-950/40"
                  >
                    <div className="text-xs font-bold text-slate-900 dark:text-white">
                      {idx + 1}. {q.prompt}
                    </div>
                    <div className={`text-xs ${ans ? 'text-[#0B57D0] dark:text-blue-300 font-semibold' : 'text-slate-400'}`}>
                      {ans || 'لم يجب بعد'}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
