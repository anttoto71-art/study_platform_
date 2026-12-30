import {collection, deleteDoc, doc, getDoc, getDocs, limit, query, serverTimestamp, setDoc, updateDoc, where} from 'firebase/firestore';
import {authedFetch, db} from '../lib/firebase';
import {getGradeName, isSupportedGrade, type AttemptItem, type ExamAttempt} from '../types';
import {normalizeArabicSearch} from './arabic';
import {syncPublicLeaderboardEntry} from './publicPreviews';
import {recordFirestoreUsage} from './firestoreUsageTracker';

export const ESSAY_BATCH_SIZE = 4;
export const MAX_AUTO_RETRIES = 8;
export const STUCK_GRADING_LOCK_MS = 65_000;

export type EssayErrorCode =
  | 'rate_limit'
  | 'quota_daily'
  | 'quota_student'
  | 'disabled'
  | 'no_key'
  | 'timeout'
  | 'bad_json'
  | 'empty_results'
  | 'partial_missing'
  | 'provider_error'
  | 'network_error';

export const ESSAY_ERROR_LABELS: Record<string, string> = {
  rate_limit: 'ضغط مؤقت على خدمة الذكاء الاصطناعي',
  quota_daily: 'تم الوصول للحد اليومي للتصحيح الذكي',
  quota_student: 'تم الوصول لحد الاستخدام اليومي للطالب',
  disabled: 'التصحيح الذكي متوقف مؤقتًا من الإدارة',
  no_key: 'مفتاح التصحيح غير مضبوط على الخادم',
  timeout: 'انتهت مهلة الاتصال بالنموذج الذكي',
  bad_json: 'تنسيق رد الذكاء الاصطناعي غير مكتمل',
  empty_results: 'لم يُعد النموذج درجات للأسئلة',
  partial_missing: 'بعض الأسئلة المقالية لم يرجع لها تقييم بعد',
  provider_error: 'خطأ مؤقت من مزود الذكاء الاصطناعي',
  network_error: 'انقطع الاتصال بالإنترنت أثناء التصحيح',
};

export function getEssayErrorLabel(code?: string, fallback?: string): string {
  if (code && code in ESSAY_ERROR_LABELS) return ESSAY_ERROR_LABELS[code];
  return (fallback || '').trim() || 'تعذر إتمام التصحيح الذكي مؤقتًا';
}

/**
 * Convert Arabic-Indic digits, fractions like "1.5/2" or "٢ من ٢", or numeric strings into a safe number.
 */
export function parseFlexibleScore(raw: unknown, maxMarks: number): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.max(0, Math.min(maxMarks, Math.round(raw * 100) / 100));
  }
  if (typeof raw === 'boolean') {
    return raw ? maxMarks : 0;
  }
  if (typeof raw !== 'string') return null;

  const normalized = raw
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/،/g, '.')
    .replace(/,/g, '.')
    .trim();

  const match = normalized.match(/-?\d+(?:\.\d+)?/);
  if (!match) return null;
  const val = Number(match[0]);
  if (!Number.isFinite(val)) return null;
  return Math.max(0, Math.min(maxMarks, Math.round(val * 100) / 100));
}

export function normalizeQuestionId(id: string): string {
  return String(id || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/**
 * Randomized exponential backoff delay so stuck/failed essay grading retries spread out naturally.
 */
export function computeRandomBackoffDelayMs(retryCount: number): number {
  const randomBetween = (minMs: number, maxMs: number) =>
    Math.round(minMs + Math.random() * (maxMs - minMs));

  if (retryCount <= 1) return randomBetween(15_000, 35_000);
  if (retryCount === 2) return randomBetween(45_000, 90_000);
  if (retryCount === 3) return randomBetween(2 * 60_000, 4 * 60_000);
  if (retryCount === 4) return randomBetween(5 * 60_000, 10 * 60_000);
  return randomBetween(12 * 60_000, 20 * 60_000);
}

export interface AttemptScoreSummary {
  objectiveEarned: number;
  objectiveMax: number;
  objectivePct: number;
  essayEarned: number;
  essayMax: number;
  pendingEssayCount: number;
  gradedEssayCount: number;
  emptyEssayCount: number;
  totalScore: number;
  finalPct: number;
  displayPct: number; // objective-only percentage while essays are pending!
  isComplete: boolean;
}

export function computeAttemptScoreSummary(items: AttemptItem[], maxScore: number): AttemptScoreSummary {
  let objectiveEarned = 0;
  let objectiveMax = 0;
  let essayEarned = 0;
  let essayMax = 0;
  let pendingEssayCount = 0;
  let gradedEssayCount = 0;
  let emptyEssayCount = 0;

  for (const it of items) {
    if (it.type === 'essay') {
      essayMax += it.maxMarks;
      if (it.source === 'pending') {
        pendingEssayCount += 1;
      } else {
        gradedEssayCount += 1;
        essayEarned += Number(it.earnedMarks) || 0;
      }
      if (!String(it.studentAnswer || '').trim()) {
        emptyEssayCount += 1;
      }
    } else {
      objectiveMax += it.maxMarks;
      objectiveEarned += Number(it.earnedMarks) || 0;
    }
  }

  objectiveEarned = Math.round(objectiveEarned * 100) / 100;
  essayEarned = Math.round(essayEarned * 100) / 100;
  const totalScore = Math.round((objectiveEarned + essayEarned) * 100) / 100;
  const safeMax = Math.max(1, maxScore);
  const finalPct = Math.min(100, Math.round((totalScore / safeMax) * 100));
  const gradedMax = objectiveMax + Math.max(0, essayMax - items.filter((it) => it.type === 'essay' && it.source === 'pending').reduce((s, it) => s + it.maxMarks, 0));
  const objectivePct = objectiveMax > 0 ? Math.min(100, Math.round((objectiveEarned / objectiveMax) * 100)) : 0;
  const isComplete = pendingEssayCount === 0;
  const displayPct = isComplete
    ? finalPct
    : gradedMax > 0
      ? Math.min(100, Math.round((totalScore / gradedMax) * 100))
      : 0;

  return {
    objectiveEarned,
    objectiveMax,
    objectivePct,
    essayEarned,
    essayMax,
    pendingEssayCount,
    gradedEssayCount,
    emptyEssayCount,
    totalScore,
    finalPct,
    displayPct,
    isComplete,
  };
}

export function isAttemptPendingOrStuck(attempt: Partial<ExamAttempt>): boolean {
  if (attempt.hasManualGrade) return false;
  return Boolean(
    attempt.hasPendingEssay ||
      attempt.gradingStatus === 'grading_ai' ||
      attempt.gradingStatus === 'pending' ||
      (Array.isArray(attempt.items) && attempt.items.some((it) => it.type === 'essay' && it.source === 'pending')),
  );
}

export function shouldIncludeAttemptInLeaderboard(attempt: Partial<ExamAttempt>): boolean {
  if (attempt.hasPendingEssay) return false;
  if (attempt.gradingStatus === 'grading_ai' || attempt.gradingStatus === 'pending') return false;
  return true;
}

/**
 * Sync leaderboard entries using ONLY completed attempts so pending essays never lower a student's rank.
 */
export async function syncLeaderboardFromCompletedAttempts(params: {
  uid: string;
  fallbackName: string;
  fallbackGradeId: number;
  hideInLeaderboard?: boolean;
}): Promise<void> {
  try {
    const attSnap = await getDocs(query(collection(db, 'attempts'), where('uid', '==', params.uid), limit(100)));
    recordFirestoreUsage('reads', attSnap.size || 1, 'attempts_leaderboard');

    const completedPcts = attSnap.docs
      .map((d) => d.data() as Partial<ExamAttempt>)
      .filter(shouldIncludeAttemptInLeaderboard)
      .map((a) => Math.max(0, Math.min(100, Number(a.percentage) || 0)));

    const entryRef = doc(db, 'leaderboardEntries', params.uid);
    const existing = await getDoc(entryRef);

    if (completedPcts.length === 0) {
      if (existing.exists()) {
        await deleteDoc(entryRef);
      }
      return;
    }

    const avgScore = Math.min(
      100,
      Math.round((completedPcts.reduce((s, n) => s + n, 0) / completedPcts.length) * 10) / 10,
    );
    const bestScore = Math.min(100, Math.round(Math.max(...completedPcts) * 10) / 10);
    const existingData = existing.exists() ? existing.data() : null;
    const rawGrade = existingData ? Number(existingData.gradeId) : params.fallbackGradeId;
    const gradeId = isSupportedGrade(rawGrade) ? rawGrade : isSupportedGrade(params.fallbackGradeId) ? params.fallbackGradeId : 4;
    const displayName = String(existingData?.displayName || params.fallbackName || 'طالب').slice(0, 100);
    const aliasName = String(existingData?.aliasName || `طالب #${params.uid.slice(0, 4).toUpperCase()}`).slice(0, 60);
    const hideInLeaderboard =
      typeof params.hideInLeaderboard === 'boolean'
        ? params.hideInLeaderboard
        : Boolean(existingData?.hideInLeaderboard);

    await setDoc(entryRef, {
      uid: params.uid,
      displayName,
      aliasName,
      gradeId,
      hideInLeaderboard,
      avgScore,
      attemptsCount: completedPcts.length,
      bestScore,
      updatedAt: serverTimestamp(),
    });
    recordFirestoreUsage('writes', 1, 'leaderboardEntries');

    void syncPublicLeaderboardEntry({
      uid: params.uid,
      gradeId,
      avgScore,
      bestScore,
      attemptsCount: completedPcts.length,
    }).catch(() => {});
  } catch (err) {
    console.warn('Leaderboard sync skipped:', err);
  }
}

/**
 * Helpful local keyword-overlap suggestion strictly for teachers/admins during manual review.
 * Never silently replaces a student's official essay grade.
 */
export function computeKeywordMatchHint(studentAnswer: string, modelAnswer: string, maxMarks: number): {
  suggestedScore: number;
  overlapPct: number;
  matchedKeywords: string[];
} {
  const stopWords = new Set(['في', 'من', 'على', 'الي', 'عن', 'ان', 'او', 'ثم', 'مع', 'هذا', 'هذه', 'ذلك', 'تلك', 'التي', 'الذي', 'هو', 'هي', 'ما', 'لا', 'لم', 'لن', 'كان', 'يكون', 'عند', 'بين', 'قد', 'كما', 'لان', 'بسبب']);
  const tokenize = (text: string) =>
    Array.from(
      new Set(
        normalizeArabicSearch(text)
          .split(/\s+/)
          .map((w) => w.replace(/[^a-z0-9\u0600-\u06FF]/g, ''))
          .filter((w) => w.length >= 3 && !stopWords.has(w)),
      ),
    );

  const modelTokens = tokenize(modelAnswer);
  const studentSet = new Set(tokenize(studentAnswer));
  if (modelTokens.length === 0 || studentSet.size === 0) {
    return {suggestedScore: 0, overlapPct: 0, matchedKeywords: []};
  }
  const matched = modelTokens.filter((t) => studentSet.has(t));
  const overlapPct = Math.round((matched.length / modelTokens.length) * 100);
  const rawScore = overlapPct >= 65 ? maxMarks : overlapPct >= 35 ? Math.round((maxMarks / 2) * 2) / 2 : 0;
  return {
    suggestedScore: Math.max(0, Math.min(maxMarks, rawScore)),
    overlapPct,
    matchedKeywords: matched.slice(0, 6),
  };
}

export interface GradeEssayResult {
  status: 'graded' | 'partial' | 'pending' | 'exhausted' | 'skipped';
  updatedItems: AttemptItem[];
  essayScore: number;
  totalScore: number;
  percentage: number;
  remainingPendingCount: number;
  model: string;
  errorCode?: string;
  errorMessage?: string;
  nextRetryAtMs: number;
  retryCount: number;
}

/**
 * Filter empty essays locally so we never spend tokens or trigger failures on blank answers.
 */
export function resolveEmptyEssaysLocally(items: AttemptItem[]): {items: AttemptItem[]; resolvedCount: number} {
  let resolvedCount = 0;
  const next = items.map((it) => {
    if (it.type !== 'essay' || it.source !== 'pending') return it;
    if (!String(it.studentAnswer || '').trim()) {
      resolvedCount += 1;
      return {
        ...it,
        earnedMarks: 0,
        feedback: 'لم تتم الإجابة على هذا السؤال.',
        source: 'local' as const,
        isCorrect: false,
      };
    }
    return it;
  });
  return {items: next, resolvedCount};
}

/**
 * Grade pending essays of an attempt in small fault-tolerant batches, saving partial progress,
 * scheduling randomized backoff retries on failure, and marking graded ONLY when 100% of essays succeed.
 */
export async function processAttemptEssayGrading(params: {
  attempt: ExamAttempt;
  actorUid: string;
  isManualTrigger?: boolean;
  onAttemptUpdated?: (attemptId: string, patch: Partial<ExamAttempt>) => void;
}): Promise<GradeEssayResult> {
  const {attempt, actorUid, isManualTrigger = false} = params;
  const t0 = Date.now();
  const baseRetryCount = Number(attempt.gradingRetryCount) || 0;

  // 1) Resolve empty essays immediately locally
  const {items: afterEmpty, resolvedCount: emptyResolved} = resolveEmptyEssaysLocally(attempt.items);
  const workingItems = afterEmpty.map((it) => ({...it}));
  const pendingEssays = workingItems
    .map((it, idx) => ({it, idx}))
    .filter(({it}) => it.type === 'essay' && it.source === 'pending');

  if (pendingEssays.length === 0) {
    const summary = computeAttemptScoreSummary(workingItems, attempt.maxScore);
    await updateDoc(doc(db, 'attempts', attempt.id), {
      items: workingItems,
      essayScore: summary.essayEarned,
      totalScore: summary.totalScore,
      percentage: summary.finalPct,
      hasPendingEssay: false,
      gradingStatus: attempt.hasManualGrade ? 'manual' : 'graded',
      gradingStartedAtMs: 0,
      gradingNextRetryAtMs: 0,
      gradingRetryCount: baseRetryCount,
      gradingLastError: '',
      gradingErrorCode: '',
      updatedAt: serverTimestamp(),
    });
    recordFirestoreUsage('writes', 1, 'attempts');
    if (emptyResolved > 0) {
      await syncLeaderboardFromCompletedAttempts({
        uid: attempt.uid,
        fallbackName: attempt.studentName,
        fallbackGradeId: attempt.gradeId,
      });
    }
    return {
      status: 'graded',
      updatedItems: workingItems,
      essayScore: summary.essayEarned,
      totalScore: summary.totalScore,
      percentage: summary.finalPct,
      remainingPendingCount: 0,
      model: 'local',
      nextRetryAtMs: 0,
      retryCount: baseRetryCount,
    };
  }

  // Mark attempt as actively grading so other workers skip it during the lock window
  const startedAtMs = Date.now();
  await updateDoc(doc(db, 'attempts', attempt.id), {
    items: workingItems,
    gradingStatus: 'grading_ai',
    gradingStartedAtMs: startedAtMs,
    updatedAt: serverTimestamp(),
  }).catch(() => {});

  let lastModel = 'openai/gpt-oss-120b';
  let lastErrorCode: string | undefined;
  let lastErrorMessage = '';
  let anySucceeded = emptyResolved > 0;
  let totalLatency = 0;

  // 2) Process in small batches of 4 questions so one slow/malformed answer doesn't fail the whole exam
  for (let i = 0; i < pendingEssays.length; i += ESSAY_BATCH_SIZE) {
    const chunk = pendingEssays.slice(i, i + ESSAY_BATCH_SIZE);
    const payload = {
      gradeName: getGradeName(attempt.gradeId),
      subject: attempt.subject,
      questions: chunk.map(({it}) => ({
        questionId: it.questionId,
        prompt: it.prompt,
        modelAnswer: it.correctAnswer,
        studentAnswer: it.studentAnswer,
        maxMarks: it.maxMarks,
      })),
    };

    try {
      const resp = await authedFetch('/api/grade-essay', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      const data = (await resp.json().catch(() => null)) as {
        ok?: boolean;
        model?: string;
        latencyMs?: number;
        error?: string;
        errorCode?: string;
        results?: Array<{questionId?: string; score?: unknown; feedback?: string}>;
      } | null;

      totalLatency += Math.round(data?.latencyMs || 0);
      if (data?.model) lastModel = data.model;

      await setDoc(doc(collection(db, 'aiUsageLog')), {
        uid: actorUid,
        model: lastModel,
        success: Boolean(data?.ok && Array.isArray(data.results) && data.results.length > 0),
        latencyMs: Math.round(data?.latencyMs || Date.now() - t0),
        examId: attempt.examId,
        attemptId: attempt.id,
        errorMessage: data?.ok ? '' : String(data?.error || 'no_results').slice(0, 300),
        createdAt: serverTimestamp(),
      }).catch(() => {});

      if (!resp.ok || !data?.ok || !Array.isArray(data.results) || data.results.length === 0) {
        lastErrorCode = data?.errorCode || (resp.status === 429 ? 'rate_limit' : resp.status === 503 ? 'disabled' : 'provider_error');
        lastErrorMessage = String(data?.error || getEssayErrorLabel(lastErrorCode)).slice(0, 240);
        // Stop further batches if rate-limited/disabled/no key to avoid wasting calls
        if (['rate_limit', 'quota_daily', 'quota_student', 'disabled', 'no_key'].includes(lastErrorCode)) {
          break;
        }
        continue;
      }

      // Build match maps: exact ID + normalized ID
      const exactMap = new Map<string, {score?: unknown; feedback?: string}>();
      const normMap = new Map<string, {score?: unknown; feedback?: string}>();
      for (const r of data.results) {
        if (!r) continue;
        const rid = String(r.questionId || '');
        if (rid) {
          exactMap.set(rid, r);
          normMap.set(normalizeQuestionId(rid), r);
        }
      }

      chunk.forEach(({it, idx}, chunkIdx) => {
        let matched = exactMap.get(it.questionId) || normMap.get(normalizeQuestionId(it.questionId));
        // Order-based fallback if counts match strictly and IDs didn't line up
        if (!matched && data.results && data.results.length === chunk.length) {
          matched = data.results[chunkIdx];
        }
        if (!matched) {
          lastErrorCode = 'partial_missing';
          lastErrorMessage = getEssayErrorLabel('partial_missing');
          return;
        }
        const parsedScore = parseFlexibleScore(matched.score, it.maxMarks);
        if (parsedScore === null) {
          lastErrorCode = 'bad_json';
          lastErrorMessage = getEssayErrorLabel('bad_json');
          return;
        }
        workingItems[idx] = {
          ...workingItems[idx],
          earnedMarks: parsedScore,
          feedback: String(matched.feedback || 'تم تقييم الإجابة.').slice(0, 300),
          source: 'ai',
          isCorrect: parsedScore >= it.maxMarks * 0.5,
        };
        anySucceeded = true;
      });
    } catch {
      lastErrorCode = 'network_error';
      lastErrorMessage = getEssayErrorLabel('network_error');
      break;
    }
  }

  // 3) Compute final truthful summary — NEVER mark graded unless 0 pending essays remain!
  const summary = computeAttemptScoreSummary(workingItems, attempt.maxScore);
  const allComplete = summary.pendingEssayCount === 0;
  const nextRetryCount = allComplete ? baseRetryCount : baseRetryCount + (isManualTrigger ? 1 : 1);
  const exhausted = !allComplete && nextRetryCount >= MAX_AUTO_RETRIES;
  const shouldScheduleRetry =
    !allComplete &&
    !exhausted &&
    lastErrorCode !== 'disabled' &&
    lastErrorCode !== 'no_key';
  const nextRetryAtMs = shouldScheduleRetry
    ? Date.now() + computeRandomBackoffDelayMs(nextRetryCount)
    : 0;

  const finalStatus = allComplete ? (attempt.hasManualGrade ? 'manual' : 'graded') : 'pending';
  const patch: Record<string, unknown> = {
    items: workingItems,
    essayScore: summary.essayEarned,
    totalScore: summary.totalScore,
    percentage: allComplete ? summary.finalPct : summary.displayPct,
    hasPendingEssay: !allComplete,
    gradingStatus: finalStatus,
    gradingStartedAtMs: 0,
    gradingNextRetryAtMs: nextRetryAtMs,
    gradingRetryCount: Math.min(50, nextRetryCount),
    gradingLastError: allComplete ? '' : (lastErrorMessage || getEssayErrorLabel(lastErrorCode)).slice(0, 240),
    gradingErrorCode: allComplete ? '' : String(lastErrorCode || 'provider_error').slice(0, 60),
    updatedAt: serverTimestamp(),
  };

  await updateDoc(doc(db, 'attempts', attempt.id), patch);
  recordFirestoreUsage('writes', 1, 'attempts');

  if (allComplete) {
    await syncLeaderboardFromCompletedAttempts({
      uid: attempt.uid,
      fallbackName: attempt.studentName,
      fallbackGradeId: attempt.gradeId,
    });
  }

  params.onAttemptUpdated?.(attempt.id, {
    items: workingItems,
    essayScore: summary.essayEarned,
    totalScore: summary.totalScore,
    percentage: allComplete ? summary.finalPct : summary.displayPct,
    hasPendingEssay: !allComplete,
    gradingStatus: finalStatus,
    gradingStartedAtMs: 0,
    gradingNextRetryAtMs: nextRetryAtMs,
    gradingRetryCount: Math.min(50, nextRetryCount),
    gradingLastError: allComplete ? '' : (lastErrorMessage || getEssayErrorLabel(lastErrorCode)).slice(0, 240),
    gradingErrorCode: allComplete ? '' : String(lastErrorCode || 'provider_error').slice(0, 60),
  });

  void totalLatency;
  return {
    status: allComplete ? 'graded' : exhausted ? 'exhausted' : anySucceeded ? 'partial' : 'pending',
    updatedItems: workingItems,
    essayScore: summary.essayEarned,
    totalScore: summary.totalScore,
    percentage: allComplete ? summary.finalPct : summary.displayPct,
    remainingPendingCount: summary.pendingEssayCount,
    model: lastModel,
    errorCode: allComplete ? undefined : lastErrorCode,
    errorMessage: allComplete ? undefined : lastErrorMessage || getEssayErrorLabel(lastErrorCode),
    nextRetryAtMs,
    retryCount: nextRetryCount,
  };
}
