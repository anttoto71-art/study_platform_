import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Check, Copy, Download, ExternalLink, Monitor, Share, Smartphone, WifiOff, X} from 'lucide-react';
import {doc, getDoc, serverTimestamp, setDoc} from 'firebase/firestore';
import {db} from '../lib/firebase';
import {useApp} from '../contexts/AppContext';
import type {PwaInstallStatus, PwaPlatform} from '../types';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{outcome: 'accepted' | 'dismissed'; platform: string}>;
}

declare global {
  interface Window {
    __pwaDeferredPrompt?: BeforeInstallPromptEvent | null;
    __pwaInstalled?: boolean;
  }
}

const PWA_OPEN_INSTALL_EVENT = 'pwa-open-install-modal';

const PWA_DEVICE_ID_KEY = 'study_pwa_device_id';
const PWA_EVER_INSTALLED_KEY = 'study_pwa_ever_installed';
const PWA_INSTALL_COUNT_KEY = 'study_pwa_install_count';
const PWA_VISIT_COUNT_KEY = 'study_pwa_visit_count';

function getOrCreateDeviceId(): string {
  try {
    const existing = localStorage.getItem(PWA_DEVICE_ID_KEY);
    if (existing && /^[a-zA-Z0-9_-]{8,100}$/.test(existing)) {
      return existing;
    }
    const randomPart =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID().replace(/-/g, '')
        : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
    const id = `dev_${randomPart}`.slice(0, 80);
    localStorage.setItem(PWA_DEVICE_ID_KEY, id);
    return id;
  } catch {
    return `dev_${Date.now().toString(36)}`;
  }
}

function detectPlatform(): PwaPlatform {
  if (typeof navigator === 'undefined') return 'other';
  const ua = navigator.userAgent.toLowerCase();
  if (/iphone|ipad|ipod/.test(ua)) return 'ios';
  if (/android/.test(ua)) return 'android';
  if (/windows|macintosh|linux|cros/.test(ua) && !/mobile/.test(ua)) return 'desktop';
  return 'other';
}

function detectInAppBrowser(): {isInApp: boolean; name: string} {
  if (typeof navigator === 'undefined') return {isInApp: false, name: ''};
  const ua = navigator.userAgent || '';
  if (/WhatsApp/i.test(ua)) return {isInApp: true, name: 'واتساب'};
  if (/FBAN|FBAV|FB_IAB/i.test(ua)) return {isInApp: true, name: 'فيسبوك'};
  if (/Messenger/i.test(ua)) return {isInApp: true, name: 'ماسنجر'};
  if (/Instagram/i.test(ua)) return {isInApp: true, name: 'إنستجرام'};
  if (/Telegram/i.test(ua)) return {isInApp: true, name: 'تليجرام'};
  if (/Snapchat/i.test(ua)) return {isInApp: true, name: 'سناب شات'};
  if (/BytedanceWebview|TikTok/i.test(ua)) return {isInApp: true, name: 'تيك توك'};
  if (/; wv\)/i.test(ua)) return {isInApp: true, name: 'متصفح التطبيق'};
  return {isInApp: false, name: ''};
}

function buildChromeIntentUrl(): string {
  if (typeof window === 'undefined') return '';
  const {host, pathname, search, hash} = window.location;
  const scheme = window.location.protocol === 'http:' ? 'http' : 'https';
  return `intent://${host}${pathname}${search}${hash}#Intent;scheme=${scheme};package=com.android.chrome;end`;
}

function getInstallPromptEvent(): BeforeInstallPromptEvent | null {
  if (sharedDeferredPrompt) return sharedDeferredPrompt;
  if (typeof window !== 'undefined' && window.__pwaDeferredPrompt) {
    sharedDeferredPrompt = window.__pwaDeferredPrompt;
    return sharedDeferredPrompt;
  }
  return null;
}

function hasInstallQueryFlag(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return new URLSearchParams(window.location.search).get('install') === '1';
  } catch {
    return false;
  }
}

function checkIsStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const mm = typeof window.matchMedia === 'function' ? window.matchMedia.bind(window) : null;
    const standalone = mm ? mm('(display-mode: standalone)').matches : false;
    const fullscreen = mm ? mm('(display-mode: fullscreen)').matches : false;
    return (
      standalone ||
      fullscreen ||
      (window.navigator as unknown as {standalone?: boolean}).standalone === true
    );
  } catch {
    return (window.navigator as unknown as {standalone?: boolean}).standalone === true;
  }
}

function readLocalFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

function readLocalInt(key: string): number {
  try {
    const val = Number.parseInt(localStorage.getItem(key) || '0', 10);
    return Number.isFinite(val) && val >= 0 ? val : 0;
  } catch {
    return 0;
  }
}

function writeLocal(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // ignore storage quota errors
  }
}

// Keep a global reference to the latest deferred beforeinstallprompt event so multiple consumers share it
let sharedDeferredPrompt: BeforeInstallPromptEvent | null =
  typeof window !== 'undefined' && window.__pwaDeferredPrompt ? window.__pwaDeferredPrompt : null;
const promptListeners = new Set<(e: BeforeInstallPromptEvent | null) => void>();

function setSharedDeferredPrompt(e: BeforeInstallPromptEvent | null) {
  sharedDeferredPrompt = e;
  if (typeof window !== 'undefined') {
    window.__pwaDeferredPrompt = e;
  }
  promptListeners.forEach((cb) => cb(e));
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e: Event) => {
    e.preventDefault();
    setSharedDeferredPrompt(e as BeforeInstallPromptEvent);
  });
  window.addEventListener('pwa-prompt-ready', (e: Event) => {
    const detail = (e as CustomEvent<BeforeInstallPromptEvent | undefined>).detail;
    const candidate = detail || window.__pwaDeferredPrompt || null;
    if (candidate) setSharedDeferredPrompt(candidate);
  });
  window.addEventListener('pwa-app-installed', () => {
    setSharedDeferredPrompt(null);
  });
}

function waitForDeferredPrompt(timeoutMs = 700): Promise<BeforeInstallPromptEvent | null> {
  const existing = getInstallPromptEvent();
  if (existing) return Promise.resolve(existing);
  if (typeof window === 'undefined') return Promise.resolve(null);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (ev: BeforeInstallPromptEvent | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      promptListeners.delete(onChange);
      resolve(ev);
    };
    const onChange = (ev: BeforeInstallPromptEvent | null) => {
      if (ev) finish(ev);
    };
    const timer = window.setTimeout(() => finish(getInstallPromptEvent()), timeoutMs);
    promptListeners.add(onChange);
  });
}

export function openPWAInstallModal(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(PWA_OPEN_INSTALL_EVENT));
  }
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(() =>
    getInstallPromptEvent(),
  );
  const [isInstalled, setIsInstalled] = useState<boolean>(
    () => checkIsStandalone() || (typeof window !== 'undefined' && Boolean(window.__pwaInstalled)),
  );
  const [isIOS, setIsIOS] = useState<boolean>(() => detectPlatform() === 'ios');
  const [platform, setPlatform] = useState<PwaPlatform>(() => detectPlatform());
  const [inAppInfo, setInAppInfo] = useState<{isInApp: boolean; name: string}>(() =>
    detectInAppBrowser(),
  );

  useEffect(() => {
    const plat = detectPlatform();
    setPlatform(plat);
    setIsIOS(plat === 'ios');
    setInAppInfo(detectInAppBrowser());
    setIsInstalled(checkIsStandalone() || Boolean(window.__pwaInstalled));
    const early = getInstallPromptEvent();
    if (early) setDeferredPrompt(early);

    const listener = (e: BeforeInstallPromptEvent | null) => setDeferredPrompt(e);
    promptListeners.add(listener);

    const onInstalled = () => {
      window.__pwaInstalled = true;
      setIsInstalled(true);
      setSharedDeferredPrompt(null);
      writeLocal(PWA_EVER_INSTALLED_KEY, '1');
      const nextCount = readLocalInt(PWA_INSTALL_COUNT_KEY) + 1;
      writeLocal(PWA_INSTALL_COUNT_KEY, String(nextCount));
    };

    const media = window.matchMedia('(display-mode: standalone)');
    const onDisplayModeChange = (e: MediaQueryListEvent) => {
      if (e.matches) setIsInstalled(true);
    };

    window.addEventListener('appinstalled', onInstalled);
    window.addEventListener('pwa-app-installed', onInstalled);
    media.addEventListener?.('change', onDisplayModeChange);

    return () => {
      promptListeners.delete(listener);
      window.removeEventListener('appinstalled', onInstalled);
      window.removeEventListener('pwa-app-installed', onInstalled);
      media.removeEventListener?.('change', onDisplayModeChange);
    };
  }, []);

  const install = useCallback(async (directEvent?: BeforeInstallPromptEvent | null) => {
    const promptEvent = directEvent || deferredPrompt || getInstallPromptEvent();
    if (!promptEvent) return false;
    try {
      await promptEvent.prompt();
      const {outcome} = await promptEvent.userChoice;
      setSharedDeferredPrompt(null);
      if (outcome === 'accepted') {
        setIsInstalled(true);
        writeLocal(PWA_EVER_INSTALLED_KEY, '1');
        const nextCount = readLocalInt(PWA_INSTALL_COUNT_KEY) + 1;
        writeLocal(PWA_INSTALL_COUNT_KEY, String(nextCount));
        return true;
      }
      return false;
    } catch {
      setSharedDeferredPrompt(null);
      return false;
    }
  }, [deferredPrompt]);

  return {
    isInstallable: Boolean(deferredPrompt || getInstallPromptEvent()),
    isInstalled,
    isIOS,
    isInApp: inAppInfo.isInApp,
    inAppName: inAppInfo.name,
    platform,
    install,
  };
}

export const PWAInstallButton: React.FC = () => {
  const {showToast} = useApp();
  const {isInstallable, isInstalled, isIOS, install} = usePWAInstall();

  if (isInstalled) return null;

  const handleClick = async () => {
    const promptEvent = getInstallPromptEvent();
    if (promptEvent) {
      const accepted = await install(promptEvent);
      if (accepted) {
        showToast('تم تثبيت منصة المذاكرة على جهازك بنجاح!', 'success');
      }
      return;
    }
    openPWAInstallModal();
  };

  return (
    <button
      type="button"
      onClick={() => void handleClick()}
      className="inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
    >
      <Download className="w-3.5 h-3.5" />
      {isInstallable ? 'تثبيت التطبيق الآن' : isIOS ? 'تثبيت على آيفون' : 'تثبيت التطبيق'}
    </button>
  );
};

/**
 * Centered install prompt modal shown on every visit/re-entry whenever the app is NOT installed.
 * Uses only in-memory React state for dismissal so closing lets the user browse the current session,
 * and leaving/re-entering shows the modal again every time until installed.
 * Also syncs device install/uninstall status to Firestore `pwaDevices/{deviceId}` for signed-in users.
 */
export const PWAInstallModal: React.FC = () => {
  const {
    user,
    authReady,
    profileReady,
    profile,
    isAdmin,
    isFullAdmin,
    adminDisplayName,
    showToast,
  } = useApp();
  const {isInstallable, isInstalled, isIOS, isInApp, inAppName, platform, install} = usePWAInstall();

  // In-memory only: intentionally NOT persisted to localStorage/sessionStorage
  const [dismissedForThisVisit, setDismissedForThisVisit] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [showManualSteps, setShowManualSteps] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [visitNumber] = useState<number>(() => {
    const next = readLocalInt(PWA_VISIT_COUNT_KEY) + 1;
    writeLocal(PWA_VISIT_COUNT_KEY, String(next));
    return next;
  });
  const syncedKeyRef = useRef<string>('');

  // Sync device PWA install status to Firestore when signed in
  const syncDeviceStatus = useCallback(
    async (explicitStatus?: PwaInstallStatus) => {
      if (!authReady || !profileReady || !user || !user.emailVerified) return;
      if (!isAdmin && !profile) return;

      const deviceId = getOrCreateDeviceId();
      const standalone = checkIsStandalone();
      let everInstalled = readLocalFlag(PWA_EVER_INSTALLED_KEY);
      let installCount = readLocalInt(PWA_INSTALL_COUNT_KEY);

      let computedStatus: PwaInstallStatus = explicitStatus || 'not_installed';
      if (!explicitStatus) {
        if (standalone) {
          computedStatus = 'installed';
          everInstalled = true;
          writeLocal(PWA_EVER_INSTALLED_KEY, '1');
          if (installCount < 1) {
            installCount = 1;
            writeLocal(PWA_INSTALL_COUNT_KEY, '1');
          }
        } else if (everInstalled) {
          // Detect uninstall: if beforeinstallprompt fired OR getInstalledRelatedApps reports empty
          let detectedUninstalled = isInstallable;
          if (!detectedUninstalled && 'getInstalledRelatedApps' in navigator) {
            try {
              const fn = (navigator as unknown as {getInstalledRelatedApps: () => Promise<unknown[]>})
                .getInstalledRelatedApps;
              const apps = await fn();
              if (Array.isArray(apps) && apps.length === 0) {
                detectedUninstalled = true;
              }
            } catch {
              // ignore unsupported errors
            }
          }
          computedStatus = detectedUninstalled ? 'uninstalled' : 'not_installed';
        }
      }

      const role: 'student' | 'admin' | 'viewer' = isFullAdmin
        ? 'admin'
        : isAdmin
          ? 'viewer'
          : 'student';
      const displayName = (
        isAdmin ? adminDisplayName || user.displayName || 'الإدارة' : profile?.displayName || 'طالب'
      )
        .trim()
        .slice(0, 100);

      const syncSig = `${deviceId}|${user.uid}|${displayName}|${computedStatus}|${everInstalled}|${installCount}|${visitNumber}`;
      if (!explicitStatus && syncedKeyRef.current === syncSig) return;
      syncedKeyRef.current = syncSig;

      try {
        const ref = doc(db, 'pwaDevices', deviceId);
        const existingSnap = await getDoc(ref);
        const existing = existingSnap.exists() ? existingSnap.data() : null;

        // Preserve everInstalled / installCount if already recorded in Firestore
        const finalEverInstalled = Boolean(everInstalled || existing?.everInstalled || computedStatus === 'installed');
        const finalInstallCount = Math.max(
          installCount,
          typeof existing?.installCount === 'number' ? existing.installCount : 0,
          computedStatus === 'installed' ? 1 : 0,
        );
        const finalVisitCount = Math.max(
          1,
          visitNumber,
          typeof existing?.visitCount === 'number' ? existing.visitCount : 0,
        );

        let finalStatus = computedStatus;
        if (!explicitStatus && !standalone && finalEverInstalled) {
          if (isInstallable) {
            finalStatus = 'uninstalled';
          } else if (existing?.status === 'installed' || existing?.status === 'uninstalled') {
            finalStatus = 'uninstalled';
          }
        }

        const payload: Record<string, unknown> = {
          deviceId,
          uid: user.uid,
          displayName,
          role,
          platform,
          status: finalStatus,
          everInstalled: finalEverInstalled,
          installCount: finalInstallCount,
          visitCount: finalVisitCount,
          userAgent: (navigator.userAgent || '').slice(0, 200),
          lastSeenAt: serverTimestamp(),
          createdAt: existing?.createdAt || serverTimestamp(),
          updatedAt: serverTimestamp(),
        };

        if (role === 'student' && profile?.gradeId) {
          payload.gradeId = profile.gradeId;
        }
        if (finalStatus === 'installed') {
          payload.installedAt = serverTimestamp();
        } else if (existing?.installedAt) {
          payload.installedAt = existing.installedAt;
        }
        if (finalStatus === 'uninstalled') {
          payload.uninstalledAt = serverTimestamp();
        } else if (existing?.uninstalledAt) {
          payload.uninstalledAt = existing.uninstalledAt;
        }

        await setDoc(ref, payload);
      } catch (err) {
        console.warn('PWA device tracking sync failed:', err);
      }
    },
    [authReady, profileReady, user, isAdmin, isFullAdmin, profile, adminDisplayName, isInstallable, platform, visitNumber],
  );

  // Run device tracking on load and whenever installability/profile changes
  useEffect(() => {
    void syncDeviceStatus();
  }, [syncDeviceStatus, isInstalled, isInstallable]);

  // Also record explicit appinstalled event immediately
  useEffect(() => {
    const onInstalled = () => {
      void syncDeviceStatus('installed');
    };
    window.addEventListener('appinstalled', onInstalled);
    return () => window.removeEventListener('appinstalled', onInstalled);
  }, [syncDeviceStatus]);

  // Re-show the modal if requested explicitly (footer button / ?install=1 link) or on tab return
  useEffect(() => {
    if (isInstalled) return;
    if (hasInstallQueryFlag()) {
      setDismissedForThisVisit(false);
    }
    const onOpenModal = () => {
      if (!checkIsStandalone()) setDismissedForThisVisit(false);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible' && !checkIsStandalone()) {
        setDismissedForThisVisit(false);
      }
    };
    window.addEventListener(PWA_OPEN_INSTALL_EVENT, onOpenModal);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener(PWA_OPEN_INSTALL_EVENT, onOpenModal);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [isInstalled]);

  // Clear fallback steps as soon as the native prompt becomes ready
  useEffect(() => {
    if (isInstallable) {
      setShowManualSteps(false);
    }
  }, [isInstallable]);

  if (isInstalled || dismissedForThisVisit) return null;

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(window.location.origin);
      setCopiedUrl(true);
      showToast('تم نسخ رابط المنصة — افتحه في Chrome أو Safari للتثبيت.', 'success');
      window.setTimeout(() => setCopiedUrl(false), 2200);
    } catch {
      showToast('انسخ رابط المنصة من شريط العنوان وافتحه في المتصفح.', 'info');
    }
  };

  const handleInstallClick = async () => {
    const immediateEvent = getInstallPromptEvent();
    if (immediateEvent) {
      setInstalling(true);
      try {
        const accepted = await install(immediateEvent);
        if (accepted) {
          showToast('تم تثبيت منصة المذاكرة على جهازك بنجاح!', 'success');
          void syncDeviceStatus('installed');
          setDismissedForThisVisit(true);
        }
      } finally {
        setInstalling(false);
      }
      return;
    }

    if (isIOS || isInApp) {
      setShowManualSteps(true);
      return;
    }

    // Give Chromium a brief window in case beforeinstallprompt fires right after interaction
    setInstalling(true);
    try {
      if ('serviceWorker' in navigator) {
        void navigator.serviceWorker.getRegistration().then((reg) => reg?.update()).catch(() => {});
      }
      const delayedEvent = await waitForDeferredPrompt(700);
      if (delayedEvent) {
        const accepted = await install(delayedEvent);
        if (accepted) {
          showToast('تم تثبيت منصة المذاكرة على جهازك بنجاح!', 'success');
          void syncDeviceStatus('installed');
          setDismissedForThisVisit(true);
        }
        return;
      }
      setShowManualSteps(true);
    } finally {
      setInstalling(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pwa-install-modal-title"
    >
      <div className="w-full max-w-sm rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden">
        <div className="flex items-start justify-between gap-3 px-5 pt-5 pb-3">
          <div className="flex items-center gap-3 min-w-0">
            <img
              src="/pwa-192x192.png"
              alt="منصة المذاكرة"
              className="w-12 h-12 rounded-xl border border-slate-200 dark:border-slate-700 shrink-0 object-cover"
            />
            <div className="min-w-0">
              <h2
                id="pwa-install-modal-title"
                className="text-base font-extrabold text-slate-900 dark:text-white leading-snug"
              >
                ثبّت تطبيق منصة المذاكرة
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 flex items-center gap-1.5">
                <Smartphone className="w-3.5 h-3.5 shrink-0" />
                <Monitor className="w-3.5 h-3.5 shrink-0" />
                تثبيت سريع على التلفون والكمبيوتر
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setDismissedForThisVisit(true)}
            className="rounded-lg p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:hover:text-slate-200 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
            aria-label="إغلاق مؤقتًا"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 pb-5 space-y-4">
          <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
            لأسرع تصفح وتجربة كاملة بدون متصفح واستقبال إشعارات الامتحانات والحصص المباشرة فورًا، ثبّت التطبيق على جهازك الآن.
          </p>

          {(showManualSteps || isIOS || isInApp) && !isInstallable && (
            <div className="rounded-xl border border-blue-200 dark:border-blue-900/60 bg-blue-50/70 dark:bg-blue-950/30 p-3.5 text-xs text-slate-700 dark:text-slate-200 leading-relaxed space-y-1.5">
              {isInApp ? (
                <>
                  <p className="font-bold text-[#0B57D0] dark:text-blue-400">
                    أنت تفتح المنصة داخل {inAppName || 'متصفح تطبيق'}
                  </p>
                  <p>
                    متصفحات التطبيقات تمنع التثبيت المباشر. افتح الرابط في{' '}
                    <strong>{isIOS ? 'Safari' : 'Chrome'}</strong> لتثبيت التطبيق فورًا.
                  </p>
                </>
              ) : isIOS ? (
                <>
                  <p className="font-bold text-[#0B57D0] dark:text-blue-400 flex items-center gap-1.5">
                    <Share className="w-3.5 h-3.5 shrink-0" />
                    التثبيت على آيفون / آيباد (Safari):
                  </p>
                  <p>1. اضغط على زر المشاركة (Share) في شريط Safari.</p>
                  <p>
                    2. اختر <strong>«إضافة إلى الشاشة الرئيسية»</strong> (Add to Home Screen).
                  </p>
                  <p>3. اضغط <strong>«إضافة»</strong> من أعلى الشاشة.</p>
                </>
              ) : platform === 'android' ? (
                <>
                  <p className="font-bold text-[#0B57D0] dark:text-blue-400">طريقة التثبيت على أندرويد:</p>
                  <p>1. اضغط على قائمة المتصفح (⋮) في أعلى الشاشة.</p>
                  <p>
                    2. اختر <strong>«تثبيت التطبيق»</strong> أو <strong>«إضافة إلى الشاشة الرئيسية»</strong>.
                  </p>
                </>
              ) : (
                <>
                  <p className="font-bold text-[#0B57D0] dark:text-blue-400">طريقة التثبيت على الكمبيوتر:</p>
                  <p>1. اضغط على أيقونة التثبيت الموجودة يمين شريط العنوان في Chrome أو Edge.</p>
                  <p>
                    2. أو من قائمة المتصفح اختر <strong>«تثبيت منصة المذاكرة»</strong>.
                  </p>
                </>
              )}
            </div>
          )}

          <div className="flex flex-col gap-2">
            {(!isIOS && !isInApp) || isInstallable ? (
              <button
                type="button"
                onClick={() => void handleInstallClick()}
                disabled={installing}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#0B57D0] hover:bg-[#0842A0] disabled:opacity-60 px-4 py-2.5 text-sm font-bold text-white transition-colors cursor-pointer"
              >
                <Download className="w-4 h-4 shrink-0" />
                {installing
                  ? 'جاري فتح نافذة التثبيت...'
                  : isInstallable
                    ? 'تثبيت منصة المذاكرة فورًا'
                    : 'تثبيت منصة المذاكرة'}
              </button>
            ) : isInApp && platform === 'android' ? (
              <>
                <a
                  href={buildChromeIntentUrl()}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#0B57D0] hover:bg-[#0842A0] px-4 py-2.5 text-sm font-bold text-white transition-colors"
                >
                  <ExternalLink className="w-4 h-4 shrink-0" />
                  فتح في Chrome للتثبيت الفوري
                </a>
                <button
                  type="button"
                  onClick={() => void handleCopyUrl()}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
                >
                  {copiedUrl ? <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" /> : <Copy className="w-3.5 h-3.5 shrink-0" />}
                  {copiedUrl ? 'تم نسخ رابط المنصة' : 'نسخ رابط المنصة'}
                </button>
              </>
            ) : isInApp ? (
              <button
                type="button"
                onClick={() => void handleCopyUrl()}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#0B57D0] hover:bg-[#0842A0] px-4 py-2.5 text-sm font-bold text-white transition-colors cursor-pointer"
              >
                {copiedUrl ? <Check className="w-4 h-4 shrink-0" /> : <Copy className="w-4 h-4 shrink-0" />}
                {copiedUrl ? 'تم نسخ رابط المنصة' : 'نسخ رابط المنصة'}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setDismissedForThisVisit(true)}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#0B57D0] hover:bg-[#0842A0] px-4 py-2.5 text-sm font-bold text-white transition-colors cursor-pointer"
              >
                حسنًا، فهمت الطريقة
              </button>
            )}
            <button
              type="button"
              onClick={() => setDismissedForThisVisit(true)}
              className="w-full rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 px-4 py-2 text-xs font-semibold text-slate-600 dark:text-slate-300 transition-colors cursor-pointer"
            >
              ليس الآن والمتابعة
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export const OfflineIndicator: React.FC = () => {
  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  if (isOnline) return null;

  return (
    <div
      role="status"
      className="fixed top-[4rem] inset-x-3 sm:inset-x-auto sm:left-1/2 sm:-translate-x-1/2 z-50 flex items-center justify-center gap-2 rounded-lg border border-amber-700 bg-amber-600 px-3.5 py-2 text-xs font-semibold text-white shadow-lg no-print"
    >
      <WifiOff className="w-4 h-4 shrink-0" />
      <span>لا يوجد اتصال بالإنترنت — يتم عرض البيانات المحفوظة محليًا</span>
    </div>
  );
};
