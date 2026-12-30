import {doc, serverTimestamp, setDoc} from 'firebase/firestore';
import {db} from '../lib/firebase';
import type {AttemptItem, ExamAttempt, ExamType} from '../types';
import {
  isQuotaErrorMessage,
  isQuotaExhaustedNow,
  markQuotaExhausted,
  recordFirestoreUsage,
} from './firestoreUsageTracker';
import {
  processAttemptEssayGrading,
  syncLeaderboardFromCompletedAttempts,
} from './essayGrading';

const QUEUE_KEY = 'exam_offline_submit_queue_v1';

export interface QueuedAttemptPayload {
  attemptId: string;
  uid: string;
  studentName: string;
  gradeId: number;
  examId: string;
  examTitle: string;
  examType: ExamType;
  examCreatedBy?: string;
  subject: string;
  items: AttemptItem[];
  objectiveScore: number;
  essayScore: number;
  totalScore: number;
  maxScore: number;
  percentage: number;
  hasPendingEssay: boolean;
  hasManualGrade: boolean;
  isLate: boolean;
  durationSeconds: number;
  gradingStatus: ExamAttempt['gradingStatus'];
  gradingStartedAtMs: number;
  gradingNextRetryAtMs: number;
  gradingRetryCount: number;
  gradingLastError: string;
  gradingErrorCode: string;
  hideInLeaderboard: boolean;
  aiGradingEnabled: boolean;
  queuedAtMs: number;
  retryCount: number;
}

export function getOfflineAttemptQueue(): QueuedAttemptPayload[] {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as QueuedAttemptPayload[]) : [];
  } catch {
    return [];
  }
}

function saveOfflineAttemptQueue(list: QueuedAttemptPayload[]): void {
  try {
    if (list.length === 0) localStorage.removeItem(QUEUE_KEY);
    else localStorage.setItem(QUEUE_KEY, JSON.stringify(list));
  } catch {
    // storage quota fallback
  }
}

export function enqueueOfflineAttempt(entry: QueuedAttemptPayload): void {
  const current = getOfflineAttemptQueue().filter((x) => x.attemptId !== entry.attemptId);
  current.push(entry);
  saveOfflineAttemptQueue(current);
}

export function removeOfflineAttempt(attemptId: string): void {
  const next = getOfflineAttemptQueue().filter((x) => x.attemptId !== attemptId);
  saveOfflineAttemptQueue(next);
}

export function isLikelyNetworkError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return true;
  const code = String((err as {code?: string})?.code || '').toLowerCase();
  const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
  if (code.includes('permission-denied') || code.includes('invalid-argument')) return false;
  return (
    code.includes('unavailable') ||
    code.includes('deadline-exceeded') ||
    msg.includes('offline') ||
    msg.includes('network') ||
    msg.includes('failed to fetch') ||
    msg.includes('unavailable')
  );
}

export interface FlushResult {
  sent: QueuedAttemptPayload[];
  remaining: number;
}

let activeFlushPromise: Promise<FlushResult> | null = null;

export async function flushOfflineAttemptQueue(currentUid: string): Promise<FlushResult> {
  if (activeFlushPromise) return activeFlushPromise;

  activeFlushPromise = (async () => {
    const sent: QueuedAttemptPayload[] = [];
    if (!currentUid || (typeof navigator !== 'undefined' && !navigator.onLine) || isQuotaExhaustedNow()) {
      return {sent, remaining: getOfflineAttemptQueue().length};
    }

    const queue = getOfflineAttemptQueue();
    const keep: QueuedAttemptPayload[] = [];

    for (const item of queue) {
      if (item.uid !== currentUid) {
        keep.push(item);
        continue;
      }
      try {
        await setDoc(doc(db, 'attempts', item.attemptId), {
          uid: item.uid,
          studentName: item.studentName.slice(0, 100),
          gradeId: item.gradeId,
          examId: item.examId,
          examTitle: item.examTitle.slice(0, 180),
          examType: item.examType,
          ...(item.examCreatedBy ? {examCreatedBy: item.examCreatedBy} : {}),
          subject: item.subject.slice(0, 80),
          items: item.items,
          objectiveScore: item.objectiveScore,
          essayScore: item.essayScore,
          totalScore: item.totalScore,
          maxScore: item.maxScore,
          percentage: Math.min(100, item.percentage),
          hasPendingEssay: item.hasPendingEssay,
          hasManualGrade: item.hasManualGrade,
          isLate: item.isLate,
          durationSeconds: item.durationSeconds,
          gradingStatus: item.gradingStatus,
          gradingStartedAtMs: item.hasPendingEssay && item.aiGradingEnabled ? Date.now() : 0,
          gradingNextRetryAtMs: item.gradingNextRetryAtMs,
          gradingRetryCount: item.gradingRetryCount,
          gradingLastError: item.gradingLastError,
          gradingErrorCode: item.gradingErrorCode,
          submittedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        recordFirestoreUsage('writes', 1, 'attempts');
        sent.push(item);

        if (!item.hasPendingEssay) {
          await syncLeaderboardFromCompletedAttempts({
            uid: item.uid,
            fallbackName: item.studentName,
            fallbackGradeId: item.gradeId,
            hideInLeaderboard: item.hideInLeaderboard,
          }).catch(() => {});
        } else if (item.aiGradingEnabled) {
          const attObj: ExamAttempt = {
            id: item.attemptId,
            uid: item.uid,
            studentName: item.studentName,
            gradeId: item.gradeId,
            examId: item.examId,
            examTitle: item.examTitle,
            examType: item.examType,
            ...(item.examCreatedBy ? {examCreatedBy: item.examCreatedBy} : {}),
            subject: item.subject,
            items: item.items,
            objectiveScore: item.objectiveScore,
            essayScore: item.essayScore,
            totalScore: item.totalScore,
            maxScore: item.maxScore,
            percentage: Math.min(100, item.percentage),
            hasPendingEssay: true,
            hasManualGrade: false,
            isLate: item.isLate,
            durationSeconds: item.durationSeconds,
            gradingStatus: 'grading_ai',
            gradingStartedAtMs: Date.now(),
            gradingRetryCount: 0,
          };
          void processAttemptEssayGrading({
            attempt: attObj,
            actorUid: item.uid,
            isManualTrigger: false,
          }).catch(() => {});
        }
      } catch (err) {
        if (isQuotaErrorMessage(err)) {
          markQuotaExhausted(err instanceof Error ? err.message : String(err));
          keep.push(item);
          continue;
        }
        if (isLikelyNetworkError(err)) {
          keep.push({...item, retryCount: (item.retryCount || 0) + 1});
        } else {
          // Non-retryable error after 3 tries: keep once more only if retryCount < 3
          if ((item.retryCount || 0) < 2) {
            keep.push({...item, retryCount: (item.retryCount || 0) + 1});
          }
        }
      }
    }

    saveOfflineAttemptQueue(keep);
    return {sent, remaining: keep.length};
  })().finally(() => {
    activeFlushPromise = null;
  });

  return activeFlushPromise;
}
