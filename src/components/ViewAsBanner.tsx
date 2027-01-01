import React from 'react';
import {useNavigate} from 'react-router-dom';
import {ArrowRightLeft, Eye, LogOut, ShieldCheck} from 'lucide-react';
import {useApp} from '../contexts/AppContext';
import {getViewAsLabel, isViewAsSandbox} from '../types/viewAs';

export const ViewAsBanner: React.FC = () => {
  const {realIsFullAdmin, viewAs, exitViewAs, setViewAsModalOpen} = useApp();
  const navigate = useNavigate();

  if (!realIsFullAdmin || !viewAs) return null;

  const {roleLabel, nameLabel} = getViewAsLabel(viewAs);
  const sandbox = isViewAsSandbox(viewAs);

  const handleExit = () => {
    exitViewAs();
    navigate('/admin');
  };

  return (
    <div
      role="region"
      aria-label="شريط وضع المعاينة للإدارة"
      className="no-print w-full bg-slate-900 dark:bg-slate-950 text-white border-b border-slate-700/80 px-3 sm:px-4 py-1.5 text-xs"
    >
      <div className="mx-auto max-w-7xl flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="inline-flex items-center gap-1 rounded bg-amber-500/20 border border-amber-400/40 px-2 py-0.5 text-[11px] font-bold text-amber-300 shrink-0">
            <Eye className="w-3.5 h-3.5" />
            وضع المعاينة
          </span>
          <span className="font-bold text-white truncate max-w-[220px] sm:max-w-[320px]">
            {nameLabel}
          </span>
          <span className="text-[11px] text-slate-300 shrink-0">({roleLabel})</span>
          <span
            className={`hidden md:inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-semibold shrink-0 ${
              sandbox
                ? 'bg-sky-500/20 text-sky-200 border border-sky-400/30'
                : 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/30'
            }`}
          >
            <ShieldCheck className="w-3 h-3" />
            {sandbox
              ? 'محاكاة بدون حفظ — يُحذف كل شيء عند الخروج'
              : 'حساب فعلي — يصل إشعار لصاحبه عند التعديل فقط'}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setViewAsModalOpen(true)}
            className="inline-flex items-center gap-1 rounded-md border border-slate-600 bg-slate-800 hover:bg-slate-700 px-2.5 py-1 text-[11px] font-semibold text-white cursor-pointer"
          >
            <ArrowRightLeft className="w-3 h-3" />
            <span className="hidden sm:inline">تبديل الدور</span>
          </button>
          <button
            type="button"
            onClick={handleExit}
            className="inline-flex items-center gap-1 rounded-md bg-white text-slate-900 hover:bg-slate-100 px-2.5 py-1 text-[11px] font-bold cursor-pointer"
          >
            <LogOut className="w-3 h-3" />
            <span>العودة للإدارة</span>
          </button>
        </div>
      </div>
    </div>
  );
};
