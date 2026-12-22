import React, {useCallback, useEffect, useState} from 'react';
import {AlertTriangle, Bell, BellOff, BellRing, CheckCircle2, Copy, Send} from 'lucide-react';
import {useApp} from '../contexts/AppContext';
import {
  fetchPushServerConfig,
  getCurrentPushSubscriptionJson,
  getNotificationPermission,
  requestNotificationPermission,
  sendTestWebPush,
  subscribeToWebPush,
  type AppNotificationPermission,
  type PushServerConfig,
} from '../utils/browserNotifications';

interface PushNotificationsPanelProps {
  compact?: boolean;
}

export const PushNotificationsPanel: React.FC<PushNotificationsPanelProps> = ({compact = false}) => {
  const {user, profile, isAdmin, isFullAdmin, showToast} = useApp();
  const [permission, setPermission] = useState<AppNotificationPermission>(() => getNotificationPermission());
  const [serverConfig, setServerConfig] = useState<PushServerConfig | null>(null);
  const [hasSubscription, setHasSubscription] = useState(false);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [copiedSub, setCopiedSub] = useState(false);

  const refreshState = useCallback(async () => {
    setPermission(getNotificationPermission());
    const [cfg, sub] = await Promise.all([
      fetchPushServerConfig(),
      getCurrentPushSubscriptionJson(),
    ]);
    setServerConfig(cfg);
    setHasSubscription(Boolean(sub));
  }, []);

  useEffect(() => {
    void refreshState();
  }, [refreshState, user?.uid]);

  if (!user) return null;

  const role: 'student' | 'admin' | 'viewer' = isFullAdmin ? 'admin' : isAdmin ? 'viewer' : 'student';
  const isUnsupported = permission === 'unsupported';
  const isDenied = permission === 'denied';
  const isActive = permission === 'granted' && hasSubscription && Boolean(serverConfig?.configured);

  const handleEnable = async (forceResubscribe = false) => {
    if (busy || isUnsupported) return;
    setBusy(true);
    try {
      const nextPerm = await requestNotificationPermission();
      setPermission(nextPerm);
      if (nextPerm !== 'granted') {
        if (nextPerm === 'denied') {
          showToast('تم حظر الإشعارات من المتصفح. فعّلها من إعدادات الموقع في المتصفح أو الهاتف.', 'error');
        }
        return;
      }

      const res = await subscribeToWebPush({
        uid: user.uid,
        role,
        gradeId: role === 'student' ? profile?.gradeId : undefined,
        forceResubscribe,
      });
      await refreshState();

      if (res.ok) {
        showToast('تم تفعيل إشعارات الخلفية لهذا الجهاز بنجاح!', 'success');
      } else if (res.reason === 'not_configured') {
        showToast('تم منح إذن المتصفح، لكن مفاتيح Web Push (VAPID) غير مضافة على الخادم بعد.', 'info');
      } else if (res.reason === 'unsupported') {
        showToast('هذا المتصفح لا يدعم إشعارات الخلفية. ثبّت التطبيق على الشاشة الرئيسية أولًا.', 'info');
      } else {
        showToast('تعذر ربط اشتراك الإشعارات لهذا الجهاز حاليًا.', 'error');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleTest = async () => {
    if (testing) return;
    setTesting(true);
    try {
      let sub = await getCurrentPushSubscriptionJson();
      if (!sub) {
        const res = await subscribeToWebPush({
          uid: user.uid,
          role,
          gradeId: role === 'student' ? profile?.gradeId : undefined,
        });
        if (!res.ok || !res.subscription) {
          showToast(
            res.reason === 'not_configured'
              ? 'مفاتيح VAPID غير مضبوطة على الخادم بعد.'
              : 'فعّل إشعارات الخلفية أولًا لإجراء الاختبار.',
            'error',
          );
          return;
        }
        sub = res.subscription;
        setHasSubscription(true);
      }

      const testRes = await sendTestWebPush(sub);
      if (testRes.ok) {
        showToast('تم إرسال إشعار تجريبي عبر الخادم! أغلق الشاشة أو التطبيق للتأكد من وصوله.', 'success');
      } else if (testRes.expired) {
        await handleEnable(true);
      } else {
        showToast(testRes.error || 'تعذر إرسال الإشعار التجريبي.', 'error');
      }
    } finally {
      setTesting(false);
    }
  };

  const handleCopyAdminSubJson = async () => {
    let sub = await getCurrentPushSubscriptionJson();
    if (!sub) {
      const res = await subscribeToWebPush({
        uid: user.uid,
        role,
        gradeId: role === 'student' ? profile?.gradeId : undefined,
      });
      if (res.ok && res.subscription) {
        sub = res.subscription;
        setHasSubscription(true);
      }
    }
    if (!sub) {
      showToast('فعّل إشعارات الخلفية على هذا الجهاز أولًا ثم انسخ الاشتراك.', 'error');
      return;
    }
    try {
      await navigator.clipboard.writeText(JSON.stringify(sub));
      setCopiedSub(true);
      showToast('تم نسخ اشتراك هذا الجهاز. أضفه في ADMIN_PUSH_SUBSCRIPTION_JSON على Vercel.', 'success');
      window.setTimeout(() => setCopiedSub(false), 3000);
    } catch {
      showToast('تعذر النسخ التلقائي — تأكد من السماح بالنسخ.', 'error');
    }
  };

  return (
    <div
      className={`rounded-xl border ${
        isActive
          ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/50 dark:bg-emerald-950/20'
          : isDenied
            ? 'border-red-200 dark:border-red-900/60 bg-red-50/50 dark:bg-red-950/20'
            : 'border-blue-200 dark:border-blue-900/60 bg-blue-50/50 dark:bg-blue-950/20'
      } ${compact ? 'p-4' : 'p-5'} space-y-3`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div
            className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
              isActive
                ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
                : isDenied
                  ? 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300'
                  : 'bg-blue-100 text-[#0B57D0] dark:bg-blue-900/40 dark:text-blue-300'
            }`}
          >
            {isActive ? (
              <BellRing className="w-4 h-4" />
            ) : isDenied ? (
              <BellOff className="w-4 h-4" />
            ) : (
              <Bell className="w-4 h-4" />
            )}
          </div>
          <div className="min-w-0 space-y-0.5">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white flex flex-wrap items-center gap-2">
              إشعارات الخلفية والشاشة المغلقة
              {isActive && (
                <span className="inline-flex items-center gap-1 rounded-md bg-emerald-100 dark:bg-emerald-900/50 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 dark:text-emerald-300">
                  <CheckCircle2 className="w-3 h-3" />
                  مفعّلة
                </span>
              )}
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              {isUnsupported
                ? 'المتصفح الحالي لا يدعم إشعارات الخلفية. على آيفون يجب تثبيت التطبيق على الشاشة الرئيسية أولًا (iOS 16.4 فأحدث).'
                : isDenied
                  ? 'إذن الإشعارات محظور على هذا الجهاز. افتح إعدادات المتصفح ← الموقع ← الإشعارات واختر «السماح».'
                  : isActive
                    ? 'تصلك رسالة لكل حدث (امتحان جديد، درجة، تعليق، رد، بث مباشر أو رسالة محادثة) حتى لو كان التطبيق مغلقًا أو الشاشة مقفلة.'
                    : 'فعّل إشعارات الخلفية على هذا الجهاز لتصلك رسالة فورية بكل حدث حتى عند إغلاق التطبيق أو قفل الشاشة.'}
            </p>
          </div>
        </div>
      </div>

      {/* Clear admin diagnostics when server keys or admin subscription are missing */}
      {isFullAdmin && serverConfig && (!serverConfig.configured || !serverConfig.adminPushConfigured) && (
        <div className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-3 text-xs text-amber-900 dark:text-amber-200 space-y-1.5 leading-relaxed">
          <div className="flex items-center gap-1.5 font-bold">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            إعداد مطلوب على الخادم (Vercel) لوصول الإشعارات والتطبيق مغلق:
          </div>
          {!serverConfig.configured && (
            <p>
              • مفاتيح <strong>VAPID_PUBLIC_KEY</strong> و<strong>VAPID_PRIVATE_KEY</strong> غير مضافة بعد في متغيرات البيئة على الخادم. بدونها لن تصل أي إشعارات خلفية للطلاب أو الإدارة.
            </p>
          )}
          {serverConfig.configured && !serverConfig.adminPushConfigured && (
            <p>
              • لاستلام إشعارات الطلاب على هاتف الإدارة والتطبيق مغلق، اضغط زر <strong>«نسخ اشتراك هذا الجهاز للإدارة»</strong> بالأسفل وأضفه في متغير <strong>ADMIN_PUSH_SUBSCRIPTION_JSON</strong> على Vercel (أو أضف <strong>FIREBASE_SERVICE_ACCOUNT_JSON</strong> لتصلك تلقائيًا على كل أجهزة الإدارة).
            </p>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {!isUnsupported && !isDenied && (
          <button
            type="button"
            onClick={() => void handleEnable(isActive)}
            disabled={busy}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B57D0] hover:bg-[#0842A0] disabled:opacity-60 px-4 py-2 text-xs font-bold text-white cursor-pointer"
          >
            <Bell className="w-3.5 h-3.5" />
            {busy ? 'جاري التفعيل...' : isActive ? 'تحديث اشتراك هذا الجهاز' : 'تفعيل إشعارات الخلفية الآن'}
          </button>
        )}

        {permission === 'granted' && (
          <button
            type="button"
            onClick={() => void handleTest()}
            disabled={testing}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60 px-3.5 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" />
            {testing ? 'جاري الإرسال...' : 'إرسال إشعار تجريبي'}
          </button>
        )}

        {isFullAdmin && permission === 'granted' && serverConfig?.configured && (
          <button
            type="button"
            onClick={() => void handleCopyAdminSubJson()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-950/60 px-3.5 py-2 text-xs font-semibold text-amber-900 dark:text-amber-200 cursor-pointer"
          >
            {copiedSub ? <CheckCircle2 className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            {copiedSub ? 'تم النسخ!' : 'نسخ اشتراك هذا الجهاز للإدارة'}
          </button>
        )}
      </div>
    </div>
  );
};
