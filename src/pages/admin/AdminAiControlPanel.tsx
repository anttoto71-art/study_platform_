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
import {doc, serverTimestamp, setDoc} from 'firebase/firestore';
import {authedFetch, db} from '../../lib/firebase';
import type {PlatformSettings} from '../../types';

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
  note: string;
}

interface Props {
  settings: PlatformSettings;
  userUid: string | null;
  isFullAdmin: boolean;
  onRefreshSettings: () => Promise<void>;
  onRecordAudit: (action: string, entityType: string, entityId: string, summary: string) => Promise<void>;
  showToast: (msg: string, type?: 'success' | 'error' | 'info') => void;
}

function formatNum(n: number | null | undefined): string {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '—';
  return n.toLocaleString('en-US');
}

function formatTimeShort(ms: number | null): string {
  if (!ms) return '—';
  return new Date(ms).toLocaleTimeString('ar-EG', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatCooldown(sec: number): string {
  if (sec <= 0) return '';
  if (sec < 60) return `${sec}ث`;
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  if (mins < 60) return rem > 0 ? `${mins}د ${rem}ث` : `${mins}د`;
  const hrs = Math.floor(mins / 60);
  const remM = mins % 60;
  return remM > 0 ? `${hrs}س ${remM}د` : `${hrs}س`;
}

function calcBarPct(remaining: number | null, limit: number | null): number | null {
  if (remaining === null || limit === null || limit <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((remaining / limit) * 100)));
}

export const AdminAiControlPanel: React.FC<Props> = ({
  settings,
  userUid,
  isFullAdmin,
  onRefreshSettings,
  onRecordAudit,
  showToast,
}) => {
  const [status, setStatus] = useState<AiAdminStatusResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [testingAll, setTestingAll] = useState(false);
  const [busyKey, setBusyKey] = useState<number | null>(null);
  const [autoRefreshSec, setAutoRefreshSec] = useState<number>(0);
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

  const fetchStatus = useCallback(async (silent = false) => {
    if (!isFullAdmin) return;
    if (!silent) setLoading(true);
    try {
      const resp = await authedFetch('/api/admin/ai/status');
      const data = (await resp.json()) as AiAdminStatusResponse & {error?: string};
      if (!resp.ok || !data.ok) {
        if (!silent) setErrorMsg(data.error || 'تعذر قراءة حالة مفاتيح الذكاء الاصطناعي.');
        return;
      }
      setErrorMsg(null);
      setStatus(data);
    } catch {
      if (!silent) setErrorMsg('تعذر الاتصال بخادم المراقبة.');
    } finally {
      if (!silent) setLoading(false);
    }
  }, [isFullAdmin]);

  useEffect(() => {
    void fetchStatus(false);
  }, [fetchStatus]);

  useEffect(() => {
    if (!autoRefreshSec || !isFullAdmin) return;
    const id = window.setInterval(() => {
      void fetchStatus(true);
    }, autoRefreshSec * 1000);
    return () => window.clearInterval(id);
  }, [autoRefreshSec, isFullAdmin, fetchStatus]);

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
      const labels: Record<typeof action, string> = {
        pause: `تم إيقاف المفتاح #${keyIndex} يدوياً`,
        resume: `تم تشغيل المفتاح #${keyIndex} بنجاح`,
        clear_cooldown: keyIndex ? `تم فك التهدئة للمفتاح #${keyIndex}` : 'تم فك التهدئة لكل المفاتيح',
        pin: `تم تثبيت المفتاح #${keyIndex} كمفتاح أساسي أول`,
        unpin: 'تم العودة إلى الوضع التلقائي (Round-Robin)',
        reset_stats: keyIndex ? `تم تصفير إحصائيات المفتاح #${keyIndex}` : 'تم تصفير إحصائيات جميع المفاتيح',
      };
      showToast(labels[action], 'success');
    } catch {
      showToast('تعذر الاتصال بالخادم لتنفيذ الإجراء.', 'error');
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
        showToast(data.error || 'فشل فحص المفاتيح.', 'error');
        return;
      }
      if (data.status) setStatus(data.status);
      const list = data.results || [];
      const okCount = list.filter((r) => r.ok).length;
      if (opts.testAll) {
        showToast(`اكتمل فحص ${list.length} مفتاح: نجح ${okCount} · فشل ${list.length - okCount}`, okCount > 0 ? 'success' : 'error');
      } else if (list[0]) {
        showToast(
          list[0].ok
            ? `المفتاح #${list[0].index} يعمل بنجاح (${list[0].latencyMs}ms · ${list[0].totalTokens} توكن)`
            : `فشل فحص المفتاح #${list[0].index}: ${list[0].error || 'خطأ'}`,
          list[0].ok ? 'success' : 'error',
        );
      }
    } catch {
      showToast('تعذر الاتصال بنقطة فحص المفاتيح.', 'error');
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
      showToast('تم حفظ إعدادات وحدود الذكاء الاصطناعي', 'success');
      void fetchStatus(true);
    } catch {
      showToast('تعذر حفظ إعدادات الذكاء الاصطناعي.', 'error');
    } finally {
      setSavingLimits(false);
    }
  };

  if (!isFullAdmin) {
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/30 p-4 text-xs text-amber-900 dark:text-amber-200">
        مراقبة والتحكم التفصيلي في مفاتيح الذكاء الاصطناعي متاحة لحساب المدير الكامل فقط.
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="inline-flex items-center gap-1.5 font-bold text-slate-900 dark:text-white">
            <Sparkles className="w-4 h-4 text-[#0B57D0] dark:text-blue-400" />
            مركز مراقبة المفاتيح والتحكم
          </span>
          {status && (
            <>
              <span className="rounded-md bg-slate-100 dark:bg-slate-800 px-2 py-0.5 font-semibold text-slate-700 dark:text-slate-200">
                {status.provider}
              </span>
              <span className="rounded-md bg-blue-50 dark:bg-blue-950/40 px-2 py-0.5 font-mono text-[11px] text-[#0B57D0] dark:text-blue-300">
                {status.model}
              </span>
              <span className="rounded-md bg-emerald-50 dark:bg-emerald-950/40 px-2 py-0.5 font-semibold text-emerald-700 dark:text-emerald-300">
                {status.pool.pinnedKeyIndex
                  ? `مثبّت على مفتاح #${status.pool.pinnedKeyIndex}`
                  : 'الوضع: تلقائي (Round-Robin)'}
              </span>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={autoRefreshSec}
            onChange={(e) => setAutoRefreshSec(Number(e.target.value))}
            aria-label="التحديث التلقائي"
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-700 dark:text-slate-200"
          >
            <option value={0}>تحديث يدوي</option>
            <option value={15}>كل 15 ثانية</option>
            <option value={30}>كل 30 ثانية</option>
          </select>

          <button
            type="button"
            onClick={() => void fetchStatus(false)}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            تحديث
          </button>

          <button
            type="button"
            onClick={() => void handleTestKeys({testAll: true})}
            disabled={testingAll || !status?.configured}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B57D0] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0842A0] cursor-pointer disabled:opacity-50"
          >
            <Zap className="w-3.5 h-3.5" />
            {testingAll ? 'جاري فحص الكل...' : 'فحص كل المفاتيح'}
          </button>

          {status?.pool.pinnedKeyIndex && (
            <button
              type="button"
              onClick={() => void handleControl('unpin')}
              disabled={busyKey !== null}
              className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/30 px-3 py-1.5 text-xs font-semibold text-[#0B57D0] dark:text-blue-300 cursor-pointer"
            >
              <PinOff className="w-3.5 h-3.5" />
              العودة للتلقائي
            </button>
          )}

          {status && status.pool.coolingDown > 0 && (
            <button
              type="button"
              onClick={() => void handleControl('clear_cooldown')}
              disabled={busyKey !== null}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 px-3 py-1.5 text-xs font-semibold text-amber-800 dark:text-amber-300 cursor-pointer"
            >
              <Clock className="w-3.5 h-3.5" />
              فك التهدئة للكل
            </button>
          )}

          <button
            type="button"
            onClick={() => void handleControl('reset_stats')}
            disabled={busyKey !== null || !status}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            تصفير العدادات
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-xl border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/30 p-3 text-xs text-red-800 dark:text-red-300">
          {errorMsg}
        </div>
      )}

      {/* Pool & Token KPIs */}
      {status && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
            <div className="text-xs text-slate-500">المفاتيح المتاحة</div>
            <div className="mt-1 flex items-baseline gap-1.5">
              <span className="text-2xl font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                {status.pool.available}
              </span>
              <span className="text-sm font-mono text-slate-400">/ {status.pool.total}</span>
            </div>
            <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
              تهدئة: {status.pool.coolingDown} · موقوف يدوياً: {status.pool.manuallyDisabled}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
            <div className="text-xs text-slate-500">المفتاح النشط / التالي</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-2xl font-bold font-mono tabular-nums text-[#0B57D0] dark:text-blue-400">
                {status.pool.lastActiveKeyIndex ? `#${status.pool.lastActiveKeyIndex}` : '—'}
              </span>
              <span className="text-xs text-slate-500">
                التالي: {status.pool.nextKeyIndex ? `#${status.pool.nextKeyIndex}` : 'لا يوجد'}
              </span>
            </div>
            <div className="mt-1 text-[11px] text-slate-500">
              {status.pool.pinnedKeyIndex
                ? `تثبيت يدوي على #${status.pool.pinnedKeyIndex}`
                : 'تبديل تلقائي عند نفاد الكوتا'}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
            <div className="text-xs text-slate-500">نداءات المفاتيح (الجلسة)</div>
            <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
              {formatNum(status.totals.totalCalls)}
            </div>
            <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
              نجح: <span className="text-emerald-600 font-semibold">{formatNum(status.totals.successCalls)}</span> · فشل:{' '}
              <span className="text-red-600 font-semibold">{formatNum(status.totals.failedCalls)}</span> · اليوم:{' '}
              {formatNum(status.totals.todayCalls)}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
            <div className="text-xs text-slate-500">التوكنز المستهلكة</div>
            <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
              {formatNum(status.totals.totalTokens)}
            </div>
            <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
              دخول: {formatNum(status.totals.promptTokens)} · خروج: {formatNum(status.totals.completionTokens)} · اليوم:{' '}
              {formatNum(status.totals.todayTokens)}
            </div>
          </div>
        </div>
      )}

      {/* Quick Control Bar for AI Limits */}
      <form
        onSubmit={handleSaveAiLimits}
        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
            <ShieldCheck className="w-4 h-4 text-[#0B57D0] dark:text-blue-400" />
            التحكم السريع وحدود الاستخدام اليومية (محفوظة في Firestore)
          </div>
          {status && (
            <span
              className={`text-xs font-mono tabular-nums font-semibold ${
                status.aiNearLimit ? 'text-amber-600 dark:text-amber-400' : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              اليوم: {status.aiUsedToday} / {status.aiDailyLimit || '∞'} ({status.aiUsagePct}%)
            </span>
          )}
        </div>

        {status && status.aiDailyLimit > 0 && (
          <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
            <div
              className={`h-full transition-all ${
                status.aiUsagePct >= 90
                  ? 'bg-red-500'
                  : status.aiUsagePct >= 75
                    ? 'bg-amber-500'
                    : 'bg-[#0B57D0]'
              }`}
              style={{width: `${Math.min(100, status.aiUsagePct)}%`}}
            />
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end pt-1">
          <label className="flex items-center gap-2.5 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer pb-2">
            <input
              type="checkbox"
              checked={aiGradingEnabled}
              onChange={(e) => setAiGradingEnabled(e.target.checked)}
              className="w-4 h-4 accent-[#0B57D0]"
            />
            تفعيل تصحيح المقالي بالذكاء الاصطناعي
          </label>

          <div className="space-y-1">
            <label className="text-[11px] font-semibold text-slate-500">الحد اليومي الكلي (0 = بلا حد)</label>
            <input
              type="number"
              min={0}
              max={100000}
              value={aiDailyLimit}
              onChange={(e) => setAiDailyLimit(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs font-mono"
            />
          </div>

          <div className="space-y-1">
            <label className="text-[11px] font-semibold text-slate-500">حد كل طالب يومياً (0 = بلا حد)</label>
            <input
              type="number"
              min={0}
              max={1000}
              value={aiPerStudentDailyLimit}
              onChange={(e) => setAiPerStudentDailyLimit(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs font-mono"
            />
          </div>

          <button
            type="submit"
            disabled={savingLimits}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#0B57D0] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0842A0] cursor-pointer disabled:opacity-50"
          >
            <Save className="w-3.5 h-3.5" />
            {savingLimits ? 'جاري الحفظ...' : 'حفظ الحدود'}
          </button>
        </div>
      </form>

      {/* Per-Key Cards */}
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white inline-flex items-center gap-2">
            <Activity className="w-4 h-4 text-[#0B57D0] dark:text-blue-400" />
            تفاصيل كل مفتاح ({status?.keys.length ?? 0})
          </h3>
          <span className="text-[11px] text-slate-500">
            لا يتم عرض قيم المفاتيح السرية مطلقاً — يتم تمييزها برقم ومعرّف مشفّر فقط
          </span>
        </div>

        {!status || status.keys.length === 0 ? (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 text-center text-xs text-slate-500">
            {loading
              ? 'جاري تحميل حالة المفاتيح...'
              : 'لا توجد مفاتيح مضافة على الخادم بعد. أضف AI_API_KEYS أو AI_API_KEY في متغيرات البيئة ثم أعد النشر.'}
          </div>
        ) : (
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            {status.keys.map((k) => {
              const reqPct = calcBarPct(k.rateLimits?.remainingRequests ?? null, k.rateLimits?.limitRequests ?? null);
              const tokPct = calcBarPct(k.rateLimits?.remainingTokens ?? null, k.rateLimits?.limitTokens ?? null);
              const isBusy = busyKey === k.index || busyKey === -1;

              const statusBadge = (() => {
                switch (k.status) {
                  case 'active':
                    return {label: 'نشط الآن', cls: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300'};
                  case 'ready':
                    return {label: 'جاهز', cls: 'bg-blue-50 text-[#0B57D0] dark:bg-blue-950/40 dark:text-blue-300'};
                  case 'cooling':
                    return {
                      label: `تهدئة (${formatCooldown(k.cooldownRemainingSec)})`,
                      cls: 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300',
                    };
                  case 'disabled':
                    return {label: 'موقوف يدوياً', cls: 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'};
                  case 'error':
                    return {label: 'آخر طلب فشل', cls: 'bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-300'};
                }
              })();

              return (
                <div
                  key={k.id}
                  className={`rounded-xl border bg-white dark:bg-slate-900 p-4 space-y-3 ${
                    k.isLastActive
                      ? 'border-emerald-300 dark:border-emerald-700'
                      : k.isPinned
                        ? 'border-blue-300 dark:border-blue-700'
                        : 'border-slate-200 dark:border-slate-800'
                  }`}
                >
                  {/* Card Header */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center justify-center rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 px-2.5 py-1 text-xs font-mono font-bold">
                        مفتاح #{k.index}
                      </span>
                      <span className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${statusBadge.cls}`}>
                        {statusBadge.label}
                      </span>
                      {k.isPinned && (
                        <span className="inline-flex items-center gap-1 rounded-md bg-blue-100 dark:bg-blue-950/60 px-2 py-0.5 text-[11px] font-semibold text-[#0B57D0] dark:text-blue-300">
                          <Pin className="w-3 h-3" /> أساسي مثبّت
                        </span>
                      )}
                    </div>
                    <span className="text-[11px] font-mono text-slate-400">
                      ID: {k.id.slice(0, 8)} · {k.source}
                    </span>
                  </div>

                  {/* Call & Token Metrics */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                    <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 p-2.5">
                      <div className="text-[10px] text-slate-500">النداءات</div>
                      <div className="font-mono font-bold tabular-nums mt-0.5">{formatNum(k.totalCalls)}</div>
                      <div className="text-[10px] text-slate-500 tabular-nums">اليوم: {formatNum(k.todayCalls)}</div>
                    </div>
                    <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 p-2.5">
                      <div className="text-[10px] text-slate-500">نجاح / فشل</div>
                      <div className="font-mono font-bold tabular-nums mt-0.5">
                        <span className="text-emerald-600">{formatNum(k.successCalls)}</span>
                        {' / '}
                        <span className="text-red-600">{formatNum(k.failedCalls)}</span>
                      </div>
                      <div className="text-[10px] text-slate-500 tabular-nums">
                        زمن: {k.avgLatencyMs !== null ? `${k.avgLatencyMs}ms` : '—'}
                      </div>
                    </div>
                    <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 p-2.5">
                      <div className="text-[10px] text-slate-500">توكنز مستهلكة</div>
                      <div className="font-mono font-bold tabular-nums mt-0.5">{formatNum(k.totalTokens)}</div>
                      <div className="text-[10px] text-slate-500 tabular-nums">اليوم: {formatNum(k.todayTokens)}</div>
                    </div>
                    <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 p-2.5">
                      <div className="text-[10px] text-slate-500">آخر استخدام</div>
                      <div className="font-mono font-bold tabular-nums mt-0.5 text-[11px]">{formatTimeShort(k.lastUsedAt)}</div>
                      <div className="text-[10px] text-slate-500">
                        دخول/خروج: {formatNum(k.promptTokens)}/{formatNum(k.completionTokens)}
                      </div>
                    </div>
                  </div>

                  {/* Live Provider Quota Headers */}
                  <div className="rounded-lg border border-slate-100 dark:border-slate-800 p-3 space-y-2">
                    <div className="flex items-center justify-between text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                      <span>الصلاحية والكوتا الحية من المزوّد (Groq / OpenAI Headers)</span>
                      {k.rateLimits && (
                        <span className="text-[10px] font-mono text-slate-400">
                          {formatTimeShort(k.rateLimits.updatedAt)}
                        </span>
                      )}
                    </div>

                    {!k.rateLimits ? (
                      <div className="text-[11px] text-slate-400">
                        اضغط «فحص» أو نفّذ طلباً بهذا المفتاح لقراءة المتبقي من الطلبات والتوكنز مباشرة من المزوّد.
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[11px]">
                        <div className="space-y-1">
                          <div className="flex items-center justify-between">
                            <span className="text-slate-500">الطلبات المتبقية</span>
                            <span className="font-mono font-semibold tabular-nums">
                              {formatNum(k.rateLimits.remainingRequests)} / {formatNum(k.rateLimits.limitRequests)}
                            </span>
                          </div>
                          {reqPct !== null && (
                            <div className="h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                              <div
                                className={`h-full ${reqPct <= 15 ? 'bg-red-500' : reqPct <= 35 ? 'bg-amber-500' : 'bg-emerald-500'}`}
                                style={{width: `${reqPct}%`}}
                              />
                            </div>
                          )}
                          {k.rateLimits.resetRequests && (
                            <div className="text-[10px] text-slate-400 font-mono">
                              يتجدد خلال: {k.rateLimits.resetRequests}
                            </div>
                          )}
                        </div>

                        <div className="space-y-1">
                          <div className="flex items-center justify-between">
                            <span className="text-slate-500">التوكنز المتبقية</span>
                            <span className="font-mono font-semibold tabular-nums">
                              {formatNum(k.rateLimits.remainingTokens)} / {formatNum(k.rateLimits.limitTokens)}
                            </span>
                          </div>
                          {tokPct !== null && (
                            <div className="h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                              <div
                                className={`h-full ${tokPct <= 15 ? 'bg-red-500' : tokPct <= 35 ? 'bg-amber-500' : 'bg-[#0B57D0]'}`}
                                style={{width: `${tokPct}%`}}
                              />
                            </div>
                          )}
                          {k.rateLimits.resetTokens && (
                            <div className="text-[10px] text-slate-400 font-mono">
                              يتجدد خلال: {k.rateLimits.resetTokens}
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>

                  {k.lastError && (
                    <div className="rounded-lg bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 px-3 py-2 text-[11px] text-red-700 dark:text-red-300 flex items-start gap-2">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span className="break-words">{k.lastError}</span>
                    </div>
                  )}

                  {/* Per-Key Controls */}
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      disabled={isBusy || testingAll}
                      onClick={() => void handleTestKeys({keyIndex: k.index})}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-[11px] font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
                    >
                      <Zap className="w-3 h-3 text-[#0B57D0]" />
                      فحص الآن
                    </button>

                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleControl(k.isPinned ? 'unpin' : 'pin', k.isPinned ? undefined : k.index)}
                      className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold cursor-pointer disabled:opacity-50 ${
                        k.isPinned
                          ? 'border-blue-300 bg-blue-50 text-[#0B57D0] dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-300'
                          : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                    >
                      {k.isPinned ? <PinOff className="w-3 h-3" /> : <Pin className="w-3 h-3" />}
                      {k.isPinned ? 'فك التثبيت' : 'تثبيت كأساسي'}
                    </button>

                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleControl(k.manuallyDisabled ? 'resume' : 'pause', k.index)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-[11px] font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
                    >
                      {k.manuallyDisabled ? (
                        <>
                          <PlayCircle className="w-3 h-3 text-emerald-600" /> تشغيل
                        </>
                      ) : (
                        <>
                          <PauseCircle className="w-3 h-3 text-amber-600" /> إيقاف مؤقت
                        </>
                      )}
                    </button>

                    {k.cooldownRemainingSec > 0 && !k.manuallyDisabled && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleControl('clear_cooldown', k.index)}
                        className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 dark:border-amber-700 dark:bg-amber-950/30 px-2.5 py-1.5 text-[11px] font-semibold text-amber-800 dark:text-amber-300 cursor-pointer disabled:opacity-50"
                      >
                        <CheckCircle2 className="w-3 h-3" />
                        فك التهدئة
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleControl('reset_stats', k.index)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-[11px] font-semibold text-slate-500 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
                    >
                      <RotateCcw className="w-3 h-3" />
                      تصفير
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Recent Failover & Key Activity Log */}
      {status && status.recentEvents.length > 0 && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
          <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
            <h3 className="text-xs font-bold text-slate-900 dark:text-white">
              سجل التبديل وأحداث المفاتيح الأخيرة ({status.recentEvents.length})
            </h3>
            <span className="text-[10px] text-slate-400">آخر 40 حدث في الجلسة الحالية</span>
          </div>
          <table className="w-full text-xs text-right">
            <thead>
              <tr className="border-b border-slate-100 dark:border-slate-800 text-slate-500 text-[11px]">
                <th className="py-2 px-4">الوقت</th>
                <th className="py-2 px-4">المفتاح</th>
                <th className="py-2 px-4">الحدث</th>
                <th className="py-2 px-4">التفاصيل</th>
                <th className="py-2 px-4">الزمن</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {status.recentEvents.slice(0, 20).map((ev) => (
                <tr key={ev.id}>
                  <td className="py-2 px-4 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                    {formatTimeShort(ev.at)}
                  </td>
                  <td className="py-2 px-4 font-mono font-semibold whitespace-nowrap">
                    {ev.keyIndex ? `#${ev.keyIndex}` : 'الكل'}
                  </td>
                  <td className="py-2 px-4 whitespace-nowrap">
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
                  <td className="py-2 px-4 text-slate-700 dark:text-slate-300">{ev.detail}</td>
                  <td className="py-2 px-4 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                    {ev.latencyMs !== null ? `${ev.latencyMs}ms` : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {status?.note && (
        <p className="text-[11px] text-slate-500 dark:text-slate-400 px-1">
          ملاحظة: {status.note}
        </p>
      )}
    </div>
  );
};
