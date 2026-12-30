/**
 * Modular server-side essay grading retry sweep.
 * Uses Firestore REST API with an existing service account OAuth token
 * (gracefully skipped when FIREBASE_SERVICE_ACCOUNT_JSON is not set).
 */

export interface ServerEssayQuestionInput {
  questionId: string;
  prompt: string;
  modelAnswer: string;
  studentAnswer: string;
  maxMarks: number;
}

export interface ServerEssayGradeResult {
  questionId: string;
  score: number;
  feedback: string;
}

export interface EssaySweepDeps {
  projectId: string;
  databaseId: string;
  getAccessToken: () => Promise<string | null>;
  gradeQuestions: (params: {
    gradeName: string;
    subject: string;
    questions: ServerEssayQuestionInput[];
  }) => Promise<{
    ok: boolean;
    results?: ServerEssayGradeResult[];
    errorCode?: string;
    error?: string;
  }>;
  onAlertFailure?: (errorCode: string, errorMessage: string) => void;
}

const STUCK_LOCK_MS = 65_000;
const MAX_SERVER_RETRIES = 8;
const CHUNK_SIZE = 4;

const GRADE_NAMES: Record<number, string> = {
  1: 'الصف الأول الابتدائي',
  2: 'الصف الثاني الابتدائي',
  3: 'الصف الثالث الابتدائي',
  4: 'الصف الرابع الابتدائي',
  5: 'الصف الخامس الابتدائي',
  6: 'الصف السادس الابتدائي',
  7: 'الصف الأول الإعدادي',
  8: 'الصف الثاني الإعدادي',
  9: 'الصف الثالث الإعدادي',
  10: 'الصف الأول الثانوي',
  11: 'الصف الثاني الثانوي',
  12: 'الصف الثالث الثانوي',
};

function computeServerBackoffMs(retryCount: number): number {
  const ranges: Array<[number, number]> = [
    [20_000, 45_000],
    [60_000, 120_000],
    [150_000, 270_000],
    [330_000, 600_000],
    [720_000, 1_200_000],
  ];
  const idx = Math.max(0, Math.min(ranges.length - 1, retryCount));
  const [min, max] = ranges[idx];
  return min + Math.floor(Math.random() * (max - min + 1));
}

function decodeFsValue(val: unknown): unknown {
  if (!val || typeof val !== 'object') return null;
  const v = val as Record<string, unknown>;
  if ('stringValue' in v) return String(v.stringValue ?? '');
  if ('booleanValue' in v) return Boolean(v.booleanValue);
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) {
    const arr = (v.arrayValue as {values?: unknown[]})?.values;
    return Array.isArray(arr) ? arr.map(decodeFsValue) : [];
  }
  if ('mapValue' in v) {
    const fields = (v.mapValue as {fields?: Record<string, unknown>})?.fields;
    if (!fields) return {};
    const out: Record<string, unknown> = {};
    for (const [k, fv] of Object.entries(fields)) {
      out[k] = decodeFsValue(fv);
    }
    return out;
  }
  return null;
}

function encodeFsValue(val: unknown): Record<string, unknown> {
  if (val === null || val === undefined) return {nullValue: null};
  if (typeof val === 'boolean') return {booleanValue: val};
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return {doubleValue: 0};
    return Number.isInteger(val) ? {integerValue: String(val)} : {doubleValue: val};
  }
  if (typeof val === 'string') return {stringValue: val};
  if (Array.isArray(val)) {
    return {arrayValue: {values: val.map(encodeFsValue)}};
  }
  if (typeof val === 'object') {
    const fields: Record<string, Record<string, unknown>> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v !== undefined) fields[k] = encodeFsValue(v);
    }
    return {mapValue: {fields}};
  }
  return {stringValue: String(val)};
}

function decodeDocFields(docObj: {name?: string; fields?: Record<string, unknown>}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (docObj.fields) {
    for (const [k, v] of Object.entries(docObj.fields)) {
      out[k] = decodeFsValue(v);
    }
  }
  return out;
}

async function patchDocFields(
  docName: string,
  accessToken: string,
  fields: Record<string, unknown>,
): Promise<boolean> {
  const fieldPaths = Object.keys(fields);
  const queryParams = fieldPaths
    .map((p) => `updateMask.fieldPaths=${encodeURIComponent(p)}`)
    .join('&');
  const encoded: Record<string, Record<string, unknown>> = {};
  for (const [k, v] of Object.entries(fields)) {
    encoded[k] = encodeFsValue(v);
  }
  const url = `https://firestore.googleapis.com/v1/${docName}?${queryParams}`;
  const resp = await fetch(url, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({fields: encoded}),
    signal: AbortSignal.timeout(12_000),
  });
  return resp.ok;
}

let sweepRunning = false;

export interface EssaySweepReport {
  configured: boolean;
  skipped?: boolean;
  checked: number;
  completed: number;
  partial: number;
  failed: number;
}

export async function runServerEssayRetrySweep(deps: EssaySweepDeps): Promise<EssaySweepReport> {
  if (sweepRunning) {
    return {configured: true, skipped: true, checked: 0, completed: 0, partial: 0, failed: 0};
  }
  const accessToken = await deps.getAccessToken();
  if (!accessToken) {
    return {configured: false, checked: 0, completed: 0, partial: 0, failed: 0};
  }

  sweepRunning = true;
  const report: EssaySweepReport = {
    configured: true,
    checked: 0,
    completed: 0,
    partial: 0,
    failed: 0,
  };

  try {
    const base = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      deps.projectId,
    )}/databases/${encodeURIComponent(deps.databaseId)}/documents`;

    const queryResp = await fetch(`${base}:runQuery`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        structuredQuery: {
          from: [{collectionId: 'attempts'}],
          where: {
            fieldFilter: {
              field: {fieldPath: 'hasPendingEssay'},
              op: 'EQUAL',
              value: {booleanValue: true},
            },
          },
          limit: 12,
        },
      }),
      signal: AbortSignal.timeout(12_000),
    });

    if (!queryResp.ok) return report;
    const rows = (await queryResp.json()) as Array<{
      document?: {name?: string; fields?: Record<string, unknown>};
    }>;

    const nowMs = Date.now();
    for (const row of rows) {
      const docObj = row.document;
      if (!docObj?.name || !docObj.fields) continue;
      const data = decodeDocFields(docObj);

      if (Boolean(data.hasManualGrade)) continue;
      const retryCount = Number(data.gradingRetryCount) || 0;
      if (retryCount >= MAX_SERVER_RETRIES) continue;

      const startedAtMs = Number(data.gradingStartedAtMs) || 0;
      const nextRetryAtMs = Number(data.gradingNextRetryAtMs) || 0;
      const status = String(data.gradingStatus || '');

      const isLocked = status === 'grading_ai' && startedAtMs > 0 && nowMs - startedAtMs < STUCK_LOCK_MS;
      if (isLocked) continue;
      if (nextRetryAtMs > nowMs && startedAtMs > 0 && nowMs - startedAtMs < STUCK_LOCK_MS * 2) continue;

      const items = Array.isArray(data.items)
        ? (data.items as Array<Record<string, unknown>>)
        : [];
      const pendingItems = items.filter((it) => it.type === 'essay' && it.source === 'pending');
      if (pendingItems.length === 0) continue;

      report.checked += 1;

      // Claim lock first
      await patchDocFields(docObj.name, accessToken, {
        gradingStatus: 'grading_ai',
        gradingStartedAtMs: nowMs,
      }).catch(() => {});

      const gradeId = Number(data.gradeId) || 0;
      const gradeName = GRADE_NAMES[gradeId] || 'التعليم العام';
      const subject = String(data.subject || 'عام');

      // Locally resolve any empty answers first
      const updatedItems: Array<Record<string, unknown>> = items.map((it): Record<string, unknown> => {
        if (it.type === 'essay' && it.source === 'pending' && !String(it.studentAnswer || '').trim()) {
          return {
            ...it,
            earnedMarks: 0,
            isCorrect: false,
            source: 'local',
            feedback: 'لم تتم الإجابة على هذا السؤال.',
          };
        }
        return {...it};
      });

      const toGrade = updatedItems
        .filter((it) => it.type === 'essay' && it.source === 'pending')
        .map((it) => ({
          questionId: String(it.questionId || ''),
          prompt: String(it.prompt || ''),
          modelAnswer: String(it.correctAnswer || ''),
          studentAnswer: String(it.studentAnswer || '').trim(),
          maxMarks: Math.max(0.5, Number(it.maxMarks) || 1),
        }));

      let lastErrCode = '';
      let lastErrMsg = '';

      for (let i = 0; i < toGrade.length; i += CHUNK_SIZE) {
        const chunk = toGrade.slice(i, i + CHUNK_SIZE);
        const res = await deps.gradeQuestions({gradeName, subject, questions: chunk});
        if (!res.ok || !res.results || res.results.length === 0) {
          lastErrCode = res.errorCode || 'provider_error';
          lastErrMsg = res.error || 'تعذر تصحيح الأسئلة المقالية مؤقتًا.';
          continue;
        }
        const byId = new Map(res.results.map((r) => [r.questionId, r]));
        for (let idx = 0; idx < updatedItems.length; idx++) {
          const item = updatedItems[idx];
          if (item.type !== 'essay' || item.source !== 'pending') continue;
          const match = byId.get(String(item.questionId || ''));
          if (!match) continue;
          const maxM = Math.max(0.5, Number(item.maxMarks) || 1);
          const capped = Math.max(0, Math.min(maxM, Number(match.score) || 0));
          updatedItems[idx] = {
            ...item,
            earnedMarks: capped,
            isCorrect: capped >= maxM * 0.5,
            source: 'ai',
            feedback: String(match.feedback || 'تم تقييم الإجابة بالذكاء الاصطناعي.').slice(0, 300),
          };
        }
      }

      let objScore = 0;
      let essayScore = 0;
      let remainingPending = 0;
      let gradedWeight = 0;
      let gradedEarned = 0;

      for (const it of updatedItems) {
        const maxM = Math.max(0.5, Number(it.maxMarks) || 1);
        const earned = Math.max(0, Math.min(maxM, Number(it.earnedMarks) || 0));
        if (it.type === 'essay') {
          if (it.source === 'pending') {
            remainingPending += 1;
          } else {
            essayScore += earned;
            gradedWeight += maxM;
            gradedEarned += earned;
          }
        } else {
          objScore += earned;
          gradedWeight += maxM;
          gradedEarned += earned;
        }
      }

      const maxScore = Math.max(1, Number(data.maxScore) || 1);
      const totalScore = Math.round((objScore + essayScore) * 100) / 100;
      const pct =
        remainingPending === 0
          ? Math.min(100, Math.round((totalScore / maxScore) * 100))
          : gradedWeight > 0
            ? Math.min(100, Math.round((gradedEarned / gradedWeight) * 100))
            : 0;

      if (remainingPending === 0) {
        await patchDocFields(docObj.name, accessToken, {
          items: updatedItems,
          objectiveScore: objScore,
          essayScore,
          totalScore,
          percentage: pct,
          hasPendingEssay: false,
          gradingStatus: 'graded',
          gradingStartedAtMs: 0,
          gradingNextRetryAtMs: 0,
          gradingLastError: '',
          gradingErrorCode: '',
        });
        report.completed += 1;
      } else {
        const nextRetry = retryCount + 1;
        await patchDocFields(docObj.name, accessToken, {
          items: updatedItems,
          objectiveScore: objScore,
          essayScore,
          totalScore,
          percentage: pct,
          hasPendingEssay: true,
          gradingStatus: 'pending',
          gradingStartedAtMs: 0,
          gradingRetryCount: nextRetry,
          gradingNextRetryAtMs: Date.now() + computeServerBackoffMs(nextRetry),
          gradingLastError: lastErrMsg.slice(0, 260),
          gradingErrorCode: lastErrCode.slice(0, 60),
        });
        if (lastErrCode && deps.onAlertFailure) {
          deps.onAlertFailure(lastErrCode, lastErrMsg);
        }
        if (toGrade.length > remainingPending) report.partial += 1;
        else report.failed += 1;
      }
    }
  } finally {
    sweepRunning = false;
  }

  return report;
}
