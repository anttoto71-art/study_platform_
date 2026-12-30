import React, {useEffect, useRef} from 'react';
import {collection, doc, getDocs, limit, query, serverTimestamp, setDoc, updateDoc, where} from 'firebase/firestore';
import {db} from '../lib/firebase';
import {useApp} from '../contexts/AppContext';
import {type ExamAttempt} from '../types';
import {
  computeRandomBackoffDelayMs,
  isAttemptPendingOrStuck,
  MAX_AUTO_RETRIES,
  processAttemptEssayGrading,
  STUCK_GRADING_LOCK_MS,
} from '../utils/essayGrading';
import {triggerPushToSelf} from '../utils/browserNotifications';

/**
 * Silent internal retry queue for stuck or failed essay grading.
 * - Uses randomized initial jitter and randomized exponential backoff delays.
 * - Removes each attempt from the pending queue the instant grading completes.
 * - Schedules a single timeout for the earliest upcoming retry (zero polling loops).
 */
export const EssayAutoRetryWorker: React.FC = () => {
  const {user, authReady, isFullAdmin, isStaff, settings} = useApp();
  const inFlightRef = useRef<Set<string>>(new Set());
  const timerRef = useRef<number | null>(null);
  const cancelledRef = useRef(false);

  const userUid = user?.uid ?? null;
  const emailVerified = Boolean(user?.emailVerified);
  const aiEnabled = Boolean(settings.aiGradingEnabled);

  useEffect(() => {
    cancelledRef.current = false;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    if (!authReady || !userUid || !emailVerified || !aiEnabled) return;
    // Teachers/librarians do not run background retry loops on unrelated attempts; students handle own, full admins handle global queue.
    if (isStaff && !isFullAdmin) return;

    const scheduleNext = (delayMs: number) => {
      if (cancelledRef.current) return;
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      const clamped = Math.max(5_000, Math.min(20 * 60_000, Math.round(delayMs)));
      timerRef.current = window.setTimeout(() => {
        void runCycle();
      }, clamped);
    };

    const runCycle = async () => {
      if (cancelledRef.current) return;
      try {
        const q = isFullAdmin
          ? query(collection(db, 'attempts'), where('hasPendingEssay', '==', true), limit(25))
          : query(
              collection(db, 'attempts'),
              where('uid', '==', userUid),
              where('hasPendingEssay', '==', true),
              limit(15),
            );
        const snap = await getDocs(q);
        if (cancelledRef.current || snap.empty) return;

        const now = Date.now();
        let earliestNextAtMs = Number.POSITIVE_INFINITY;

        for (const docSnap of snap.docs) {
          if (cancelledRef.current) return;
          const attempt = {id: docSnap.id, ...(docSnap.data() as Omit<ExamAttempt, 'id'>)};
          if (!isAttemptPendingOrStuck(attempt)) continue;
          if (inFlightRef.current.has(attempt.id)) continue;

          const retries = Number(attempt.gradingRetryCount) || 0;
          if (retries >= MAX_AUTO_RETRIES) continue;
          if (attempt.gradingErrorCode === 'disabled' || attempt.gradingErrorCode === 'no_key') continue;

          const startedAtMs = Number(attempt.gradingStartedAtMs) || 0;
          if (attempt.gradingStatus === 'grading_ai' && startedAtMs > 0 && now - startedAtMs < STUCK_GRADING_LOCK_MS) {
            earliestNextAtMs = Math.min(earliestNextAtMs, startedAtMs + STUCK_GRADING_LOCK_MS + 2_000);
            continue;
          }

          let nextRetryAtMs = Number(attempt.gradingNextRetryAtMs) || 0;
          // If an attempt is stuck without a scheduled retry time, assign a random delay and persist it
          if (nextRetryAtMs === 0) {
            const delay = computeRandomBackoffDelayMs(retries + 1);
            nextRetryAtMs = now + delay;
            await updateDoc(doc(db, 'attempts', attempt.id), {
              gradingNextRetryAtMs: nextRetryAtMs,
              gradingStatus: 'pending',
              gradingStartedAtMs: 0,
              updatedAt: serverTimestamp(),
            }).catch(() => {});
            earliestNextAtMs = Math.min(earliestNextAtMs, nextRetryAtMs);
            continue;
          }

          if (now < nextRetryAtMs) {
            earliestNextAtMs = Math.min(earliestNextAtMs, nextRetryAtMs);
            continue;
          }

          // Due now: run grading automatically and clear from queue on success!
          inFlightRef.current.add(attempt.id);
          try {
            const result = await processAttemptEssayGrading({
              attempt,
              actorUid: userUid,
              isManualTrigger: false,
            });
            if (result.status === 'graded') {
              await setDoc(doc(collection(db, 'notifications')), {
                target: `user_${attempt.uid}`,
                targetUid: attempt.uid,
                title: 'اكتمل تصحيح الأسئلة المقالية',
                body: `تم تصحيح امتحان "${attempt.examTitle}" تلقائيًا ودرجتك الحالية ${result.totalScore} من ${attempt.maxScore}.`,
                type: 'ai_graded',
                link: `/results/${attempt.id}`,
                createdBy: userUid,
                createdAt: serverTimestamp(),
              }).catch(() => {});
              if (attempt.uid === userUid) {
                triggerPushToSelf({
                  title: 'اكتمل تصحيح الأسئلة المقالية',
                  body: `تم تصحيح "${attempt.examTitle}" ودرجتك ${result.totalScore} من ${attempt.maxScore}.`,
                  url: `/results/${attempt.id}`,
                  tag: `ai-graded-${attempt.id}`,
                });
              }
            } else if (result.nextRetryAtMs > 0) {
              earliestNextAtMs = Math.min(earliestNextAtMs, result.nextRetryAtMs);
            }
          } finally {
            inFlightRef.current.delete(attempt.id);
          }
          // Process at most 1 attempt per cycle to stay gentle on rate limits & quotas; re-schedule quickly for remaining items
          if (snap.docs.length > 1) {
            const burstJitter = Math.round(6_000 + Math.random() * 9_000);
            earliestNextAtMs = Math.min(earliestNextAtMs, Date.now() + burstJitter);
          }
          break;
        }

        if (Number.isFinite(earliestNextAtMs)) {
          scheduleNext(earliestNextAtMs - Date.now());
        }
      } catch {
        // Silent non-blocking worker; retry later with random jitter
        scheduleNext(Math.round(90_000 + Math.random() * 60_000));
      }
    };

    // Random initial jitter (4s – 12s) so simultaneous app opens never spike the API
    const initialJitterMs = Math.round(4_000 + Math.random() * 8_000);
    scheduleNext(initialJitterMs);

    return () => {
      cancelledRef.current = true;
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [authReady, userUid, emailVerified, isFullAdmin, isStaff, aiEnabled]);

  return null;
};
