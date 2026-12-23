import React, {useState} from 'react';
import {Link, useLocation} from 'react-router-dom';
import {Bell, ChevronDown, LogOut, Menu, Moon, ShieldCheck, Sun, User, X} from 'lucide-react';
import {useApp} from '../contexts/AppContext';
import {ADMIN_ROLE_LABELS} from '../types';
import {UserAvatar} from './UserAvatar';

interface NavLinkItem {
  to: string;
  label: string;
  match?: (pathname: string, search: string) => boolean;
}

const STUDENT_NAV_LINKS: NavLinkItem[] = [
  {to: '/', label: 'الرئيسية'},
  {to: '/library', label: 'المكتبة'},
  {to: '/exams', label: 'الامتحانات'},
  {to: '/live', label: 'الحصص'},
  {to: '/results', label: 'نتائجي'},
  {to: '/services', label: 'خدماتنا'},
];

const TEACHER_NAV_LINKS: NavLinkItem[] = [
  {to: '/', label: 'الرئيسية'},
  {to: '/library', label: 'المكتبة'},
  {to: '/exams', label: 'الامتحانات'},
  {to: '/live', label: 'الحصص'},
  {to: '/services', label: 'خدماتنا'},
];

const ADMIN_NAV_LINKS: NavLinkItem[] = [
  {to: '/library', label: 'المناهج والملازم'},
  {to: '/exams', label: 'الامتحانات'},
  {to: '/live', label: 'الحصص المباشرة'},
  {to: '/print', label: 'الطباعة والمنتجات'},
  {to: '/services', label: 'خدماتنا'},
];

const LIBRARIAN_NAV_LINKS: NavLinkItem[] = [
  {
    to: '/admin?tab=print&section=orders',
    label: 'الطلبات',
    match: (p, s) => {
      if (!p.startsWith('/admin')) return false;
      const sp = new URLSearchParams(s);
      const sec = sp.get('section');
      return !sec || sec === 'orders';
    },
  },
  {
    to: '/admin?tab=print&section=products',
    label: 'المنتجات',
    match: (p, s) => p.startsWith('/admin') && new URLSearchParams(s).get('section') === 'products',
  },
  {
    to: '/admin?tab=print&section=messages',
    label: 'الرسائل',
    match: (p, s) => p.startsWith('/admin') && new URLSearchParams(s).get('section') === 'messages',
  },
  {
    to: '/admin?tab=print&section=info',
    label: 'بيانات المكتبة',
    match: (p, s) => p.startsWith('/admin') && new URLSearchParams(s).get('section') === 'info',
  },
];

export const Header: React.FC = () => {
  const {
    user,
    authReady,
    profileReady,
    cachedUiHint,
    profile,
    isAdmin,
    isFullAdmin,
    isTeacher,
    isLibrarian,
    isStaff,
    staffRequest,
    adminRole,
    adminMember,
    adminDisplayName,
    adminPhotoURL,
    unreadCount,
    theme,
    toggleTheme,
    loginWithGoogle,
    logout,
  } = useApp();
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const isLinkActive = (item: NavLinkItem) => {
    if (item.match) return item.match(location.pathname, location.search);
    return item.to === '/' ? location.pathname === '/' : location.pathname.startsWith(item.to);
  };
  const isActive = (path: string) =>
    path === '/' ? location.pathname === '/' : location.pathname.startsWith(path);

  const effectiveIsStaff = authReady ? isStaff : Boolean(cachedUiHint?.isAdmin);
  const panelLabel = isTeacher ? 'لوحة المعلم' : isLibrarian ? 'لوحة المطبعة' : 'لوحة الإدارة';
  const roleHeaderLabel = (() => {
    if (isFullAdmin) return 'حساب إدارة المنصة';
    if (isAdmin) return 'حساب مشرف (عرض فقط)';
    if (adminRole) return `حساب ${ADMIN_ROLE_LABELS[adminRole]}`;
    return 'حساب فريق المنصة';
  })();

  const isPendingStaff = Boolean(
    user && !isStaff && staffRequest && (staffRequest.status === 'pending' || staffRequest.status === 'rejected'),
  );

  const navLinks = (() => {
    if (isPendingStaff) return [];
    if (isLibrarian) return LIBRARIAN_NAV_LINKS;
    if (isTeacher) return TEACHER_NAV_LINKS;
    if (isAdmin || (!authReady && cachedUiHint?.isAdmin)) return ADMIN_NAV_LINKS;
    return STUDENT_NAV_LINKS;
  })();

  const displayName = (() => {
    if (!authReady) return cachedUiHint?.displayName || '';
    if (!user) return '';
    if (isStaff) {
      return adminDisplayName || (cachedUiHint?.uid === user.uid ? cachedUiHint.displayName : '') || (isTeacher ? 'المعلم' : isLibrarian ? 'المطبعة' : 'الإدارة');
    }
    if (isPendingStaff) {
      return staffRequest?.displayName || 'طلب قيد المراجعة';
    }
    // Never flash Google's email displayName for students — only platform profile name or cached hint
    if (profile?.displayName) return profile.displayName;
    if (cachedUiHint?.uid === user.uid && cachedUiHint.displayName) return cachedUiHint.displayName;
    return profileReady ? 'حسابي' : '';
  })();

  const avatarPhotoURL = (() => {
    if (!authReady) return cachedUiHint?.photoURL || '';
    if (!user) return '';
    if (isStaff) return adminPhotoURL || user.photoURL || '';
    return profile?.photoURL || user.photoURL || (cachedUiHint?.uid === user.uid ? cachedUiHint.photoURL : '') || '';
  })();

  const showStudentUnread = !effectiveIsStaff && !isPendingStaff && unreadCount > 0;

  return (
    <header className="sticky top-0 z-40 w-full border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-950/95 backdrop-blur-sm no-print">
      <div className="mx-auto max-w-7xl px-3 sm:px-6 h-14 sm:h-16 flex items-center justify-between gap-4 sm:gap-8 min-w-0">
        {/* Zone 1: Single-line brand wordmark */}
        <Link
          to="/"
          className="text-lg sm:text-xl font-extrabold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B57D0] rounded"
        >
          منصة المذاكرة
        </Link>

        {/* Zone 2: Role-tailored single-line navigation links */}
        <nav className="hidden lg:flex items-center gap-6 text-sm font-semibold min-w-0">
          {navLinks.map((link) => (
            <Link
              key={link.to}
              to={link.to}
              className={`whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors ${
                isLinkActive(link)
                  ? 'border-[#0B57D0] text-[#0B57D0] dark:text-blue-400 font-bold'
                  : 'border-transparent text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:border-slate-300 dark:hover:border-slate-600'
              }`}
            >
              {link.label}
            </Link>
          ))}
        </nav>

        {/* Zone 3: Direct panel shortcut for staff + primary actions */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 min-w-0">
          {authReady && user && isStaff && (
            <Link
              to="/admin"
              className={`hidden sm:inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold whitespace-nowrap shrink-0 transition-colors ${
                isActive('/admin')
                  ? 'bg-[#0842A0] text-white'
                  : 'bg-[#0B57D0] text-white hover:bg-[#0842A0]'
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              {panelLabel}
            </Link>
          )}
          {!authReady ? (
            cachedUiHint ? (
              <div className="inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 sm:px-3 py-1.5 text-sm font-semibold text-slate-800 dark:text-slate-100 whitespace-nowrap shrink-0">
                <UserAvatar name={cachedUiHint.displayName} photoURL={cachedUiHint.photoURL} size="xs" />
                {cachedUiHint.displayName ? (
                  <span className="max-w-[85px] sm:max-w-[110px] truncate">{cachedUiHint.displayName}</span>
                ) : (
                  <span className="inline-block h-4 w-14 rounded bg-slate-200 dark:bg-slate-700 animate-pulse" />
                )}
                <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
              </div>
            ) : (
              <div className="h-9 w-24 sm:w-28 rounded-lg bg-slate-200/80 dark:bg-slate-800 animate-pulse" aria-hidden="true" />
            )
          ) : user ? (
            <div className="flex items-center gap-1.5 sm:gap-2">
              {!isLibrarian && (
                <Link
                  to="/notifications"
                  className="relative inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors shrink-0"
                  aria-label="الإشعارات"
                  title="الإشعارات"
                >
                  <Bell className="h-4.5 w-4.5" />
                  {showStudentUnread && (
                    <span className="absolute -top-1.5 -left-1.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full border-2 border-white dark:border-slate-950 bg-[#0B57D0] px-1 text-[10px] font-bold font-mono tabular-nums text-white">
                      {unreadCount > 99 ? '99+' : unreadCount}
                    </span>
                  )}
                </Link>
              )}
              <div className="relative">
                <button
                  onClick={() => setMenuOpen((o) => !o)}
                  className="inline-flex items-center gap-1.5 sm:gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 sm:px-3 py-1.5 text-sm font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  aria-expanded={menuOpen}
                >
                  <UserAvatar name={displayName || user.email || 'مستخدم'} photoURL={avatarPhotoURL} size="xs" />
                  {displayName ? (
                    <span className="max-w-[78px] sm:max-w-[115px] truncate">{displayName}</span>
                  ) : (
                    <span className="inline-block h-4 w-14 rounded bg-slate-200 dark:bg-slate-700 animate-pulse" />
                  )}
                  <ChevronDown className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-slate-500 shrink-0" />
                </button>

              {menuOpen && (
                <>
                  <div className="fixed inset-0 z-10" onClick={() => setMenuOpen(false)} />
                  <div className="absolute left-0 mt-2 w-56 z-20 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-lg py-1.5">
                    {isStaff && (
                      <div className="px-4 py-2 border-b border-slate-100 dark:border-slate-800 mb-1">
                        <div className="text-xs font-bold text-[#0B57D0] dark:text-blue-400">
                          {roleHeaderLabel}
                        </div>
                        {adminMember?.specialty && (
                          <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300 truncate">
                            {adminMember.specialty}
                          </div>
                        )}
                        <div className="text-[11px] text-slate-500 truncate">{user.email}</div>
                      </div>
                    )}
                    <Link
                      to="/profile"
                      onClick={() => setMenuOpen(false)}
                      className="flex items-center gap-2.5 px-4 py-2 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      <User className="w-4 h-4 text-slate-500" />
                      {isStaff ? 'بيانات حسابي' : 'الملف الشخصي'}
                    </Link>
                    {!isLibrarian && (
                      <Link
                        to="/notifications"
                        onClick={() => setMenuOpen(false)}
                        className="flex items-center justify-between px-4 py-2 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                      >
                        <span className="flex items-center gap-2.5">
                          <Bell className="w-4 h-4 text-slate-500" />
                          الإشعارات
                        </span>
                        {showStudentUnread && (
                          <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-[#0B57D0] px-1.5 text-[11px] font-bold font-mono tabular-nums text-white">
                            {unreadCount > 99 ? '99+' : unreadCount}
                          </span>
                        )}
                      </Link>
                    )}
                    {!isStaff && !isPendingStaff && (
                      <>
                        <Link
                          to="/practice"
                          onClick={() => setMenuOpen(false)}
                          className="flex items-center gap-2.5 px-4 py-2 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                        >
                          تدريب على الأخطاء
                        </Link>
                        <Link
                          to="/leaderboard"
                          onClick={() => setMenuOpen(false)}
                          className="flex items-center gap-2.5 px-4 py-2 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                        >
                          لوحة الشرف
                        </Link>
                        <Link
                          to="/print"
                          onClick={() => setMenuOpen(false)}
                          className="flex items-center gap-2.5 px-4 py-2 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                        >
                          مركز الطباعة
                        </Link>
                      </>
                    )}
                    {isTeacher && (
                      <Link
                        to="/print"
                        onClick={() => setMenuOpen(false)}
                        className="flex items-center gap-2.5 px-4 py-2 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                      >
                        طلبات الطباعة
                      </Link>
                    )}
                    {isStaff && (
                      <Link
                        to="/admin"
                        onClick={() => setMenuOpen(false)}
                        className="flex items-center gap-2.5 px-4 py-2 text-sm font-semibold text-[#0B57D0] dark:text-blue-400 hover:bg-blue-50/70 dark:hover:bg-slate-800"
                      >
                        <ShieldCheck className="w-4 h-4" />
                        {panelLabel}
                      </Link>
                    )}
                    <button
                      onClick={() => {
                        toggleTheme();
                        setMenuOpen(false);
                      }}
                      className="w-full flex items-center gap-2.5 px-4 py-2 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      {theme === 'dark' ? <Sun className="w-4 h-4 text-amber-500" /> : <Moon className="w-4 h-4 text-slate-500" />}
                      {theme === 'dark' ? 'الوضع النهاري' : 'الوضع الليلي'}
                    </button>
                    <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                    <button
                      onClick={() => {
                        setMenuOpen(false);
                        void logout();
                      }}
                      className="w-full flex items-center gap-2.5 px-4 py-2 text-sm text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                    >
                      <LogOut className="w-4 h-4" />
                      تسجيل الخروج
                    </button>
                  </div>
                </>
              )}
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={toggleTheme}
                className="inline-flex items-center justify-center w-9 h-9 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                aria-label={theme === 'dark' ? 'الوضع النهاري' : 'الوضع الليلي'}
                title={theme === 'dark' ? 'الوضع النهاري' : 'الوضع الليلي'}
              >
                {theme === 'dark' ? <Sun className="w-4 h-4 text-amber-500" /> : <Moon className="w-4 h-4" />}
              </button>
              <button
                onClick={() => void loginWithGoogle()}
                className="rounded-lg bg-[#0B57D0] px-4 py-2 text-sm font-semibold text-white hover:bg-[#0842A0] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                تسجيل الدخول
              </button>
            </div>
          )}

          <button
            onClick={() => setMobileNavOpen((o) => !o)}
            className="lg:hidden inline-flex items-center justify-center w-10 h-10 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 cursor-pointer"
            aria-label="القائمة"
          >
            {mobileNavOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>
      </div>

      {/* Mobile Navigation Panel */}
      {mobileNavOpen && (
        <div className="lg:hidden border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 px-4 py-3 flex flex-col gap-1">
          {isStaff && (
            <Link
              to="/admin"
              onClick={() => setMobileNavOpen(false)}
              className="inline-flex items-center gap-2 rounded-lg bg-[#0B57D0] px-3 py-2.5 text-sm font-bold text-white mb-1"
            >
              <ShieldCheck className="w-4 h-4" />
              {panelLabel}
            </Link>
          )}
          {navLinks.map((link) => (
            <Link
              key={link.to}
              to={link.to}
              onClick={() => setMobileNavOpen(false)}
              className={`rounded-lg px-3 py-2.5 text-sm font-medium ${
                isLinkActive(link)
                  ? 'bg-blue-50 text-[#0B57D0] dark:bg-blue-950/40 dark:text-blue-400 font-semibold'
                  : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              {link.label}
            </Link>
          ))}
          {!isStaff && !isPendingStaff && (
            <div className="mt-1 pt-2 border-t border-slate-100 dark:border-slate-800 flex flex-col gap-1">
              <Link
                to="/practice"
                onClick={() => setMobileNavOpen(false)}
                className="rounded-lg px-3 py-2 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                تدريب على الأخطاء
              </Link>
              <Link
                to="/leaderboard"
                onClick={() => setMobileNavOpen(false)}
                className="rounded-lg px-3 py-2 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                لوحة الشرف
              </Link>
              <Link
                to="/print"
                onClick={() => setMobileNavOpen(false)}
                className="rounded-lg px-3 py-2 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                مركز الطباعة
              </Link>
            </div>
          )}
          {isTeacher && (
            <Link
              to="/print"
              onClick={() => setMobileNavOpen(false)}
              className="mt-1 pt-2 border-t border-slate-100 dark:border-slate-800 rounded-lg px-3 py-2 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              طلبات الطباعة
            </Link>
          )}
          {isPendingStaff && (
            <div className="px-3 py-2 text-xs text-amber-700 dark:text-amber-300 font-medium">
              حسابك قيد مراجعة الإدارة. بيانات التواصل بالأسفل.
            </div>
          )}
        </div>
      )}
    </header>
  );
};
