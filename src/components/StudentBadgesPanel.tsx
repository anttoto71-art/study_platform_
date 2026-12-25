import React from 'react';
import {Award, CheckCircle2, Lock} from 'lucide-react';
import type {StudentBadge} from '../utils/studyEnhancements';

interface Props {
  badges: StudentBadge[];
}

export const StudentBadgesPanel: React.FC<Props> = ({badges}) => {
  const unlockedCount = badges.filter((b) => b.unlocked).length;

  return (
    <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 space-y-4 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center gap-2 min-w-0">
          <Award className="w-4 h-4 text-amber-500 shrink-0" />
          <h2 className="text-base font-bold text-slate-900 dark:text-white">شارات الإنجاز والتفوق</h2>
        </div>
        <span className="text-xs font-mono tabular-nums font-semibold text-slate-600 dark:text-slate-400 shrink-0">
          {unlockedCount} / {badges.length} مكتسبة
        </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 sm:gap-3">
        {badges.map((badge) => {
          const toneMap = {
            blue: 'border-blue-200 bg-blue-50/70 dark:border-blue-900/60 dark:bg-blue-950/20 text-[#0B57D0] dark:text-blue-300',
            emerald: 'border-emerald-200 bg-emerald-50/70 dark:border-emerald-900/60 dark:bg-emerald-950/20 text-emerald-700 dark:text-emerald-300',
            amber: 'border-amber-200 bg-amber-50/70 dark:border-amber-900/60 dark:bg-amber-950/20 text-amber-700 dark:text-amber-300',
            violet: 'border-violet-200 bg-violet-50/70 dark:border-violet-900/60 dark:bg-violet-950/20 text-violet-700 dark:text-violet-300',
            rose: 'border-rose-200 bg-rose-50/70 dark:border-rose-900/60 dark:bg-rose-950/20 text-rose-700 dark:text-rose-300',
          };
          return (
            <div
              key={badge.id}
              className={`rounded-xl border p-3.5 space-y-1.5 min-w-0 ${
                badge.unlocked
                  ? toneMap[badge.tone]
                  : 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/20 text-slate-500 dark:text-slate-400 opacity-75'
              }`}
            >
              <div className="flex items-center justify-between gap-2 min-w-0">
                <span className="text-xs font-bold break-words">{badge.title}</span>
                {badge.unlocked ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                ) : (
                  <Lock className="w-3.5 h-3.5 shrink-0 opacity-70" />
                )}
              </div>
              <p className="text-[11px] opacity-90 leading-relaxed break-words">{badge.description}</p>
              <div className="text-[10px] font-mono tabular-nums font-semibold pt-0.5">{badge.progressLabel}</div>
            </div>
          );
        })}
      </div>
    </section>
  );
};
