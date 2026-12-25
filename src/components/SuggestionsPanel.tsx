import React from 'react';
import {Link} from 'react-router-dom';
import {ArrowLeft, CheckCircle2, Lightbulb} from 'lucide-react';

export type SuggestionTone = 'primary' | 'amber' | 'emerald';

export interface SuggestionItem {
  id: string;
  title: string;
  description: string;
  ctaLabel: string;
  to?: string;
  onClick?: () => void;
  tone?: SuggestionTone;
}

interface SuggestionsPanelProps {
  title?: string;
  subtitle?: string;
  items: SuggestionItem[];
  emptyText?: string;
}

const TONE_ACCENT: Record<SuggestionTone, string> = {
  primary: 'bg-[#0B57D0] dark:bg-blue-400',
  amber: 'bg-amber-500 dark:bg-amber-400',
  emerald: 'bg-emerald-500 dark:bg-emerald-400',
};

const TONE_CTA: Record<SuggestionTone, string> = {
  primary: 'text-[#0B57D0] dark:text-blue-400 hover:text-[#0842A0] dark:hover:text-blue-300',
  amber: 'text-amber-700 dark:text-amber-400 hover:text-amber-800 dark:hover:text-amber-300',
  emerald: 'text-emerald-700 dark:text-emerald-400 hover:text-emerald-800 dark:hover:text-emerald-300',
};

export const SuggestionsPanel: React.FC<SuggestionsPanelProps> = ({
  title = 'اقتراحات لك',
  subtitle,
  items,
  emptyText = 'كل شيء على ما يرام حاليًا ولا توجد مهام عاجلة مقترحة.',
}) => {
  return (
    <section
      aria-label={title}
      className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 space-y-4 min-w-0"
    >
      <div className="flex items-start gap-2.5 border-b border-slate-100 dark:border-slate-800 pb-3">
        <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-blue-50 dark:bg-blue-950/50 text-[#0B57D0] dark:text-blue-400 mt-0.5">
          <Lightbulb className="w-4 h-4" />
        </span>
        <div className="min-w-0">
          <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white">{title}</h2>
          {subtitle && (
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 leading-relaxed">
              {subtitle}
            </p>
          )}
        </div>
      </div>

      {items.length === 0 ? (
        <div className="flex items-center gap-2.5 py-2 text-sm text-slate-600 dark:text-slate-300">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
          <span>{emptyText}</span>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-3.5">
          {items.map((item) => {
            const tone: SuggestionTone = item.tone || 'primary';
            const inner = (
              <>
                <div className="space-y-1.5 min-w-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className={`h-2 w-2 rounded-full shrink-0 ${TONE_ACCENT[tone]}`} aria-hidden="true" />
                    <h3 className="text-sm font-bold text-slate-900 dark:text-white leading-snug break-words min-w-0">
                      {item.title}
                    </h3>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed pr-4 break-words">
                    {item.description}
                  </p>
                </div>
                <div
                  className={`inline-flex min-h-[28px] items-center gap-1 text-xs font-bold pt-2 pr-4 whitespace-nowrap ${TONE_CTA[tone]}`}
                >
                  <span>{item.ctaLabel}</span>
                  <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
                </div>
              </>
            );

            const cls =
              'group flex flex-col justify-between gap-2 min-w-0 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-3.5 sm:p-4 text-right hover:border-[#0B57D0]/50 dark:hover:border-blue-500/50 transition-colors';

            if (item.onClick) {
              return (
                <button key={item.id} type="button" onClick={item.onClick} className={`${cls} cursor-pointer w-full`}>
                  {inner}
                </button>
              );
            }

            return (
              <Link key={item.id} to={item.to || '/'} className={cls}>
                {inner}
              </Link>
            );
          })}
        </div>
      )}
    </section>
  );
};
