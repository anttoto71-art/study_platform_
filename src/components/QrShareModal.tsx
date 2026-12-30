import React, {useEffect, useRef, useState} from 'react';
import {Check, Copy, Download, Printer, QrCode, X} from 'lucide-react';
import QRCode from 'qrcode';

interface QrShareModalProps {
  title: string;
  subtitle?: string;
  url: string;
  onClose: () => void;
}

export const QrShareModal: React.FC<QrShareModalProps> = ({title, subtitle, url, onClose}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [dataUrl, setDataUrl] = useState<string>('');
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  useEffect(() => {
    let active = true;
    setError('');
    const render = async () => {
      try {
        if (canvasRef.current) {
          await QRCode.toCanvas(canvasRef.current, url, {
            width: 240,
            margin: 2,
            color: {dark: '#0F172A', light: '#FFFFFF'},
            errorCorrectionLevel: 'M',
          });
        }
        const generated = await QRCode.toDataURL(url, {
          width: 480,
          margin: 2,
          color: {dark: '#0F172A', light: '#FFFFFF'},
          errorCorrectionLevel: 'M',
        });
        if (active) setDataUrl(generated);
      } catch {
        if (active) setError('تعذر توليد رمز QR حاليًا.');
      }
    };
    void render();
    return () => {
      active = false;
    };
  }, [url]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setError('تعذر نسخ الرابط تلقائيًا، يمكنك تحديده ونسخه يدويًا.');
    }
  };

  const handleDownload = () => {
    if (!dataUrl) return;
    const a = document.createElement('a');
    a.href = dataUrl;
    const safeName = title.replace(/[^\u0600-\u06FFa-zA-Z0-9_-]+/g, '_').slice(0, 40) || 'qr-share';
    a.download = `qr-${safeName}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="qr-share-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-sm rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-5 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <h2
              id="qr-share-title"
              className="text-base font-extrabold text-slate-900 dark:text-white flex items-center gap-2"
            >
              <QrCode className="w-4.5 h-4.5 text-[#0B57D0] dark:text-blue-400 shrink-0" />
              <span className="truncate">مشاركة سريعة بـ QR</span>
            </h2>
            <p className="text-xs font-semibold text-slate-700 dark:text-slate-300 leading-snug break-words">
              {title}
            </p>
            {subtitle && (
              <p className="text-[11px] text-slate-500 dark:text-slate-400">{subtitle}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق نافذة المشاركة"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex flex-col items-center justify-center rounded-xl border border-slate-200 dark:border-slate-800 bg-white p-4">
          {error ? (
            <div className="py-10 text-center text-xs text-red-600">{error}</div>
          ) : (
            <canvas ref={canvasRef} className="max-w-full h-auto rounded-lg" aria-label={`رمز QR لـ ${title}`} />
          )}
          <div className="mt-2 text-[11px] text-slate-500">امسح الرمز بكاميرا الهاتف للفتح مباشرة</div>
        </div>

        <div className="flex items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950/60 px-3 py-2">
          <input
            type="text"
            readOnly
            dir="ltr"
            value={url}
            onFocus={(e) => e.currentTarget.select()}
            className="w-full min-w-0 bg-transparent text-xs font-mono text-slate-700 dark:text-slate-200 focus:outline-none"
          />
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#0B57D0] px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-[#0842A0] cursor-pointer whitespace-nowrap"
          >
            {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            {copied ? 'تم' : 'نسخ'}
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={!dataUrl}
            onClick={handleDownload}
            className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            <Download className="w-4 h-4 shrink-0" />
            تحميل الصورة
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
          >
            <Printer className="w-4 h-4 shrink-0" />
            طباعة
          </button>
        </div>
      </div>
    </div>
  );
};
