import mammoth from 'mammoth';
import {authedFetch} from '../lib/firebase';
import type {ExamQuestion, QuestionType} from '../types';
import {normalizeArabicSearch, normalizeDigits, parseArabicDuration} from './arabic';

export interface ParsedDocxExam {
  title: string;
  subject: string;
  durationMinutes: number;
  questions: ExamQuestion[];
  totalMarks: number;
  warnings: string[];
  parsedBy?: 'ai' | 'local';
  aiError?: string;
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
  /^(?:نموذج\s+(?:ال)?[إا]جاب[ةه]|مفتاح\s+(?:ال)?[إا]جاب[ةه]|(?:ال)?[إا]جابات(?:\s+النموذجية|\s+الصحيحة|\s+الامتحان)?|answer\s+key|answers)\s*[:\-–—]?$/i;

const OPTION_LINE_RE = /^[\[(]?\s*([أاإآبجدهوA-Ea-e]|جـ|هـ)\s*[\]).:\-–—/]\s*(.+)$/;
const QUESTION_START_RE = /^(?:(?:السؤال|سؤال|س)\s*)?(\d+)\s*[).:\-–—/]\s*(.+)$/;
const INLINE_ANSWER_RE =
  /(?:\s*[\[(]\s*(?:(?:الإجابة|الاجابة|الاجابه|إجابة|اجابة|جواب|الحل|answer|ans)\s*[:\-–—]?\s*)?([^\]()]+?)\s*[\])]\s*$|\s+(?:[—–-]\s*|←\s*|→\s*|=>\s*|⇒\s*)(?:الإجابة|الاجابة|الاجابه|إجابة|اجابة|جواب|الحل|ج)\s*[:\-–—]\s*(.+)$|\s+(?:الإجابة|الاجابة|الاجابه|إجابة|اجابة|جواب|الحل|ج)\s*[:\-–—]\s*(.+)$)/i;

interface RichLine {
  text: string;
  markedBoldSegments: string[];
  tableCells?: string[];
}

function stripTatweel(text: string): string {
  return text.replace(/\u0640+/g, '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

function stripFormatMarkers(text: string): string {
  return text.replace(/\*\*/g, '').replace(/__/g, '').trim();
}

function isTrueFalseToken(val: string): boolean {
  const norm = normalizeArabicSearch(stripFormatMarkers(val)).replace(/[().\[\]]/g, '').trim();
  return ['صح', 'صواب', 'صحيح', 'خطا', 'غلط', 'true', 'false', '✓', '✔', '×', '✗'].includes(norm);
}

function normalizeTrueFalse(raw: string): string {
  const norm = normalizeArabicSearch(stripFormatMarkers(raw));
  if (norm.includes('خطا') || norm.includes('غلط') || norm.includes('false') || norm.includes('✗') || norm.includes('×')) {
    return 'خطأ';
  }
  if (norm.includes('صح') || norm.includes('صواب') || norm.includes('صحيح') || norm.includes('true') || norm.includes('✓') || norm.includes('✔')) {
    return 'صح';
  }
  return stripFormatMarkers(raw).trim();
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

      const walk = (node: Node) => {
        if (node.nodeType !== Node.ELEMENT_NODE) return;
        const el = node as HTMLElement;
        const tag = el.tagName.toLowerCase();

        if (tag === 'ol') {
          let idx = 1;
          for (const child of Array.from(el.children)) {
            if (child.tagName.toLowerCase() === 'li') {
              const {text, bolds} = serializeWithEmphasis(child);
              const parts = text.split(/\r?\n/).map(stripTatweel).filter(Boolean);
              if (parts.length > 0) {
                const firstClean = normalizeDigits(stripFormatMarkers(parts[0]));
                const alreadyNumbered = QUESTION_START_RE.test(firstClean) || OPTION_LINE_RE.test(firstClean);
                lines.push({
                  text: alreadyNumbered ? parts[0] : `${idx}- ${parts[0]}`,
                  markedBoldSegments: bolds,
                });
                for (let k = 1; k < parts.length; k++) {
                  lines.push({text: parts[k], markedBoldSegments: bolds});
                }
                idx++;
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
          pushSplit(text, bolds);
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

/**
 * Parses a Word (.docx) exam file directly in the browser, attempting smart server-side AI extraction first
 * and falling back to an upgraded local Arabic parser supporting:
 * - Same-line answers: "1- ... (الإجابة: ...)", "1- ... (صح)", "1- ... — ج: ..."
 * - Multi-line question + answer directly beneath it
 * - Inline MCQ options on one line ("أ- ... ب- ... ج- ... د- ...")
 * - Bold/underlined correct MCQ option markers
 * - Separate Answer Key section at the bottom ("نموذج الإجابة")
 * - Question/Answer tables
 */
export async function parseDocxExam(file: File): Promise<ParsedDocxExam> {
  const buffer = await file.arrayBuffer();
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

  let aiError: string | undefined;

  // 1. Primary path: Smart AI extraction on server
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
          return {
            title: data.title,
            subject: data.subject,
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

  // 2. Upgraded Local Arabic Fallback Parser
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
  let currentSection = 'عام';
  const questions: ExamQuestion[] = [];
  const answerKeyMap = new Map<number, string>();

  // Detect optional "نموذج الإجابة" block at the bottom and split it out cleanly
  let bodyEndIdx = richLines.length;
  for (let k = 0; k < richLines.length; k++) {
    const clean = stripFormatMarkers(richLines[k].text);
    if (ANSWER_KEY_HEADING_RE.test(normalizeArabicSearch(clean)) && k >= Math.floor(richLines.length * 0.25)) {
      bodyEndIdx = k;
      for (let m = k + 1; m < richLines.length; m++) {
        const aLine = normalizeDigits(stripFormatMarkers(richLines[m].text));
        const km = aLine.match(/^(?:(?:س|السؤال)\s*)?(\d+)\s*[).:\-–—/]\s*(.+)$/);
        if (km) {
          answerKeyMap.set(Number(km[1]), km[2].trim());
        }
      }
      break;
    }
  }

  const bodyLines = richLines.slice(0, bodyEndIdx);

  // Extract metadata before first question / table question
  let firstQuestionIdx = bodyLines.findIndex((l) => {
    const plain = normalizeDigits(stripFormatMarkers(l.text));
    return QUESTION_START_RE.test(plain) || Boolean(l.tableCells && l.tableCells.length >= 2);
  });
  if (firstQuestionIdx === -1) firstQuestionIdx = 0;

  const head = bodyLines.slice(0, firstQuestionIdx).map((l) => stripFormatMarkers(l.text));
  for (const h of head) {
    if (!subject && /^(المادة|مادة)\s*[:\-–—]/.test(h)) {
      subject = h.replace(/^(المادة|مادة)\s*[:\-–—]\s*/, '').slice(0, 60);
    } else if (!title && h.length > 3 && h.length < 140) {
      title = h.slice(0, 120);
    }
    if (h.includes('دقيق') || h.includes('ساع') || h.includes('المدة') || h.includes('الزمن')) {
      durationMinutes = parseArabicDuration(h);
    }
  }
  if (!subject && head[0] && head[0].length < 40) {
    subject = head[0].replace(/^(المادة|الصف)\s*[:\-–—]\s*/i, '').slice(0, 60);
  }

  let i = firstQuestionIdx;
  let qIndex = 1;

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

    // Section headings
    if (
      /^(القسم|أول[اًا]|ثاني[اًا]|ثالث[اًا]|رابع[اًا]|خامس[اًا]|السؤال\s*(الأول|الثاني|الثالث|الرابع|الخامس))/.test(plainLine) &&
      plainLine.length < 90 &&
      !QUESTION_START_RE.test(plainLine)
    ) {
      currentSection = plainLine;
      i++;
      continue;
    }

    const qMatch = plainLine.match(QUESTION_START_RE);
    if (qMatch) {
      const qNum = Number(qMatch[1]) || qIndex;
      let prompt = qMatch[2].trim();
      let marks = 1;

      const marksMatch = prompt.match(/[\[(]\s*(\d+(?:\.\d+)?)\s*(?:درج[ةهات]|نقط[ةه])?\s*[\])]/);
      if (marksMatch) {
        marks = Math.max(0.5, Math.min(50, Number(marksMatch[1])));
        prompt = prompt.replace(marksMatch[0], '').trim();
      } else if (prompt.includes('درجتان')) {
        marks = 2;
        prompt = prompt.replace(/\(?\s*درجتان\s*\)?/, '').trim();
      }

      // Check inline answer right inside the question line
      const inlineSplit = splitInlineAnswerFromPrompt(prompt);
      prompt = inlineSplit.prompt;
      const options: string[] = [];
      let answerLines: string[] = inlineSplit.answer ? [inlineSplit.answer] : [];
      let boldOptionHint = '';
      let readingAnswer = Boolean(inlineSplit.answer);
      let detectedType: QuestionType | null = inlineSplit.forceTF ? 'true_false' : null;
      let j = i + 1;

      while (j < bodyLines.length) {
        const nextRich = bodyLines[j];
        if (nextRich.tableCells && nextRich.tableCells.length >= 2) break;
        const nextRaw = normalizeDigits(nextRich.text);
        const nextPlain = stripFormatMarkers(nextRaw);

        if (QUESTION_START_RE.test(nextPlain)) break;
        if (
          /^(القسم|أول[اًا]|ثاني[اًا]|ثالث[اًا]|رابع[اًا]|خامس[اًا]|السؤال\s*(الأول|الثاني|الثالث|الرابع|الخامس))/.test(nextPlain) &&
          nextPlain.length < 80
        ) {
          break;
        }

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
          answerLines = [ansMatch[1].trim()];
          j++;
          continue;
        }

        // Continuation of a multi-line answer beneath the question
        if (readingAnswer) {
          answerLines.push(nextPlain);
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
          answerLines.push(nextPlain);
          readingAnswer = true;
          j++;
          continue;
        }

        break;
      }

      // Fill missing answer from bold MCQ hint or bottom Answer Key section
      let correctAnswer = answerLines.join(' ').trim();
      if (!correctAnswer && boldOptionHint) correctAnswer = boldOptionHint;
      if (!correctAnswer && answerKeyMap.has(qNum)) correctAnswer = answerKeyMap.get(qNum) || '';
      if (!correctAnswer && answerKeyMap.has(qIndex)) correctAnswer = answerKeyMap.get(qIndex) || '';

      if (!detectedType) {
        const ctx = `${currentSection} ${prompt}`;
        if (options.length >= 2) {
          detectedType = 'mcq';
        } else if (
          (ctx.includes('صح') && (ctx.includes('خط') || ctx.includes('غلط'))) ||
          isTrueFalseToken(correctAnswer)
        ) {
          detectedType = 'true_false';
        } else if (ctx.includes('رتب') || ctx.includes('ترتيب') || correctAnswer.includes('|')) {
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

      questions.push({
        id: `q_${qIndex}`,
        type: detectedType,
        prompt: prompt.slice(0, 600),
        options: options.slice(0, 10),
        correctAnswer: correctAnswer.slice(0, 400),
        marks: marks === 1 && detectedType === 'essay' ? 2 : marks,
        section: currentSection.slice(0, 80),
      });

      qIndex++;
      i = j;
      continue;
    }

    i++;
  }

  if (questions.length === 0) {
    warnings.push('لم يتم التعرف على ترقيم أسئلة تلقائي. تأكد أن كل سؤال يبدأ برقم (مثل: 1- نص السؤال) وتحته الإجابة مباشرة.');
  }

  const totalMarks = questions.reduce((sum, q) => sum + q.marks, 0);
  return {title, subject, durationMinutes, questions, totalMarks, warnings, parsedBy: 'local', aiError};
}
