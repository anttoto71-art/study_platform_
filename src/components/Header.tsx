import React, {useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {Link, useLocation} from 'react-router-dom';
import {Bell, ChevronDown, LogOut, Moon, ShieldCheck, Sun, User} from 'lucide-react';
import {useApp} from '../contexts/AppContext';
import {ADMIN_ROLE_LABELS} from '../types';
import {UserAvatar} from './UserAvatar';
import {NavIcon, NavIconKey} from './NavIcons';

interface NavLinkItem {
  to: string;
  label: string;
  iconKey: NavIconKey;
  match?: (pathname: string, search: string) => boolean;
}

const STUDENT_NAV_LINKS: NavLinkItem[] = [
  {to: '/', label: 'الرئيسية', iconKey: 'home'},
  {to: '/library', label: 'المناهج والملازم', iconKey: 'library'},
  {to: '/teachers', label: 'المعلمون', iconKey: 'teachers'},
  {to: '/print', label: 'المكتبات', iconKey: 'print'},
  {to: '/exams', label: 'الامتحانات', iconKey: 'exams'},
  {to: '/live', label: 'الحصص', iconKey: 'live'},
  {to: '/results', label: 'نتائجي', iconKey: 'results'},
  {to: '/services', label: 'خدماتنا', iconKey: 'services'},
];

const TEACHER_NAV_LINKS: NavLinkItem[] = [
  {to: '/', label: 'الرئيسية', iconKey: 'home'},
  {to: '/library', label: 'المناهج والملازم', iconKey: 'library'},
  {to: '/teachers', label: 'المعلمون', iconKey: 'teachers'},
  {to: '/print', label: 'المكتبات', iconKey: 'print'},
  {to: '/exams', label: 'الامتحانات', iconKey: 'exams'},
  {to: '/live', label: 'الحصص', iconKey: 'live'},
  {to: '/services', label: 'خدماتنا', iconKey: 'services'},
];

const ADMIN_NAV_LINKS: NavLinkItem[] = [
  {to: '/', label: 'الرئيسية', iconKey: 'home'},
  {to: '/library', label: 'المناهج والملازم', iconKey: 'library'},
  {to: '/teachers', label: 'المعلمون', iconKey: 'teachers'},
  {to: '/exams', label: 'الامتحانات', iconKey: 'exams'},
  {to: '/live', label: 'الحصص المباشرة', iconKey: 'live'},
  {to: '/print', label: 'المكتبات', iconKey: 'print'},
  {to: '/services', label: 'خدماتنا', iconKey: 'services'},
];

const LIBRARIAN_NAV_LINKS: NavLinkItem[] = [
  {
    to: '/admin?tab=print&section=orders',
    label: 'الطلبات',
    iconKey: 'orders',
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
    iconKey: 'products',
    match: (p, s) => p.startsWith('/admin') && new URLSearchParams(s).get('section') === 'products',
  },
  {
    to: '/admin?tab=print&section=info',
    label: 'بيانات المكتبة',
    iconKey: 'print',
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
  const [dockPosition, setDockPosition] = useState<'top' | 'bottom'>('top');
  const lastScrollYRef = useRef(0);
  const cooldownUntilRef = useRef(0);
  const dockPositionRef = useRef<'top' | 'bottom'>('top');
  const isInsideExamRunner = /^\/exams\/[^/]+/.test(location.pathname);

  useEffect(() => {
    dockPositionRef.current = dockPosition;
  }, [dockPosition]);

  // Reset mobile nav back to the top whenever the user switches routes
  useEffect(() => {
    setDockPosition('top');
    dockPositionRef.current = 'top';
    lastScrollYRef.current = typeof window !== 'undefined' ? window.scrollY || 0 : 0;
  }, [location.pathname, location.search]);

  // Scroll listener: switch mobile nav from top to bottom on scroll down, and back up on scroll up
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (isInsideExamRunner) {
      setDockPosition('top');
      return;
    }

    lastScrollYRef.current = window.scrollY || document.documentElement.scrollTop || 0;
    let rafId: number | null = null;

    const updateDock = () => {
      rafId = null;
      if (window.innerWidth >= 1024) {
        if (dockPositionRef.current !== 'top') {
          setDockPosition('top');
        }
        return;
      }

      const currentY = Math.max(0, window.scrollY || document.documentElement.scrollTop || 0);
      const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);

      if (maxScroll < 120) {
        if (dockPositionRef.current !== 'top') setDockPosition('top');
        lastScrollYRef.current = currentY;
        return;
      }

      const now = performance.now();
      if (now < cooldownUntilRef.current) {
        lastScrollYRef.current = currentY;
        return;
      }

      if (currentY <= 40) {
        if (dockPositionRef.current !== 'top') {
          setDockPosition('top');
          cooldownUntilRef.current = now + 340;
        }
        lastScrollYRef.current = currentY;
        return;
      }

      // Ignore elastic bounce at the very bottom on mobile browsers
      if (currentY >= maxScroll - 24) {
        lastScrollYRef.current = currentY;
        return;
      }

      const delta = currentY - lastScrollYRef.current;

      if (delta > 16 && currentY > 72) {
        if (dockPositionRef.current !== 'bottom') {
          setDockPosition('bottom');
          cooldownUntilRef.current = now + 360;
        }
        lastScrollYRef.current = currentY;
      } else if (delta < -16) {
        if (dockPositionRef.current !== 'top') {
          setDockPosition('top');
          cooldownUntilRef.current = now + 360;
        }
        lastScrollYRef.current = currentY;
      }
    };

    const onScroll = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(updateDock);
    };

    const onResize = () => {
      if (window.innerWidth >= 1024 && dockPositionRef.current !== 'top') {
        setDockPosition('top');
      }
    };

    window.addEventListener('scroll', onScroll, {passive: true});
    window.addEventListener('resize', onResize, {passive: true});
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onResize);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [isInsideExamRunner]);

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
  const isDockedBottom = navLinks.length > 0 && !isInsideExamRunner && dockPosition === 'bottom';

  // Expose bottom dock clearance so floating chat buttons smoothly rise above the bar on mobile
  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.style.setProperty(
      '--mobile-nav-bottom-offset',
      isDockedBottom ? 'calc(4rem + env(safe-area-inset-bottom, 0px))' : '0px',
    );
    return () => {
      document.documentElement.style.setProperty('--mobile-nav-bottom-offset', '0px');
    };
  }, [isDockedBottom]);

  const renderMobileTab = (link: NavLinkItem, placement: 'top' | 'bottom', interactive: boolean) => {
    const active = isLinkActive(link);
    return (
      <Link
        key={link.to}
        to={link.to}
        aria-label={link.label}
        aria-current={active ? 'page' : undefined}
        title={link.label}
        tabIndex={interactive ? 0 : -1}
        className={`relative flex-1 min-w-[40px] flex items-center justify-center ${
          placement === 'bottom' ? 'py-2.5' : 'py-2'
        } transition-colors duration-200 ${
          active
            ? 'text-[#0B57D0] dark:text-blue-400'
            : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
        }`}
      >
        <span
          className={`flex items-center justify-center w-9 h-8 rounded-xl transition-colors duration-200 ${
            active ? 'bg-[#0B57D0]/[0.09] dark:bg-blue-400/15' : 'bg-transparent'
          }`}
        >
          <NavIcon name={link.iconKey} active={active} className="w-[22px] h-[22px]" />
        </span>
        <span
          aria-hidden="true"
          className={`absolute ${
            placement === 'bottom' ? 'top-0' : 'bottom-0'
          } h-[2.5px] w-5 rounded-full bg-[#0B57D0] dark:bg-blue-400 transition-all duration-200 ${
            active ? 'opacity-100 scale-x-100' : 'opacity-0 scale-x-0'
          }`}
        />
      </Link>
    );
  };

  return (
    <>
      <header className="relative z-20 w-full border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-950/95 backdrop-blur-sm no-print">
      <div className="mx-auto max-w-7xl px-3 sm:px-6 h-14 sm:h-16 flex items-center justify-between gap-4 sm:gap-8 min-w-0">
        {/* Zone 1: Single-line brand wordmark */}
        <Link
          to="/"
          className="text-lg sm:text-xl font-extrabold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B57D0] rounded"
        >
          منصة المذاكرة
        </Link>

        {/* Zone 2: Role-tailored single-line navigation links */}
        <nav className="hidden lg:flex items-center gap-3.5 xl:gap-5 text-[13px] xl:text-sm font-semibold min-w-0">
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
              aria-label={panelLabel}
              title={panelLabel}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 sm:px-3 py-1.5 text-xs font-bold whitespace-nowrap shrink-0 transition-colors ${
                isActive('/admin')
                  ? 'bg-[#0842A0] text-white'
                  : 'bg-[#0B57D0] text-white hover:bg-[#0842A0]'
              }`}
            >
              <ShieldCheck className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
              <span className="hidden sm:inline">{panelLabel}</span>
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

        </div>
      </div>

      {/* Mobile Outline → Filled Navigation Row (docks at top near top / scrolling up) */}
      {navLinks.length > 0 && (
        <div
          aria-hidden={isDockedBottom}
          className={`lg:hidden grid transition-[grid-template-rows,opacity] duration-250 ease-out ${
            isDockedBottom
              ? 'grid-rows-[0fr] opacity-0 pointer-events-none'
              : 'grid-rows-[1fr] opacity-100'
          }`}
        >
          <nav
            aria-label="التنقل السريع"
            className={`overflow-hidden bg-white/95 dark:bg-slate-950/95 ${
              isDockedBottom ? 'border-t-0' : 'border-t border-slate-100 dark:border-slate-800/80'
            }`}
          >
            <div className="flex items-stretch justify-around px-1 overflow-x-auto">
              {navLinks.map((link) => renderMobileTab(link, 'top', !isDockedBottom))}
            </div>
          </nav>
        </div>
      )}
      </header>

      {/* Mobile Bottom Dock (portal to body so header backdrop-blur never traps fixed positioning) */}
      {navLinks.length > 0 &&
        !isInsideExamRunner &&
        typeof document !== 'undefined' &&
        createPortal(
          <nav
            aria-label="شريط التنقل السفلي"
            aria-hidden={!isDockedBottom}
            className={`lg:hidden fixed bottom-0 inset-x-0 z-40 no-print border-t border-slate-200/85 dark:border-slate-800/85 bg-white/92 dark:bg-slate-950/92 backdrop-blur-md shadow-[0_-4px_20px_rgba(15,23,42,0.06)] dark:shadow-[0_-4px_20px_rgba(0,0,0,0.38)] pb-[env(safe-area-inset-bottom,0px)] transition-[transform,opacity] duration-250 ease-out ${
              isDockedBottom
                ? 'translate-y-0 opacity-100 pointer-events-auto'
                : 'translate-y-full opacity-0 pointer-events-none'
            }`}
          >
            <div className="flex items-stretch justify-around px-1 max-w-lg mx-auto overflow-x-auto">
              {navLinks.map((link) => renderMobileTab(link, 'bottom', isDockedBottom))}
            </div>
          </nav>,
          document.body,
        )}
    </>
  );
};
