import {useEffect, useRef} from 'react';

/**
 * Battery-friendly interval hook: pauses while the browser tab is hidden
 * and immediately fires once when the tab becomes visible again.
 */
export function useVisibleInterval(
  callback: () => void,
  delayMs: number | null,
): void {
  const savedCallback = useRef(callback);

  useEffect(() => {
    savedCallback.current = callback;
  }, [callback]);

  useEffect(() => {
    if (delayMs === null || delayMs <= 0) return;

    let timerId: number | null = null;

    const clearTimer = () => {
      if (timerId !== null) {
        window.clearInterval(timerId);
        timerId = null;
      }
    };

    const startTimer = () => {
      clearTimer();
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      timerId = window.setInterval(() => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          clearTimer();
          return;
        }
        savedCallback.current();
      }, delayMs);
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        savedCallback.current();
        startTimer();
      } else {
        clearTimer();
      }
    };

    startTimer();
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      clearTimer();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [delayMs]);
}
