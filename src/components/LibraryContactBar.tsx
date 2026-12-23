import React from 'react';
import {Link} from 'react-router-dom';
import {Clock, MapPin, MessageCircle, Phone, Printer, Settings} from 'lucide-react';
import {useApp} from '../contexts/AppContext';

function formatWhatsAppUrl(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (!digits) return '';
  const normalized = digits.startsWith('0') && digits.length === 11 ? `2${digits}` : digits;
  return `https://wa.me/${normalized}`;
}

interface Props {
  showPrintCta?: boolean;
  compact?: boolean;
}

export const LibraryContactBar: React.FC<Props> = ({showPrintCta = false, compact = false}) => {
  const {libraryInfo, libraryLogoUrl, isFullAdmin, isLibrarian} = useApp();
  const phone = (libraryInfo.phone || '').trim();
  const whatsappRaw = (libraryInfo.whatsapp || phone || '').trim();
  const waUrl = formatWhatsAppUrl(whatsappRaw);
  const canManage = isFullAdmin || isLibrarian;

  if (!phone && !libraryInfo.address && !libraryInfo.workingHours && !libraryLogoUrl && !canManage && !showPrintCta) {
    return null;
  }

  return (
    <div
      className={`rounded-2xl border border-blue-200/80 dark:border-blue-900/60 bg-gradient-to-l from-blue-50/90 via-white to-slate-50 dark:from-blue-950/30 dark:via-slate-900 dark:to-slate-900 ${
        compact ? 'p-4' : 'p-5 sm:p-6'
      } shadow-xs`}
    >
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1.5 min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            {libraryLogoUrl ? (
              <img
                src={libraryLogoUrl}
                alt={libraryInfo.libraryName || 'صورة المكتبة'}
                className="h-12 w-12 rounded-xl object-cover border border-slate-200 dark:border-slate-700 bg-white shrink-0"
              />
            ) : (
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[#0B57D0]/10 text-[#0B57D0] dark:bg-blue-500/15 dark:text-blue-400 shrink-0">
                <Printer className="h-4 w-4" />
              </span>
            )}
            <h2 className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white truncate">
              {libraryInfo.libraryName || 'مكتبة منصة المذاكرة'}
            </h2>
            {!libraryInfo.printEnabled && (
              <span className="text-[11px] font-bold text-amber-700 dark:text-amber-300 bg-amber-100/80 dark:bg-amber-950/60 px-2 py-0.5 rounded-md">
                استقبال طلبات الطباعة متوقف مؤقتًا
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
            {phone ? (
              <span className="inline-flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100">
                <Phone className="h-3.5 w-3.5 text-[#0B57D0] dark:text-blue-400" />
                <span>رقم المكتبة:</span>
                <span dir="ltr" className="font-mono font-bold tracking-wide">
                  {phone}
                </span>
              </span>
            ) : canManage ? (
              <Link
                to="/admin?tab=print"
                className="inline-flex items-center gap-1 font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline"
              >
                <Settings className="h-3.5 w-3.5" />
                إضافة رقم المكتبة من لوحة التحكم
              </Link>
            ) : (
              <span className="text-slate-500 dark:text-slate-400">سيتم إضافة رقم تواصل المكتبة قريبًا</span>
            )}

            {libraryInfo.workingHours && (
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3.5 w-3.5 text-slate-400" />
                {libraryInfo.workingHours}
              </span>
            )}

            {libraryInfo.address && (
              <span className="inline-flex items-center gap-1">
                <MapPin className="h-3.5 w-3.5 text-slate-400" />
                {libraryInfo.address}
              </span>
            )}
          </div>

          {libraryInfo.notes && !compact && (
            <p className="text-xs text-slate-600 dark:text-slate-400 max-w-2xl pt-0.5">{libraryInfo.notes}</p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {phone && (
            <a
              href={`tel:${phone.replace(/\s+/g, '')}`}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-bold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
            >
              <Phone className="h-3.5 w-3.5 text-[#0B57D0] dark:text-blue-400" />
              اتصال بالمكتبة
            </a>
          )}
          {waUrl && (
            <a
              href={waUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 dark:border-emerald-800/70 bg-emerald-50 dark:bg-emerald-950/50 px-3.5 py-2 text-xs font-bold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 transition-colors"
            >
              <MessageCircle className="h-3.5 w-3.5" />
              واتساب المكتبة
            </a>
          )}
          {showPrintCta && (
            <Link
              to="/print"
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B57D0] px-4 py-2 text-xs font-bold text-white hover:bg-[#0842A0] transition-colors"
            >
              <Printer className="h-3.5 w-3.5" />
              المنتجات وطلب طباعة ملف
            </Link>
          )}
        </div>
      </div>
    </div>
  );
};
