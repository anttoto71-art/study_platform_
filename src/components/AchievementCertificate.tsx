import React, {useState} from 'react';
import {Award, Download, Printer, X} from 'lucide-react';
import {getGradeName} from '../types';

interface Props {
  studentName: string;
  examTitle: string;
  subject: string;
  gradeId: number;
  score: number;
  maxScore: number;
  percentage: number;
  dateLabel: string;
  onClose: () => void;
}

export const AchievementCertificate: React.FC<Props> = ({
  studentName,
  examTitle,
  subject,
  gradeId,
  score,
  maxScore,
  percentage,
  dateLabel,
  onClose,
}) => {
  const [downloading, setDownloading] = useState(false);
  const roundedPct = Math.round(percentage);
  const tierLabel =
    roundedPct >= 95
      ? 'تقدير امتياز مع مرتبة الشرف'
      : roundedPct >= 90
        ? 'تقدير امتياز'
        : roundedPct >= 85
          ? 'تقدير جيد جدًا مرتفع'
          : 'تقدير جيد جدًا';

  const renderCertificateCanvas = async (): Promise<HTMLCanvasElement | null> => {
    try {
      if (document.fonts?.ready) {
        await document.fonts.ready;
      }
    } catch {
      // ignore font loading failures
    }
    const canvas = document.createElement('canvas');
    canvas.width = 1400;
    canvas.height = 980;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

      // Background
      ctx.fillStyle = '#F8FAFC';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      // Outer border
      ctx.strokeStyle = '#0B57D0';
      ctx.lineWidth = 18;
      ctx.strokeRect(36, 36, canvas.width - 72, canvas.height - 72);

      // Inner accent border
      ctx.strokeStyle = '#D97706';
      ctx.lineWidth = 4;
      ctx.strokeRect(64, 64, canvas.width - 128, canvas.height - 128);

      // Top ribbon text
      ctx.direction = 'rtl';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#0B57D0';
      ctx.font = 'bold 34px Cairo, system-ui, sans-serif';
      ctx.fillText('منصة المذاكرة', canvas.width / 2, 165);

      ctx.fillStyle = '#0F172A';
      ctx.font = 'bold 64px Cairo, system-ui, sans-serif';
      ctx.fillText('شهادة تقدير وتفوق', canvas.width / 2, 265);

      ctx.fillStyle = '#475569';
      ctx.font = '32px Cairo, system-ui, sans-serif';
      ctx.fillText('تشهد منصة المذاكرة بأن الطالب / الطالبة', canvas.width / 2, 355);

      ctx.fillStyle = '#0B57D0';
      ctx.font = 'bold 56px Cairo, system-ui, sans-serif';
      ctx.fillText(studentName, canvas.width / 2, 445);

      // Divider
      ctx.strokeStyle = '#CBD5E1';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(320, 480);
      ctx.lineTo(1080, 480);
      ctx.stroke();

      ctx.fillStyle = '#334155';
      ctx.font = '30px Cairo, system-ui, sans-serif';
      ctx.fillText(`قد أتمّ بنجاح امتحان: «${examTitle}»`, canvas.width / 2, 550);
      ctx.fillText(`${subject} · ${getGradeName(gradeId)}`, canvas.width / 2, 608);

      // Score box
      ctx.fillStyle = '#EFF6FF';
      ctx.fillRect(420, 650, 560, 110);
      ctx.strokeStyle = '#BFDBFE';
      ctx.lineWidth = 3;
      ctx.strokeRect(420, 650, 560, 110);

      ctx.fillStyle = '#0B57D0';
      ctx.font = 'bold 42px Cairo, system-ui, sans-serif';
      ctx.fillText(`${score} / ${maxScore}  (${roundedPct}%)`, canvas.width / 2, 706);

      ctx.fillStyle = '#B45309';
      ctx.font = 'bold 26px Cairo, system-ui, sans-serif';
      ctx.fillText(tierLabel, canvas.width / 2, 744);

      // Footer
      ctx.fillStyle = '#64748B';
      ctx.font = '24px Cairo, system-ui, sans-serif';
      ctx.fillText(`تاريخ الإصدار: ${dateLabel}`, canvas.width / 2, 855);
      ctx.fillText('نتمنى لك دوام التفوق والنجاح', canvas.width / 2, 895);

    return canvas;
  };

  const handleDownloadPng = async () => {
    setDownloading(true);
    try {
      const canvas = await renderCertificateCanvas();
      if (!canvas) return;
      const url = canvas.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = url;
      a.download = `شهادة-${studentName.replace(/\s+/g, '-')}-${roundedPct}.png`;
      a.click();
    } finally {
      setDownloading(false);
    }
  };

  const handlePrintCertificate = async () => {
    const canvas = await renderCertificateCanvas();
    if (!canvas) {
      window.print();
      return;
    }
    const imgData = canvas.toDataURL('image/png');
    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    document.body.appendChild(iframe);
    const doc = iframe.contentWindow?.document;
    if (doc) {
      doc.open();
      doc.write(`<!doctype html><html><head><title>شهادة تقدير</title><style>@page{margin:8mm;}body{margin:0;display:flex;align-items:center;justify-content:center;min-height:100vh;}img{max-width:100%;max-height:95vh;object-fit:contain;}</style></head><body><img src="${imgData}" onload="window.print();" /></body></html>`);
      doc.close();
      setTimeout(() => {
        iframe.remove();
      }, 2000);
    } else {
      iframe.remove();
      window.print();
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-xs">
      <div className="w-full max-w-2xl rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 px-5 py-3.5 no-print">
          <div className="inline-flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
            <Award className="w-4 h-4 text-amber-500" />
            شهادة التقدير والتفوق
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            aria-label="إغلاق الشهادة"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 sm:p-6">
          <div className="rounded-xl border-4 border-[#0B57D0] bg-slate-50 p-2 text-center text-slate-900">
            <div className="rounded-lg border-2 border-amber-500/70 bg-white px-5 py-8 space-y-4">
              <div className="text-xs font-extrabold tracking-wide text-[#0B57D0]">منصة المذاكرة</div>
              <h2 className="text-2xl sm:text-3xl font-extrabold text-slate-900">شهادة تقدير وتفوق</h2>
              <p className="text-xs sm:text-sm text-slate-600">تشهد منصة المذاكرة بأن الطالب / الطالبة</p>
              <div className="text-2xl sm:text-3xl font-extrabold text-[#0B57D0] border-b border-slate-200 pb-3 mx-auto max-w-md">
                {studentName}
              </div>
              <p className="text-xs sm:text-sm text-slate-700 leading-relaxed">
                قد أتمّ بنجاح امتحان <strong className="text-slate-900">«{examTitle}»</strong>
                <br />
                {subject} · {getGradeName(gradeId)}
              </p>
              <div className="inline-flex flex-col items-center rounded-xl border border-blue-200 bg-blue-50 px-6 py-3">
                <span className="text-xl font-extrabold font-mono tabular-nums text-[#0B57D0]">
                  {score} / {maxScore} ({roundedPct}%)
                </span>
                <span className="text-xs font-bold text-amber-700 mt-0.5">{tierLabel}</span>
              </div>
              <div className="pt-2 text-[11px] text-slate-500">
                تاريخ الإصدار: {dateLabel} · نتمنى لك دوام التفوق والنجاح
              </div>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 dark:border-slate-800 px-5 py-3.5 no-print">
          <button
            type="button"
            onClick={() => void handlePrintCertificate()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            طباعة
          </button>
          <button
            type="button"
            onClick={() => void handleDownloadPng()}
            disabled={downloading}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B57D0] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0842A0] disabled:opacity-60 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            {downloading ? 'جاري التجهيز...' : 'تحميل كصورة PNG'}
          </button>
        </div>
      </div>
    </div>
  );
};
