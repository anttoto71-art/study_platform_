import React from 'react';
import {Link} from 'react-router-dom';
import {MessageCircle, Moon, Phone, Sun} from 'lucide-react';
import {useApp} from '../contexts/AppContext';
import {PWAInstallButton} from './PWAInstallButton';

export const Footer: React.FC = () => {
  const {theme, toggleTheme, isStaff, isTeacher, isLibrarian, libraryInfo} = useApp();
  const cleanLibPhone = (libraryInfo.phone || '').replace(/[^\d+]/g, '');
  const panelLabel = isTeacher
    ? 'الدخول إلى لوحة المعلم'
    : isLibrarian
      ? 'الدخول إلى لوحة المطبعة'
      : 'الدخول إلى لوحة الإدارة';

  return (
    <footer className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 mt-16 no-print">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 py-10">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
          <div>
            <div className="text-lg font-extrabold text-slate-900 dark:text-white">منصة المذاكرة</div>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400 leading-relaxed max-w-xs">
              منصة تعليمية شاملة للمناهج والملازم والامتحانات الإلكترونية بتصحيح فوري وذكي للصفوف من الرابع الابتدائي حتى الثالث الإعدادي.
            </p>
          </div>

          <div className="flex flex-col gap-2 text-sm">
            <span className="font-semibold text-slate-900 dark:text-white mb-1">أقسام المنصة</span>
            {!isLibrarian && (
              <>
                <Link to="/library/textbooks" className="text-slate-600 dark:text-slate-400 hover:text-[#0B57D0] dark:hover:text-blue-400">
                  المناهج والكتب المدرسية
                </Link>
                <Link to="/library/notes" className="text-slate-600 dark:text-slate-400 hover:text-[#0B57D0] dark:hover:text-blue-400">
                  الملازم والملخصات
                </Link>
              </>
            )}
            <Link to="/print" className="text-slate-600 dark:text-slate-400 hover:text-[#0B57D0] dark:hover:text-blue-400">
              مركز الطباعة والمنتجات
            </Link>
            <Link to="/services" className="text-slate-600 dark:text-slate-400 hover:text-[#0B57D0] dark:hover:text-blue-400">
              خدماتنا
            </Link>
            {!isLibrarian && (
              <Link to="/exams" className="text-slate-600 dark:text-slate-400 hover:text-[#0B57D0] dark:hover:text-blue-400">
                الامتحانات الإلكترونية
              </Link>
            )}
            {!isStaff && (
              <Link to="/practice" className="text-slate-600 dark:text-slate-400 hover:text-[#0B57D0] dark:hover:text-blue-400">
                تدريب على الأخطاء
              </Link>
            )}
          </div>

          <div className="flex flex-col items-start gap-3">
            <span className="text-sm font-semibold text-slate-900 dark:text-white">الإعدادات والتطبيق</span>
            <div className="flex flex-wrap items-center gap-2">
              <PWAInstallButton />
              <button
                onClick={toggleTheme}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
              >
                {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
                {theme === 'dark' ? 'الوضع النهاري' : 'الوضع الليلي'}
              </button>
            </div>
            {cleanLibPhone && (
              <a
                href={`tel:${cleanLibPhone}`}
                dir="ltr"
                className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-mono font-bold text-[#0B57D0] hover:bg-blue-100 dark:border-blue-900 dark:bg-blue-950/50 dark:text-blue-300"
                title={libraryInfo.libraryName || 'رقم المكتبة'}
              >
                <Phone className="w-3.5 h-3.5" />
                {libraryInfo.phone}
                <span className="font-sans text-[11px] font-semibold mr-1" dir="rtl">
                  {libraryInfo.libraryName || 'المكتبة'}
                </span>
              </a>
            )}
            {isStaff && (
              <Link to="/admin" className="text-xs font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline">
                {panelLabel}
              </Link>
            )}
          </div>
        </div>

        <div className="mt-8 pt-6 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4 text-xs text-slate-500 dark:text-slate-400">
          <div className="flex flex-wrap items-center gap-2">
            <span>© {new Date().getFullYear()} جميع الحقوق محفوظة لـ</span>
            <span className="font-bold text-slate-800 dark:text-slate-200">مهندس نادي عباس</span>
            <span>·</span>
            <a
              href="https://wa.me/201095468793"
              target="_blank"
              rel="noopener noreferrer"
              dir="ltr"
              className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-mono font-bold text-emerald-700 transition hover:bg-emerald-100 dark:border-emerald-800/70 dark:bg-emerald-950/50 dark:text-emerald-300 dark:hover:bg-emerald-900/50"
              title="تواصل عبر واتساب"
            >
              <MessageCircle className="h-3.5 w-3.5" />
              01095468793
            </a>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <Link to="/privacy" className="hover:text-[#0B57D0] dark:hover:text-blue-400 underline-offset-4 hover:underline">
              سياسة الخصوصية والشروط
            </Link>
            <span>متوافق مع الهواتف والحاسوب · الصفوف من 4 ابتدائي حتى 3 إعدادي</span>
          </div>
        </div>
      </div>
    </footer>
  );
};
