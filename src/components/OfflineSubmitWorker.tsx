import React, {useEffect} from 'react';
import {useApp} from '../contexts/AppContext';
import {flushOfflineAttemptQueue, getOfflineAttemptQueue} from '../utils/offlineExamQueue';

/**
 * Silently flushes queued offline exam submissions when the user comes back online.
 */
export const OfflineSubmitWorker: React.FC = () => {
  const {user, authReady, showToast} = useApp();

  useEffect(() => {
    if (!authReady || !user?.emailVerified) return;

    const attemptFlush = async () => {
      const pending = getOfflineAttemptQueue().filter((x) => x.uid === user.uid);
      if (pending.length === 0) return;
      const res = await flushOfflineAttemptQueue(user.uid);
      if (res.sent.length > 0) {
        const label =
          res.sent.length === 1
            ? `تم رفع تسليم امتحان «${res.sent[0].examTitle}» بنجاح بعد عودة الإنترنت.`
            : `تم رفع ${res.sent.length} تسليمات محفوظة محليًا بنجاح.`;
        showToast(label, 'success');
      }
    };

    const timer = window.setTimeout(() => {
      void attemptFlush();
    }, 2500);

    const onOnline = () => {
      void attemptFlush();
    };
    window.addEventListener('online', onOnline);

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('online', onOnline);
    };
  }, [authReady, user?.uid, user?.emailVerified, showToast]);

  return null;
};
