import React, {useCallback, useEffect, useState} from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  PauseCircle,
  Pin,
  PinOff,
  PlayCircle,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Sparkles,
  Zap,
} from 'lucide-react';
import {doc, onSnapshot, serverTimestamp, setDoc} from 'firebase/firestore';
import {authedFetch, db} from '../../lib/firebase';
import type {AiUsageLog, PlatformSettings} from '../../types';
import {formatArabicDate} from '../../utils/arabic';

interface AiKeyRateLimits {
  limitRequests: number | null;
  remainingRequests: number | null;
  resetRequests: string | null;
  limitTokens: number | null;
  remainingTokens: number | null;
  resetTokens: string | null;
  updatedAt: number;
}

interface AiKeyStatusItem {
  index: number;
  id: string;
  source: string;
  status: 'active' | 'ready' | 'cooling' | 'disabled' | 'error';
  manuallyDisabled: boolean;
  cooldownRemainingSec: number;
  isPinned: boolean;
  isLastActive: boolean;
  totalCalls: number;
  successCalls: number;
  failedCalls: number;
  todayCalls: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  todayTokens: number;
  avgLatencyMs: number | null;
  lastLatencyMs: number | null;
  lastUsedAt: number | null;
  lastSuccessAt: number | null;
  lastErrorAt: number | null;
  lastStatus: number | 'ok' | 'network' | null;
  lastError: string | null;
  rateLimits: AiKeyRateLimits | null;
}

interface AiKeyEventItem {
  id: string;
  at: number;
  keyIndex: number | null;
  fingerprint: string | null;
  event: string;
  latencyMs: number | null;
  totalTokens: number | null;
  status: string | null;
  detail: string;
}

interface AiAdminStatusResponse {
  ok: boolean;
  configured: boolean;
  provider: string;
  baseUrl: string;
  model: string;
  aiGradingEnabled: boolean;
  aiUsedToday: number;
  aiDailyLimit: number;
  aiPerStudentDailyLimit: number;
  aiUsagePct: number;
  aiNearLimit: boolean;
  pool: {
    total: number;
    available: number;
    coolingDown: number;
    manuallyDisabled: number;
    pinnedKeyIndex: number | null;
    lastActiveKeyIndex: number | null;
    nextKeyIndex: number | null;
  };
  totals: {
    totalCalls: number;
    successCalls: number;
    failedCalls: number;
    todayCalls: number;
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    todayTokens: number;
  };
  keys: AiKeyStatusItem[];
  recentEvents: AiKeyEventItem[];
  dayKey?: string;
  updatedAtMs?: number;
  persisted?: boolean;
  note: string;
}

interface Props {
  settings: PlatformSettings;
  userUid: string | null;
  isFullAdmin: boolean;
  aiLogs: AiUsageLog[];
  aiStats: {total: number; ok: number; failed: number; avgLatency: number};
  onRefreshSettings: () => Promise<void>;
  onRecordAudit: (action: string, entityType: string, entityId: string, summary: string) => Promise<void>;
  showToast: (msg: string, type?: 'success' | 'error' | 'info') => void;
}

type SubTab = 'keys' | 'settings' | 'logs';

function formatNum(n: number | null | undefined): string {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '—';
  return n.toLocaleString('en-US');
}

function formatTimeShort(ms: number | null): string {
  if (!ms) return '—';
  return new Date(ms).toLocaleTimeString('ar-EG', {hour: '2-digit', minute: '2-digit'});
}

function formatCooldown(sec: number): string {
  if (sec <= 0) return '';
  if (sec < 60) return `${sec}ث`;
  const mins = Math.floor(sec / 60);
  if (mins < 60) return `${mins}د`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}س`;
}

function statusMeta(k: AiKeyStatusItem): {label: string; cls: string; dot: string} {
  switch (k.status) {
    case 'active':
      return {
        label: 'نشط الآن',
        cls: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800',
        dot: 'bg-emerald-500',
      };
    case 'ready':
      return {
        label: 'جاهز',
        cls: 'bg-blue-50 text-[#0B57D0] border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-800',
        dot: 'bg-[#0B57D0]',
      };
    case 'cooling':
      return {
        label: `تهدئة ${formatCooldown(k.cooldownRemainingSec)}`,
        cls: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800',
        dot: 'bg-amber-500',
      };
    case 'disabled':
      return {
        label: 'موقوف',
        cls: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
        dot: 'bg-slate-400',
      };
    case 'error':
      return {
        label: 'خطأ',
        cls: 'bg-red-50 text-red-700 border-red-200 dark:bg-red-950/40 dark:text-red-300 dark:border-red-800',
        dot: 'bg-red-500',
      };
  }
}

function quotaText(rem: number | null | undefined, lim: number | null | undefined): string {
  if (rem === null || rem === undefined) return '—';
  if (lim === null || lim === undefined) return formatNum(rem);
  return `${formatNum(rem)} / ${formatNum(lim)}`;
}

function quotaPct(rem: number | null | undefined, lim: number | null | undefined): number | null {
  if (rem === null || rem === undefined || !lim || lim <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((rem / lim) * 100)));
}

export const AdminAiControlPanel: React.FC<Props> = ({
  settings,
  userUid,
  isFullAdmin,
  aiLogs,
  aiStats,
  onRefreshSettings,
  onRecordAudit,
  showToast,
}) => {
  const [subTab, setSubTab] = useState<SubTab>('keys');
  const [logView, setLogView] = useState<'events' | 'firestore'>('events');
  const [status, setStatus] = useState<AiAdminStatusResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [testingAll, setTestingAll] = useState(false);
  const [busyKey, setBusyKey] = useState<number | null>(null);
  const [autoRefreshSec] = useState<number>(0);
  const [liveConnected, setLiveConnected] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [aiGradingEnabled, setAiGradingEnabled] = useState(settings.aiGradingEnabled);
  const [aiDailyLimit, setAiDailyLimit] = useState(settings.aiDailyLimit);
  const [aiPerStudentDailyLimit, setAiPerStudentDailyLimit] = useState(settings.aiPerStudentDailyLimit ?? 10);
  const [savingLimits, setSavingLimits] = useState(false);

  useEffect(() => {
    setAiGradingEnabled(settings.aiGradingEnabled);
    setAiDailyLimit(settings.aiDailyLimit);
    setAiPerStudentDailyLimit(settings.aiPerStudentDailyLimit ?? 10);
  }, [settings.aiGradingEnabled, settings.aiDailyLimit, settings.aiPerStudentDailyLimit]);

  const fetchStatus = useCallback(
    async (silent = false) => {
      if (!isFullAdmin) return;
      if (!silent) setLoading(true);
      try {
        const resp = await authedFetch('/api/admin/ai/status');
        const contentType = (resp.headers.get('content-type') || '').toLowerCase();
        if (!contentType.includes('application/json')) {
          if (!silent) {
            setErrorMsg(
              `استجاب الخادم ببيانات غير صالحة (HTTP ${resp.status}). تأكد من أن خادم /api يعمل وأن آخر نشر على Vercel اكتمل بدون أخطاء.`,
            );
          }
          return;
        }
        const data = (await resp.json()) as AiAdminStatusResponse & {error?: string};
        if (!resp.ok || !data.ok) {
          if (!silent) setErrorMsg(data.error || `تعذر قراءة حالة الذكاء الاصطناعي (HTTP ${resp.status}).`);
          return;
        }
        setErrorMsg(null);
        setStatus(data);
      } catch {
        if (!silent) {
          setErrorMsg('تعذر الاتصال بخادم المراقبة (/api/admin/ai/status). تحقق من تشغيل الخادم أو الاتصال بالإنترنت.');
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [isFullAdmin],
  );

  useEffect(() => {
    void fetchStatus(false);
  }, [fetchStatus]);

  // Real-time sync with Firestore settings/aiTelemetry (fires immediately on any AI call, failover, test, or control)
  useEffect(() => {
    if (!isFullAdmin || !userUid) {
      setLiveConnected(false);
      return;
    }
    let debounceTimer: number | null = null;
    let firstSnap = true;
    const unsub = onSnapshot(
      doc(db, 'settings', 'aiTelemetry'),
      () => {
        setLiveConnected(true);
        if (firstSnap) {
          firstSnap = false;
          return;
        }
        if (debounceTimer !== null) window.clearTimeout(debounceTimer);
        debounceTimer = window.setTimeout(() => {
          debounceTimer = null;
          void fetchStatus(true);
        }, 250);
      },
      () => {
        setLiveConnected(false);
      },
    );
    return () => {
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      unsub();
    };
  }, [isFullAdmin, userUid, fetchStatus]);

  // Keep countdown timers fresh every 30s if a key is cooling down
  useEffect(() => {
    if (!isFullAdmin || (!autoRefreshSec && !status?.pool.coolingDown)) return;
    const sec = autoRefreshSec || 30;
    const id = window.setInterval(() => void fetchStatus(true), sec * 1000);
    return () => window.clearInterval(id);
  }, [autoRefreshSec, isFullAdmin, status?.pool.coolingDown, fetchStatus]);

  const handleControl = async (
    action: 'pause' | 'resume' | 'clear_cooldown' | 'pin' | 'unpin' | 'reset_stats',
    keyIndex?: number,
  ) => {
    if (!isFullAdmin) return;
    setBusyKey(keyIndex ?? -1);
    try {
      const resp = await authedFetch('/api/admin/ai/keys/control', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(keyIndex !== undefined ? {action, keyIndex} : {action}),
      });
      const data = (await resp.json()) as AiAdminStatusResponse & {error?: string};
      if (!resp.ok || !data.ok) {
        showToast(data.error || 'تعذر تنفيذ الإجراء.', 'error');
        return;
      }
      setStatus(data);
      const msgs: Record<typeof action, string> = {
        pause: `تم إيقاف مفتاح #${keyIndex}`,
        resume: `تم تشغيل مفتاح #${keyIndex}`,
        clear_cooldown: keyIndex ? `تم فك تهدئة #${keyIndex}` : 'تم فك التهدئة للكل',
        pin: `تم تثبيت مفتاح #${keyIndex} كأساسي`,
        unpin: 'تم الرجوع للوضع التلقائي',
        reset_stats: keyIndex ? `تم تصفير #${keyIndex}` : 'تم تصفير العدادات',
      };
      showToast(msgs[action], 'success');
    } catch {
      showToast('تعذر الاتصال بالخادم.', 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleTestKeys = async (opts: {testAll?: boolean; keyIndex?: number}) => {
    if (!isFullAdmin) return;
    if (opts.testAll) setTestingAll(true);
    else setBusyKey(opts.keyIndex ?? -1);
    try {
      const resp = await authedFetch('/api/admin/ai/keys/test', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(opts),
      });
      const data = (await resp.json()) as {
        ok: boolean;
        error?: string;
        results?: Array<{index: number; ok: boolean; latencyMs: number; totalTokens: number; error?: string}>;
        status?: AiAdminStatusResponse;
      };
      if (!resp.ok || !data.ok) {
        showToast(data.error || 'فشل الفحص.', 'error');
        return;
      }
      if (data.status) setStatus(data.status);
      const list = data.results || [];
      const okCount = list.filter((r) => r.ok).length;
      if (opts.testAll) {
        showToast(`فحص ${list.length} مفاتيح: نجح ${okCount} · فشل ${list.length - okCount}`, okCount > 0 ? 'success' : 'error');
      } else if (list[0]) {
        showToast(
          list[0].ok
            ? `مفتاح #${list[0].index} يعمل (${list[0].latencyMs}ms · ${list[0].totalTokens} توكن)`
            : `فشل #${list[0].index}: ${list[0].error || 'خطأ'}`,
          list[0].ok ? 'success' : 'error',
        );
      }
    } catch {
      showToast('تعذر الاتصال بنقطة الفحص.', 'error');
    } finally {
      setTestingAll(false);
      setBusyKey(null);
    }
  };

  const handleSaveAiLimits = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isFullAdmin || !userUid) return;
    setSavingLimits(true);
    try {
      await setDoc(doc(db, 'settings', 'platform'), {
        showModelAnswers: Boolean(settings.showModelAnswers),
        aiGradingEnabled: Boolean(aiGradingEnabled),
        aiDailyLimit: Math.max(0, Math.min(100000, Math.round(Number(aiDailyLimit) || 0))),
        aiPerStudentDailyLimit: Math.max(0, Math.min(1000, Math.round(Number(aiPerStudentDailyLimit) || 0))),
        pdfProtection: Boolean(settings.pdfProtection),
        activityRetentionDays: Math.max(7, Math.min(3650, Math.round(Number(settings.activityRetentionDays) || 90))),
        alertPendingThreshold: Math.max(1, Math.min(100, Math.round(Number(settings.alertPendingThreshold) || 25))),
        updatedBy: userUid,
        updatedAt: serverTimestamp(),
      });
      await onRecordAudit('update_settings', 'settings', 'platform', 'تحديث إعدادات وحدود الذكاء الاصطناعي');
      await onRefreshSettings();
      showToast('تم حفظ الإعدادات بنجاح', 'success');
      void fetchStatus(true);
    } catch {
      showToast('تعذر حفظ الإعدادات.', 'error');
    } finally {
      setSavingLimits(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Single Clean Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-xl font-bold text-slate-900 dark:text-white inline-flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-[#0B57D0] dark:text-blue-400" />
              الذكاء الاصطناعي
            </h2>
            {status && (
              <span className="rounded-md bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[11px] font-mono text-slate-700 dark:text-slate-200">
                {status.provider} · {status.model}
              </span>
            )}
            {status && (
              <span
                className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                  status.aiGradingEnabled
                    ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
                    : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                }`}
              >
                {status.aiGradingEnabled ? 'مفعّل' : 'متوقف من الإعدادات'}
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500">
            متابعة المفاتيح المتاحة، التبديل التلقائي عند نفاد الكوتا، واستهلاك التوكنز والحدود اليومية في مكان واحد.
          </p>
        </div>

        {isFullAdmin && (
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-2 text-[11px] font-semibold ${
                liveConnected
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                  : 'border-slate-200 bg-white text-slate-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400'
              }`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${liveConnected ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'}`} />
              {liveConnected ? 'تحديث لحظي' : 'جاري المزامنة'}
            </span>
            <button
              type="button"
              onClick={() => void fetchStatus(false)}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              تحديث
            </button>
            <button
              type="button"
              onClick={() => void handleTestKeys({testAll: true})}
              disabled={testingAll || !status?.configured}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B57D0] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0842A0] cursor-pointer disabled:opacity-50"
            >
              <Zap className="w-3.5 h-3.5" />
              {testingAll ? 'جاري الفحص...' : 'فحص كل المفاتيح'}
            </button>
          </div>
        )}
      </div>

      {errorMsg && (
        <div className="rounded-xl border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/30 p-3 text-xs text-red-700 dark:text-red-300 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          {errorMsg}
        </div>
      )}

      {/* Single Clean 4-KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3">
        <div className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 sm:p-4 min-w-0">
          <div className="text-xs text-slate-500">المفاتيح الجاهزة</div>
          <div className="mt-1 flex items-baseline gap-1.5 font-mono tabular-nums">
            <span className="text-xl sm:text-2xl font-bold text-emerald-700 dark:text-emerald-400">
              {status ? status.pool.available : '—'}
            </span>
            <span className="text-sm text-slate-400">/ {status ? status.pool.total : '—'}</span>
          </div>
          <div className="mt-1 text-[11px] text-slate-500 leading-snug">
            {status
              ? status.pool.coolingDown > 0 || status.pool.manuallyDisabled > 0
                ? `${status.pool.coolingDown} تهدئة · ${status.pool.manuallyDisabled} موقوف`
                : 'كل المفاتيح تعمل بدون مشاكل'
              : 'مراقبة المدير الكامل'}
          </div>
        </div>

        <div className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 sm:p-4 min-w-0">
          <div className="text-xs text-slate-500">المفتاح النشط الآن</div>
          <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 font-mono tabular-nums">
            <span className="text-xl sm:text-2xl font-bold text-[#0B57D0] dark:text-blue-400">
              {status?.pool.lastActiveKeyIndex ? `#${status.pool.lastActiveKeyIndex}` : '—'}
            </span>
            <span className="text-[11px] text-slate-400 font-sans">
              التالي: {status?.pool.nextKeyIndex ? `#${status.pool.nextKeyIndex}` : '—'}
            </span>
          </div>
          <div className="mt-1 text-[11px] text-slate-500 leading-snug">
            {status?.pool.pinnedKeyIndex
              ? `مثبّت يدوياً على #${status.pool.pinnedKeyIndex}`
              : 'توزيع تلقائي بالتناوب'}
          </div>
        </div>

        <div className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 sm:p-4 min-w-0">
          <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
            <span className="truncate">الحد اليومي</span>
            {status && <span className="font-mono tabular-nums shrink-0">{status.aiUsagePct}%</span>}
          </div>
          <div className="mt-1 font-mono tabular-nums text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
            {status ? `${status.aiUsedToday}` : aiStats.total}
            <span className="text-sm font-normal text-slate-400">
              {status ? ` / ${status.aiDailyLimit || '∞'}` : ' نداء'}
            </span>
          </div>
          {status && status.aiDailyLimit > 0 ? (
            <div className="mt-2 h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
              <div
                className={`h-full transition-all ${
                  status.aiUsagePct >= 90 ? 'bg-red-500' : status.aiUsagePct >= 75 ? 'bg-amber-500' : 'bg-[#0B57D0]'
                }`}
                style={{width: `${Math.min(100, status.aiUsagePct)}%`}}
              />
            </div>
          ) : (
            <div className="mt-1 text-[11px] text-slate-500">بلا حد يومي مقيد</div>
          )}
        </div>

        <div className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 sm:p-4 min-w-0">
          <div className="text-xs text-slate-500">التوكنز المستهلكة</div>
          <div className="mt-1 text-xl sm:text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white truncate">
            {status ? formatNum(status.totals.totalTokens) : `${aiStats.avgLatency}ms`}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 tabular-nums break-words">
            {status
              ? `نجح ${formatNum(status.totals.successCalls)} · فشل ${formatNum(status.totals.failedCalls)} · اليوم ${formatNum(status.totals.todayTokens)}`
              : `نجح ${aiStats.ok} · فشل ${aiStats.failed}`}
          </div>
        </div>
      </div>

      {/* Sub-navigation Tabs (keeps the page calm & organized) */}
      <div className="flex flex-nowrap sm:flex-wrap items-center gap-1 sm:gap-2 border-b border-slate-200 dark:border-slate-800 overflow-x-auto no-scrollbar max-w-full">
        {(
          [
            {id: 'keys', label: 'المفاتيح والكوتا', icon: <Activity className="w-4 h-4 shrink-0" />},
            {id: 'settings', label: 'الإعدادات والحدود', icon: <ShieldCheck className="w-4 h-4 shrink-0" />},
            {id: 'logs', label: `السجلات (${aiLogs.length})`, icon: <Clock className="w-4 h-4 shrink-0" />},
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setSubTab(t.id)}
            className={`inline-flex items-center gap-2 border-b-2 px-3.5 sm:px-4 py-2.5 min-h-[42px] text-xs font-bold transition cursor-pointer whitespace-nowrap shrink-0 ${
              subTab === t.id
                ? 'border-[#0B57D0] text-[#0B57D0] dark:text-blue-400'
                : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </div>

      {/* SUB-TAB 1: KEYS & QUOTA */}
      {subTab === 'keys' && (
        <div className="space-y-4">
          {!isFullAdmin ? (
            <div className="rounded-xl border border-amber-200 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/30 p-4 text-xs text-amber-900 dark:text-amber-200">
              عرض والتحكم في المفاتيح متاح لحساب المدير الكامل فقط. يمكنك مراجعة تبويب «السجلات» لمتابعة أداء الذكاء الاصطناعي.
            </div>
          ) : !status || status.keys.length === 0 ? (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center space-y-2">
              <Sparkles className="w-7 h-7 text-slate-300 mx-auto" />
              <div className="text-sm font-bold text-slate-800 dark:text-slate-100">
                {loading ? 'جاري قراءة حالة المفاتيح...' : 'لا توجد مفاتيح AI مضبوطة على هذا الخادم'}
              </div>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                أضف <span className="font-mono">AI_API_KEYS</span> في متغيرات Vercel (مفصولة بفاصلة أو سطر جديد) ثم أعد النشر ليتم التبديل التلقائي بينها.
              </p>
            </div>
          ) : (
            <>
              {/* Clean single table */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
                <table className="w-full text-xs text-right min-w-[780px]">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 text-slate-500">
                      <th className="py-3 px-4 font-semibold">المفتاح</th>
                      <th className="py-3 px-4 font-semibold">الحالة</th>
                      <th className="py-3 px-4 font-semibold">النداءات والسرعة</th>
                      <th className="py-3 px-4 font-semibold">التوكنز المستهلكة</th>
                      <th className="py-3 px-4 font-semibold">المتبقي من المزوّد (الطلبات)</th>
                      <th className="py-3 px-4 font-semibold">المتبقي من المزوّد (التوكنز)</th>
                      <th className="py-3 px-4 font-semibold text-left">التحكم</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {status.keys.map((k) => {
                      const meta = statusMeta(k);
                      const reqP = quotaPct(k.rateLimits?.remainingRequests, k.rateLimits?.limitRequests);
                      const tokP = quotaPct(k.rateLimits?.remainingTokens, k.rateLimits?.limitTokens);
                      const isBusy = busyKey === k.index || busyKey === -1;

                      return (
                        <tr key={k.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
                          <td className="py-3 px-4 whitespace-nowrap">
                            <div className="flex items-center gap-2">
                              <span className="font-mono font-bold text-slate-900 dark:text-white">#{k.index}</span>
                              {k.isPinned && (
                                <span className="inline-flex items-center gap-0.5 rounded bg-blue-100 dark:bg-blue-950/60 px-1.5 py-0.5 text-[10px] font-semibold text-[#0B57D0] dark:text-blue-300">
                                  <Pin className="w-2.5 h-2.5" /> أساسي
                                </span>
                              )}
                            </div>
                            <div className="text-[10px] font-mono text-slate-400 mt-0.5">
                              {k.id.slice(0, 8)} · {k.source}
                            </div>
                          </td>

                          <td className="py-3 px-4">
                            <span className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap ${meta.cls}`}>
                              <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} />
                              {meta.label}
                            </span>
                            {k.lastError && (
                              <div className="mt-1 max-w-[190px] truncate text-[10px] text-red-600 dark:text-red-400" title={k.lastError}>
                                {k.lastError}
                              </div>
                            )}
                          </td>

                          <td className="py-3 px-4 font-mono tabular-nums whitespace-nowrap">
                            <div className="font-semibold text-slate-800 dark:text-slate-100">
                              {formatNum(k.totalCalls)}
                              <span className="text-[10px] font-normal text-slate-400">
                                {' '}({formatNum(k.successCalls)}✓ / {formatNum(k.failedCalls)}✕)
                              </span>
                            </div>
                            <div className="text-[10px] text-slate-400 mt-0.5">
                              {k.avgLatencyMs !== null ? `سرعة: ${k.avgLatencyMs}ms` : 'لم يُستخدم بعد'}
                              {k.lastUsedAt ? ` · ${formatTimeShort(k.lastUsedAt)}` : ''}
                            </div>
                          </td>

                          <td className="py-3 px-4 font-mono tabular-nums whitespace-nowrap">
                            <div className="font-semibold text-slate-800 dark:text-slate-100">
                              {formatNum(k.totalTokens)}
                            </div>
                            <div className="text-[10px] text-slate-400 mt-0.5">
                              اليوم: {formatNum(k.todayTokens)} ({formatNum(k.promptTokens)}↓ / {formatNum(k.completionTokens)}↑)
                            </div>
                          </td>

                          <td className="py-3 px-4 font-mono tabular-nums min-w-[140px]">
                            {k.rateLimits ? (
                              <div className="space-y-1">
                                <div className="text-[11px] font-semibold">
                                  {quotaText(k.rateLimits.remainingRequests, k.rateLimits.limitRequests)}
                                </div>
                                {reqP !== null && (
                                  <div className="h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                                    <div
                                      className={`h-full ${reqP <= 15 ? 'bg-red-500' : reqP <= 35 ? 'bg-amber-500' : 'bg-emerald-500'}`}
                                      style={{width: `${reqP}%`}}
                                    />
                                  </div>
                                )}
                                {k.rateLimits.resetRequests && (
                                  <div className="text-[10px] text-slate-400 font-sans">تجدد: {k.rateLimits.resetRequests}</div>
                                )}
                              </div>
                            ) : (
                              <span className="text-[11px] text-slate-400 font-sans">اضغط فحص للقراءة</span>
                            )}
                          </td>

                          <td className="py-3 px-4 font-mono tabular-nums min-w-[140px]">
                            {k.rateLimits ? (
                              <div className="space-y-1">
                                <div className="text-[11px] font-semibold">
                                  {quotaText(k.rateLimits.remainingTokens, k.rateLimits.limitTokens)}
                                </div>
                                {tokP !== null && (
                                  <div className="h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                                    <div
                                      className={`h-full ${tokP <= 15 ? 'bg-red-500' : tokP <= 35 ? 'bg-amber-500' : 'bg-[#0B57D0]'}`}
                                      style={{width: `${tokP}%`}}
                                    />
                                  </div>
                                )}
                                {k.rateLimits.resetTokens && (
                                  <div className="text-[10px] text-slate-400 font-sans">تجدد: {k.rateLimits.resetTokens}</div>
                                )}
                              </div>
                            ) : (
                              <span className="text-[11px] text-slate-400 font-sans">اضغط فحص للقراءة</span>
                            )}
                          </td>

                          <td className="py-3 px-4">
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                disabled={isBusy || testingAll}
                                onClick={() => void handleTestKeys({keyIndex: k.index})}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-blue-50 dark:hover:bg-blue-950/40 text-[#0B57D0] dark:text-blue-400 cursor-pointer disabled:opacity-40"
                                title="فحص المفتاح وقراءة الكوتا الحية"
                              >
                                <Zap className="w-3.5 h-3.5" />
                              </button>

                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleControl(k.isPinned ? 'unpin' : 'pin', k.isPinned ? undefined : k.index)}
                                className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border cursor-pointer disabled:opacity-40 ${
                                  k.isPinned
                                    ? 'border-blue-300 bg-blue-50 text-[#0B57D0] dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-300'
                                    : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                                }`}
                                title={k.isPinned ? 'فك التثبيت والرجوع للتلقائي' : 'تثبيت كمفتاح أساسي أول'}
                              >
                                {k.isPinned ? <PinOff className="w-3.5 h-3.5" /> : <Pin className="w-3.5 h-3.5" />}
                              </button>

                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleControl(k.manuallyDisabled ? 'resume' : 'pause', k.index)}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-40"
                                title={k.manuallyDisabled ? 'تشغيل المفتاح' : 'إيقاف المفتاح يدوياً'}
                              >
                                {k.manuallyDisabled ? (
                                  <PlayCircle className="w-3.5 h-3.5 text-emerald-600" />
                                ) : (
                                  <PauseCircle className="w-3.5 h-3.5 text-amber-600" />
                                )}
                              </button>

                              {k.cooldownRemainingSec > 0 && !k.manuallyDisabled && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleControl('clear_cooldown', k.index)}
                                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-amber-300 bg-amber-50 dark:border-amber-700 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 cursor-pointer disabled:opacity-40"
                                  title="فك التهدئة الآن"
                                >
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Quiet helper footer + bulk actions */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200/80 dark:border-slate-800 px-4 py-3 text-[11px] text-slate-600 dark:text-slate-400">
                <span>
                  {status.note || 'محفوظ على مدار 24 ساعة بتوقيت القاهرة ويتحدث لحظياً.'}
                  {status.dayKey ? ` · اليوم: ${status.dayKey}` : ''}
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  {status.pool.pinnedKeyIndex && (
                    <button
                      type="button"
                      onClick={() => void handleControl('unpin')}
                      disabled={busyKey !== null}
                      className="font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      الرجوع للوضع التلقائي
                    </button>
                  )}
                  {status.pool.coolingDown > 0 && (
                    <button
                      type="button"
                      onClick={() => void handleControl('clear_cooldown')}
                      disabled={busyKey !== null}
                      className="font-semibold text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
                    >
                      فك التهدئة للكل
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleControl('reset_stats')}
                    disabled={busyKey !== null}
                    className="inline-flex items-center gap-1 font-semibold text-slate-600 dark:text-slate-300 hover:underline cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    تصفير العدادات يدوياً
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* SUB-TAB 2: SETTINGS & LIMITS */}
      {subTab === 'settings' && (
        <form
          onSubmit={handleSaveAiLimits}
          className="max-w-2xl rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-5"
        >
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">إعدادات وحدود الذكاء الاصطناعي</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              تُحفظ هذه الإعدادات بشكل دائم في قاعدة البيانات وتُطبَّق فوراً على جميع الطلاب والمعلمين.
            </p>
          </div>

          <label className="flex items-start gap-3 rounded-lg border border-slate-200 dark:border-slate-800 p-3.5 cursor-pointer">
            <input
              type="checkbox"
              disabled={!isFullAdmin}
              checked={aiGradingEnabled}
              onChange={(e) => setAiGradingEnabled(e.target.checked)}
              className="mt-0.5 w-4 h-4 accent-[#0B57D0]"
            />
            <div>
              <div className="text-sm font-semibold text-slate-900 dark:text-white">
                تفعيل التصحيح الذكي للأسئلة المقالية
              </div>
              <div className="text-xs text-slate-500 mt-0.5">
                عند إيقافه، تُرسل إجابات الطلاب المقالية مباشرة للمراجعة اليدوية من المعلم أو الإدارة.
              </div>
            </div>
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-700 dark:text-slate-200">الحد اليومي الكلي للمنصة</label>
              <input
                type="number"
                min={0}
                max={100000}
                disabled={!isFullAdmin}
                value={aiDailyLimit}
                onChange={(e) => setAiDailyLimit(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
              />
              <p className="text-[11px] text-slate-500">أقصى عدد طلبات AI للمنصة كلها يومياً (0 = بلا حد).</p>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-700 dark:text-slate-200">الحد اليومي لكل طالب</label>
              <input
                type="number"
                min={0}
                max={1000}
                disabled={!isFullAdmin}
                value={aiPerStudentDailyLimit}
                onChange={(e) => setAiPerStudentDailyLimit(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
              />
              <p className="text-[11px] text-slate-500">يمنع استهلاك طالب واحد لكل الكوتا اليومية (0 = بلا حد).</p>
            </div>
          </div>

          {isFullAdmin && (
            <button
              type="submit"
              disabled={savingLimits}
              className="inline-flex items-center gap-2 rounded-lg bg-[#0B57D0] px-5 py-2.5 text-xs font-bold text-white hover:bg-[#0842A0] cursor-pointer disabled:opacity-50"
            >
              <Save className="w-4 h-4" />
              {savingLimits ? 'جاري الحفظ...' : 'حفظ الإعدادات'}
            </button>
          )}
        </form>
      )}

      {/* SUB-TAB 3: LOGS */}
      {subTab === 'logs' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 p-1">
              <button
                type="button"
                onClick={() => setLogView('events')}
                className={`rounded-md px-3 py-1.5 text-xs font-bold cursor-pointer ${
                  logView === 'events'
                    ? 'bg-white dark:bg-slate-800 text-[#0B57D0] dark:text-blue-400 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                أحداث المفاتيح والتبديل ({status?.recentEvents.length ?? 0})
              </button>
              <button
                type="button"
                onClick={() => setLogView('firestore')}
                className={`rounded-md px-3 py-1.5 text-xs font-bold cursor-pointer ${
                  logView === 'firestore'
                    ? 'bg-white dark:bg-slate-800 text-[#0B57D0] dark:text-blue-400 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                السجل الدائم ({aiLogs.length})
              </button>
            </div>
            <span className="text-[11px] text-slate-500">
              متوسط زمن الرد الدائم: <strong className="font-mono">{aiStats.avgLatency}ms</strong>
            </span>
          </div>

          {logView === 'events' ? (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
              <table className="w-full text-xs text-right">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <th className="py-2.5 px-4">الوقت</th>
                    <th className="py-2.5 px-4">المفتاح</th>
                    <th className="py-2.5 px-4">الحدث</th>
                    <th className="py-2.5 px-4">التفاصيل</th>
                    <th className="py-2.5 px-4">الزمن</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {!status || status.recentEvents.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-slate-500">
                        لا توجد أحداث مسجلة في هذه الجلسة بعد.
                      </td>
                    </tr>
                  ) : (
                    status.recentEvents.map((ev) => (
                      <tr key={ev.id}>
                        <td className="py-2.5 px-4 font-mono text-slate-500 whitespace-nowrap">{formatTimeShort(ev.at)}</td>
                        <td className="py-2.5 px-4 font-mono font-semibold whitespace-nowrap">{ev.keyIndex ? `#${ev.keyIndex}` : 'الكل'}</td>
                        <td className="py-2.5 px-4 whitespace-nowrap">
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                              ev.event === 'error'
                                ? 'bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-300'
                                : ev.event === 'failover'
                                  ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
                                  : ev.event === 'success' || ev.event === 'test' || ev.event === 'enabled'
                                    ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                                    : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                            }`}
                          >
                            {ev.event}
                          </span>
                        </td>
                        <td className="py-2.5 px-4 text-slate-700 dark:text-slate-300">{ev.detail}</td>
                        <td className="py-2.5 px-4 font-mono text-slate-500 whitespace-nowrap">
                          {ev.latencyMs !== null ? `${ev.latencyMs}ms` : '—'}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
              <table className="w-full text-xs text-right">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <th className="py-2.5 px-4">النموذج</th>
                    <th className="py-2.5 px-4">النتيجة</th>
                    <th className="py-2.5 px-4">الزمن</th>
                    <th className="py-2.5 px-4">الخطأ</th>
                    <th className="py-2.5 px-4">التاريخ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {aiLogs.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-slate-500">
                        لا توجد سجلات استخدام دائمة بعد.
                      </td>
                    </tr>
                  ) : (
                    aiLogs.slice(0, 40).map((log) => (
                      <tr key={log.id}>
                        <td className="py-2.5 px-4 font-mono">{log.model}</td>
                        <td className={`py-2.5 px-4 font-semibold ${log.success ? 'text-emerald-700' : 'text-red-600'}`}>
                          {log.success ? 'نجح' : 'فشل'}
                        </td>
                        <td className="py-2.5 px-4 font-mono tabular-nums">{log.latencyMs}ms</td>
                        <td className="py-2.5 px-4 text-slate-500 max-w-xs truncate">{log.errorMessage || '—'}</td>
                        <td className="py-2.5 px-4 text-slate-500 tabular-nums">{formatArabicDate(log.createdAt)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {status?.note && (
        <p className="text-[11px] text-slate-400 px-1">{status.note}</p>
      )}
    </div>
  );
};
