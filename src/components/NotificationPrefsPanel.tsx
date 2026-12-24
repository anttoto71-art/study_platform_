import React from 'react';
import {Bell, Moon} from 'lucide-react';
import type {NotificationPrefs} from '../utils/studyEnhancements';

interface Props {
  prefs: NotificationPrefs;
  onChange: (next: NotificationPrefs) => void;
}

const CHANNELS: Array<{key: keyof NotificationPrefs; label: string}> = [
  {key: 'new_exam', label: 'الامتحانات الجديدة'},
  {key: 'live_session', label: 'الحصص المباشرة'},
  {key: 'manual_grade', label: 'نتائج التصحيح اليدوي'},
  {key: 'ai_graded', label: 'نتائج التصحيح الذكي'},
  {key: 'reply_mention', label: 'الردود والإشارات'},
  {key: 'print_order', label: 'تحديثات طلبات الطباعة'},
  {key: 'announcement', label: 'التنبيهات والإعلانات العامة'},
];

export const NotificationPrefsPanel: React.FC<Props> = ({prefs, onChange}) => {
  const toggle = (key: keyof NotificationPrefs) => {
    onChange({...prefs, [key]: !prefs[key]});
  };

  return (
    <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4">
      <div className="inline-flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
        <Bell className="w-4 h-4 text-[#0B57D0] dark:text-blue-400" />
        تخصيص أنواع التنبيهات وساعات الهدوء
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5">
        {CHANNELS.map((ch) => (
          <label
            key={ch.key}
            className="flex items-center gap-2.5 rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/40"
          >
            <input
              type="checkbox"
              checked={Boolean(prefs[ch.key])}
              onChange={() => toggle(ch.key)}
              className="rounded border-slate-300 text-[#0B57D0]"
            />
            <span>{ch.label}</span>
          </label>
        ))}
      </div>

      <div className="border-t border-slate-100 dark:border-slate-800 pt-3 flex flex-wrap items-center justify-between gap-3">
        <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-200 cursor-pointer">
          <input
            type="checkbox"
            checked={prefs.quietHoursEnabled}
            onChange={() => toggle('quietHoursEnabled')}
            className="rounded border-slate-300 text-[#0B57D0]"
          />
          <Moon className="w-3.5 h-3.5 text-slate-500" />
          تفعيل ساعات الهدوء الليلي
        </label>

        {prefs.quietHoursEnabled && (
          <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
            <span>من</span>
            <select
              value={prefs.quietStartHour}
              onChange={(e) => onChange({...prefs, quietStartHour: Number(e.target.value)})}
              className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs font-mono"
            >
              {Array.from({length: 24}, (_, h) => (
                <option key={h} value={h}>
                  {String(h).padStart(2, '0')}:00
                </option>
              ))}
            </select>
            <span>إلى</span>
            <select
              value={prefs.quietEndHour}
              onChange={(e) => onChange({...prefs, quietEndHour: Number(e.target.value)})}
              className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs font-mono"
            >
              {Array.from({length: 24}, (_, h) => (
                <option key={h} value={h}>
                  {String(h).padStart(2, '0')}:00
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
    </section>
  );
};
