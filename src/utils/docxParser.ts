import mammoth from 'mammoth';
import {authedFetch} from '../lib/firebase';
import type {ExamQuestion, ExamType, QuestionType} from '../types';
import {normalizeArabicSearch, normalizeDigits, parseArabicDuration} from './arabic';

export interface ParsedDocxExam {
  title: string;
  subject: string;
  gradeId?: number | null;
  term?: string;
  academicYear?: string;
  examType?: ExamType | null;
  headerText?: string;
  durationMinutes: number;
  questions: ExamQuestion[];
  totalMarks: number;
  warnings: string[];
  parsedBy?: 'ai' | 'local';
  aiError?: string;
}

export function detectGradeIdFromArabic(raw: string): number | null {
  const n = normalizeArabicSearch(normalizeDigits(raw)).replace(/[_|،,–—\-\\/:()[\]]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!n) return null;
  const padded = ` ${n} `;
  const hasPrep = /(?:اعداد|م\s+اعداد|\bprep(?:aratory)?\b)/.test(n);
  const hasPrim = /(?:ابتدا|\bprim(?:ary)?\b|\belem(?:entary)?\b)/.test(n);

  // Explicit stage + ordinal/number (tolerant to separators and Arabic word boundaries)
  if (/(?:(?:الاول|اول|اولي|1)\s*(?:ال)?اعداد|\s(?:1\s*ع|ع\s*1|a\s*1|g\s*7|grade\s*7|prep\s*1|صف\s*7|اولي\s*ع|اول\s*ع)\s)/.test(padded)) return 7;
  if (/(?:(?:الثاني|ثاني|ثانيه|تاني|تانيه|2)\s*(?:ال)?اعداد|\s(?:2\s*ع|ع\s*2|a\s*2|g\s*8|grade\s*8|prep\s*2|صف\s*8|ثانيه\s*ع|تانيه\s*ع|ثاني\s*ع|تاني\s*ع)\s)/.test(padded)) return 8;
  if (/(?:(?:الثالث|ثالث|ثالثه|تالت|تالته|3)\s*(?:ال)?اعداد|\s(?:3\s*ع|ع\s*3|a\s*3|g\s*9|grade\s*9|prep\s*3|صف\s*9|ثالثه\s*ع|تالته\s*ع|ثالث\s*ع|تالت\s*ع)\s)/.test(padded)) return 9;
  if (/(?:(?:الرابع|رابع|رابعه|4)\s*(?:ال)?ابتدا|\s(?:4\s*ب|ب\s*4|b\s*4|g\s*4|grade\s*4|prim\s*4|صف\s*4|رابعه\s*ب|رابع\s*ب)\s)/.test(padded)) return 4;
  if (/(?:(?:الخامس|خامس|خامسه|5)\s*(?:ال)?ابتدا|\s(?:5\s*ب|ب\s*5|b\s*5|g\s*5|grade\s*5|prim\s*5|صف\s*5|خامسه\s*ب|خامس\s*ب)\s)/.test(padded)) return 5;
  if (/(?:(?:السادس|سادس|سادسه|6)\s*(?:ال)?ابتدا|\s(?:6\s*ب|ب\s*6|b\s*6|g\s*6|grade\s*6|prim\s*6|صف\s*6|سادسه\s*ب|سادس\s*ب)\s)/.test(padded)) return 6;

  // "الصف ..." variants where the stage word may be further away in the same line/table row
  if (hasPrep) {
    if (/(?:الصف\s*(?:ال)?اول|\s(?:اولي|اول|1)\s)/.test(padded)) return 7;
    if (/(?:الصف\s*(?:ال)?ثاني|\s(?:ثانيه|تانيه|تاني|ثاني|2)\s)/.test(padded)) return 8;
    if (/(?:الصف\s*(?:ال)?ثالث|\s(?:ثالثه|تالته|تالت|ثالث|3)\s)/.test(padded)) return 9;
  }
  if (hasPrim || /(?:^|\s)(?:الصف|صف)\s*(?:ال)?(?:رابع|خامس|سادس)/.test(n)) {
    if (/(?:رابع|رابعه|\s4\s)/.test(padded)) return 4;
    if (/(?:خامس|خامسه|\s5\s)/.test(padded)) return 5;
    if (/(?:سادس|سادسه|\s6\s)/.test(padded)) return 6;
  }
  return null;
}

function detectTermFromText(raw: string): string {
  const n = normalizeArabicSearch(raw);
  if (/الفصل\s+الدراسي\s+الاول|الترم\s+الاول|ترم\s+اول|نصف\s+العام/.test(n)) return 'الترم الأول';
  if (/الفصل\s+الدراسي\s+الثاني|الترم\s+الثاني|ترم\s+ثاني|ترم\s+تاني|اخر\s+العام/.test(n)) return 'الترم الثاني';
  return '';
}

function detectAcademicYearFromText(raw: string): string {
  const d = normalizeDigits(raw);
  const fullRange = d.match(/(20\d{2})\s*[/\\\-–—]\s*(20\d{2})/);
  if (fullRange) return `${fullRange[1]}/${fullRange[2]}`;
  const shortSecond = d.match(/(20\d{2})\s*[/\\\-–—]\s*(\d{2})\b/);
  if (shortSecond) return `${shortSecond[1]}/20${shortSecond[2]}`;
  const bothShort = d.match(/(?:العام\s*الدراسي|للعام|عام|سنه|لسنه)\s*[:\-–—]?\s*(\d{2})\s*[/\\\-–—]\s*(\d{2})\b/);
  if (bothShort) return `20${bothShort[1]}/20${bothShort[2]}`;
  const singleMatch = d.match(/(?:العام\s+الدراسي|للعام\s+الدراسي|لسنه|لعام|سنه)\s*[:\-–—]?\s*(20\d{2})/);
  if (singleMatch) return singleMatch[1];
  return '';
}

function detectExamTypeFromHeader(raw: string): ExamType | null {
  const n = normalizeArabicSearch(raw);
  if (!n) return null;
  if (/(?:نماذج\s*_?\s*امتحان|نموذج\s*امتحان|نماذج\s*04|نموذج\s+رقم|نموذج|نماذج)/.test(n)) return 'models';
  if (/(?:امتحانات\s*_?\s*موقت|امتحان\s*موقت|اختبار\s*موقت|موقت)/.test(n)) return 'timed';
  if (/(?:اختبارات\s*_?\s*شامل|امتحان\s*شامل|اختبار\s*شامل|شامل|مراجعه\s*نهاي|نصف\s*العام|اخر\s*العام)/.test(n)) {
    return 'comprehensive';
  }
  if (/(?:اختبارات\s*_?\s*الوحد|علي\s*(?:كل\s*)?(?:ال)?وحد|اختبار\s*وحد|امتحان\s*وحد|\bوحد(?:ه|ات)\b)/.test(n)) {
    return 'unit';
  }
  if (/(?:اختبارات\s*_?\s*الدروس|علي\s*(?:كل\s*)?(?:ال)?درس|اختبار\s*درس|امتحان\s*درس|\bدروس\b|\bدرس\b)/.test(n)) {
    return 'lesson';
  }
  return null;
}

const OPTION_LETTER_INDEX: Record<string, number> = {
  'أ': 0,
  'ا': 0,
  'إ': 0,
  'آ': 0,
  a: 0,
  'ب': 1,
  b: 1,
  'ج': 2,
  'جـ': 2,
  c: 2,
  'د': 3,
  d: 3,
  'ه': 4,
  'هـ': 4,
  e: 4,
  'و': 5,
  f: 5,
};

const ANSWER_PREFIX_RE =
  /^(?:(?:الإجابة الصحيحة هي|الاجابة الصحيحة هي|الاجابه الصحيحه هي|الاجابه الصحيحه هى|الإجابة هي|الاجابة هي|الاجابه هى|الإجابة الصحيحة|الاجابة الصحيحة|الاجابه الصحيحه|الإجابة النموذجية|الاجابة النموذجية|نموذج الإجابة|نموذج الاجابة|الإجابة|الاجابة|الإجابه|الاجابه|إجابة|اجابة|الجواب|جواب|الحل|الرد|الصواب|الصح|answer|ans)\s*[:\-–—.]?\s*|^(?:جـ|ج|إ)\s*[:\-–—]\s*|^(?:✓|✔|⇒|=>|←|→)\s*)(.+)$/i;

const ANSWER_KEY_HEADING_RE =
  /^(?:نموذج\s+(?:ال)?[إا]جاب[ةه]|مفتاح\s+(?:ال)?[إا]جاب[ةه]|(?:ال)?[إا]جابات(?:\s+النموذجية|\s+النموذجيه|\s+الصحيحة|\s+الصحيحه|\s+الامتحان)?|answer\s+key|answers)(?:\s+(?:الامتحان|الاختبار|النموذج|رقم|للمعلم|النها[ئيي][ةه]?|الكامل|المفصل|المختصر|[0-9]+|\([^)]{1,40}\)))*(?:\s*[:\-–—])?$/i;

const END_OF_QUESTIONS_RE =
  /^(?:انتهت\s+(?:ال)?[إا]س[ئءي]ل[ةه]|انته[يى]\s+(?:الامتحان|الاختبار)|نهاي[ةه]\s+(?:ال)?[إا]س[ئءي]ل[ةه]|مع\s+(?:تمنياتنا|تمنياتي|اطيب\s+التمنيات|أطيب\s+التمنيات)|بالتوفيق(?:\s+والنجاح)?|والله\s+ولي\s+التوفيق)(?:\s|$|[.!،,:;\-–—])/i;

const MAIN_QUESTION_ORDINAL_MAP: Array<[RegExp, number, string]> = [
  [/الأول|الاول|اول/, 1, 'السؤال الأول'],
  [/الثاني|الثانى|تاني|ثاني/, 2, 'السؤال الثاني'],
  [/الثالث|تالت|ثالث/, 3, 'السؤال الثالث'],
  [/الرابع|رابع/, 4, 'السؤال الرابع'],
  [/الخامس|خامس/, 5, 'السؤال الخامس'],
  [/السادس|سادس/, 6, 'السؤال السادس'],
  [/السابع|سابع/, 7, 'السؤال السابع'],
  [/الثامن|تامن|ثامن/, 8, 'السؤال الثامن'],
  [/التاسع|تاسع/, 9, 'السؤال التاسع'],
  [/العاشر|عاشر/, 10, 'السؤال العاشر'],
];

const OPTION_LINE_RE = /^[\[(]?\s*([أاإآبجدهوA-Ea-e]|جـ|هـ)\s*[\]).:\-–—/]\s*(.+)$/;
const QUESTION_START_RE = /^(?:(?:السؤال|سؤال|س)\s*)?(\d+)\s*[).:\-–—/]\s*(.+)$/;
const SUB_PART_HEADING_RE =
  /^[\[(]\s*([أاإآبجدهوA-Ea-e])\s*[\])]\s*(?:(?:أجب|اجب|اختر|اختار|تخير|تخيّر|ضع\s+علام|ضع\s+صح|اكمل|أكمل|صوب|صوّب|صل\s+من|اكتب|علل|بم\s+تفسر|قارن|اذكر|حدد|ماذا\s+يحدث|ما\s+(?:المقصود|العامل|الفرق|اسم)|رتب|صنف)(?:\s|$|[:\-–—])|[^:]{2,50}:\s*\([^)]*درج)/;
const BARE_SUB_PART_RE = /^[\[(]\s*([أاإآبجدهوA-Ea-e])\s*[\])]\s*(?:[:\-–—]?\s*(?:\([^)]*درج[^)]*\))?)?$/;
const PLACEHOLDER_LINE_RE = /^[.\u2026_\-–—\s\t()[\]]+$/;
const METADATA_BRACKET_RE = /\s*\[[^\]]{2,80}\]\s*$/;
const INLINE_ANSWER_RE =
  /(?:\s*[\[(]\s*(?:(?:الإجابة|الاجابة|الاجابه|إجابة|اجابة|جواب|الحل|answer|ans)\s*[:\-–—]?\s*)?([^\]()]+?)\s*[\])]\s*$|\s+(?:[—–-]\s*|←\s*|→\s*|=>\s*|⇒\s*)(?:الإجابة|الاجابة|الاجابه|إجابة|اجابة|جواب|الحل|ج)\s*[:\-–—]\s*(.+)$|\s+(?:الإجابة|الاجابة|الاجابه|إجابة|اجابة|جواب|الحل|ج)\s*[:\-–—]\s*(.+)$)/i;

function normalizePartLetter(raw: string): string {
  const ch = raw.trim().toLowerCase();
  if (ch === 'ا' || ch === 'إ' || ch === 'آ' || ch === 'أ' || ch === 'a') return 'أ';
  if (ch === 'ب' || ch === 'b') return 'ب';
  if (ch === 'ج' || ch === 'جـ' || ch === 'c') return 'ج';
  if (ch === 'د' || ch === 'd') return 'د';
  if (ch === 'ه' || ch === 'هـ' || ch === 'e') return 'ه';
  return ch;
}

function detectMainQuestionHeading(plainLine: string): {num: number; label: string; marks: number | null} | null {
  const clean = normalizeDigits(stripFormatMarkers(plainLine)).trim();
  if (clean.length > 100) return null;
  if (/^السؤال\s+/.test(clean)) {
    const marks = extractHeadingMarks(clean);
    const numMatch = clean.match(/^السؤال\s*(?:رقم\s*)?(\d+)\b/);
    if (numMatch) {
      const n = Number(numMatch[1]);
      return {num: n, label: `السؤال ${n}`, marks};
    }
    const norm = normalizeArabicSearch(clean);
    for (const [re, num, label] of MAIN_QUESTION_ORDINAL_MAP) {
      if (re.test(norm.replace(/^السؤال\s*/, '').split(/[:\-–—(]/)[0])) {
        return {num, label, marks};
      }
    }
  }
  return null;
}

function extractHeadingMarks(raw: string): number | null {
  const norm = normalizeDigits(stripFormatMarkers(raw));
  const numMatch = norm.match(/[\[(]\s*(\d+(?:\.\d+)?)\s*(?:درج(?:ة|ه|ات|ان|ين)|نقط(?:ة|ه|تان|تين)|نقاط)\s*[\])]/);
  if (numMatch) {
    const v = Number(numMatch[1]);
    if (Number.isFinite(v) && v >= 0.5 && v <= 200) return v;
  }
  if (/[\[(]\s*درجتان\s*[\])]|[\[(]\s*درجتين\s*[\])]/.test(norm)) return 2;
  if (/[\[(]\s*درج[ةه]\s*واحد[ةه]\s*[\])]|[\[(]\s*درج[ةه]\s*[\])]/.test(norm)) return 1;
  return null;
}

function detectSubPartHeading(plainLine: string, allowBare = false): {key: string; marks: number | null} | null {
  const clean = normalizeDigits(stripFormatMarkers(plainLine))
    .replace(/[\u0610-\u061A\u064B-\u065F\u0670]/g, '')
    .trim();
  if (clean.length > 100) return null;
  if (SUB_PART_HEADING_RE.test(clean)) {
    const m = clean.match(/^[\[(]\s*([أاإآبجدهوA-Ea-e])\s*[\])]/);
    if (m) return {key: normalizePartLetter(m[1]), marks: extractHeadingMarks(clean)};
  }
  if (allowBare && BARE_SUB_PART_RE.test(clean)) {
    const m = clean.match(/^[\[(]\s*([أاإآبجدهوA-Ea-e])\s*[\])]/);
    if (m) return {key: normalizePartLetter(m[1]), marks: extractHeadingMarks(clean)};
  }
  return null;
}

function detectSubjectFromExamTitle(raw: string): string {
  const clean = normalizeDigits(stripFormatMarkers(raw)).trim();
  const m = clean.match(/(?:امتحان|اختبار|مراجعة|مراجعه|نموذج\s+امتحان|نموذج\s+اختبار)\s+(?:مادة\s+)?(ال)?(علوم|رياضيات|لغة\s+عربية|عربي|لغة\s+إنجليزية|إنجليزي|انجليزي|دراسات\s+اجتماعية|دراسات|تاريخ|جغرافيا|تربية\s+دينية|دين|حاسب\s+آلي|تكنولوجيا|مهارات\s+مهنية|فيزياء|كيمياء|أحياء|احياء)/i);
  if (!m) return '';
  return `${m[1] || ''}${m[2]}`.trim().slice(0, 60);
}

interface RichLine {
  text: string;
  markedBoldSegments: string[];
  tableCells?: string[];
}

function stripTatweel(text: string): string {
  return text
    .replace(/\u0640+/g, '')
    .replace(/[\u00a0\u2000-\u200b\u202f\u205f\u3000\ufeff]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripFormatMarkers(text: string): string {
  return text.replace(/\*\*/g, '').replace(/__/g, '').trim();
}

function stripAnswerMetadataTag(text: string): string {
  return text.replace(METADATA_BRACKET_RE, '').trim();
}

function stripTrailingBlankBoxes(text: string): string {
  return text
    .replace(/\s*\(\s*[.\u2026_\s]{2,}\s*\)\s*$/g, '')
    .replace(/\s*\[\s*[.\u2026_\s]{2,}\s*\]\s*$/g, '')
    .trim();
}

function isPlaceholderLine(text: string): boolean {
  const cleaned = text.trim();
  if (!cleaned) return true;
  if (PLACEHOLDER_LINE_RE.test(cleaned)) return true;
  // Also catch lines mostly made of dots/underscores
  const nonNoise = cleaned.replace(/[.\u2026_\-–—\s\t()[\]/]/g, '');
  return nonNoise.length === 0;
}

function isTrueFalsePrompt(prompt: string): boolean {
  const norm = normalizeArabicSearch(prompt);
  return (
    norm.includes('ضع علامه') ||
    norm.includes('صح ام خطا') ||
    norm.includes('صح او خطا') ||
    norm.includes('صواب ام خطا') ||
    norm.includes('صواب او خطا') ||
    norm.includes('✓') ||
    norm.includes('✗')
  );
}

function isTrueFalseToken(val: string): boolean {
  const norm = normalizeArabicSearch(stripFormatMarkers(val)).replace(/[().\[\]]/g, '').trim();
  return ['صح', 'صواب', 'صحيح', 'خطا', 'غلط', 'true', 'false', '✓', '✔', '×', '✗'].includes(norm);
}

function startsWithTrueFalseAnswer(val: string): boolean {
  const clean = stripFormatMarkers(val).trim();
  return /^(?:صح|صواب|صحيح|خطأ|خطا|غلط|true|false|✓|✔|×|✗)(?:\s*(?:[—–\-:،,./(]|$)|$)/i.test(clean);
}

function normalizeTrueFalse(raw: string): string {
  const clean = stripFormatMarkers(raw).trim();
  const leadMatch = clean.match(/^(صح|صواب|صحيح|خطأ|خطا|غلط|true|false|✓|✔|×|✗)/i);
  const target = leadMatch ? leadMatch[1] : clean;
  const norm = normalizeArabicSearch(target);
  if (norm.includes('خطا') || norm.includes('غلط') || norm.includes('false') || norm.includes('✗') || norm.includes('×')) {
    return 'خطأ';
  }
  if (norm.includes('صح') || norm.includes('صواب') || norm.includes('صحيح') || norm.includes('true') || norm.includes('✓') || norm.includes('✔')) {
    return 'صح';
  }
  return clean;
}

function parseUniformMarksRule(text: string): number | null {
  const norm = normalizeArabicSearch(text);
  if (/(?:درجتين|درجتان)\s+لكل\s+(?:سؤال|مفرده|فقره|نقطه)/.test(norm)) return 2;
  if (/(?:درجه(?:\s+واحده)?)\s+لكل\s+(?:سؤال|مفرده|فقره|نقطه)/.test(norm)) return 1;
  if (/نصف\s+درجه\s+لكل\s+(?:سؤال|مفرده|فقره|نقطه)/.test(norm)) return 0.5;
  const numMatch = norm.match(/(\d+(?:\.\d+)?)\s*(?:درجه|درجات|نقطه|نقاط)\s+لكل\s+(?:سؤال|مفرده|فقره|نقطه)/);
  if (numMatch) {
    const val = Number(numMatch[1]);
    if (Number.isFinite(val) && val >= 0.5 && val <= 50) return val;
  }
  return null;
}

function isSectionHeadingLine(plainLine: string): boolean {
  if (plainLine.length >= 100) return false;
  if (QUESTION_START_RE.test(plainLine)) return false;
  if (detectMainQuestionHeading(plainLine)) return true;
  if (SUB_PART_HEADING_RE.test(plainLine)) return true;
  if (/^(القسم|أول[اًا]|ثاني[اًا]|ثالث[اًا]|رابع[اًا]|خامس[اًا]|السؤال\s*(الأول|الثاني|الثالث|الرابع|الخامس|السادس|السابع|الثامن|التاسع|العاشر|\d+))/.test(plainLine)) {
    return true;
  }
  return false;
}

function resolveOptionAnswer(rawAnswer: string, options: string[]): string {
  const cleaned = stripFormatMarkers(rawAnswer)
    .trim()
    .replace(/^[\[(]\s*/, '')
    .replace(/\s*[\])]$/, '')
    .replace(/\.$/, '')
    .trim();

  if (!cleaned) return '';

  const letterKey = cleaned.toLowerCase();
  if (letterKey in OPTION_LETTER_INDEX && options[OPTION_LETTER_INDEX[letterKey]]) {
    return options[OPTION_LETTER_INDEX[letterKey]];
  }

  const prefixed = cleaned.match(/^([أاإآبجدهوA-Ea-e]|جـ|هـ)\s*[).:\-–—/]\s*(.+)$/);
  if (prefixed) {
    const key = prefixed[1].toLowerCase();
    if (key in OPTION_LETTER_INDEX && options[OPTION_LETTER_INDEX[key]]) {
      return options[OPTION_LETTER_INDEX[key]];
    }
    return prefixed[2].trim();
  }

  const normAns = normalizeArabicSearch(cleaned);
  const exact = options.find((opt) => normalizeArabicSearch(opt) === normAns);
  if (exact) return exact;
  const partial = options.find((opt) => {
    const nOpt = normalizeArabicSearch(opt);
    return nOpt.length >= 2 && (normAns.includes(nOpt) || nOpt.includes(normAns));
  });
  if (partial) return partial;

  return cleaned;
}

/**
 * Splits a single line containing inline MCQ options (e.g. "أ- ... ب- ... ج- ... د- ...")
 * into individual options and detects if one of them was bold/underlined.
 */
function trySplitInlineOptions(rawText: string): {options: string[]; boldAnswer: string} | null {
  const markerRe = /(?:^|\s)[\[(]?([أاإآبجدهوA-Ea-e]|جـ|هـ)[\]).:\-–—/]\s+/g;
  const matches = Array.from(rawText.matchAll(markerRe));
  if (matches.length < 2) return null;

  const keys = matches.map((m) => m[1]);
  const hasStartA = ['أ', 'ا', 'إ', 'آ', 'a', 'A'].includes(keys[0]);
  if (!hasStartA && matches.length < 3) return null;

  const options: string[] = [];
  let boldAnswer = '';

  for (let i = 0; i < matches.length; i++) {
    const startIdx = (matches[i].index ?? 0) + matches[i][0].length;
    const endIdx = i + 1 < matches.length ? (matches[i + 1].index ?? rawText.length) : rawText.length;
    const chunk = rawText.slice(startIdx, endIdx).trim();
    const isMarked = /(\*\*[^*]+\*\*|__[^_]+__|✓|✔)/.test(chunk);
    const clean = stripFormatMarkers(chunk).replace(/[✓✔]+/g, '').trim();
    if (clean) {
      options.push(clean);
      if (isMarked && !boldAnswer) boldAnswer = clean;
    }
  }

  return options.length >= 2 ? {options, boldAnswer} : null;
}

/**
 * Extracts inline answer from the end of a question prompt when formatted on one line:
 * e.g., "1- الشمس تشرق من الغرب (خطأ)" or "1- عاصمة مصر ... — الإجابة: القاهرة"
 */
function splitInlineAnswerFromPrompt(rawPrompt: string): {prompt: string; answer: string; forceTF?: boolean} {
  let prompt = rawPrompt.trim();
  const match = prompt.match(INLINE_ANSWER_RE);
  if (!match) return {prompt, answer: ''};

  // Case 1: trailing parenthetical "(...)"
  if (match[1] !== undefined) {
    const inside = match[1].trim();
    const hasAnswerWord = /(?:الإجابة|الاجابة|الاجابه|إجابة|اجابة|جواب|الحل|answer|ans)\s*[:\-–—]/i.test(match[0]);
    const isTF = isTrueFalseToken(inside);
    if (!hasAnswerWord && !isTF) {
      // Avoid stripping marks like "(درجتان)" or "(2 درجة)" or normal parenthetical words
      return {prompt, answer: ''};
    }
    prompt = prompt.slice(0, match.index).trim();
    return {prompt, answer: inside, forceTF: isTF};
  }

  const ans = (match[2] || match[3] || '').trim();
  if (!ans) return {prompt, answer: ''};
  prompt = prompt.slice(0, match.index).trim();
  return {prompt, answer: ans, forceTF: isTrueFalseToken(ans)};
}

/**
 * Extracts structured lines from .docx while keeping **bold**, __underline__, table cells,
 * and automatic Word list numbering (<ol><li>).
 */
async function extractRichLines(arrayBuffer: ArrayBuffer): Promise<RichLine[]> {
  try {
    const {value: html} = await mammoth.convertToHtml({arrayBuffer});
    if (html && html.trim().length > 0 && typeof DOMParser !== 'undefined') {
      const parser = new DOMParser();
      const doc = parser.parseFromString(html, 'text/html');
      const lines: RichLine[] = [];

      const serializeWithEmphasis = (node: Node): {text: string; bolds: string[]} => {
        const bolds: string[] = [];
        const walkNode = (n: Node): string => {
          if (n.nodeType === Node.TEXT_NODE) return n.textContent || '';
          if (n.nodeType !== Node.ELEMENT_NODE) return '';
          const el = n as HTMLElement;
          const tag = el.tagName.toLowerCase();
          if (tag === 'br') return '\n';
          const inner = Array.from(el.childNodes).map(walkNode).join('');
          if (tag === 'strong' || tag === 'b') {
            const clean = stripTatweel(stripFormatMarkers(inner));
            if (clean) bolds.push(clean);
            return `**${inner}**`;
          }
          if (tag === 'u') {
            const clean = stripTatweel(stripFormatMarkers(inner));
            if (clean) bolds.push(clean);
            return `__${inner}__`;
          }
          return inner;
        };
        return {text: walkNode(node), bolds};
      };

      const pushSplit = (raw: string, bolds: string[]) => {
        for (const part of raw.split(/\r?\n/)) {
          const clean = stripTatweel(part);
          if (clean) lines.push({text: clean, markedBoldSegments: bolds});
        }
      };

      let sectionOlCounter = 0;
      const updateSectionCounterForText = (plain: string) => {
        const clean = normalizeDigits(stripFormatMarkers(plain)).trim();
        if (detectMainQuestionHeading(clean) || detectSubPartHeading(clean, true)) {
          sectionOlCounter = 0;
        }
      };

      const walk = (node: Node) => {
        if (node.nodeType !== Node.ELEMENT_NODE) return;
        const el = node as HTMLElement;
        const tag = el.tagName.toLowerCase();

        if (tag === 'ol') {
          for (const child of Array.from(el.children)) {
            if (child.tagName.toLowerCase() === 'li') {
              const {text, bolds} = serializeWithEmphasis(child);
              const parts = text.split(/\r?\n/).map(stripTatweel).filter(Boolean);
              if (parts.length > 0) {
                const firstClean = normalizeDigits(stripFormatMarkers(parts[0]));
                const alreadyNumbered = QUESTION_START_RE.test(firstClean) || OPTION_LINE_RE.test(firstClean);
                if (!alreadyNumbered) {
                  sectionOlCounter++;
                  lines.push({
                    text: `${sectionOlCounter}- ${parts[0]}`,
                    markedBoldSegments: bolds,
                  });
                } else {
                  const numMatch = firstClean.match(QUESTION_START_RE);
                  if (numMatch) sectionOlCounter = Math.max(sectionOlCounter, Number(numMatch[1]) || sectionOlCounter);
                  lines.push({text: parts[0], markedBoldSegments: bolds});
                }
                for (let k = 1; k < parts.length; k++) {
                  lines.push({text: parts[k], markedBoldSegments: bolds});
                }
              }
            }
          }
          return;
        }

        if (tag === 'ul') {
          for (const child of Array.from(el.children)) {
            if (child.tagName.toLowerCase() === 'li') {
              const {text, bolds} = serializeWithEmphasis(child);
              pushSplit(text, bolds);
            }
          }
          return;
        }

        if (tag === 'p' || /^h[1-6]$/.test(tag)) {
          const {text, bolds} = serializeWithEmphasis(el);
          for (const part of text.split(/\r?\n/)) {
            const clean = stripTatweel(part);
            if (clean) {
              updateSectionCounterForText(clean);
              lines.push({text: clean, markedBoldSegments: bolds});
            }
          }
          return;
        }

        if (tag === 'table') {
          for (const tr of Array.from(el.querySelectorAll('tr'))) {
            const cells = Array.from(tr.querySelectorAll('th, td'))
              .map((c) => stripTatweel(stripFormatMarkers(c.textContent || '')))
              .filter(Boolean);
            if (cells.length > 0) {
              lines.push({
                text: cells.join(' | '),
                markedBoldSegments: [],
                tableCells: cells,
              });
            }
          }
          return;
        }

        for (const child of Array.from(el.childNodes)) {
          walk(child);
        }
      };

      walk(doc.body);
      if (lines.length > 0) return lines;
    }
  } catch {
    // fallback below
  }

  const {value: rawText} = await mammoth.extractRawText({arrayBuffer});
  return rawText
    .split(/\r?\n/)
    .map((l) => stripTatweel(l))
    .filter(Boolean)
    .map((text) => ({text, markedBoldSegments: []}));
}

export interface ParseDocxOptions {
  /** Only call the server AI extractor when explicitly requested (default: false — zero AI tokens). */
  forceAi?: boolean;
}

/**
 * Parses a Word (.docx) exam file directly in the browser using the local Arabic parser (0 AI tokens).
 * Supports the standardized Ministry-spec layout (`نموذج الإجابة (للمعلم)`, Arabic-Indic numerals,
 * dotted placeholder lines, `[الوحدة – المستوى]` tags, uniform mark rules), inline/bold MCQ answers,
 * tables, and optional opt-in AI extraction (`forceAi: true`).
 */
export async function parseDocxExam(file: File, options: ParseDocxOptions = {}): Promise<ParsedDocxExam> {
  const buffer = await file.arrayBuffer();
  let aiError: string | undefined;

  // 1. Optional opt-in AI extraction (never called automatically to preserve AI quota)
  if (options.forceAi) {
    let formattedHtml = '';
    let rawText = '';
    try {
      const htmlRes = await mammoth.convertToHtml({arrayBuffer: buffer});
      formattedHtml = htmlRes.value || '';
    } catch {
      // ignore HTML conversion error
    }
    try {
      const rawRes = await mammoth.extractRawText({arrayBuffer: buffer});
      rawText = rawRes.value || '';
    } catch {
      // ignore raw extraction error
    }

    if (formattedHtml.trim().length > 0 || rawText.trim().length > 0) {
      try {
        const resp = await authedFetch('/api/parse-exam', {
          method: 'POST',
          body: JSON.stringify({
            fileName: file.name,
            rawText,
            formattedHtml,
          }),
        });
        if (resp.ok) {
          const data = (await resp.json()) as {
            ok: boolean;
            title: string;
            subject: string;
            durationMinutes: number;
            questions: ExamQuestion[];
            totalMarks: number;
            warnings: string[];
            error?: string;
          };
          if (data.ok && Array.isArray(data.questions) && data.questions.length > 0) {
            const metaSnippet = `${rawText.slice(0, 1000)} | ${file.name.replace(/\.docx$/i, '').replace(/[_-]+/g, ' ')}`;
            return {
              title: data.title,
              subject: data.subject,
              gradeId: detectGradeIdFromArabic(metaSnippet),
              term: detectTermFromText(metaSnippet),
              academicYear: detectAcademicYearFromText(metaSnippet),
              examType: detectExamTypeFromHeader(metaSnippet),
              headerText: rawText.slice(0, 300).replace(/\s+/g, ' ').trim(),
              durationMinutes: data.durationMinutes,
              questions: data.questions,
              totalMarks: data.totalMarks,
              warnings: data.warnings || [],
              parsedBy: 'ai',
            };
          }
          aiError = data.error || 'لم يتم استخراج أسئلة عبر الذكاء الاصطناعي';
        } else {
          try {
            const errJson = (await resp.json()) as {error?: string};
            aiError = errJson.error || `تعذر التحليل الذكي (${resp.status})`;
          } catch {
            aiError = `تعذر التحليل الذكي (${resp.status})`;
          }
        }
      } catch (aiErr) {
        aiError = aiErr instanceof Error ? aiErr.message : 'تعذر الاتصال بمحرك الذكاء الاصطناعي';
      }
    }
  }

  // 2. Primary path: Fast local Arabic parser (0 AI tokens)
  const richLines = await extractRichLines(buffer);
  const warnings: string[] = [];
  if (aiError) {
    warnings.push(`تم استخدام المحلل المحلي لأن التحليل الذكي لم يكتمل (${aiError}). راجع الأسئلة والإجابات قبل النشر.`);
  }
  if (richLines.length === 0) {
    throw new Error('ملف Word فارغ أو لا يحتوي على نصوص قابلة للقراءة.');
  }

  let subject = '';
  let title = file.name.replace(/\.docx$/i, '').replace(/[_-]+/g, ' ').trim();
  let durationMinutes = 45;
  let headerTotalMarks: number | null = null;
  let uniformMarkPerQuestion: number | null = null;
  let currentSection = 'عام';
  const questions: ExamQuestion[] = [];
  const answerKeyMap = new Map<number, string>();
  const answerKeyHierarchical = new Map<string, string>();
  const explicitMarksSet = new Set<number>();
  const questionMeta: Array<{mainNum: number; partKey: string; qNum: number}> = [];
  const mainMarksMap = new Map<number, number>();
  const partMarksMap = new Map<string, number>();

  // Detect "نموذج الإجابة" / "نموذج إجابة الامتحان رقم (10)" block at the bottom and split it out cleanly
  let bodyEndIdx = richLines.length;
  for (let k = 0; k < richLines.length; k++) {
    const clean = stripFormatMarkers(richLines[k].text).trim();
    const normClean = normalizeArabicSearch(normalizeDigits(clean));
    if (
      clean.length <= 80 &&
      ANSWER_KEY_HEADING_RE.test(normClean) &&
      k >= Math.floor(richLines.length * 0.2)
    ) {
      bodyEndIdx = k;
      let akMainNum = 0;
      let akPartKey = '';
      for (let m = k + 1; m < richLines.length; m++) {
        const rawEntry = richLines[m];
        if (rawEntry.tableCells && rawEntry.tableCells.length >= 2) {
          const numCell = normalizeDigits(rawEntry.tableCells[0]).match(/^(\d+)$/);
          if (numCell) {
            const val = stripAnswerMetadataTag(rawEntry.tableCells.slice(1).join(' ').trim());
            const num = Number(numCell[1]);
            if (val) {
              if (akMainNum > 0 || akPartKey) {
                answerKeyHierarchical.set(`${akMainNum}:${akPartKey}:${num}`, val);
              }
              if (!answerKeyMap.has(num)) answerKeyMap.set(num, val);
            }
          }
          continue;
        }
        const aLine = normalizeDigits(stripFormatMarkers(rawEntry.text));
        if (isPlaceholderLine(aLine)) continue;

        // Track main question headings ("السؤال الأول: (6 درجات)") & sub-parts ("(أ)", "(ب)") inside answer key
        const akMain = detectMainQuestionHeading(aLine);
        if (akMain) {
          akMainNum = akMain.num;
          akPartKey = '';
          if (akMain.marks !== null && !mainMarksMap.has(akMain.num)) {
            mainMarksMap.set(akMain.num, akMain.marks);
          }
          continue;
        }
        const akPart = detectSubPartHeading(aLine, true);
        if (akPart) {
          akPartKey = akPart.key;
          if (akPart.marks !== null && akMainNum > 0) {
            const pk = `${akMainNum}:${akPart.key}`;
            if (!partMarksMap.has(pk)) partMarksMap.set(pk, akPart.marks);
          }
          continue;
        }

        // Check intro rule inside answer key (e.g., "الدرجة الكلية 24 (... درجة لكل مفردة)")
        if (uniformMarkPerQuestion === null) {
          const rule = parseUniformMarksRule(aLine);
          if (rule !== null) uniformMarkPerQuestion = rule;
        }
        if (headerTotalMarks === null) {
          const tm = aLine.match(/الدرج[ةه]\s+الكلي[ةه]\s*[:\-–—]?\s*(\d+(?:\.\d+)?)/);
          if (tm) headerTotalMarks = Number(tm[1]);
        }

        // Support compact single-line sub-part + answers, e.g. "(أ) 1. (ج) دالتون   2. درجة الانصهار"
        let workingLine = aLine;
        const inlineSubPart = workingLine.match(/^[\[(]\s*([أاإآبجدهوA-Ea-e])\s*[\])]\s*(?=(?:(?:س|السؤال)\s*)?\d+\s*[).:\-–—/]\s+)/);
        if (inlineSubPart) {
          akPartKey = normalizePartLetter(inlineSubPart[1]);
          workingLine = workingLine.slice(inlineSubPart[0].length).trim();
        }

        const segments = workingLine
          .split(/\s+(?=(?:(?:س|السؤال)\s*)?\d+\s*[).:\-–—/]\s+)/)
          .map((s) => s.trim())
          .filter(Boolean);
        for (const seg of segments) {
          const km = seg.match(/^(?:(?:س|السؤال)\s*)?(\d+)\s*[).:\-–—/]\s*(.+)$/);
          if (km) {
            const num = Number(km[1]);
            const cleanedAnswer = stripAnswerMetadataTag(km[2].trim());
            if (cleanedAnswer) {
              if (akMainNum > 0 || akPartKey) {
                answerKeyHierarchical.set(`${akMainNum}:${akPartKey}:${num}`, cleanedAnswer);
              }
              if (!answerKeyMap.has(num)) answerKeyMap.set(num, cleanedAnswer);
            }
          }
        }
      }
      break;
    }
  }

  const bodyLines = richLines.slice(0, bodyEndIdx);

  // Helper to identify exam metadata tables (very common at the top of Egyptian Word exams)
  const isMetadataTableRow = (cells: string[]): boolean => {
    const joined = normalizeArabicSearch(cells.join(' '));
    return /(?:الصف|الماده|ماده|الزمن|المده|الوقت|الدرجه|الفصل\s*الدراسي|الترم|العام\s*الدراسي|اسم\s*الطالب|الاستاذ|اعداد|مدرسه|اداره|مديريه|محافظه|وزاره|امتحان|اختبار|نموذج)/.test(
      joined,
    );
  };

  // Extract metadata before first question / section heading / non-metadata table question
  let firstQuestionIdx = bodyLines.findIndex((l) => {
    const plain = normalizeDigits(stripFormatMarkers(l.text));
    if (l.tableCells && l.tableCells.length >= 2) {
      return !isMetadataTableRow(l.tableCells);
    }
    return QUESTION_START_RE.test(plain) || isSectionHeadingLine(plain);
  });
  if (firstQuestionIdx === -1) firstQuestionIdx = 0;

  // Always include top metadata lines (and fallback-scan first 12 lines so headers after a section mark aren't lost)
  const head = bodyLines.slice(0, firstQuestionIdx).map((l) => normalizeDigits(stripFormatMarkers(l.text)));
  const fallbackHead = bodyLines
    .slice(0, Math.min(12, bodyLines.length))
    .map((l) => normalizeDigits(stripFormatMarkers(l.text)));
  const headerText = head
    .filter((h) => h && !isPlaceholderLine(h) && !/^(الاسم|اسم الطالب)\s*[:\-–—]/.test(h))
    .join(' | ');
  const fileBaseHint = file.name.replace(/\.docx$/i, '').replace(/[_-]+/g, ' ');
  const combinedHint = `${headerText} | ${fallbackHead.join(' | ')} | ${fileBaseHint}`;
  let detectedTitleFromHeader = '';
  let term = '';
  let academicYear = '';
  let gradeId: number | null = null;
  let examType: ExamType | null = null;
  const extractMetaFromLine = (h: string, allowTitle: boolean) => {
    if (!h || isPlaceholderLine(h)) return;
    if (/^(الاسم|اسم الطالب)\s*[:\-–—]/.test(h)) return;

    if (!subject) {
      const subjLabelMatch = h.match(/(?:^|\|\s*)(?:المادة|مادة)\s*[:\-–—]\s*([^|]+)/);
      if (subjLabelMatch) {
        subject = subjLabelMatch[1].trim().slice(0, 60);
      } else {
        const fromTitle = detectSubjectFromExamTitle(h);
        if (fromTitle) {
          subject = fromTitle;
        } else if (/\s*[–\-|]\s*الصف\s+/.test(h)) {
          const candidate = h.split(/\s*[–\-|]\s*/)[0].trim();
          if (candidate && !/^(ادارة|إدارة|مديرية|محافظة|وزارة|مدرسة|اعداد|إعداد|امتحان|اختبار|نموذج)/.test(candidate)) {
            subject = candidate.slice(0, 60);
          }
        }
      }
    }

    if (gradeId === null) {
      gradeId = detectGradeIdFromArabic(h);
    }
    if (!term) {
      term = detectTermFromText(h);
    }
    if (!academicYear) {
      academicYear = detectAcademicYearFromText(h);
    }
    if (examType === null) {
      examType = detectExamTypeFromHeader(h);
    }

    if (
      allowTitle &&
      !detectedTitleFromHeader &&
      /(?:نموذج\s+امتحان|نموذج\s+رقم|امتحان\s+|اختبار\s+|^(?:ال)?شامل(?:\s|$|[:\-–—(])|مراجع[ةه]\s+نها)/i.test(h)
    ) {
      detectedTitleFromHeader = h.split(/\s*[–\-|]\s*وفق\s+مواصفات/)[0].trim().slice(0, 120);
    }

    if (h.includes('دقيق') || h.includes('ساع') || h.includes('المدة') || h.includes('الزمن')) {
      const timeSegMatch = h.match(
        /(?:الزمن|المدة|الوقت)\s*[:\-–—|]?\s*([^|]+?)(?=\s+(?:الدرج[ةه]|درج[ةه]|التاريخ|الفصل|الاسم|الصف|الماد[ةه])|$)/,
      );
      const parsedDur = parseArabicDuration(timeSegMatch ? timeSegMatch[1] : h);
      if (parsedDur >= 5 && parsedDur <= 300) {
        durationMinutes = parsedDur;
      }
    }

    if (headerTotalMarks === null) {
      const tm = h.match(/الدرج[ةه]\s+الكلي[ةه]\s*[:\-–—|]?\s*(\d+(?:\.\d+)?)/);
      if (tm) headerTotalMarks = Number(tm[1]);
    }
  };
  for (const h of head) {
    extractMetaFromLine(h, true);
  }
  for (const h of fallbackHead) {
    if (gradeId === null || !term || !academicYear || examType === null || !subject) {
      extractMetaFromLine(h, false);
    }
  }
  if (gradeId === null) gradeId = detectGradeIdFromArabic(combinedHint);
  if (!term) term = detectTermFromText(combinedHint);
  if (!academicYear) academicYear = detectAcademicYearFromText(combinedHint);
  if (examType === null) examType = detectExamTypeFromHeader(combinedHint);
  if (detectedTitleFromHeader) {
    title = detectedTitleFromHeader;
  }
  if (
    !subject &&
    head[0] &&
    head[0].length < 40 &&
    !/^(الاسم|الزمن|المدة|الفصل الدراسي|الصف|إدارة|ادارة|مديرية|محافظة|وزارة|مدرسة|إعداد|اعداد|الأستاذ|الاستاذ|العام الدراسي|الشامل|شامل|امتحان|اختبار|نموذج|مراجعة|مراجعه|أجب|اجب|تقييم|ورقة|السؤال|رقم|أسئلة|اسئلة)/.test(
      head[0],
    )
  ) {
    subject = head[0].replace(/^(المادة|الصف)\s*[:\-–—]\s*/i, '').slice(0, 60);
  }

  let i = firstQuestionIdx;
  let qIndex = 1;
  let bodyMainNum = 0;
  let bodyPartKey = '';
  const hasHierarchicalAnswerKey = answerKeyHierarchical.size > 0;

  while (i < bodyLines.length && questions.length < 50) {
    const rich = bodyLines[i];
    const rawLine = normalizeDigits(rich.text);
    const plainLine = stripFormatMarkers(rawLine);

    // Handle Word Table rows: [السؤال | الإجابة] or [م | السؤال | الإجابة]
    if (rich.tableCells && rich.tableCells.length >= 2) {
      const cells = rich.tableCells;
      const firstNorm = normalizeArabicSearch(cells[0]);
      const isHeader = ['م', 'الرقم', 'السؤال', 'سؤال', 'الاجابه', 'الاختيارات'].includes(firstNorm);
      if (isHeader) {
        i++;
        continue;
      }

      let prompt = '';
      let options: string[] = [];
      let answer = '';

      if (cells.length === 2) {
        prompt = cells[0].replace(QUESTION_START_RE, '$2').trim();
        answer = cells[1].replace(ANSWER_PREFIX_RE, '$1').trim();
      } else if (cells.length === 3) {
        const isNumFirst = /^\d+$/.test(normalizeDigits(cells[0]));
        if (isNumFirst) {
          prompt = cells[1].trim();
          answer = cells[2].replace(ANSWER_PREFIX_RE, '$1').trim();
        } else {
          prompt = cells[0].trim();
          const splitOpts = trySplitInlineOptions(cells[1]);
          options = splitOpts ? splitOpts.options : cells[1].split(/[|،]/).map((s) => s.trim()).filter(Boolean);
          answer = cells[2].replace(ANSWER_PREFIX_RE, '$1').trim();
        }
      } else {
        const isNumFirst = /^\d+$/.test(normalizeDigits(cells[0]));
        prompt = (isNumFirst ? cells[1] : cells[0]).trim();
        answer = cells[cells.length - 1].replace(ANSWER_PREFIX_RE, '$1').trim();
      }

      if (prompt) {
        const isTF = isTrueFalseToken(answer);
        const type: QuestionType = options.length >= 2 ? 'mcq' : isTF ? 'true_false' : 'essay';
        if (type === 'true_false') {
          options = ['صح', 'خطأ'];
          answer = normalizeTrueFalse(answer);
        } else if (type === 'mcq') {
          answer = resolveOptionAnswer(answer, options);
        }
        questions.push({
          id: `q_${qIndex}`,
          type,
          prompt: prompt.slice(0, 600),
          options: options.slice(0, 10),
          correctAnswer: answer.slice(0, 400),
          marks: type === 'essay' ? 2 : 1,
          section: currentSection.slice(0, 80),
        });
        qIndex++;
      }
      i++;
      continue;
    }

    // Section & sub-part headings ("السؤال الأول: (6 درجات)", "(أ) أجب عما يلي: (درجتان)")
    if (isPlaceholderLine(plainLine) || END_OF_QUESTIONS_RE.test(normalizeArabicSearch(plainLine))) {
      if (END_OF_QUESTIONS_RE.test(normalizeArabicSearch(plainLine))) break;
      i++;
      continue;
    }
    const mainHeading = detectMainQuestionHeading(plainLine);
    if (mainHeading) {
      bodyMainNum = mainHeading.num;
      bodyPartKey = '';
      currentSection = mainHeading.label;
      if (mainHeading.marks !== null) {
        mainMarksMap.set(mainHeading.num, mainHeading.marks);
      }
      i++;
      continue;
    }
    const subPartHeading = detectSubPartHeading(plainLine, false);
    if (subPartHeading) {
      bodyPartKey = subPartHeading.key;
      if (subPartHeading.marks !== null && bodyMainNum > 0) {
        partMarksMap.set(`${bodyMainNum}:${subPartHeading.key}`, subPartHeading.marks);
      }
      i++;
      continue;
    }
    if (isSectionHeadingLine(plainLine)) {
      if (!SUB_PART_HEADING_RE.test(plainLine)) {
        currentSection = plainLine.replace(/\s*\([^)]{1,30}\)\s*$/, '').replace(/[:\-–—]\s*$/, '').trim();
      }
      i++;
      continue;
    }

    const qMatch = plainLine.match(QUESTION_START_RE);
    if (qMatch) {
      const qNum = Number(qMatch[1]) || qIndex;
      let prompt = qMatch[2].trim();
      let marks = 1;
      let hasExplicitMark = false;

      const marksMatch = prompt.match(/[\[(]\s*(\d+(?:\.\d+)?)\s*(?:درج(?:ة|ه|ات|ان|ين)|نقط(?:ة|ه|تان|تين)|نقاط)\s*[\])]/);
      if (marksMatch) {
        marks = Math.max(0.5, Math.min(50, Number(marksMatch[1])));
        hasExplicitMark = true;
        prompt = prompt.replace(marksMatch[0], '').trim();
      } else if (prompt.includes('درجتان')) {
        marks = 2;
        hasExplicitMark = true;
        prompt = prompt.replace(/\(?\s*درجتان\s*\)?/, '').trim();
      }

      // Remove trailing blank answer boxes like "(  ........  )"
      prompt = stripTrailingBlankBoxes(prompt);

      // Check inline answer right inside the question line
      const inlineSplit = splitInlineAnswerFromPrompt(prompt);
      prompt = stripTrailingBlankBoxes(inlineSplit.prompt);
      const options: string[] = [];
      let answerLines: string[] = inlineSplit.answer ? [inlineSplit.answer] : [];
      let boldOptionHint = '';

      // Support MCQ options written on the SAME line as the prompt:
      // e.g. "1. اختر ... هو (أ) شادويك (ب) مندليف (ج) دالتون (د) موزلي"
      const rawAfterQNum = rawLine.replace(QUESTION_START_RE, '$2').trim();
      const firstInlineOptMatch = rawAfterQNum.match(/\s+[\[(]([أاإآA])[)\]]\s+/);
      if (firstInlineOptMatch && firstInlineOptMatch.index !== undefined && firstInlineOptMatch.index >= 4) {
        const tailOptionsRaw = rawAfterQNum.slice(firstInlineOptMatch.index).trim();
        const splitOpts = trySplitInlineOptions(tailOptionsRaw);
        if (splitOpts && splitOpts.options.length >= 2) {
          options.push(...splitOpts.options);
          if (splitOpts.boldAnswer) boldOptionHint = splitOpts.boldAnswer;
          prompt = stripTrailingBlankBoxes(
            stripFormatMarkers(rawAfterQNum.slice(0, firstInlineOptMatch.index)).trim(),
          );
        }
      }

      let readingAnswer = Boolean(inlineSplit.answer);
      let detectedType: QuestionType | null = inlineSplit.forceTF
        ? 'true_false'
        : isTrueFalsePrompt(prompt)
          ? 'true_false'
          : null;
      let j = i + 1;

      while (j < bodyLines.length) {
        const nextRich = bodyLines[j];
        if (nextRich.tableCells && nextRich.tableCells.length >= 2) break;
        const nextRaw = normalizeDigits(nextRich.text);
        const nextPlain = stripFormatMarkers(nextRaw);

        // Skip dotted/blank fill-in lines beneath essay questions
        if (isPlaceholderLine(nextPlain)) {
          j++;
          continue;
        }

        if (END_OF_QUESTIONS_RE.test(normalizeArabicSearch(nextPlain))) break;
        if (QUESTION_START_RE.test(nextPlain)) break;
        if (isSectionHeadingLine(nextPlain)) break;

        // Inline multiple options on ONE line ("أ- ... ب- ... ج- ... د- ...")
        if (!readingAnswer) {
          const inlineOpts = trySplitInlineOptions(nextRaw);
          if (inlineOpts) {
            options.push(...inlineOpts.options);
            if (inlineOpts.boldAnswer && !boldOptionHint) boldOptionHint = inlineOpts.boldAnswer;
            j++;
            continue;
          }
        }

        // Single MCQ option line (protect option "ج-" from colliding with answer "ج:")
        const optMatch = !readingAnswer ? nextRaw.match(OPTION_LINE_RE) : null;
        if (optMatch) {
          const key = optMatch[1].trim();
          const isJLetter = key === 'ج' || key === 'جـ';
          const isAnswerJ = isJLetter && (options.length < 2 || (options.length >= 3 && nextPlain.includes(':')));
          if (!isAnswerJ) {
            const rawOpt = optMatch[2].trim();
            const isMarked = /(\*\*[^*]+\*\*|__[^_]+__|✓|✔)/.test(rawOpt);
            const cleanOpt = stripFormatMarkers(rawOpt).replace(/[✓✔]+/g, '').trim();
            options.push(cleanOpt);
            if (isMarked && !boldOptionHint) boldOptionHint = cleanOpt;
            j++;
            continue;
          }
        }

        // Explicit answer marker line ("الإجابة: ...", "ج: ...", "الحل: ...")
        const ansMatch = nextPlain.match(ANSWER_PREFIX_RE);
        if (ansMatch) {
          readingAnswer = true;
          answerLines = [stripAnswerMetadataTag(ansMatch[1].trim())];
          j++;
          continue;
        }

        // Continuation of a multi-line answer beneath the question
        if (readingAnswer) {
          answerLines.push(stripAnswerMetadataTag(nextPlain));
          j++;
          continue;
        }

        // Explicit order marker
        if (nextPlain.startsWith('ترتيب:') || nextPlain.startsWith('العناصر:')) {
          const items = nextPlain
            .replace(/^(ترتيب|العناصر)\s*[:\-–—]\s*/, '')
            .split(/[|،,]/)
            .map((s) => s.trim())
            .filter(Boolean);
          options.push(...items);
          detectedType = 'order';
          j++;
          continue;
        }

        // Bare True/False answer line directly below question
        if (options.length === 0 && isTrueFalseToken(nextPlain)) {
          answerLines.push(nextPlain);
          detectedType = 'true_false';
          readingAnswer = true;
          j++;
          continue;
        }

        // Bare answer line immediately below an essay question
        if (options.length === 0 && answerLines.length === 0) {
          answerLines.push(stripAnswerMetadataTag(nextPlain));
          readingAnswer = true;
          j++;
          continue;
        }

        break;
      }

      // Fill missing answer from bold MCQ hint, hierarchical Answer Key, or flat Answer Key section
      let correctAnswer = stripAnswerMetadataTag(answerLines.join(' ').trim());
      if (!correctAnswer && boldOptionHint) correctAnswer = boldOptionHint;
      if (!correctAnswer && hasHierarchicalAnswerKey) {
        const hierKey = `${bodyMainNum}:${bodyPartKey}:${qNum}`;
        if (answerKeyHierarchical.has(hierKey)) {
          correctAnswer = answerKeyHierarchical.get(hierKey) || '';
        } else if (bodyMainNum > 0 && answerKeyHierarchical.has(`${bodyMainNum}::${qNum}`)) {
          correctAnswer = answerKeyHierarchical.get(`${bodyMainNum}::${qNum}`) || '';
        } else if (bodyPartKey && answerKeyHierarchical.has(`0:${bodyPartKey}:${qNum}`)) {
          correctAnswer = answerKeyHierarchical.get(`0:${bodyPartKey}:${qNum}`) || '';
        }
      }
      if (!correctAnswer && !hasHierarchicalAnswerKey && answerKeyMap.has(qNum)) {
        correctAnswer = answerKeyMap.get(qNum) || '';
      }
      if (!correctAnswer && !hasHierarchicalAnswerKey && answerKeyMap.has(qIndex)) {
        correctAnswer = answerKeyMap.get(qIndex) || '';
      }

      if (!detectedType) {
        const ctx = `${currentSection} ${prompt}`;
        if (options.length >= 2) {
          detectedType = 'mcq';
        } else if (
          isTrueFalsePrompt(prompt) ||
          (ctx.includes('صح') && (ctx.includes('خط') || ctx.includes('غلط'))) ||
          isTrueFalseToken(correctAnswer) ||
          startsWithTrueFalseAnswer(correctAnswer)
        ) {
          detectedType = 'true_false';
        } else if (
          correctAnswer.includes('|') ||
          (options.length >= 2 && (prompt.includes('رتب') || prompt.includes('ترتيب')))
        ) {
          detectedType = 'order';
        } else {
          detectedType = 'essay';
        }
      }

      if (detectedType === 'true_false') {
        if (options.length === 0) options.push('صح', 'خطأ');
        correctAnswer = normalizeTrueFalse(correctAnswer);
      } else if (detectedType === 'mcq') {
        correctAnswer = resolveOptionAnswer(correctAnswer, options);
      } else if (detectedType === 'order') {
        if (options.length === 0 && correctAnswer.includes('|')) {
          options.push(...correctAnswer.split('|').map((s) => s.trim()).filter(Boolean));
        }
      }

      if (!correctAnswer) {
        warnings.push(`السؤال ${qIndex}: لم يتم العثور على الإجابة — يُرجى مراجعتها قبل النشر.`);
      }

      if (hasExplicitMark) explicitMarksSet.add(questions.length);
      questionMeta.push({mainNum: bodyMainNum, partKey: bodyPartKey, qNum});

      questions.push({
        id: `q_${qIndex}`,
        type: detectedType,
        prompt: prompt.slice(0, 600),
        options: options.slice(0, 10),
        correctAnswer: correctAnswer.slice(0, 400),
        marks: hasExplicitMark
          ? marks
          : uniformMarkPerQuestion !== null
            ? uniformMarkPerQuestion
            : detectedType === 'essay'
              ? 2
              : 1,
        section: currentSection.slice(0, 80),
      });

      qIndex++;
      i = j;
      continue;
    }

    i++;
  }

  // Distribute explicit sub-part marks (e.g. "(أ) أجب عما يلي: (درجتان)" -> 1 mark each for 2 items)
  // and fall back to main-question marks when no sub-part mark was given.
  if (uniformMarkPerQuestion === null && questions.length > 0 && (partMarksMap.size > 0 || mainMarksMap.size > 0)) {
    const partGroups = new Map<string, number[]>();
    const mainGroups = new Map<number, number[]>();
    questionMeta.forEach((meta, idx) => {
      if (meta.mainNum > 0) {
        const ml = mainGroups.get(meta.mainNum) || [];
        ml.push(idx);
        mainGroups.set(meta.mainNum, ml);
        if (meta.partKey) {
          const pk = `${meta.mainNum}:${meta.partKey}`;
          const pl = partGroups.get(pk) || [];
          pl.push(idx);
          partGroups.set(pk, pl);
        }
      }
    });

    const assignedByPart = new Set<number>();
    for (const [pk, totalPartMarks] of partMarksMap.entries()) {
      const idxs = partGroups.get(pk);
      if (!idxs || idxs.length === 0) continue;
      const unmarked = idxs.filter((idx) => !explicitMarksSet.has(idx));
      const usedMarks = idxs
        .filter((idx) => explicitMarksSet.has(idx))
        .reduce((s, idx) => s + questions[idx].marks, 0);
      const remaining = totalPartMarks - usedMarks;
      if (unmarked.length > 0 && remaining > 0) {
        const perQ = Math.round((remaining / unmarked.length) * 100) / 100;
        if (perQ >= 0.25 && perQ <= 50) {
          unmarked.forEach((idx) => {
            questions[idx].marks = perQ;
            assignedByPart.add(idx);
          });
        }
      }
    }

    for (const [mn, totalMainMarks] of mainMarksMap.entries()) {
      const idxs = mainGroups.get(mn);
      if (!idxs || idxs.length === 0) continue;
      const unmarked = idxs.filter((idx) => !explicitMarksSet.has(idx) && !assignedByPart.has(idx));
      if (unmarked.length === 0) continue;
      const usedMarks = idxs
        .filter((idx) => explicitMarksSet.has(idx) || assignedByPart.has(idx))
        .reduce((s, idx) => s + questions[idx].marks, 0);
      const remaining = totalMainMarks - usedMarks;
      if (remaining > 0) {
        const perQ = Math.round((remaining / unmarked.length) * 100) / 100;
        if (perQ >= 0.25 && perQ <= 50) {
          unmarked.forEach((idx) => {
            questions[idx].marks = perQ;
          });
        }
      }
    }
  }

  // If header specifies totalMarks matching the exact question count (e.g. 24 marks for 24 questions),
  // normalize any questions without explicit inline marks to 1 mark each.
  if (
    uniformMarkPerQuestion === null &&
    headerTotalMarks !== null &&
    questions.length > 0 &&
    Math.abs(headerTotalMarks - questions.length) < 0.001
  ) {
    questions.forEach((q, idx) => {
      if (!explicitMarksSet.has(idx)) q.marks = 1;
    });
  }

  if (questions.length === 0) {
    warnings.push('لم يتم التعرف على ترقيم أسئلة تلقائي. تأكد أن كل سؤال يبدأ برقم (مثل: 1- أو ١) نص السؤال) وتحته الإجابة أو في قسم نموذج الإجابة.');
  }

  const totalMarks = questions.reduce((sum, q) => sum + q.marks, 0);
  return {
    title,
    subject,
    gradeId,
    term,
    academicYear,
    examType,
    headerText,
    durationMinutes,
    questions,
    totalMarks,
    warnings,
    parsedBy: 'local',
    aiError,
  };
}
