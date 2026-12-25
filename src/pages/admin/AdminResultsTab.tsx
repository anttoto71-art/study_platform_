import React, {useMemo, useState} from 'react';
import {ChevronLeft, ChevronRight, Download, Search, Sparkles, Trash2, X, Zap} from 'lucide-react';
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
import {authedFetch, db} from '../../lib/firebase';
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
  try {
    const attSnap = await getDocs(query(collection(db, 'attempts'), where('uid', '==', uid), limit(100)));
    const entryRef = doc(db, 'leaderboardEntries', uid);
    const existing = await getDoc(entryRef);

    if (attSnap.empty) {
      if (existing.exists()) {
        await deleteDoc(entryRef);
      }
      return;
    }

    const pcts = attSnap.docs.map((d) => Math.max(0, Math.min(100, Number(d.data().percentage) || 0)));
    const avgScore = Math.min(100, Math.round((pcts.reduce((s, n) => s + n, 0) / pcts.length) * 10) / 10);
    const bestScore = Math.min(100, Math.round(Math.max(...pcts) * 10) / 10);

    if (existing.exists()) {
      const data = existing.data();
      await updateDoc(entryRef, {
        displayName: String(data.displayName || fallbackName || 'طالب').slice(0, 100),
        aliasName: String(data.aliasName || `طالب #${uid.slice(0, 4).toUpperCase()}`).slice(0, 60),
        gradeId: Number(data.gradeId) >= 4 && Number(data.gradeId) <= 9 ? Number(data.gradeId) : fallbackGradeId,
        hideInLeaderboard: Boolean(data.hideInLeaderboard),
        avgScore,
        attemptsCount: pcts.length,
        bestScore,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(entryRef, {
        uid,
        displayName: (fallbackName || 'طالب').slice(0, 100),
        aliasName: `طالب #${uid.slice(0, 4).toUpperCase()}`,
        gradeId: fallbackGradeId,
        hideInLeaderboard: false,
        avgScore,
        attemptsCount: pcts.length,
        bestScore,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    console.warn('Leaderboard sync skipped:', err);
  }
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
  const [searchQuery, setSearchQuery] = useState('');
  const [gradeFilter, setGradeFilter] = useState<number | 'all'>('all');
  const [typeFilter, setTypeFilter] = useState<ExamType | 'all'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'manual' | 'late'>('all');
  const [selected, setSelected] = useState<ExamAttempt | null>(null);
  const [editedItems, setEditedItems] = useState<AttemptItem[]>([]);
  const [gradeAuditNote, setGradeAuditNote] = useState('');
  const [sequentialMode, setSequentialMode] = useState(false);
  const [saving, setSaving] = useState(false);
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
      if (statusFilter === 'pending' && !(a.hasPendingEssay || a.gradingStatus === 'pending')) return false;
      if (statusFilter === 'manual' && !a.hasManualGrade) return false;
      if (statusFilter === 'late' && !a.isLate) return false;
      if (q && !`${a.studentName} ${a.examTitle} ${a.subject}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [attempts, searchQuery, gradeFilter, typeFilter, statusFilter]);

  const summary = useMemo(() => {
    const count = filtered.length;
    const avg = count ? Math.round(filtered.reduce((s, a) => s + a.percentage, 0) / count) : 0;
    const pending = filtered.filter((a) => a.hasPendingEssay || a.gradingStatus === 'pending').length;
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
    () => filtered.filter((a) => a.hasPendingEssay || a.gradingStatus === 'pending'),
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
    const essayQs = a.items
      .filter((it) => it.type === 'essay')
      .map((it) => ({
        questionId: it.questionId,
        prompt: it.prompt,
        modelAnswer: it.correctAnswer,
        studentAnswer: it.studentAnswer,
        maxMarks: it.maxMarks,
      }));
    if (essayQs.length === 0) {
      showToast('هذه المحاولة لا تحتوي على أسئلة مقالية.', 'info');
      return;
    }

    setSaving(true);
    try {
      const resp = await authedFetch('/api/grade-essay', {
        method: 'POST',
        body: JSON.stringify({
          gradeName: getGradeName(a.gradeId),
          subject: a.subject,
          questions: essayQs,
        }),
      });
      const data = (await resp.json()) as {
        ok: boolean;
        model?: string;
        latencyMs?: number;
        error?: string;
        results?: Array<{questionId: string; score: number; feedback: string}>;
      };

      await setDoc(doc(collection(db, 'aiUsageLog')), {
        uid: adminUid,
        model: data.model || 'openai/gpt-oss-120b',
        success: Boolean(data.ok),
        latencyMs: Math.round(data.latencyMs || 0),
        examId: a.examId,
        attemptId: a.id,
        errorMessage: data.ok ? '' : String(data.error || '').slice(0, 300),
        createdAt: serverTimestamp(),
      });

      if (!data.ok || !data.results) {
        showToast(data.error || 'فشل إعادة التصحيح بالذكاء الاصطناعي', 'error');
        return;
      }

      const map = new Map(data.results.map((r) => [r.questionId, r]));
      let obj = 0;
      let essay = 0;
      const updatedItems = a.items.map((it) => {
        if (it.type !== 'essay') {
          obj += it.earnedMarks;
          return it;
        }
        const g = map.get(it.questionId);
        if (!g) return it;
        const earned = Math.max(0, Math.min(it.maxMarks, g.score));
        essay += earned;
        return {
          ...it,
          earnedMarks: earned,
          feedback: g.feedback,
          source: 'ai' as const,
          isCorrect: earned >= it.maxMarks * 0.5,
        };
      });
      const total = Math.round((obj + essay) * 100) / 100;
      const pct = a.maxScore > 0 ? Math.min(100, Math.round((total / a.maxScore) * 100)) : 0;

      await updateDoc(doc(db, 'attempts', a.id), {
        items: updatedItems,
        essayScore: essay,
        totalScore: total,
        percentage: pct,
        hasPendingEssay: false,
        gradingStatus: 'graded',
        updatedAt: serverTimestamp(),
      });

      await syncLeaderboardForStudent(a.uid, a.studentName, a.gradeId);

      await onAudit('ai_regrade', 'attempt', a.id, `إعادة تصحيح ذكي لمحاولة ${a.studentName}`);
      showToast('تم إعادة التصحيح وتحديث لوحة الشرف بنجاح', 'success');
      setSelected(null);
      await onRefresh();
    } catch {
      showToast('تعذر الاتصال بخدمة الذكاء الاصطناعي.', 'error');
    } finally {
      setSaving(false);
    }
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
            <button
              type="button"
              onClick={() => openDetail(pendingQueue[0], true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-amber-700 cursor-pointer"
            >
              <Zap className="w-4 h-4" />
              تصحيح سريع متتابع ({pendingQueue.length})
            </button>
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
                    <td className="py-3 px-4 text-xs font-semibold whitespace-nowrap">
                      {a.hasPendingEssay || a.gradingStatus === 'pending'
                        ? <span className="text-amber-700 dark:text-amber-400">معلّق للمراجعة</span>
                        : a.hasManualGrade
                          ? <span className="text-emerald-700 dark:text-emerald-400">يدوي</span>
                          : <span className="text-[#0B57D0] dark:text-blue-400">مُصحَّح</span>}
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
    </div>
  );
};
