import React from 'react';
import {Link, useLocation} from 'react-router-dom';
import {
  ArrowLeft,
  Bell,
  BookOpen,
  ClipboardList,
  GraduationCap,
  Printer,
  Radio,
  Sparkles,
  X,
} from 'lucide-react';
import {useSectionUpdates, type AlertSection} from '../contexts/SectionUpdatesContext';

const SECTION_STYLES: Record<
  AlertSection,
  {
    wrapper: string;
    iconWrap: string;
    badge: string;
    button: string;
    Icon: React.FC<{className?: string}>;
  }
> = {
  home: {
    wrapper:
      'border-blue-200 bg-blue-50/95 text-slate-900 dark:border-blue-800/70 dark:bg-blue-950/60 dark:text-slate-100',
    iconWrap: 'bg-[#0B57D0] text-white',
    badge: 'bg-blue-100 text-[#0B57D0] dark:bg-blue-900/70 dark:text-blue-200',
    button: 'bg-[#0B57D0] text-white hover:bg-[#0842A0]',
    Icon: Bell,
  },
  library: {
    wrapper:
      'border-emerald-200 bg-emerald-50/95 text-slate-900 dark:border-emerald-800/70 dark:bg-emerald-950/55 dark:text-slate-100',
    iconWrap: 'bg-emerald-600 text-white',
    badge: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/70 dark:text-emerald-200',
    button: 'bg-emerald-700 text-white hover:bg-emerald-800',
    Icon: BookOpen,
  },
  exams: {
    wrapper:
      'border-blue-200 bg-blue-50/95 text-slate-900 dark:border-blue-800/70 dark:bg-blue-950/55 dark:text-slate-100',
    iconWrap: 'bg-[#0B57D0] text-white',
    badge: 'bg-blue-100 text-[#0B57D0] dark:bg-blue-900/70 dark:text-blue-200',
    button: 'bg-[#0B57D0] text-white hover:bg-[#0842A0]',
    Icon: ClipboardList,
  },
  live: {
    wrapper:
      'border-red-200 bg-red-50/95 text-slate-900 dark:border-red-800/70 dark:bg-red-950/55 dark:text-slate-100',
    iconWrap: 'bg-red-600 text-white',
    badge: 'bg-red-100 text-red-700 dark:bg-red-900/70 dark:text-red-200',
    button: 'bg-red-600 text-white hover:bg-red-700',
    Icon: Radio,
  },
  teachers: {
    wrapper:
      'border-indigo-200 bg-indigo-50/95 text-slate-900 dark:border-indigo-800/70 dark:bg-indigo-950/55 dark:text-slate-100',
    iconWrap: 'bg-indigo-600 text-white',
    badge: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-900/70 dark:text-indigo-200',
    button: 'bg-indigo-600 text-white hover:bg-indigo-700',
    Icon: GraduationCap,
  },
  print: {
    wrapper:
      'border-amber-200 bg-amber-50/95 text-slate-900 dark:border-amber-800/70 dark:bg-amber-950/50 dark:text-slate-100',
    iconWrap: 'bg-amber-600 text-white',
    badge: 'bg-amber-100 text-amber-800 dark:bg-amber-900/70 dark:text-amber-200',
    button: 'bg-amber-600 text-white hover:bg-amber-700',
    Icon: Printer,
  },
};

export const SectionUpdateAlert: React.FC = () => {
  const {activeAlert, dismissAlert} = useSectionUpdates();
  const location = useLocation();

  if (!activeAlert) return null;
  if (location.pathname.startsWith('/admin') || /^\/exams\/[^/]+/.test(location.pathname)) {
    return null;
  }

  const style = SECTION_STYLES[activeAlert.section];
  const Icon = style.Icon;
  const remaining = Math.max(0, activeAlert.count - activeAlert.items.length);

  return (
    <div
      role="status"
      aria-live="polite"
      className="mx-auto max-w-6xl px-3 sm:px-6 pt-2.5 sm:pt-3 no-print"
    >
      <div
        className={`relative flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3 rounded-2xl border px-3 py-2.5 sm:px-4 sm:py-3 shadow-sm transition-all ${style.wrapper}`}
      >
        <div className="flex items-start gap-2.5 sm:gap-3 min-w-0 flex-1">
          <span
            className={`inline-flex h-8 w-8 sm:h-9 sm:w-9 shrink-0 items-center justify-center rounded-xl shadow-xs ${style.iconWrap}`}
          >
            <Icon className={`w-4 h-4 sm:w-4.5 sm:h-4.5 ${activeAlert.hasLiveNow ? 'animate-pulse' : ''}`} />
          </span>

          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 text-xs sm:text-sm font-extrabold">
                <Sparkles className="w-3.5 h-3.5 shrink-0 opacity-80" />
                {activeAlert.title}
              </span>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              {activeAlert.subtitle}
            </p>
            {activeAlert.items.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                {activeAlert.items.map((item) => (
                  <span
                    key={item.id}
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-bold max-w-full sm:max-w-[260px] truncate ${
                      item.isLive
                        ? 'bg-red-600 text-white'
                        : style.badge
                    }`}
                  >
                    {item.isLive && <span className="h-1.5 w-1.5 rounded-full bg-white animate-pulse shrink-0" />}
                    <span className="truncate">{item.label}</span>
                  </span>
                ))}
                {remaining > 0 && (
                  <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                    و{remaining} أخرى
                  </span>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 shrink-0 w-full sm:w-auto pt-1 sm:pt-0">
          {activeAlert.actionTo && activeAlert.actionLabel && (
            <Link
              to={activeAlert.actionTo}
              onClick={dismissAlert}
              className={`flex-1 sm:flex-initial inline-flex items-center justify-center gap-1 rounded-lg px-3 py-2 min-h-[38px] text-xs font-bold whitespace-nowrap transition-colors ${style.button}`}
            >
              {activeAlert.actionLabel}
              <ArrowLeft className="w-3.5 h-3.5" />
            </Link>
          )}
          <button
            type="button"
            onClick={dismissAlert}
            className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-300/80 dark:border-slate-700 bg-white/80 dark:bg-slate-900/70 px-3.5 py-2 min-h-[38px] text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-900 cursor-pointer"
          >
            فهمت
          </button>
          <button
            type="button"
            onClick={dismissAlert}
            aria-label="إغلاق التنبيه"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
};
