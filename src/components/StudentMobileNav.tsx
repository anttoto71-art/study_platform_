import React from 'react';
import {Link, useLocation} from 'react-router-dom';
import {useApp} from '../contexts/AppContext';
import {NavIcon, NavIconKey} from './NavIcons';

const MOBILE_STUDENT_TABS: Array<{to: string; label: string; iconKey: NavIconKey; exact: boolean}> = [
  {to: '/', label: 'الرئيسية', iconKey: 'home', exact: true},
  {to: '/library', label: 'المناهج والملازم', iconKey: 'library', exact: false},
  {to: '/print', label: 'المكتبات', iconKey: 'print', exact: false},
  {to: '/exams', label: 'الامتحانات', iconKey: 'exams', exact: false},
  {to: '/live', label: 'الحصص', iconKey: 'live', exact: false},
  {to: '/results', label: 'نتائجي', iconKey: 'results', exact: false},
];

export const StudentMobileNav: React.FC = () => {
  const {user, isStaff, staffRequest} = useApp();
  const {pathname} = useLocation();

  const isPendingStaff = Boolean(
    user &&
      !isStaff &&
      staffRequest &&
      (staffRequest.status === 'pending' || staffRequest.status === 'rejected'),
  );

  // Hide inside active exam runner to keep exams distraction-free
  const isInsideExamRunner = /^\/exams\/[^/]+/.test(pathname);

  if (!user || isStaff || isPendingStaff || isInsideExamRunner) {
    return null;
  }

  return (
    <nav
      aria-label="التنقل السريع للطالب"
      className="lg:hidden fixed bottom-0 inset-x-0 z-30 h-14 border-t border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-950/95 backdrop-blur-sm no-print"
    >
      <div className="grid grid-cols-6 h-full max-w-lg mx-auto">
        {MOBILE_STUDENT_TABS.map((tab) => {
          const active = tab.exact ? pathname === tab.to : pathname.startsWith(tab.to);
          return (
            <Link
              key={tab.to}
              to={tab.to}
              className={`flex flex-col items-center justify-center gap-0.5 px-0.5 text-[9.5px] sm:text-[10px] font-semibold leading-tight text-center transition-colors ${
                active
                  ? 'text-[#0B57D0] dark:text-blue-400'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <NavIcon name={tab.iconKey} active={active} className="w-[19px] h-[19px]" />
              <span>{tab.label}</span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
};
