import React from 'react';
import {normalizeArabicSearch} from '../utils/arabic';

export function matchesSubjectName(itemSubject: string | undefined, targetSubject: string): boolean {
  if (!targetSubject || targetSubject === 'all') return true;
  const a = normalizeArabicSearch(itemSubject || '').replace(/^ال/, '');
  const b = normalizeArabicSearch(targetSubject).replace(/^ال/, '');
  if (!a || !b) return false;
  return a === b;
}

export function matchKnownSubject(rawSubject: string | undefined, availableSubjects: string[]): string {
  const clean = (rawSubject || '').trim();
  if (!clean) return availableSubjects[0] || 'عربي';
  const found = availableSubjects.find((s) => matchesSubjectName(clean, s));
  return found || availableSubjects[0] || clean;
}

interface SubjectBarProps {
  subjects: string[];
  selectedSubject: string;
  onSelect: (subject: string) => void;
  showAll?: boolean;
  label?: string;
}

export const SubjectBar: React.FC<SubjectBarProps> = ({
  subjects,
  selectedSubject,
  onSelect,
  showAll = true,
  label,
}) => {
  if (subjects.length === 0) return null;

  return (
    <div className="space-y-2">
      {label && <div className="text-xs font-semibold text-slate-500 dark:text-slate-400">{label}</div>}
      <div className="flex flex-nowrap sm:flex-wrap items-center gap-1.5 p-1 bg-slate-100 dark:bg-slate-900 rounded-xl w-full sm:w-fit max-w-full overflow-x-auto no-scrollbar">
        {showAll && (
          <button
            type="button"
            onClick={() => onSelect('all')}
            className={`px-3.5 py-2 min-h-[38px] text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              selectedSubject === 'all'
                ? 'bg-[#0B57D0] text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            كل المواد
          </button>
        )}
        {subjects.map((sub) => {
          const active = selectedSubject !== 'all' && matchesSubjectName(sub, selectedSubject);
          return (
            <button
              key={sub}
              type="button"
              onClick={() => onSelect(sub)}
              className={`px-3.5 py-2 min-h-[38px] text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                active
                  ? 'bg-[#0B57D0] text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {sub}
            </button>
          );
        })}
      </div>
    </div>
  );
};
