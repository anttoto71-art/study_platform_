/**
 * Converts Arabic-Indic digits (٠١٢٣٤٥٦٧٨٩) and Persian digits to ASCII digits.
 */
export function normalizeDigits(input: string): string {
  const arabicIndic = '٠١٢٣٤٥٦٧٨٩';
  const persian = '۰۱۲۳۴۵۶۷۸۹';
  return input
    .split('')
    .map((ch) => {
      const a = arabicIndic.indexOf(ch);
      if (a !== -1) return String(a);
      const p = persian.indexOf(ch);
      if (p !== -1) return String(p);
      return ch;
    })
    .join('');
}

/**
 * Validates Egyptian mobile phone number (11 digits starting with 01).
 */
export function isValidEgyptianPhone(phone: string): boolean {
  if (!phone.trim()) return true; // optional before completion
  return /^01[0-9]{9}$/.test(normalizeDigits(phone.trim()));
}

/**
 * Normalizes Arabic text for search (strips diacritics and unifies hamza/taa marbuta/alif maqsura).
 */
export function normalizeArabicSearch(text: string): string {
  return normalizeDigits(text)
    .toLowerCase()
    .replace(/[\u0610-\u061A\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .trim();
}

/**
 * Natural sort for Arabic titles containing lesson numbers (e.g. الدرس 2 before الدرس 10).
 */
export function naturalCompareAr(a: string, b: string): number {
  return normalizeDigits(a).localeCompare(normalizeDigits(b), 'ar', {numeric: true, sensitivity: 'base'});
}

/**
 * Parses Arabic duration expressions such as "45 دقيقة", "ساعة ونصف", "ساعتين" into minutes.
 */
export function parseArabicDuration(text: string): number {
  const norm = normalizeArabicSearch(text);
  const numMatch = norm.match(/(\d+)\s*(دقيقه|دقائق|دق|min)/);
  if (numMatch) return Math.max(5, Math.min(300, Number(numMatch[1])));
  if (norm.includes('ساعتين ونصف') || norm.includes('ساعتان ونصف')) return 150;
  if (norm.includes('ساعتين') || norm.includes('ساعتان')) return 120;
  if (norm.includes('ساعه ونصف')) return 90;
  if (norm.includes('ساعه وربع')) return 75;
  if (norm.includes('ساعه')) return 60;
  if (norm.includes('نصف ساعه')) return 30;
  const fallback = norm.match(/(\d+)/);
  if (fallback) return Math.max(5, Math.min(300, Number(fallback[1])));
  return 45;
}

/**
 * Formats seconds as MM:SS or HH:MM:SS.
 */
export function formatCountdown(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/**
 * Formats Firestore-like timestamp into Arabic readable date/time.
 */
export function formatArabicDate(ts?: {toMillis?: () => number; seconds?: number} | null): string {
  if (!ts) return '—';
  const ms = typeof ts.toMillis === 'function' ? ts.toMillis() : (ts.seconds ?? 0) * 1000;
  if (!ms) return '—';
  return new Intl.DateTimeFormat('ar-EG', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(ms));
}

export function getTimestampMs(ts?: {toMillis?: () => number; seconds?: number} | null): number {
  if (!ts) return 0;
  return typeof ts.toMillis === 'function' ? ts.toMillis() : (ts.seconds ?? 0) * 1000;
}

/**
 * Exports rows to UTF-8 BOM CSV for Excel Arabic compatibility.
 */
export function downloadCsv(filename: string, headers: string[], rows: Array<Array<string | number | boolean>>): void {
  const escape = (val: string | number | boolean) => {
    const str = String(val ?? '');
    if (/[",\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  const csv = '\uFEFF' + [headers.map(escape).join(','), ...rows.map((r) => r.map(escape).join(','))].join('\n');
  const blob = new Blob([csv], {type: 'text/csv;charset=utf-8;'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
