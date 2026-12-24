import React, {useEffect, useState} from 'react';
import {useNavigate} from 'react-router-dom';
import {
  Bookmark,
  BookmarkCheck,
  Download,
  ExternalLink,
  FileText,
  Flag,
  Loader2,
  Lock,
  NotebookPen,
  Printer,
  WifiOff,
  X,
} from 'lucide-react';
import {collection, doc, serverTimestamp, setDoc} from 'firebase/firestore';
import {db} from '../lib/firebase';
import {getCategoryLabel, getGradeName, type LibraryItem} from '../types';
import {useApp} from '../contexts/AppContext';
import {detectViewerType, getGoogleDriveEmbedUrl} from '../utils/fileStorage';
import {getOfflineFileBlobUrl} from '../utils/offlineFiles';
import {
  getLibraryFileNote,
  getLibraryLastPage,
  setLibraryFileNote,
  setLibraryLastPage,
} from '../utils/storage';

interface Props {
  item: LibraryItem;
  isBookmarked: boolean;
  onToggleBookmark: () => void;
  onClose: () => void;
}

export const ProtectedPdfModal: React.FC<Props> = ({item, isBookmarked, onToggleBookmark, onClose}) => {
  const {profile, user, isAdmin, settings, showToast} = useApp();
  const navigate = useNavigate();
  const [iframeLoaded, setIframeLoaded] = useState(false);
  const [cachedBlobUrl, setCachedBlobUrl] = useState<string | null>(null);
  const [showNotes, setShowNotes] = useState(false);
  const [noteText, setNoteText] = useState(() => getLibraryFileNote(item.id));
  const [lastPage, setLastPage] = useState(() => getLibraryLastPage(item.id));
  const [reportingBroken, setReportingBroken] = useState(false);
  const [reportedBroken, setReportedBroken] = useState(false);
  const viewerType = detectViewerType(item.fileUrl);
  const gdriveEmbedUrl = viewerType === 'gdrive' ? getGoogleDriveEmbedUrl(item.fileUrl) : null;
  const effectiveUrl = cachedBlobUrl || item.fileUrl;
  const isProtected = settings.pdfProtection && !isAdmin;
  const watermarkText = isAdmin
    ? `${user?.displayName || 'إدارة المنصة'} · معاينة إدارية`
    : `${profile?.displayName || user?.displayName || 'طالب'} · ${profile?.phone || user?.email || ''}`;

  useEffect(() => {
    setIframeLoaded(false);
    let active = true;
    let createdUrl: string | null = null;
    void getOfflineFileBlobUrl(item.fileUrl).then((blobUrl) => {
      if (!active) {
        if (blobUrl) URL.revokeObjectURL(blobUrl);
        return;
      }
      createdUrl = blobUrl;
      setCachedBlobUrl(blobUrl);
    });
    return () => {
      active = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [item.fileUrl]);

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-slate-950/90 backdrop-blur-sm"
      onContextMenu={(e) => {
        if (isProtected) e.preventDefault();
      }}
    >
      {/* Top Toolbar */}
      <div className="flex items-center justify-between gap-4 px-4 sm:px-6 h-14 bg-slate-900 border-b border-slate-800 text-white shrink-0">
        <div className="min-w-0">
          <h3 className="text-sm font-bold truncate">{item.title}</h3>
          <p className="text-xs text-slate-400 truncate">
            {getCategoryLabel(item.category)} · {getGradeName(item.gradeId)} · {item.subject}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setShowNotes((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium cursor-pointer ${
              showNotes || noteText.trim()
                ? 'border-amber-400 bg-amber-500/20 text-amber-200'
                : 'border-slate-700 text-slate-200 hover:bg-slate-800'
            }`}
            title="ملاحظاتي الخاصة وآخر صفحة"
          >
            <NotebookPen className="w-4 h-4" />
            <span className="hidden sm:inline">ملاحظاتي</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const params = new URLSearchParams({
                fileUrl: item.fileUrl,
                fileName: item.title,
                ...(item.pagesCount > 0 ? {pages: String(item.pagesCount)} : {}),
              });
              onClose();
              navigate(`/print?${params.toString()}`);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 cursor-pointer"
            title="اطبع هذه الملزمة مباشرةً"
          >
            <Printer className="w-4 h-4" />
            <span className="hidden md:inline">اطبعها</span>
          </button>
          <button
            onClick={onToggleBookmark}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 cursor-pointer"
          >
            {isBookmarked ? <BookmarkCheck className="w-4 h-4 text-blue-400" /> : <Bookmark className="w-4 h-4" />}
            <span className="hidden sm:inline">{isBookmarked ? 'محفوظ' : 'حفظ'}</span>
          </button>
          {user && !isAdmin && (
            <button
              type="button"
              disabled={reportingBroken || reportedBroken}
              onClick={async () => {
                if (!user.emailVerified) {
                  showToast('يجب توثيق بريدك الإلكتروني أولًا لإرسال بلاغ.', 'error');
                  return;
                }
                setReportingBroken(true);
                try {
                  const ref = doc(collection(db, 'supportRequests'));
                  const rawName = (profile?.displayName || user.displayName || 'طالب').trim();
                  const safeName = (rawName.length >= 2 ? rawName : 'طالب').slice(0, 100);
                  await setDoc(ref, {
                    uid: user.uid,
                    studentName: safeName,
                    gradeId: profile?.gradeId ?? item.gradeId,
                    note: `بلاغ عن رابط ملف لا يعمل: ${item.title} (${item.id})`.slice(0, 400),
                    status: 'pending',
                    createdAt: serverTimestamp(),
                    updatedAt: serverTimestamp(),
                  });
                  setReportedBroken(true);
                  showToast('تم إرسال البلاغ للإدارة لفحص الرابط، شكرًا لك!', 'success');
                } catch {
                  showToast('تعذر إرسال البلاغ حاليًا.', 'error');
                } finally {
                  setReportingBroken(false);
                }
              }}
              title="إبلاغ عن رابط لا يعمل"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs font-medium text-amber-300 hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
            >
              <Flag className="w-3.5 h-3.5" />
              <span className="hidden lg:inline">{reportedBroken ? 'تم البلاغ' : 'رابط معطل'}</span>
            </button>
          )}
          {(!isProtected || viewerType === 'office') && (
            <a
              href={item.fileUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B57D0] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0842A0]"
            >
              {viewerType === 'office' ? <Download className="w-3.5 h-3.5" /> : <ExternalLink className="w-3.5 h-3.5" />}
              <span className="hidden sm:inline">{viewerType === 'office' ? 'فتح / تحميل' : 'فتح خارجي'}</span>
            </a>
          )}
          <button
            onClick={onClose}
            className="inline-flex items-center justify-center w-9 h-9 rounded-lg border border-slate-700 text-slate-200 hover:bg-slate-800 cursor-pointer"
            aria-label="إغلاق العارض"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {showNotes && (
        <div className="bg-slate-900 border-b border-slate-800 px-4 sm:px-6 py-3 text-white">
          <div className="mx-auto max-w-4xl flex flex-col sm:flex-row gap-3 items-start sm:items-end">
            <div className="flex-1 w-full space-y-1">
              <label className="text-[11px] font-semibold text-slate-300">
                ملاحظاتك الخاصة على هذا الملف (تُحفظ محليًا على جهازك فقط)
              </label>
              <textarea
                rows={2}
                value={noteText}
                onChange={(e) => setNoteText(e.target.value)}
                placeholder="اكتب أهم القوانين أو الأسئلة التي تريد مراجعتها لاحقًا..."
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-500"
              />
            </div>
            <div className="flex items-end gap-2 shrink-0">
              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-slate-300">آخر صفحة</label>
                <input
                  type="number"
                  min={1}
                  max={5000}
                  value={lastPage}
                  onChange={(e) => setLastPage(Math.max(1, Number(e.target.value) || 1))}
                  className="w-20 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs font-mono text-white"
                />
              </div>
              <button
                type="button"
                onClick={() => {
                  setLibraryFileNote(item.id, noteText);
                  setLibraryLastPage(item.id, lastPage);
                  showToast('تم حفظ ملاحظتك وآخر صفحة محليًا', 'success');
                }}
                className="rounded-lg bg-[#0B57D0] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0842A0] cursor-pointer"
              >
                حفظ
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Viewer Surface */}
      <div className="relative flex-1 overflow-auto flex items-center justify-center p-4 sm:p-8 select-none">
        <div className="relative w-full max-w-4xl bg-white dark:bg-slate-900 rounded-xl overflow-hidden border border-slate-700 shadow-2xl min-h-[65vh] flex flex-col">
          {settings.pdfProtection && (
            <div className="px-4 py-2 bg-slate-800 text-slate-200 text-xs flex items-center gap-2">
              <Lock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              {isAdmin
                ? 'معاينة الإدارة — يظهر الملف للطلاب محميًا بعلامة مائية باسمهم ورقمهم.'
                : 'عرض محمي بعلامة مائية خاصة بحسابك — التحميل المباشر معطّل من قِبل الإدارة.'}
            </div>
          )}

          {cachedBlobUrl && (
            <div className="px-4 py-1.5 bg-emerald-900/90 text-emerald-100 text-xs flex items-center gap-2">
              <WifiOff className="w-3.5 h-3.5 shrink-0" />
              <span>يتم العرض الآن من النسخة المحفوظة بدون إنترنت على جهازك.</span>
            </div>
          )}

          {viewerType === 'pdf' ? (
            <div className="relative flex-1 min-h-[70vh] flex flex-col">
              {!iframeLoaded && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 z-10 pointer-events-none">
                  <Loader2 className="w-6 h-6 animate-spin text-[#0B57D0] dark:text-blue-400" />
                  <span className="text-xs font-semibold">جاري تحميل الملف...</span>
                </div>
              )}
              <iframe
                src={`${effectiveUrl}${isProtected ? '#toolbar=0&navpanes=0' : ''}`}
                title={item.title}
                loading="lazy"
                onLoad={() => setIframeLoaded(true)}
                className="w-full flex-1 min-h-[70vh] border-0 bg-white"
              />
            </div>
          ) : viewerType === 'gdrive' && gdriveEmbedUrl ? (
            <div className="relative flex-1 min-h-[70vh] flex flex-col">
              {!iframeLoaded && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 z-10 pointer-events-none">
                  <Loader2 className="w-6 h-6 animate-spin text-[#0B57D0] dark:text-blue-400" />
                  <span className="text-xs font-semibold">جاري تحميل المعاينة من Google Drive...</span>
                </div>
              )}
              <iframe
                src={gdriveEmbedUrl}
                title={item.title}
                loading="lazy"
                allow="autoplay"
                onLoad={() => setIframeLoaded(true)}
                className="w-full flex-1 min-h-[70vh] border-0 bg-white"
              />
            </div>
          ) : viewerType === 'audio' ? (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center gap-5">
              <FileText className="w-12 h-12 text-[#0B57D0] dark:text-blue-400" />
              <h4 className="text-lg font-bold text-slate-900 dark:text-white">{item.title}</h4>
              <audio
                controls
                controlsList={isProtected ? 'nodownload' : undefined}
                src={effectiveUrl}
                className="w-full max-w-md"
              />
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-lg">
                {item.description || 'ملف صوتي دراسي متاح للاستماع داخل منصة المذاكرة.'}
              </p>
            </div>
          ) : viewerType === 'image' ? (
            <div className="flex-1 flex flex-col items-center justify-center p-6 sm:p-10 text-center">
              <img
                src={effectiveUrl}
                alt={item.title}
                referrerPolicy="no-referrer"
                className="max-h-[56vh] w-auto rounded-lg border border-slate-200 dark:border-slate-700 object-contain pointer-events-none"
              />
              <h4 className="mt-6 text-lg font-bold text-slate-900 dark:text-white">{item.title}</h4>
              <p className="mt-2 text-sm text-slate-600 dark:text-slate-300 max-w-xl leading-relaxed">
                {item.description || 'مرجع دراسي معتمد متاح للمراجعة داخل منصة المذاكرة.'}
              </p>
              <div className="mt-4 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                {item.pagesCount} صفحة · {item.fileSizeMb ? `${item.fileSizeMb} ميجابايت` : 'صورة دراسية'} · {item.folder}
              </div>
            </div>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center p-8 sm:p-12 text-center gap-4">
              <FileText className="w-14 h-14 text-[#0B57D0] dark:text-blue-400" />
              <h4 className="text-xl font-bold text-slate-900 dark:text-white">{item.title}</h4>
              <p className="text-sm text-slate-600 dark:text-slate-300 max-w-xl leading-relaxed">
                {item.description || 'ملف دراسي (Word / PowerPoint / Excel / مرجع خارجي) متاح داخل منصة المذاكرة.'}
              </p>
              <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                {item.pagesCount > 0 ? `${item.pagesCount} صفحة · ` : ''}
                {item.fileSizeMb ? `${item.fileSizeMb} ميجابايت · ` : ''}
                {item.folder}
              </div>
              {(!isProtected || viewerType === 'office') && (
                <a
                  href={item.fileUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-2 inline-flex items-center gap-2 rounded-lg bg-[#0B57D0] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#0842A0]"
                >
                  {viewerType === 'office' ? <Download className="w-4 h-4" /> : <ExternalLink className="w-4 h-4" />}
                  {viewerType === 'office' ? 'فتح أو تحميل الملف' : 'فتح المرجع'}
                </a>
              )}
            </div>
          )}

          {/* Watermark Overlay when pdfProtection is enabled */}
          {settings.pdfProtection && viewerType !== 'audio' && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 pdf-watermark-layer flex flex-wrap items-center justify-around gap-12 p-6 overflow-hidden opacity-25"
            >
              {Array.from({length: 6}).map((_, idx) => (
                <span
                  key={idx}
                  className="-rotate-24 text-sm sm:text-base font-bold text-[#0B57D0] whitespace-nowrap"
                >
                  {watermarkText}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
