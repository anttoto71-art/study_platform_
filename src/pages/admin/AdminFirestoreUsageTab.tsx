import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {useVisibleInterval} from '../../hooks/useVisibleInterval';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Database,
  ExternalLink,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import firebaseConfig from '../../../firebase-applet-config.json';
import {auth} from '../../lib/firebase';
import {
  clearQuotaExhausted,
  clearUsageHistory,
  formatEgyptClock,
  formatPacificClock,
  formatPacificHourLabel,
  FREE_TIER_LIMITS,
  getDayHourlySeries,
  getMsUntilNextPacificMidnight,
  getUsageSnapshot,
  refreshUsageFromStorage,
  subscribeUsageUpdates,
} from '../../utils/firestoreUsageTracker';

interface RemoteUsageResult {
  ok: boolean;
  configured: boolean;
  source?: string;
  reason?: string;
  httpStatus?: number;
  message?: string;
  dayKey: string;
  totals?: {
    reads: number;
    writes: number;
    deletes: number;
  };
  hours?: Array<{
    hour: number;
    reads: number;
    writes: number;
    deletes: number;
  }>;
  fetchedAtMs: number;
}

interface QuotaHealthResult {
  ok: boolean;
  status: 'healthy' | 'quota_exceeded' | 'error' | 'unreachable';
  httpStatus: number;
  latencyMs: number;
  message?: string;
  checkedAtMs: number;
}

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}`;
}

function formatPct(value: number, max: number): string {
  if (max <= 0) return '0%';
  const pct = (value / max) * 100;
  if (pct === 0) return '0%';
  if (pct < 0.1) return '<0.1%';
  return `${pct.toFixed(1)}%`;
}

export const AdminFirestoreUsageTab: React.FC = () => {
  const [now, setNow] = useState(() => new Date());
  const [snapshot, setSnapshot] = useState(() => getUsageSnapshot());
  const [selectedDay, setSelectedDay] = useState(() => getUsageSnapshot().todayKey);
  const [health, setHealth] = useState<QuotaHealthResult | null>(null);
  const [checkingHealth, setCheckingHealth] = useState(false);
  const [remoteUsage, setRemoteUsage] = useState<RemoteUsageResult | null>(null);
  const [updatingAll, setUpdatingAll] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null);
  const [dataSource, setDataSource] = useState<'official' | 'local'>('local');

  // Live clock for Pacific Time reset countdown (pauses in background)
  useVisibleInterval(() => setNow(new Date()), 1000);

  // Subscribe to zero-cost local telemetry updates (including cross-tab storage events)
  useEffect(() => {
    return subscribeUsageUpdates(() => {
      const next = getUsageSnapshot();
      setSnapshot(next);
      setSelectedDay((prev) => (next.availableDays.includes(prev) ? prev : next.todayKey));
    });
  }, []);

  const checkHealth = useCallback(async () => {
    setCheckingHealth(true);
    try {
      const res = await fetch('/api/quota-health', {cache: 'no-store'});
      const data = (await res.json()) as QuotaHealthResult;
      setHealth(data);
      if (data.ok) {
        clearQuotaExhausted();
      }
    } catch (err) {
      setHealth({
        ok: false,
        status: 'unreachable',
        httpStatus: 0,
        latencyMs: 0,
        message: err instanceof Error ? err.message : 'تعذر الاتصال بالخادم',
        checkedAtMs: Date.now(),
      });
    } finally {
      setCheckingHealth(false);
    }
  }, []);

  const refreshAllReadings = useCallback(
    async (targetDay?: string) => {
      const dayToFetch = targetDay || selectedDay;
      setUpdatingAll(true);
      try {
        // 1) Immediately flush & sync local + cross-tab telemetry (0 Firestore reads)
        const nextSnap = refreshUsageFromStorage();
        setSnapshot(nextSnap);

        // 2) Live health check (1 REST read) + official Cloud Monitoring fetch (if configured)
        const idToken = await auth.currentUser?.getIdToken().catch(() => null);
        const healthPromise = checkHealth();
        const remotePromise = idToken
          ? fetch(`/api/firestore-usage?day=${encodeURIComponent(dayToFetch)}&force=1`, {
              cache: 'no-store',
              headers: {Authorization: `Bearer ${idToken}`},
            })
              .then(async (res) => (await res.json()) as RemoteUsageResult)
              .catch(
                (err): RemoteUsageResult => ({
                  ok: false,
                  configured: false,
                  reason: 'network_error',
                  message: err instanceof Error ? err.message : 'تعذر الاتصال بالخادم',
                  dayKey: dayToFetch,
                  fetchedAtMs: Date.now(),
                }),
              )
          : Promise.resolve<RemoteUsageResult>({
              ok: false,
              configured: false,
              reason: 'no_auth',
              dayKey: dayToFetch,
              fetchedAtMs: Date.now(),
            });

        const [, remote] = await Promise.all([healthPromise, remotePromise]);
        setRemoteUsage(remote);
        if (remote.ok) {
          setDataSource('official');
        } else {
          setDataSource('local');
        }
        setLastUpdatedAt(new Date());
      } finally {
        setUpdatingAll(false);
      }
    },
    [selectedDay, checkHealth],
  );

  const showingOfficial = Boolean(
    dataSource === 'official' && remoteUsage?.ok && remoteUsage.dayKey === selectedDay && remoteUsage.totals,
  );

  const dayRecord = snapshot.days[selectedDay];
  const localTotals = dayRecord?.totals ?? {reads: 0, writes: 0, realtime: 0, errors: 0, cacheHits: 0};
  const totals = showingOfficial && remoteUsage?.totals
    ? {
        reads: remoteUsage.totals.reads,
        writes: remoteUsage.totals.writes,
        realtime: localTotals.realtime,
        deletes: remoteUsage.totals.deletes,
        errors: localTotals.errors,
        cacheHits: localTotals.cacheHits,
      }
    : {
        reads: localTotals.reads,
        writes: localTotals.writes,
        realtime: localTotals.realtime,
        deletes: 0,
        errors: localTotals.errors,
        cacheHits: localTotals.cacheHits,
      };

  const chartData = useMemo(() => {
    if (showingOfficial && remoteUsage?.hours) {
      return remoteUsage.hours.map((row) => ({
        label: formatPacificHourLabel(row.hour),
        hour: row.hour,
        reads: row.reads,
        writes: row.writes,
        realtime: row.deletes,
        errors: 0,
      }));
    }
    return getDayHourlySeries(selectedDay).map((row) => ({
      label: formatPacificHourLabel(row.hour),
      hour: row.hour,
      reads: row.reads,
      writes: row.writes,
      realtime: row.realtime,
      errors: row.errors,
    }));
  }, [selectedDay, snapshot, showingOfficial, remoteUsage]);

  const topSources = useMemo(() => {
    const raw = dayRecord?.bySource || {};
    return Object.entries(raw)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8);
  }, [dayRecord]);

  const maxSource = topSources[0]?.[1] || 1;
  const resetCountdown = formatCountdown(getMsUntilNextPacificMidnight(now));
  const projectId = firebaseConfig.projectId;
  const databaseId = firebaseConfig.firestoreDatabaseId;
  const consoleBase = `https://console.firebase.google.com/project/${projectId}`;

  return (
    <div className="space-y-6">
      {/* Header & Pacific Time Reset Clock */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-lg font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
              <Database className="w-5 h-5 text-[#0B57D0]" />
              مراقبة استهلاك Firestore اليومي (بتوقيتهم الرسمي PT)
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              تُحسب حصة Firestore المجانية يوميًا من منتصف الليل بتوقيت المحيط الهادئ (America/Los_Angeles).
              هذا المؤشر لا يستهلك أي قراءات من قاعدة البيانات.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void refreshAllReadings()}
              disabled={updatingAll || checkingHealth}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B57D0] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#0842A0] disabled:opacity-60 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${updatingAll ? 'animate-spin' : ''}`} />
              تحديث القراءات الحقيقية
            </button>
            <button
              type="button"
              onClick={() => void checkHealth()}
              disabled={checkingHealth || updatingAll}
              className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-950/40 px-3 py-2 text-xs font-bold text-[#0B57D0] dark:text-blue-300 hover:bg-blue-100/70 disabled:opacity-60 cursor-pointer"
            >
              <Activity className={`w-3.5 h-3.5 ${checkingHealth ? 'animate-pulse' : ''}`} />
              فحص الحالة
            </button>
            <a
              href={`${consoleBase}/firestore/databases/${databaseId}/usage`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              إجمالي Firebase Console
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>
        </div>

        {lastUpdatedAt && (
          <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-medium text-slate-500 dark:text-slate-400">
            <span>آخر تحديث: {formatEgyptClock(lastUpdatedAt)} (القاهرة)</span>
            <span>بتوقيتهم (PT): {formatPacificClock(lastUpdatedAt)}</span>
          </div>
        )}

        {/* Dual Timezone Clocks + Reset Countdown */}
        <div className="mt-4 grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="rounded-lg border border-blue-200 dark:border-blue-900/60 bg-blue-50/70 dark:bg-blue-950/30 p-3">
            <div className="flex items-center gap-1.5 text-[11px] font-bold text-blue-700 dark:text-blue-300">
              <Clock className="w-3.5 h-3.5" />
              الوقت الرسمي في Firestore (Pacific Time)
            </div>
            <div className="mt-1 text-sm font-extrabold text-slate-900 dark:text-white tabular-nums">
              {formatPacificClock(now)}
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 p-3">
            <div className="flex items-center gap-1.5 text-[11px] font-bold text-slate-600 dark:text-slate-400">
              <Clock className="w-3.5 h-3.5" />
              توقيت القاهرة الحالي
            </div>
            <div className="mt-1 text-sm font-extrabold text-slate-900 dark:text-white tabular-nums">
              {formatEgyptClock(now)}
            </div>
          </div>

          <div className="rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 p-3">
            <div className="flex items-center gap-1.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
              <Activity className="w-3.5 h-3.5" />
              العد التنازلي لتصفير الحصة اليومية
            </div>
            <div className="mt-1 text-lg font-extrabold text-emerald-700 dark:text-emerald-300 tabular-nums" dir="ltr">
              {resetCountdown}
            </div>
          </div>
        </div>

        {/* Live Health Status */}
        {(health || snapshot.quotaExhausted) && (
          <div
            className={`mt-4 rounded-lg border p-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs ${
              health?.ok
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-200'
                : 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200'
            }`}
          >
            <div className="flex items-start gap-2">
              {health?.ok ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" />
              ) : (
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
              )}
              <div>
                <div className="font-bold">
                  {health?.ok
                    ? `قاعدة البيانات تعمل بشكل طبيعي (${health.latencyMs}ms)`
                    : health?.status === 'quota_exceeded' || snapshot.quotaExhausted
                      ? 'تم تجاوز الحد اليومي للقراءة مؤقتًا (429 RESOURCE_EXHAUSTED)'
                      : `تنبيه فحص الاتصال: HTTP ${health?.httpStatus || 0}`}
                </div>
                {(health?.message || snapshot.lastErrorMessage) && !health?.ok && (
                  <p className="mt-0.5 font-mono text-[11px] opacity-90 break-words" dir="ltr">
                    {health?.message || snapshot.lastErrorMessage}
                  </p>
                )}
              </div>
            </div>
            <a
              href={`${consoleBase}/firestore/databases/${databaseId}/data?openUpgradeDialog=true`}
              target="_blank"
              rel="noreferrer"
              className="shrink-0 font-bold underline"
            >
              إدارة الباقة
            </a>
          </div>
        )}

        {/* Cloud Monitoring Status Notice (only after clicking Update) */}
        {remoteUsage && (
          <div
            className={`mt-3 rounded-lg border p-3 text-xs ${
              remoteUsage.ok
                ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-200'
                : 'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-300'
            }`}
          >
            {remoteUsage.ok ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  تم جلب إجمالي الاستهلاك الرسمي للمشروع بالكامل من Google Cloud Monitoring.
                </span>
                <div className="inline-flex rounded-lg border border-emerald-300 dark:border-emerald-800 overflow-hidden bg-white dark:bg-slate-900">
                  <button
                    type="button"
                    onClick={() => setDataSource('official')}
                    className={`px-2.5 py-1 text-[11px] font-bold cursor-pointer ${
                      showingOfficial ? 'bg-emerald-600 text-white' : 'text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    إجمالي المشروع (رسمي)
                  </button>
                  <button
                    type="button"
                    onClick={() => setDataSource('local')}
                    className={`px-2.5 py-1 text-[11px] font-bold cursor-pointer ${
                      !showingOfficial ? 'bg-[#0B57D0] text-white' : 'text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    متصفحك المحلي
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <span>
                  {remoteUsage.reason === 'permission_denied'
                    ? 'تم تحديث القراءات المحلية وحالة قاعدة البيانات بنجاح. لجلب إجمالي المشروع لكل المستخدمين داخل اللوحة، يحتاج حساب الخدمة صلاحية قراءة Cloud Monitoring (roles/monitoring.viewer).'
                    : 'تم تحديث القراءات المحلية وحالة قاعدة البيانات بنجاح. أرقام إجمالي المشروع الرسمي غير متصلة بالسيرفر حالياً، ويمكنك عرضها مباشرة من Firebase Console.'}
                </span>
                <a
                  href={`${consoleBase}/firestore/databases/${databaseId}/usage`}
                  target="_blank"
                  rel="noreferrer"
                  className="shrink-0 font-bold text-[#0B57D0] dark:text-blue-300 hover:underline inline-flex items-center gap-1"
                >
                  فتح أرقام Console <ExternalLink className="w-3 h-3" />
                </a>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Day Selector & KPI Cards */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <label htmlFor="usage-day-select" className="text-xs font-bold text-slate-700 dark:text-slate-300">
            اليوم (بتوقيت PT):
          </label>
          <select
            id="usage-day-select"
            value={selectedDay}
            onChange={(e) => {
              const nextDay = e.target.value;
              setSelectedDay(nextDay);
              if (remoteUsage?.ok) {
                void refreshAllReadings(nextDay);
              }
            }}
            className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-bold text-slate-800 dark:text-slate-100"
          >
            {snapshot.availableDays.map((day) => (
              <option key={day} value={day}>
                {day} {day === snapshot.todayKey ? '(اليوم)' : ''}
              </option>
            ))}
          </select>
        </div>

        <button
          type="button"
          onClick={() => clearUsageHistory()}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
        >
          <Trash2 className="w-3.5 h-3.5" />
          تصفير السجل المحلي
        </button>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[
          {
            label: showingOfficial ? 'Reads (رسمي للمشروع كله)' : 'Reads (مسجلة محليًا)',
            value: totals.reads,
            limit: FREE_TIER_LIMITS.reads,
            color: 'bg-[#0B57D0]',
            text: 'text-[#0B57D0] dark:text-blue-400',
          },
          {
            label: showingOfficial ? 'Writes (رسمي للمشروع كله)' : 'Writes (مسجلة محليًا)',
            value: totals.writes,
            limit: FREE_TIER_LIMITS.writes,
            color: 'bg-amber-500',
            text: 'text-amber-600 dark:text-amber-400',
          },
          showingOfficial
            ? {
                label: 'Deletes (رسمي للمشروع كله)',
                value: totals.deletes,
                limit: 0,
                sub: 'عمليات الحذف اليومية',
                color: 'bg-rose-500',
                text: 'text-rose-600 dark:text-rose-400',
              }
            : {
                label: 'Real-time updates',
                value: totals.realtime,
                limit: FREE_TIER_LIMITS.realtime,
                color: 'bg-rose-500',
                text: 'text-rose-600 dark:text-rose-400',
              },
          {
            label: 'ضربات الكاش / أخطاء',
            value: totals.cacheHits,
            sub: `${totals.errors} خطأ`,
            limit: 0,
            color: 'bg-emerald-500',
            text: 'text-emerald-600 dark:text-emerald-400',
          },
        ].map((card) => {
          const pct = card.limit > 0 ? Math.min(100, (card.value / card.limit) * 100) : 0;
          return (
            <div
              key={card.label}
              className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 sm:p-4 min-w-0"
            >
              <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 leading-snug">
                {card.label}
              </div>
              <div className={`mt-1 text-xl sm:text-2xl font-extrabold tabular-nums ${card.text}`}>
                {card.value.toLocaleString('en-US')}
              </div>
              {card.limit > 0 ? (
                <>
                  <div className="mt-2 h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div className={`h-full rounded-full ${card.color}`} style={{width: `${pct}%`}} />
                  </div>
                  <div className="mt-1 flex flex-wrap items-center justify-between gap-x-2 text-[10px] sm:text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                    <span>{formatPct(card.value, card.limit)} من الحد</span>
                    <span>/ {card.limit.toLocaleString('en-US')}</span>
                  </div>
                </>
              ) : (
                <div className="mt-2 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  {card.sub}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* 24-Hour Pacific Time Graph */}
      <div className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <div className="min-w-0">
            <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
              منحنى الاستهلاك بالساعة (24 ساعة بتوقيت Pacific Time)
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              {showingOfficial
                ? 'يعرض البيانات الرسمية الإجمالية للمشروع بالكامل من Google Cloud Monitoring.'
                : 'يعرض نشاط العمليات المرصودة من هذا المتصفح لحظة بلحظة. للأرقام الإجمالية لكل المستخدمين استخدم زر Firebase Console أعلاه.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-[11px] font-bold">
            <span className="inline-flex items-center gap-1 text-[#0B57D0]">
              <span className="w-2.5 h-2.5 rounded-full bg-[#0B57D0]" /> قراءات
            </span>
            <span className="inline-flex items-center gap-1 text-amber-600">
              <span className="w-2.5 h-2.5 rounded-full bg-amber-500" /> كتابات
            </span>
            <span className="inline-flex items-center gap-1 text-rose-600">
              <span className="w-2.5 h-2.5 rounded-full bg-rose-500" /> {showingOfficial ? 'حذف' : 'لحظي'}
            </span>
          </div>
        </div>

        <div className="h-56 sm:h-72 w-full" dir="ltr">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={chartData} margin={{top: 8, right: 12, left: -12, bottom: 0}}>
              <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
              <XAxis dataKey="label" tick={{fontSize: 11, fill: '#64748B'}} />
              <YAxis tick={{fontSize: 11, fill: '#64748B'}} allowDecimals={false} />
              <Tooltip
                contentStyle={{
                  backgroundColor: '#0F172A',
                  borderColor: '#1E293B',
                  borderRadius: '10px',
                  fontSize: '12px',
                  color: '#F8FAFC',
                }}
              />
              <Area
                type="monotone"
                dataKey="reads"
                name="Reads"
                stroke="#0B57D0"
                fill="#0B57D0"
                fillOpacity={0.14}
                strokeWidth={2}
              />
              <Area
                type="monotone"
                dataKey="realtime"
                name={showingOfficial ? 'Deletes' : 'Real-time'}
                stroke="#E11D48"
                fill="#E11D48"
                fillOpacity={0.1}
                strokeWidth={2}
              />
              <Area
                type="monotone"
                dataKey="writes"
                name="Writes"
                stroke="#F59E0B"
                fill="#F59E0B"
                fillOpacity={0.12}
                strokeWidth={2}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Top Sources & Active Protections */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 min-w-0">
          <h3 className="text-sm font-extrabold text-slate-900 dark:text-white mb-3">
            أكثر المصادر استهلاكًا اليوم
          </h3>
          {topSources.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              لا توجد عمليات مسجّلة في هذا اليوم بعد.
            </p>
          ) : (
            <div className="space-y-2.5">
              {topSources.map(([name, count]) => (
                <div key={name} className="space-y-1">
                  <div className="flex items-center justify-between gap-2 text-xs min-w-0">
                    <span className="font-mono font-semibold text-slate-700 dark:text-slate-200 truncate min-w-0" dir="ltr">
                      {name}
                    </span>
                    <span className="font-extrabold text-slate-900 dark:text-white tabular-nums shrink-0">
                      {count.toLocaleString('en-US')}
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[#0B57D0]"
                      style={{width: `${Math.max(4, (count / maxSource) * 100)}%`}}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 min-w-0">
          <h3 className="text-sm font-extrabold text-slate-900 dark:text-white flex items-center gap-1.5 mb-3">
            <ShieldCheck className="w-4 h-4 text-emerald-600" />
            طبقات التوفير والحماية المفعّلة
          </h3>
          <ul className="space-y-2 text-xs text-slate-700 dark:text-slate-300">
            {[
              'كاش محلي دائم متكيّف (IndexedDB) مع fallback تلقائي للأجهزة القديمة',
              'كاش عام Vercel CDN (/api/public-snapshot) لمشاركة القراءات بين آلاف الزوار',
              'إلغاء تكرار مستمعي publicStaff وexams وliveSessions في كل الصفحات',
              'نبض Presence هجين (فوري عند الفتح/الإغلاق، و3 دقائق إدارة / 5 دقائق طلاب)',
              'إيقاف المستمعين غير الحرجة تلقائيًا عند ترك التاب في الخلفية أكثر من 3 دقائق',
              'حماية 429 Circuit Breaker توقف المحاولات المتكررة تلقائيًا عند انتهاء الحصة',
              'تحميل تابات الإدارة الثقيلة عند الطلب فقط بدل فتح 16+ مجموعة معًا',
            ].map((item) => (
              <li key={item} className="flex items-start gap-2">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                <span>{item}</span>
              </li>
            ))}
          </ul>
          <div className="mt-4 pt-3 border-t border-slate-200 dark:border-slate-800 flex flex-wrap gap-3 text-[11px] font-bold">
            <a
              href={`${consoleBase}/firestore/databases/${databaseId}/data`}
              target="_blank"
              rel="noreferrer"
              className="text-[#0B57D0] hover:underline inline-flex items-center gap-1"
            >
              عرض الداتا في Console <ExternalLink className="w-3 h-3" />
            </a>
            <a
              href={`${consoleBase}/authentication/users`}
              target="_blank"
              rel="noreferrer"
              className="text-[#0B57D0] hover:underline inline-flex items-center gap-1"
            >
              عرض المستخدمين <ExternalLink className="w-3 h-3" />
            </a>
          </div>
        </div>
      </div>
    </div>
  );
};
