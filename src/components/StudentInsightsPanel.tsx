import React, {useMemo, useState} from 'react';
import {Link} from 'react-router-dom';
import {
  Award,
  BookOpen,
  CalendarDays,
  CheckCircle2,
  Flame,
  Printer,
  Share2,
  Target,
  TrendingUp,
} from 'lucide-react';
import {Bar, BarChart, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis} from 'recharts';
import {getGradeName, type ExamAttempt, type MistakeLog} from '../types';
import {timestampToMs} from '../utils/browserNotifications';
import {isAttemptPendingOrStuck} from '../utils/essayGrading';

interface StudentInsightsPanelProps {
  attempts: ExamAttempt[];
  mistakes: MistakeLog[];
  studentName: string;
  gradeId?: number | null;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

type WindowMode = 'week' | 'month' | 'all';

function toDayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function computeStreak(attempts: ExamAttempt[]): number {
  const daySet = new Set<string>();
  for (const a of attempts) {
    const ms = timestampToMs(a.submittedAt);
    if (ms > 0) daySet.add(toDayKey(ms));
  }
  if (daySet.size === 0) return 0;

  let streak = 0;
  const cursor = new Date();
  // Allow streak to continue if user hasn't taken an exam yet today but took one yesterday
  if (!daySet.has(toDayKey(cursor.getTime()))) {
    cursor.setDate(cursor.getDate() - 1);
  }
  while (daySet.has(toDayKey(cursor.getTime()))) {
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

export const StudentInsightsPanel: React.FC<StudentInsightsPanelProps> = ({
  attempts,
  mistakes,
  studentName,
  gradeId,
  onNotify,
}) => {
  const [windowMode, setWindowMode] = useState<WindowMode>('month');

  const filteredAttempts = useMemo(() => {
    if (windowMode === 'all') return attempts;
    const now = Date.now();
    const maxAgeMs = windowMode === 'week' ? 7 * 24 * 60 * 60 * 1000 : 30 * 24 * 60 * 60 * 1000;
    return attempts.filter((a) => {
      const ms = timestampToMs(a.submittedAt);
      return ms > 0 && now - ms <= maxAgeMs;
    });
  }, [attempts, windowMode]);

  const completedAttempts = useMemo(
    () => attempts.filter((a) => !isAttemptPendingOrStuck(a)),
    [attempts],
  );
  const pendingAttemptsCount = attempts.length - completedAttempts.length;

  const filteredCompleted = useMemo(
    () => filteredAttempts.filter((a) => !isAttemptPendingOrStuck(a)),
    [filteredAttempts],
  );

  const subjectStats = useMemo(() => {
    const map = new Map<string, {subject: string; sum: number; count: number; best: number}>();
    for (const a of filteredCompleted) {
      const subj = (a.subject || 'عام').trim();
      const prev = map.get(subj) ?? {subject: subj, sum: 0, count: 0, best: 0};
      prev.sum += Number(a.percentage) || 0;
      prev.count += 1;
      prev.best = Math.max(prev.best, Number(a.percentage) || 0);
      map.set(subj, prev);
    }
    return Array.from(map.values())
      .map((s) => {
        const avg = Math.round(s.sum / s.count);
        const unmastered = mistakes.filter((m) => !m.mastered && (m.subject || '').trim() === s.subject).length;
        const level: 'strong' | 'medium' | 'weak' = avg >= 80 ? 'strong' : avg >= 60 ? 'medium' : 'weak';
        return {
          subject: s.subject,
          avg,
          count: s.count,
          best: Math.round(s.best),
          unmastered,
          level,
        };
      })
      .sort((a, b) => a.avg - b.avg);
  }, [filteredCompleted, mistakes]);

  const overallAvg = useMemo(() => {
    if (filteredCompleted.length === 0) return 0;
    const total = filteredCompleted.reduce((acc, a) => acc + (Number(a.percentage) || 0), 0);
    return Math.round(total / filteredCompleted.length);
  }, [filteredCompleted]);

  const streak = useMemo(() => computeStreak(attempts), [attempts]);
  const masteredCount = useMemo(() => mistakes.filter((m) => m.mastered).length, [mistakes]);
  const unmasteredCount = useMemo(() => mistakes.filter((m) => !m.mastered).length, [mistakes]);
  const hasPerfectScore = useMemo(
    () => completedAttempts.some((a) => Math.round(a.percentage) >= 100),
    [completedAttempts],
  );
  const allTimeAvg = useMemo(() => {
    if (completedAttempts.length === 0) return 0;
    return Math.round(
      completedAttempts.reduce((s, a) => s + (Number(a.percentage) || 0), 0) / completedAttempts.length,
    );
  }, [completedAttempts]);

  const badges = useMemo(
    () => [
      {id: 'first', title: 'أول خطوة', desc: 'إتمام أول امتحان', unlocked: attempts.length >= 1},
      {id: 'perfect', title: 'العلامة الكاملة', desc: 'تحقيق 100% في امتحان', unlocked: hasPerfectScore},
      {id: 'mistakes', title: 'متقن الأخطاء', desc: 'إتقان 10 أخطاء سابقة', unlocked: masteredCount >= 10},
      {id: 'streak', title: 'مثابرة 3 أيام', desc: 'سلسلة مذاكرة 3 أيام', unlocked: streak >= 3},
      {id: 'five', title: 'بطل 5 امتحانات', desc: 'إتمام 5 امتحانات', unlocked: attempts.length >= 5},
      {id: 'consistent', title: 'ثبات التميز', desc: 'متوسط 85%+ في 3 امتحانات مكتملة', unlocked: completedAttempts.length >= 3 && allTimeAvg >= 85},
    ],
    [attempts.length, completedAttempts.length, hasPerfectScore, masteredCount, streak, allTimeAvg],
  );

  const studyPlan = useMemo(() => {
    const steps: Array<{title: string; desc: string; link: string; cta: string}> = [];
    const weakest = subjectStats[0];

    if (unmasteredCount > 0) {
      steps.push({
        title: `راجع أخطاءك السابقة (${unmasteredCount} سؤال)`,
        desc: 'التدريب على الأسئلة اللي غلطت فيها هو أسرع طريقة لرفع درجاتك.',
        link: '/practice',
        cta: 'ابدأ التدريب',
      });
    }
    if (weakest && weakest.avg < 80) {
      steps.push({
        title: `ركّز على مادة «${weakest.subject}»`,
        desc: `متوسطك الحالي فيها ${weakest.avg}% — خصّص لها جلسة مراجعة من الملخصات ثم أعد الاختبار.`,
        link: `/library/summaries?subject=${encodeURIComponent(weakest.subject)}`,
        cta: 'افتح الملخصات',
      });
    } else if (subjectStats.length > 0) {
      steps.push({
        title: 'حافظ على مستواك الممتاز',
        desc: 'أداؤك مستقر جدًا! جرّب نموذج امتحان شامل عشان تختبر جاهزيتك الكاملة.',
        link: '/exams?type=comprehensive',
        cta: 'امتحان شامل',
      });
    }
    steps.push({
      title: streak >= 1 ? 'حافظ على سلسلة المذاكرة اليومية' : 'ابدأ سلسلة المذاكرة اليوم',
      desc: 'حل اختبار درس واحد يوميًا يصنع فرقًا ضخمًا قبل الامتحانات.',
      link: '/exams?type=lesson',
      cta: 'اختبار سريع',
    });
    return steps.slice(0, 3);
  }, [subjectStats, unmasteredCount, streak]);

  const handleShareSummary = async () => {
    const windowLabel = windowMode === 'week' ? 'الأسبوع الحالي' : windowMode === 'month' ? 'الشهر الحالي' : 'الإجمالي';
    const gradeText = gradeId ? getGradeName(gradeId) : '';
    const subjectLines =
      subjectStats.length > 0
        ? subjectStats.map((s) => `• ${s.subject}: ${s.avg}% (${s.count} امتحان)`).join('\n')
        : 'لا توجد محاولات في هذه الفترة بعد.';

    const summary = [
      `📊 تقرير أداء الطالب — منصة المذاكرة`,
      `الطالب: ${studentName}${gradeText ? ` (${gradeText})` : ''}`,
      `الفترة: ${windowLabel}`,
      `عدد الامتحانات: ${filteredAttempts.length}`,
      `المتوسط العام: ${overallAvg}%`,
      `سلسلة المذاكرة: ${streak} يوم`,
      `الأخطاء المتقَنة: ${masteredCount} | المتبقية للمراجعة: ${unmasteredCount}`,
      ``,
      `أداء المواد:`,
      subjectLines,
    ].join('\n');

    try {
      if (navigator.share) {
        await navigator.share({title: `تقرير ${studentName}`, text: summary});
        return;
      }
    } catch {
      // fall through to clipboard copy
    }

    try {
      await navigator.clipboard.writeText(summary);
      onNotify('تم نسخ تقرير الطالب جاهزًا للمشاركة مع ولي الأمر', 'success');
    } catch {
      onNotify('تعذر نسخ التقرير، يمكنك استخدام زر الطباعة.', 'error');
    }
  };

  const unlockedCount = badges.filter((b) => b.unlocked).length;

  return (
    <section className="space-y-5">
      {/* Header + Window Filter + Parent Report Actions */}
      <div className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-5 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
              <TrendingUp className="w-5 h-5 text-[#0B57D0] dark:text-blue-400 shrink-0" />
              تقرير الأداء والتحفيز
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              متابعة نقاط القوة والضعف حسب المادة وسلسلة المذاكرة والأوسمة.
              {pendingAttemptsCount > 0 && (
                <span className="mr-1.5 font-semibold text-amber-700 dark:text-amber-400">
                  · ({pendingAttemptsCount} قيد التصحيح ولا تُحتسب في المتوسط بعد)
                </span>
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 no-print w-full sm:w-auto">
            <div className="inline-flex rounded-xl sm:rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-slate-950">
              {([
                ['week', 'أسبوع'],
                ['month', 'شهر'],
                ['all', 'الكل'],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setWindowMode(key)}
                  className={`min-h-[34px] px-3 py-1 text-xs font-semibold rounded-lg sm:rounded-md cursor-pointer transition-colors ${
                    windowMode === key
                      ? 'bg-[#0B57D0] text-white'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => void handleShareSummary()}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl sm:rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              <Share2 className="w-3.5 h-3.5 shrink-0" />
              مشاركة لولي الأمر
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl sm:rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5 shrink-0" />
              طباعة التقرير
            </button>
          </div>
        </div>

        {/* KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3.5">
            <div className="text-[11px] font-medium text-slate-500">المتوسط في الفترة</div>
            <div className="mt-1 text-2xl font-extrabold font-mono tabular-nums text-[#0B57D0] dark:text-blue-400">
              {overallAvg}%
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3.5">
            <div className="text-[11px] font-medium text-slate-500 flex items-center gap-1">
              <Flame className="w-3.5 h-3.5 text-orange-500" />
              سلسلة المذاكرة
            </div>
            <div className="mt-1 text-2xl font-extrabold font-mono tabular-nums text-slate-900 dark:text-white">
              {streak} <span className="text-xs font-semibold text-slate-500">يوم</span>
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3.5">
            <div className="text-[11px] font-medium text-slate-500">الأخطاء المتقَنة</div>
            <div className="mt-1 text-2xl font-extrabold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
              {masteredCount}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3.5">
            <div className="text-[11px] font-medium text-slate-500 flex items-center gap-1">
              <Award className="w-3.5 h-3.5 text-amber-500" />
              الأوسمة المفتوحة
            </div>
            <div className="mt-1 text-2xl font-extrabold font-mono tabular-nums text-slate-900 dark:text-white">
              {unlockedCount}/{badges.length}
            </div>
          </div>
        </div>

        {/* Subject Strengths & Weaknesses Chart + Bars */}
        {subjectStats.length > 0 ? (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 pt-2">
            <div className="h-52 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={subjectStats} margin={{top: 8, right: 8, left: -20, bottom: 0}}>
                  <XAxis dataKey="subject" tick={{fontSize: 11}} />
                  <YAxis domain={[0, 100]} tick={{fontSize: 11}} />
                  <Tooltip
                    formatter={(val) => [`${String(val ?? 0)}%`, 'المتوسط']}
                    contentStyle={{fontSize: 12, borderRadius: 8}}
                  />
                  <Bar dataKey="avg" radius={[6, 6, 0, 0]}>
                    {subjectStats.map((s) => (
                      <Cell
                        key={s.subject}
                        fill={s.level === 'strong' ? '#10b981' : s.level === 'medium' ? '#0B57D0' : '#f59e0b'}
                      />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>

            <div className="space-y-3">
              {subjectStats.map((s) => (
                <div key={s.subject} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold text-slate-900 dark:text-white">
                      {s.subject}
                      <span className="mr-1.5 font-normal text-slate-500">({s.count} امتحان)</span>
                    </span>
                    <span
                      className={`font-bold tabular-nums ${
                        s.level === 'strong'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : s.level === 'medium'
                            ? 'text-[#0B57D0] dark:text-blue-400'
                            : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {s.avg}% ·{' '}
                      {s.level === 'strong' ? 'نقطة قوة' : s.level === 'medium' ? 'جيد' : 'يحتاج مراجعة'}
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full rounded-full ${
                        s.level === 'strong'
                          ? 'bg-emerald-500'
                          : s.level === 'medium'
                            ? 'bg-[#0B57D0]'
                            : 'bg-amber-500'
                      }`}
                      style={{width: `${Math.min(100, Math.max(4, s.avg))}%`}}
                    />
                  </div>
                  {s.unmastered > 0 && (
                    <div className="text-[10px] text-amber-700 dark:text-amber-400">
                      يوجد {s.unmastered} خطأ لم يُتْقَن بعد في هذه المادة
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        ) : (
          <p className="text-xs text-slate-500 dark:text-slate-400 py-3">
            لا توجد امتحانات في الفترة المختارة. جرّب اختيار فترة «الكل» أو ابدأ امتحانًا جديدًا.
          </p>
        )}
      </div>

      {/* Badges + Weekly Study Plan */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-3 min-w-0">
          <div className="flex items-center gap-2 font-bold text-sm text-slate-900 dark:text-white">
            <Award className="w-4 h-4 text-amber-500 shrink-0" />
            أوسمة الإنجاز
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
            {badges.map((b) => (
              <div
                key={b.id}
                className={`rounded-xl sm:rounded-lg border p-2.5 text-center space-y-1 min-w-0 transition-colors ${
                  b.unlocked
                    ? 'border-amber-200 bg-amber-50/70 dark:border-amber-800/60 dark:bg-amber-950/30'
                    : 'border-slate-200 bg-slate-50/60 opacity-60 dark:border-slate-800 dark:bg-slate-950/40'
                }`}
              >
                <div className="flex items-center justify-center">
                  <CheckCircle2
                    className={`w-4 h-4 ${
                      b.unlocked ? 'text-amber-600 dark:text-amber-400' : 'text-slate-400'
                    }`}
                  />
                </div>
                <div className="text-[11px] font-bold text-slate-900 dark:text-white break-words">{b.title}</div>
                <div className="text-[10px] text-slate-500 dark:text-slate-400 leading-snug break-words">{b.desc}</div>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-3 min-w-0">
          <div className="flex items-center gap-2 font-bold text-sm text-slate-900 dark:text-white">
            <CalendarDays className="w-4 h-4 text-[#0B57D0] dark:text-blue-400 shrink-0" />
            خطتك المقترحة هذا الأسبوع
          </div>
          <div className="space-y-2.5">
            {studyPlan.map((step, i) => (
              <div
                key={i}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3 rounded-xl sm:rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-3 min-w-0"
              >
                <div className="space-y-0.5 min-w-0">
                  <div className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-1.5 min-w-0">
                    {i === 0 ? (
                      <Target className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                    ) : (
                      <BookOpen className="w-3.5 h-3.5 text-[#0B57D0] shrink-0" />
                    )}
                    <span className="break-words">{step.title}</span>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed break-words">{step.desc}</p>
                </div>
                <Link
                  to={step.link}
                  className="no-print inline-flex min-h-[36px] w-full sm:w-auto items-center justify-center shrink-0 rounded-lg sm:rounded-md bg-[#0B57D0] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0842A0] whitespace-nowrap"
                >
                  {step.cta}
                </Link>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
};
