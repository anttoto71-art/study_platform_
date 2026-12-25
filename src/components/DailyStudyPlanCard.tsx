import React, {useMemo, useState} from 'react';
import {Link} from 'react-router-dom';
import {ArrowLeft, CheckCircle2, Circle, Sparkles} from 'lucide-react';
import {getDailyPlanState, toggleDailyPlanTask} from '../utils/studyEnhancements';

interface Props {
  hasAttemptToday: boolean;
  mistakesCount: number;
  hasViewedFileRecently: boolean;
  weakestSubjectName?: string;
}

interface DailyTask {
  id: string;
  label: string;
  sub: string;
  done: boolean;
  link: string;
  cta: string;
}

export const DailyStudyPlanCard: React.FC<Props> = ({
  hasAttemptToday,
  mistakesCount,
  hasViewedFileRecently,
  weakestSubjectName,
}) => {
  const [planState, setPlanState] = useState(() => getDailyPlanState());

  const tasks = useMemo<DailyTask[]>(
    () => [
      {
        id: 'browse_file',
        label: weakestSubjectName ? `مراجعة ملزمة في ${weakestSubjectName}` : 'افتح ملزمة أو ملخصًا اليوم',
        sub: 'قراءة 10 دقائق مركّزة من المكتبة الرقمية',
        done: hasViewedFileRecently || Boolean(planState.customDone.browse_file),
        link: weakestSubjectName ? `/library?subject=${encodeURIComponent(weakestSubjectName)}` : '/library',
        cta: 'المكتبة',
      },
      {
        id: 'solve_exam',
        label: 'حل اختبار درس واحد على الأقل',
        sub: 'يثبّت الفهم ويحافظ على سلسلة المذاكرة',
        done: hasAttemptToday || Boolean(planState.customDone.solve_exam),
        link: '/exams',
        cta: 'الامتحانات',
      },
      {
        id: 'review_mistakes',
        label:
          mistakesCount > 0
            ? `راجع ${Math.min(3, mistakesCount)} أخطاء من قائمة التدريب`
            : 'تحقق من إتقان كل الأخطاء السابقة',
        sub: mistakesCount > 0 ? `${mistakesCount} سؤال بانتظار المراجعة` : 'أحسنت! لا أخطاء معلّقة حاليًا',
        done: mistakesCount === 0 || Boolean(planState.customDone.review_mistakes),
        link: '/practice',
        cta: 'التدريب',
      },
    ],
    [hasAttemptToday, hasViewedFileRecently, mistakesCount, planState.customDone, weakestSubjectName],
  );

  const doneCount = tasks.filter((t) => t.done).length;
  const pct = Math.round((doneCount / tasks.length) * 100);

  return (
    <section className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 space-y-4 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2.5 sm:gap-3">
        <div className="space-y-0.5 min-w-0">
          <div className="inline-flex items-center gap-1.5 text-sm font-bold text-slate-900 dark:text-white">
            <Sparkles className="w-4 h-4 text-[#0B57D0] dark:text-blue-400 shrink-0" />
            خطة المذاكرة اليومية
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            ثلاث خطوات بسيطة تحافظ بها على مستواك وتتقدم يومياً.
          </p>
        </div>
        <span className="font-mono tabular-nums text-xs font-bold text-[#0B57D0] dark:text-blue-400 shrink-0">
          {doneCount}/{tasks.length} ({pct}%)
        </span>
      </div>

      <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
        <div
          className="h-full rounded-full bg-[#0B57D0] transition-all duration-300"
          style={{width: `${pct}%`}}
        />
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {tasks.map((task) => (
          <div
            key={task.id}
            className={`rounded-xl border p-3.5 sm:p-4 flex flex-col justify-between gap-2.5 min-w-0 transition-colors ${
              task.done
                ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/50 dark:bg-emerald-950/20'
                : 'border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30'
            }`}
          >
            <button
              type="button"
              onClick={() => setPlanState(toggleDailyPlanTask(task.id))}
              className="flex w-full min-w-0 items-start gap-2.5 text-right cursor-pointer"
            >
              {task.done ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              ) : (
                <Circle className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
              )}
              <div className="space-y-0.5 min-w-0 flex-1">
                <div
                  className={`text-xs font-bold leading-snug break-words ${
                    task.done
                      ? 'text-emerald-800 dark:text-emerald-300 line-through'
                      : 'text-slate-900 dark:text-white'
                  }`}
                >
                  {task.label}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed break-words">{task.sub}</div>
              </div>
            </button>
            <Link
              to={task.link}
              className="inline-flex min-h-[32px] items-center gap-1 text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline self-end"
            >
              {task.cta}
              <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
            </Link>
          </div>
        ))}
      </div>
    </section>
  );
};
