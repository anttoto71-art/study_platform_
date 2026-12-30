import React, {useMemo, useState} from 'react';
import {AlertTriangle, CheckCircle2, Download, HelpCircle} from 'lucide-react';
import type {ExamAttempt} from '../types';
import {downloadCsv} from '../utils/arabic';

interface Props {
  attempts: ExamAttempt[];
  showToast: (text: string, tone?: 'info' | 'success' | 'error') => void;
}

interface QuestionStatRow {
  key: string;
  examId: string;
  examTitle: string;
  subject: string;
  questionId: string;
  prompt: string;
  type: string;
  answeredCount: number;
  correctCount: number;
  wrongCount: number;
  pendingCount: number;
  errorRate: number;
  avgRatio: number;
}

const TYPE_LABELS: Record<string, string> = {
  mcq: 'اختيار من متعدد',
  true_false: 'صح أو خطأ',
  complete: 'أكمل',
  order: 'ترتيب',
  essay: 'مقالي',
};

export const ExamQuestionAnalyticsPanel: React.FC<Props> = ({attempts, showToast}) => {
  const exams = useMemo(() => {
    const map = new Map<string, {id: string; title: string; subject: string; count: number}>();
    for (const a of attempts) {
      const prev = map.get(a.examId) ?? {id: a.examId, title: a.examTitle, subject: a.subject, count: 0};
      prev.count += 1;
      map.set(a.examId, prev);
    }
    return Array.from(map.values()).sort((a, b) => b.count - a.count);
  }, [attempts]);

  const [selectedExamId, setSelectedExamId] = useState<string>('all');

  const stats = useMemo<QuestionStatRow[]>(() => {
    const map = new Map<
      string,
      {
        examId: string;
        examTitle: string;
        subject: string;
        questionId: string;
        prompt: string;
        type: string;
        answeredCount: number;
        correctCount: number;
        wrongCount: number;
        pendingCount: number;
        ratioSum: number;
      }
    >();

    for (const a of attempts) {
      if (selectedExamId !== 'all' && a.examId !== selectedExamId) continue;
      for (const it of a.items || []) {
        const key = `${a.examId}__${it.questionId}`;
        const prev = map.get(key) ?? {
          examId: a.examId,
          examTitle: a.examTitle,
          subject: a.subject,
          questionId: it.questionId,
          prompt: it.prompt,
          type: it.type,
          answeredCount: 0,
          correctCount: 0,
          wrongCount: 0,
          pendingCount: 0,
          ratioSum: 0,
        };
        if (it.source === 'pending') {
          prev.pendingCount += 1;
        } else {
          prev.answeredCount += 1;
          const maxM = Math.max(0.5, Number(it.maxMarks) || 1);
          const earned = Math.max(0, Math.min(maxM, Number(it.earnedMarks) || 0));
          prev.ratioSum += earned / maxM;
          if (it.isCorrect) prev.correctCount += 1;
          else prev.wrongCount += 1;
        }
        map.set(key, prev);
      }
    }

    return Array.from(map.entries())
      .map(([key, s]) => {
        const errorRate = s.answeredCount > 0 ? Math.round((s.wrongCount / s.answeredCount) * 100) : 0;
        const avgRatio = s.answeredCount > 0 ? Math.round((s.ratioSum / s.answeredCount) * 100) : 0;
        return {
          key,
          examId: s.examId,
          examTitle: s.examTitle,
          subject: s.subject,
          questionId: s.questionId,
          prompt: s.prompt,
          type: s.type,
          answeredCount: s.answeredCount,
          correctCount: s.correctCount,
          wrongCount: s.wrongCount,
          pendingCount: s.pendingCount,
          errorRate,
          avgRatio,
        };
      })
      .filter((r) => r.answeredCount > 0 || r.pendingCount > 0)
      .sort((a, b) => {
        if (b.errorRate !== a.errorRate) return b.errorRate - a.errorRate;
        return b.wrongCount - a.wrongCount;
      });
  }, [attempts, selectedExamId]);

  const summary = useMemo(() => {
    const graded = stats.filter((s) => s.answeredCount > 0);
    const hardCount = graded.filter((s) => s.errorRate >= 50).length;
    const avgErr = graded.length
      ? Math.round(graded.reduce((acc, s) => acc + s.errorRate, 0) / graded.length)
      : 0;
    return {total: stats.length, hardCount, avgErr};
  }, [stats]);

  const exportCsv = () => {
    downloadCsv(
      'تحليل_أصعب_الأسئلة.csv',
      ['الامتحان', 'المادة', 'السؤال', 'النوع', 'عدد الإجابات', 'صحيح', 'خطأ', 'معلّق', 'نسبة الخطأ %', 'متوسط الدرجة %'],
      stats.map((r) => [
        r.examTitle,
        r.subject,
        r.prompt,
        TYPE_LABELS[r.type] || r.type,
        r.answeredCount,
        r.correctCount,
        r.wrongCount,
        r.pendingCount,
        r.errorRate,
        r.avgRatio,
      ]),
    );
    showToast('تم تصدير تحليل الأسئلة بصيغة CSV', 'success');
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <select
            value={selectedExamId}
            onChange={(e) => setSelectedExamId(e.target.value)}
            aria-label="اختر الامتحان لتحليل أسئلته"
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-900 dark:text-white max-w-full sm:max-w-xs"
          >
            <option value="all">كل الامتحانات ({exams.length})</option>
            {exams.map((ex) => (
              <option key={ex.id} value={ex.id}>
                {ex.title} ({ex.count} محاولة)
              </option>
            ))}
          </select>
        </div>
        <button
          type="button"
          disabled={stats.length === 0}
          onClick={exportCsv}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
        >
          <Download className="w-4 h-4 shrink-0" />
          تصدير التحليل CSV
        </button>
      </div>

      <div className="grid grid-cols-3 gap-2 sm:gap-3 text-center">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">أسئلة محلَّلة</div>
          <div className="text-lg font-extrabold font-mono tabular-nums text-slate-900 dark:text-white">
            {summary.total}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">أسئلة صعبة (≥50% خطأ)</div>
          <div className={`text-lg font-extrabold font-mono tabular-nums ${summary.hardCount > 0 ? 'text-red-600 dark:text-red-400' : 'text-slate-900 dark:text-white'}`}>
            {summary.hardCount}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">متوسط نسبة الخطأ</div>
          <div className="text-lg font-extrabold font-mono tabular-nums text-[#0B57D0] dark:text-blue-400">
            {summary.avgErr}%
          </div>
        </div>
      </div>

      {stats.length === 0 ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center space-y-2">
          <HelpCircle className="w-7 h-7 text-slate-400 mx-auto" />
          <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">
            لا توجد بيانات كافية لتحليل الأسئلة بعد.
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            تظهر نسبة الخطأ لكل سؤال تلقائيًا بعد تسليم الطلاب للامتحانات.
          </p>
        </div>
      ) : (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800">
          {stats.map((row, idx) => {
            const isHard = row.answeredCount > 0 && row.errorRate >= 50;
            const isModerate = row.answeredCount > 0 && row.errorRate >= 25 && row.errorRate < 50;
            const barColor = isHard
              ? 'bg-red-500'
              : isModerate
                ? 'bg-amber-500'
                : 'bg-emerald-500';
            const statusText = row.answeredCount === 0
              ? 'قيد التصحيح'
              : isHard
                ? 'يحتاج إعادة شرح'
                : isModerate
                  ? 'صعوبة متوسطة'
                  : 'مفهوم جيدًا';
            return (
              <div key={row.key} className="p-4 space-y-2.5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                      <span className="font-mono tabular-nums font-semibold">#{idx + 1}</span>
                      <span aria-hidden="true">·</span>
                      <span>{TYPE_LABELS[row.type] || row.type}</span>
                      <span aria-hidden="true">·</span>
                      <span className="truncate">{row.examTitle}</span>
                    </div>
                    <p className="text-sm font-bold text-slate-900 dark:text-white leading-snug break-words">
                      {row.prompt}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0 text-xs font-semibold">
                    {isHard ? (
                      <AlertTriangle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
                    ) : !isModerate && row.answeredCount > 0 ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    ) : null}
                    <span
                      className={
                        isHard
                          ? 'text-red-700 dark:text-red-400'
                          : isModerate
                            ? 'text-amber-700 dark:text-amber-400'
                            : 'text-emerald-700 dark:text-emerald-400'
                      }
                    >
                      {statusText}
                    </span>
                    <span className="font-mono tabular-nums text-slate-900 dark:text-white">
                      {row.errorRate}% خطأ
                    </span>
                  </div>
                </div>

                <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div
                    className={`h-full rounded-full ${barColor} transition-all`}
                    style={{width: `${Math.max(row.answeredCount > 0 ? 4 : 0, row.errorRate)}%`}}
                  />
                </div>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-600 dark:text-slate-400 tabular-nums">
                  <span>تم تصحيح: {row.answeredCount}</span>
                  <span>صحيح: {row.correctCount}</span>
                  <span>خطأ: {row.wrongCount}</span>
                  <span>متوسط الدرجة: {row.avgRatio}%</span>
                  {row.pendingCount > 0 && (
                    <span className="text-amber-700 dark:text-amber-400 font-semibold">
                      معلّق: {row.pendingCount}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
