import React, {useEffect, useRef, useState} from 'react';
import {RefreshCw, X} from 'lucide-react';

export const AppUpdateBanner: React.FC = () => {
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [reloading, setReloading] = useState(false);
  const waitingWorkerRef = useRef<ServiceWorker | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
    let isMounted = true;
    let regRef: ServiceWorkerRegistration | null = null;
    let refreshing = false;

    const handleControllerChange = () => {
      if (refreshing) return;
      refreshing = true;
      window.location.reload();
    };

    const monitorInstalling = (worker: ServiceWorker | null) => {
      if (!worker) return;
      worker.addEventListener('statechange', () => {
        if (!isMounted) return;
        if (worker.state === 'installed' && navigator.serviceWorker.controller) {
          waitingWorkerRef.current = worker;
          setUpdateAvailable(true);
          setDismissed(false);
        }
      });
    };

    const handleUpdateFound = () => {
      if (!regRef) return;
      monitorInstalling(regRef.installing);
    };

    navigator.serviceWorker
      .getRegistration()
      .then((reg) => {
        if (!reg || !isMounted) return;
        regRef = reg;
        if (reg.waiting && navigator.serviceWorker.controller) {
          waitingWorkerRef.current = reg.waiting;
          setUpdateAvailable(true);
        }
        reg.addEventListener('updatefound', handleUpdateFound);
        void reg.update().catch(() => {});
      })
      .catch(() => {});

    navigator.serviceWorker.addEventListener('controllerchange', handleControllerChange);

    // Check periodically for updates when returning to the app
    const handleVisibility = () => {
      if (!document.hidden && regRef) {
        void regRef.update().catch(() => {});
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      isMounted = false;
      regRef?.removeEventListener('updatefound', handleUpdateFound);
      navigator.serviceWorker.removeEventListener('controllerchange', handleControllerChange);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  const handleApplyUpdate = () => {
    setReloading(true);
    const waiting = waitingWorkerRef.current;
    if (waiting) {
      waiting.postMessage({type: 'SKIP_WAITING'});
      // Fallback reload if controllerchange does not fire quickly
      window.setTimeout(() => {
        window.location.reload();
      }, 1500);
    } else {
      window.location.reload();
    }
  };

  if (!updateAvailable || dismissed) return null;

  return (
    <div
      role="status"
      className="no-print fixed bottom-[calc(4.75rem+var(--mobile-nav-bottom-offset,0px))] lg:bottom-24 right-4 left-4 sm:left-auto sm:right-5 z-50 max-w-sm rounded-xl border border-blue-200 bg-white p-3.5 shadow-xl dark:border-blue-800 dark:bg-slate-900 flex items-center justify-between gap-3"
    >
      <div className="min-w-0">
        <div className="text-xs font-extrabold text-slate-900 dark:text-white">
          يتوفر تحديث جديد للمنصة
        </div>
        <div className="text-[11px] text-slate-500 dark:text-slate-400">
          اضغط لتطبيق آخر التحسينات والإصلاحات فورًا.
        </div>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          disabled={reloading}
          onClick={handleApplyUpdate}
          className="inline-flex items-center gap-1 rounded-lg bg-[#0B57D0] px-3 py-1.5 text-[11px] font-bold text-white hover:bg-[#0842A0] disabled:opacity-60 cursor-pointer whitespace-nowrap"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${reloading ? 'animate-spin' : ''}`} />
          <span>تحديث الآن</span>
        </button>
        <button
          type="button"
          onClick={() => setDismissed(true)}
          className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded cursor-pointer"
          aria-label="إغلاق إشعار التحديث"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};
