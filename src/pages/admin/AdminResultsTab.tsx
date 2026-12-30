import React, {useMemo, useState} from 'react';
import {ChevronLeft, ChevronRight, Download, RefreshCw, Search, Sparkles, Trash2, X, Zap} from 'lucide-react';
import {
  collection,
  deleteDoc,
  doc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {db} from '../../lib/firebase';
import {
  EXAM_TYPES,
  getExamTypeLabel,
  getGradeName,
  GRADES,
  type AttemptItem,
  type ExamAttempt,
  type ExamType,
} from '../../types';
import {downloadCsv, formatArabicDate} from '../../utils/arabic';
import {triggerPushToStudents} from '../../utils/browserNotifications';
import {AdminMessageButton} from '../../components/AdminMessageButton';
import {
  computeKeywordMatchHint,
  getEssayErrorLabel,
  isAttemptPendingOrStuck,
  processAttemptEssayGrading,
  syncLeaderboardFromCompletedAttempts,
} from '../../utils/essayGrading';
import {ExamQuestionAnalyticsPanel} from '../../components/ExamQuestionAnalyticsPanel';

interface Props {
  attempts: ExamAttempt[];
  isFullAdmin: boolean;
  showAdminChat?: boolean;
  adminUid: string;
  onRefresh: () => Promise<void>;
  onAudit: (action: string, targetType: string, targetId: string, details: string) => Promise<void>;
  showToast: (text: string, tone?: 'info' | 'success' | 'error') => void;
}

async function syncLeaderboardForStudent(uid: string, fallbackName: string, fallbackGradeId: number) {
  await syncLeaderboardFromCompletedAttempts({uid, fallbackName, fallbackGradeId});
}

export const AdminResultsTab: React.FC<Props> = ({
  attempts,
  isFullAdmin,
  showAdminChat = false,
  adminUid,
  onRefresh,
  onAudit,
  showToast,
}) => {
  const [viewMode, setViewMode] = useState<'results' | 'analytics'>('results');
  const [searchQuery, setSearchQuery] = useState('');
  const [gradeFilter, setGradeFilter] = useState<number | 'all'>('all');
  const [typeFilter, setTypeFilter] = useState<ExamType | 'all'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'manual' | 'late'>('all');
  const [selected, setSelected] = useState<ExamAttempt | null>(null);
  const [editedItems, setEditedItems] = useState<AttemptItem[]>([]);
  const [gradeAuditNote, setGradeAuditNote] = useState('');
  const [sequentialMode, setSequentialMode] = useState(false);
  const [saving, setSaving] = useState(false);
  const [bulkGradingLabel, setBulkGradingLabel] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmModalDelete, setConfirmModalDelete] = useState(false);

  const QUICK_FEEDBACKS = [
    'إجابة ممتازة ومكتملة',
    'ناقصة بعض العناصر الأساسية',
    'راجع صياغة التعليل',
    'إجابة غير صحيحة',
  ];

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return attempts.filter((a) => {
      if (gradeFilter !== 'all' && a.gradeId !== gradeFilter) return false;
      if (typeFilter !== 'all' && a.examType !== typeFilter) return false;
      if (statusFilter === 'pending' && !isAttemptPendingOrStuck(a)) return false;
      if (statusFilter === 'manual' && !a.hasManualGrade) return false;
      if (statusFilter === 'late' && !a.isLate) return false;
      if (q && !`${a.studentName} ${a.examTitle} ${a.subject}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [attempts, searchQuery, gradeFilter, typeFilter, statusFilter]);

  const summary = useMemo(() => {
    const count = filtered.length;
    const completed = filtered.filter((a) => !isAttemptPendingOrStuck(a));
    const avg = completed.length
      ? Math.round(completed.reduce((s, a) => s + a.percentage, 0) / completed.length)
      : 0;
    const pending = filtered.filter(isAttemptPendingOrStuck).length;
    return {count, avg, pending};
  }, [filtered]);

  const exportCsv = () => {
    downloadCsv(
      'نتائج_منصة_المذاكرة.csv',
      ['الطالب', 'الصف', 'الامتحان', 'النوع', 'المادة', 'الدرجة', 'من', 'النسبة %', 'متأخر', 'الحالة', 'التاريخ'],
      filtered.map((a) => [
        a.studentName,
        getGradeName(a.gradeId),
        a.examTitle,
        getExamTypeLabel(a.examType),
        a.subject,
        a.totalScore,
        a.maxScore,
        Math.round(a.percentage),
        a.isLate ? 'نعم' : 'لا',
        a.gradingStatus,
        formatArabicDate(a.submittedAt),
      ]),
    );
    showToast('تم تصدير النتائج بصيغة CSV', 'success');
  };

  const openDetail = (a: ExamAttempt, seq = false) => {
    setSelected(a);
    setSequentialMode(seq);
    setGradeAuditNote('');
    setConfirmModalDelete(false);
    setEditedItems(a.items.map((it) => ({...it})));
  };

  const pendingQueue = useMemo(
    () => filtered.filter(isAttemptPendingOrStuck),
    [filtered],
  );
  const activeQueue = sequentialMode ? pendingQueue : filtered;
  const activeQueueIdx = selected ? activeQueue.findIndex((a) => a.id === selected.id) : -1;

  const navigateQueue = (dir: -1 | 1) => {
    if (activeQueue.length === 0) return;
    const nextIdx = activeQueueIdx < 0 ? 0 : activeQueueIdx + dir;
    if (nextIdx >= 0 && nextIdx < activeQueue.length) {
      openDetail(activeQueue[nextIdx], sequentialMode);
    }
  };

  const saveManualGrades = async () => {
    if (!selected || !isFullAdmin) return;
    setSaving(true);
    try {
      let obj = 0;
      let essay = 0;
      const finalItems = editedItems.map((it) => {
        const capped = Math.max(0, Math.min(it.maxMarks, Number(it.earnedMarks) || 0));
        if (it.type === 'essay') essay += capped;
        else obj += capped;
        const src: 'local' | 'ai' | 'manual' = it.source === 'pending' ? 'manual' : it.source;
        return {
          ...it,
          earnedMarks: capped,
          source: src,
          isCorrect: capped >= it.maxMarks * 0.5,
        };
      });
      const total = Math.round((obj + essay) * 100) / 100;
      const pct = selected.maxScore > 0 ? Math.min(100, Math.round((total / selected.maxScore) * 100)) : 0;

      await updateDoc(doc(db, 'attempts', selected.id), {
        items: finalItems,
        objectiveScore: obj,
        essayScore: essay,
        totalScore: total,
        percentage: pct,
        hasPendingEssay: false,
        hasManualGrade: true,
        gradingStatus: 'manual',
        gradingStartedAtMs: 0,
        gradingNextRetryAtMs: 0,
        gradingLastError: '',
        gradingErrorCode: '',
        updatedAt: serverTimestamp(),
      });

      await syncLeaderboardForStudent(selected.uid, selected.studentName, selected.gradeId);

      const gradeNotifTitle = `تمت مراجعة درجتك في "${selected.examTitle}"`;
      const gradeNotifBody = `درجتك بعد المراجعة اليدوية: ${total} من ${selected.maxScore} (${pct}%).`;
      try {
        await setDoc(doc(collection(db, 'notifications')), {
          target: `user_${selected.uid}`,
          targetUid: selected.uid,
          title: gradeNotifTitle,
          body: gradeNotifBody,
          type: 'manual_grade',
          link: `/results/${selected.id}`,
          createdBy: adminUid,
          createdAt: serverTimestamp(),
        });
      } catch (notifErr) {
        console.warn('Manual grade notification skipped:', notifErr);
      }
      triggerPushToStudents({
        target: 'student',
        targetUid: selected.uid,
        title: gradeNotifTitle,
        body: gradeNotifBody,
        url: `/results/${selected.id}`,
        tag: `grade-${selected.id}-${Date.now()}`,
      });

      const oldTotal = selected.totalScore;
      const reasonSuffix = gradeAuditNote.trim() ? ` · السبب: ${gradeAuditNote.trim().slice(0, 140)}` : '';
      await onAudit(
        'manual_grade',
        'attempt',
        selected.id,
        `تعديل درجة ${selected.studentName}: ${oldTotal} → ${total} من ${selected.maxScore}${reasonSuffix}`,
      );
      showToast('تم حفظ الدرجات وتحديث لوحة الشرف وإشعار الطالب', 'success');
      if (sequentialMode) {
        const nextPending = pendingQueue.find((a) => a.id !== selected.id);
        await onRefresh();
        if (nextPending) {
          openDetail(nextPending, true);
        } else {
          setSelected(null);
          setSequentialMode(false);
          showToast('تم الانتهاء من جميع المحاولات المعلّقة!', 'success');
        }
      } else {
        setSelected(null);
        await onRefresh();
      }
    } catch {
      showToast('تعذر حفظ التعديلات.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const regradeAttemptWithAi = async (a: ExamAttempt) => {
    if (!isFullAdmin) return;
    const hasEssay = a.items.some((it) => it.type === 'essay');
    if (!hasEssay) {
      showToast('هذه المحاولة لا تحتوي على أسئلة مقالية.', 'info');
      return;
    }

    setSaving(true);
    try {
      // Force re-grade all essay items by resetting their source to pending locally for this run
      const resetAttempt: ExamAttempt = {
        ...a,
        items: a.items.map((it) => (it.type === 'essay' ? {...it, source: 'pending' as const} : it)),
        hasPendingEssay: true,
        hasManualGrade: false,
      };
      const res = await processAttemptEssayGrading({
        attempt: resetAttempt,
        actorUid: adminUid,
        isManualTrigger: true,
      });

      if (res.status === 'graded') {
        await onAudit('ai_regrade', 'attempt', a.id, `إعادة تصحيح ذكي لمحاولة ${a.studentName} (${res.totalScore}/${a.maxScore})`);
        showToast('تم إعادة التصحيح بالكامل وتحديث لوحة الشرف وإخراجها من قائمة الانتظار.', 'success');
        setSelected(null);
      } else if (res.status === 'partial') {
        showToast(`تم تصحيح جزء من الأسئلة، وتبقى ${res.remainingPendingCount} سؤال في الانتظار.`, 'info');
      } else {
        showToast(res.errorMessage || 'تعذر إعادة التصحيح الآن — تمت جدولة محاولة تلقائية لاحقًا.', 'error');
      }
      await onRefresh();
    } catch {
      showToast('تعذر الاتصال بخدمة الذكاء الاصطناعي.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const regradeAllPendingWithAi = async () => {
    if (!isFullAdmin || pendingQueue.length === 0 || bulkGradingLabel) return;
    let completed = 0;
    let failed = 0;
    const queueSnapshot = [...pendingQueue];
    for (let i = 0; i < queueSnapshot.length; i++) {
      const att = queueSnapshot[i];
      setBulkGradingLabel(`${i + 1}/${queueSnapshot.length}`);
      try {
        const res = await processAttemptEssayGrading({
          attempt: att,
          actorUid: adminUid,
          isManualTrigger: true,
        });
        if (res.status === 'graded') {
          completed += 1;
          await setDoc(doc(collection(db, 'notifications')), {
            target: `user_${att.uid}`,
            targetUid: att.uid,
            title: 'اكتمل تصحيح الأسئلة المقالية',
            body: `تم تصحيح امتحان "${att.examTitle}" ودرجتك ${res.totalScore} من ${att.maxScore}.`,
            type: 'ai_graded',
            link: `/results/${att.id}`,
            createdBy: adminUid,
            createdAt: serverTimestamp(),
          }).catch(() => {});
        } else {
          failed += 1;
        }
      } catch {
        failed += 1;
      }
    }
    setBulkGradingLabel(null);
    await onAudit('bulk_ai_regrade', 'attempts', 'pending_queue', `إعادة تصحيح جماعي: نجح ${completed}، تعثّر ${failed}`);
    showToast(
      `انتهى التصحيح الجماعي: اكتمل ${completed} محاولة وخرجت من قائمة الانتظار${failed > 0 ? `، وتبقى ${failed} قيد المراجعة` : ''}.`,
      failed > 0 ? 'info' : 'success',
    );
    await onRefresh();
  };

  const handleDeleteAttempt = async (a: ExamAttempt) => {
    if (!isFullAdmin) return;
    setSaving(true);
    try {
      await deleteDoc(doc(db, 'attempts', a.id));
      await syncLeaderboardForStudent(a.uid, a.studentName, a.gradeId);
      setConfirmDeleteId(null);
      if (selected?.id === a.id) setSelected(null);
      await onAudit('delete_attempt', 'attempt', a.id, `حذف محاولة ${a.studentName} في "${a.examTitle}"`);
      showToast('تم حذف المحاولة وتحديث لوحة الشرف', 'info');
      await onRefresh();
    } catch {
      showToast('تعذر حذف المحاولة.', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Sub-view Switcher */}
      <div className="inline-flex items-center gap-1 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-900 p-1">
        <button
          type="button"
          onClick={() => setViewMode('results')}
          className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
            viewMode === 'results'
              ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          النتائج الفردية ({filtered.length})
        </button>
        <button
          type="button"
          onClick={() => setViewMode('analytics')}
          className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
            viewMode === 'analytics'
              ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          تحليل أصعب الأسئلة
        </button>
      </div>

      {viewMode === 'analytics' ? (
        <ExamQuestionAnalyticsPanel attempts={attempts} showToast={showToast} />
      ) : (
        <>
      {/* Filters & Export */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto sm:flex-1 min-w-0">
          <div className="relative w-full sm:w-auto sm:flex-1 sm:min-w-[180px] min-w-0">
            <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="بحث باسم الطالب أو الامتحان أو المادة..."
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pr-9 pl-3 py-2 text-xs text-slate-900 dark:text-white"
            />
          </div>

          <select
            value={gradeFilter}
            onChange={(e) => setGradeFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold"
          >
            <option value="all">كل الصفوف</option>
            {GRADES.map((g) => (
              <option key={g.id} value={g.id}>{g.name}</option>
            ))}
          </select>

          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as ExamType | 'all')}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold"
          >
            <option value="all">كل الأنواع</option>
            {EXAM_TYPES.map((t) => (
              <option key={t.id} value={t.id}>{t.label}</option>
            ))}
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | 'pending' | 'manual' | 'late')}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold"
          >
            <option value="all">كل الحالات</option>
            <option value="pending">محتاجة مراجعة (معلّقة)</option>
            <option value="manual">مراجَعة يدويًا</option>
            <option value="late">متأخرة</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isFullAdmin && pendingQueue.length > 0 && (
            <>
              <button
                type="button"
                disabled={Boolean(bulkGradingLabel) || saving}
                onClick={() => void regradeAllPendingWithAi()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B57D0] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#0842A0] disabled:opacity-60 cursor-pointer whitespace-nowrap"
              >
                <RefreshCw className={`w-4 h-4 ${bulkGradingLabel ? 'animate-spin' : ''}`} />
                {bulkGradingLabel
                  ? `جاري تصحيح (${bulkGradingLabel})...`
                  : `تصحيح الكل المعلّق ذكيًا (${pendingQueue.length})`}
              </button>
              <button
                type="button"
                onClick={() => openDetail(pendingQueue[0], true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-amber-700 cursor-pointer whitespace-nowrap"
              >
                <Zap className="w-4 h-4" />
                تصحيح يدوي متتابع ({pendingQueue.length})
              </button>
            </>
          )}
          <button
            onClick={exportCsv}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            <Download className="w-4 h-4" />
            تصدير CSV
          </button>
        </div>
      </div>

      {/* Summary Strip */}
      <div className="grid grid-cols-3 gap-2 sm:gap-3 text-center">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2.5 sm:p-3">
          <div className="text-[10.5px] sm:text-[11px] text-slate-500 truncate">نتائج مطابقة</div>
          <div className="text-base sm:text-lg font-extrabold font-mono tabular-nums text-slate-900 dark:text-white">{summary.count}</div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2.5 sm:p-3">
          <div className="text-[10.5px] sm:text-[11px] text-slate-500 truncate">متوسط النسبة</div>
          <div className="text-base sm:text-lg font-extrabold font-mono tabular-nums text-[#0B57D0] dark:text-blue-400">{summary.avg}%</div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2.5 sm:p-3">
          <div className="text-[10.5px] sm:text-[11px] text-slate-500 truncate">بانتظار المراجعة</div>
          <div className={`text-base sm:text-lg font-extrabold font-mono tabular-nums ${summary.pending > 0 ? 'text-amber-700 dark:text-amber-400' : 'text-slate-900 dark:text-white'}`}>
            {summary.pending}
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
        <table className="w-full text-sm text-right">
          <thead>
            <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
              <th className="py-3 px-4">الطالب</th>
              <th className="py-3 px-4">الامتحان</th>
              <th className="py-3 px-4">الدرجة</th>
              <th className="py-3 px-4">الحالة</th>
              <th className="py-3 px-4">التاريخ</th>
              <th className="py-3 px-4">إجراءات</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-8 text-center text-slate-500">لا توجد نتائج مطابقة للفلاتر الحالية.</td>
              </tr>
            ) : (
              filtered.map((a) => {
                const confirming = confirmDeleteId === a.id;
                return (
                  <tr key={a.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-1.5">
                        <span className="font-semibold text-slate-900 dark:text-white">{a.studentName}</span>
                        {showAdminChat && (
                          <AdminMessageButton
                            target={{
                              uid: a.uid,
                              name: a.studentName,
                              gradeId: a.gradeId,
                              roleLabel: 'طالب',
                            }}
                          />
                        )}
                      </div>
                      <div className="text-xs text-slate-500">{getGradeName(a.gradeId)}</div>
                    </td>
                    <td className="py-3 px-4 text-slate-800 dark:text-slate-200">
                      {a.examTitle}
                      <div className="text-xs text-slate-500">
                        {a.subject}
                        {a.isLate && <span className="mr-1.5 font-semibold text-amber-700 dark:text-amber-400">· متأخر</span>}
                      </div>
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums font-semibold whitespace-nowrap">
                      {a.totalScore}/{a.maxScore} ({Math.round(a.percentage)}%)
                    </td>
                    <td className="py-3 px-4 text-xs font-semibold">
                      {isAttemptPendingOrStuck(a) ? (
                        <div className="space-y-0.5">
                          <span className="text-amber-700 dark:text-amber-400">
                            {a.gradingStatus === 'grading_ai' ? 'جاري التصحيح / عالق' : 'معلّق للمراجعة'}
                          </span>
                          {(a.gradingErrorCode || (Number(a.gradingRetryCount) || 0) > 0) && (
                            <div className="text-[10.5px] font-normal text-slate-500 dark:text-slate-400 tabular-nums">
                              {a.gradingErrorCode ? getEssayErrorLabel(a.gradingErrorCode, a.gradingLastError) : ''}
                              {(Number(a.gradingRetryCount) || 0) > 0 ? ` · محاولة ${a.gradingRetryCount}` : ''}
                            </div>
                          )}
                        </div>
                      ) : a.hasManualGrade ? (
                        <span className="text-emerald-700 dark:text-emerald-400">يدوي</span>
                      ) : (
                        <span className="text-[#0B57D0] dark:text-blue-400">مُصحَّح</span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-500 tabular-nums whitespace-nowrap">{formatArabicDate(a.submittedAt)}</td>
                    <td className="py-3 px-4 text-left whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        <button
                          onClick={() => openDetail(a)}
                          className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline cursor-pointer"
                        >
                          مراجعة
                        </button>
                        {isFullAdmin && (
                          confirming ? (
                            <span className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                disabled={saving}
                                onClick={() => void handleDeleteAttempt(a)}
                                className="rounded bg-red-600 px-2 py-1 text-[11px] font-semibold text-white cursor-pointer"
                              >
                                تأكيد
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                className="rounded border border-slate-300 dark:border-slate-700 px-1.5 py-1 text-[11px] cursor-pointer"
                              >
                                إلغاء
                              </button>
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(a.id)}
                              className="p-1.5 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 rounded cursor-pointer"
                              title="حذف المحاولة"
                              aria-label="حذف المحاولة"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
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

      {/* Attempt Manual Grading Modal */}
      {selected && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4 overflow-auto">
          <div className="w-full max-w-3xl max-h-[90dvh] overscroll-contain overflow-y-auto rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-4 sm:p-6 space-y-5">
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
              <div>
                <h3 className="text-lg font-bold text-slate-900 dark:text-white">{selected.examTitle}</h3>
                <p className="text-xs text-slate-500 mt-1 flex flex-wrap items-center gap-1.5">
                  <span>
                    الطالب: {selected.studentName} · {getGradeName(selected.gradeId)} · المدة: {Math.max(1, Math.round(selected.durationSeconds / 60))} د
                  </span>
                  {showAdminChat && (
                    <AdminMessageButton
                      target={{
                        uid: selected.uid,
                        name: selected.studentName,
                        gradeId: selected.gradeId,
                        roleLabel: 'طالب',
                      }}
                    />
                  )}
                </p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {activeQueue.length > 1 && (
                  <>
                    <button
                      type="button"
                      disabled={activeQueueIdx <= 0}
                      onClick={() => navigateQueue(-1)}
                      className="inline-flex items-center gap-0.5 rounded-lg border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] font-semibold disabled:opacity-35 cursor-pointer"
                      title="المحاولة السابقة"
                    >
                      <ChevronRight className="w-3.5 h-3.5" />
                      السابق
                    </button>
                    <span className="text-[11px] font-mono text-slate-500 px-1 tabular-nums">
                      {activeQueueIdx >= 0 ? activeQueueIdx + 1 : 1}/{activeQueue.length}
                    </span>
                    <button
                      type="button"
                      disabled={activeQueueIdx < 0 || activeQueueIdx >= activeQueue.length - 1}
                      onClick={() => navigateQueue(1)}
                      className="inline-flex items-center gap-0.5 rounded-lg border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] font-semibold disabled:opacity-35 cursor-pointer"
                      title="المحاولة التالية"
                    >
                      التالي
                      <ChevronLeft className="w-3.5 h-3.5" />
                    </button>
                  </>
                )}
                <button
                  onClick={() => {
                    setSelected(null);
                    setSequentialMode(false);
                  }}
                  className="p-1.5 text-slate-500 cursor-pointer"
                  aria-label="إغلاق"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="space-y-4">
              {editedItems.map((it, idx) => (
                <div key={`${it.questionId}_${idx}`} className="rounded-lg border border-slate-200 dark:border-slate-800 p-4 space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <div className="text-sm font-bold text-slate-900 dark:text-white">
                      {idx + 1}. {it.prompt}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <input
                        type="number"
                        step="0.5"
                        min={0}
                        max={it.maxMarks}
                        disabled={!isFullAdmin}
                        value={it.earnedMarks}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          setEditedItems((prev) =>
                            prev.map((row, i) => (i === idx ? {...row, earnedMarks: val, source: 'manual'} : row)),
                          );
                        }}
                        className="w-16 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-xs font-mono"
                      />
                      <span className="text-xs text-slate-500 font-mono">/ {it.maxMarks}</span>
                    </div>
                  </div>
                  <div className="text-xs text-slate-600 dark:text-slate-300">
                    <strong>إجابة الطالب: </strong>{it.studentAnswer || '—'}
                  </div>
                  <div className="text-xs text-emerald-700 dark:text-emerald-400">
                    <strong>النموذجية: </strong>{it.correctAnswer || '—'}
                  </div>
                  {isFullAdmin && it.type === 'essay' && it.studentAnswer.trim() && it.correctAnswer.trim() && (() => {
                    const hint = computeKeywordMatchHint(it.studentAnswer, it.correctAnswer, it.maxMarks);
                    return (
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-400 bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 rounded px-2.5 py-1.5">
                        <span className="tabular-nums">
                          اقتراح محلي (تطابق كلمات {hint.overlapPct}%): <strong>{hint.suggestedScore}/{it.maxMarks}</strong>
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setEditedItems((prev) =>
                              prev.map((row, i) =>
                                i === idx ? {...row, earnedMarks: hint.suggestedScore, source: 'manual'} : row,
                              ),
                            )
                          }
                          className="text-[#0B57D0] dark:text-blue-400 font-semibold hover:underline cursor-pointer whitespace-nowrap"
                        >
                          تطبيق الاقتراح
                        </button>
                      </div>
                    );
                  })()}
                  <input
                    type="text"
                    disabled={!isFullAdmin}
                    value={it.feedback}
                    onChange={(e) =>
                      setEditedItems((prev) => prev.map((row, i) => (i === idx ? {...row, feedback: e.target.value} : row)))
                    }
                    placeholder="ملاحظة للطالب..."
                    className="w-full rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                  />
                  {isFullAdmin && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      <span className="text-[10px] text-slate-400">درجة سريعة:</span>
                      {[
                        {label: '0', val: 0},
                        {label: 'نصف', val: Math.round((it.maxMarks / 2) * 2) / 2},
                        {label: 'كاملة', val: it.maxMarks},
                        {label: '+0.5', val: Math.min(it.maxMarks, (Number(it.earnedMarks) || 0) + 0.5)},
                        {label: '+1', val: Math.min(it.maxMarks, (Number(it.earnedMarks) || 0) + 1)},
                      ].map((chip) => (
                        <button
                          key={chip.label}
                          type="button"
                          onClick={() =>
                            setEditedItems((prev) =>
                              prev.map((row, i) => (i === idx ? {...row, earnedMarks: chip.val, source: 'manual'} : row)),
                            )
                          }
                          className="rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-0.5 text-[10px] font-mono font-semibold hover:border-[#0B57D0] cursor-pointer"
                        >
                          {chip.label}
                        </button>
                      ))}
                      <span className="mx-1 text-slate-300 dark:text-slate-700">|</span>
                      {QUICK_FEEDBACKS.map((fb) => (
                        <button
                          key={fb}
                          type="button"
                          onClick={() =>
                            setEditedItems((prev) =>
                              prev.map((row, i) => (i === idx ? {...row, feedback: fb} : row)),
                            )
                          }
                          className="rounded border border-blue-200 dark:border-blue-900/60 bg-blue-50/50 dark:bg-blue-950/30 px-2 py-0.5 text-[10px] text-[#0B57D0] dark:text-blue-300 hover:bg-blue-100 cursor-pointer"
                        >
                          {fb}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ))}
              {isFullAdmin && (
                <input
                  type="text"
                  value={gradeAuditNote}
                  onChange={(e) => setGradeAuditNote(e.target.value)}
                  maxLength={140}
                  placeholder="سبب تعديل الدرجة لسجل التدقيق (اختياري)..."
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
                />
              )}
            </div>

            {isFullAdmin && (
              <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-200 dark:border-slate-800">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    onClick={() => void regradeAttemptWithAi(selected)}
                    disabled={saving}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#0B57D0] px-4 py-2 text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/30 cursor-pointer"
                  >
                    <Sparkles className="w-4 h-4" />
                    إعادة تصحيح المقالي بالذكاء الاصطناعي
                  </button>
                  {confirmModalDelete ? (
                    <span className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleDeleteAttempt(selected)}
                        disabled={saving}
                        className="rounded-lg bg-red-600 px-3 py-2 text-xs font-semibold text-white cursor-pointer"
                      >
                        تأكيد الحذف
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmModalDelete(false)}
                        className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 text-xs font-semibold cursor-pointer"
                      >
                        إلغاء
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmModalDelete(true)}
                      disabled={saving}
                      className="inline-flex items-center gap-1 rounded-lg border border-red-200 dark:border-red-800 px-3 py-2 text-xs font-semibold text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      حذف المحاولة
                    </button>
                  )}
                </div>
                <button
                  onClick={() => void saveManualGrades()}
                  disabled={saving}
                  className="rounded-lg bg-[#0B57D0] px-5 py-2 text-xs font-semibold text-white hover:bg-[#0842A0] cursor-pointer"
                >
                  {saving ? 'جاري الحفظ...' : 'حفظ الدرجات وتحديث الشرف'}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
        </>
      )}
    </div>
  );
};
