import {deleteDoc, doc, serverTimestamp, setDoc} from 'firebase/firestore';
import {db} from '../lib/firebase';
import {isSupportedGrade, type LiveSession} from '../types';
import {getEffectiveAudienceType} from './liveAudience';

export async function syncPublicLeaderboardEntry(params: {
  uid: string;
  gradeId: number;
  avgScore: number;
  bestScore: number;
  attemptsCount: number;
}): Promise<void> {
  if (!params.uid || !isSupportedGrade(params.gradeId)) return;
  const aliasName = `طالب #${params.uid.slice(0, 4).toUpperCase()}`;
  const avgScore = Math.max(0, Math.min(100, Math.round(params.avgScore * 10) / 10));
  const bestScore = Math.max(0, Math.min(100, Math.round(params.bestScore * 10) / 10));
  const attemptsCount = Math.max(0, Math.min(10000, Math.round(params.attemptsCount)));
  await setDoc(doc(db, 'publicLeaderboard', params.uid), {
    aliasName,
    gradeId: params.gradeId,
    avgScore,
    bestScore,
    attemptsCount,
    updatedAt: serverTimestamp(),
  });
}

export async function syncPublicLiveScheduleItem(
  sessionId: string,
  session: Partial<LiveSession>,
): Promise<void> {
  if (!sessionId) return;
  const audience = getEffectiveAudienceType(session as LiveSession);
  const isApproved = !session.approvalStatus || session.approvalStatus === 'approved';
  const isPublicAudience = audience === 'all' || audience === 'grade';
  const isPublicVisibility = session.visibility !== 'teacher_students';
  const isActiveStatus = session.status === 'scheduled' || session.status === 'live';

  if (!isApproved || !isPublicAudience || !isPublicVisibility || !isActiveStatus) {
    await deleteDoc(doc(db, 'publicLiveSchedule', sessionId)).catch(() => {});
    return;
  }

  const title = String(session.title || '').trim().slice(0, 160);
  const subject = String(session.subject || '').trim().slice(0, 80);
  const teacherName = String(session.teacherName || '').trim().slice(0, 120);
  const durationMinutes = Math.max(5, Math.min(600, Math.round(Number(session.durationMinutes) || 60)));
  if (title.length < 2 || !subject || !teacherName || !session.scheduledAt) {
    return;
  }

  const payload: Record<string, unknown> = {
    title,
    subject,
    teacherName,
    scheduledAt: session.scheduledAt,
    durationMinutes,
    status: session.status,
    updatedAt: serverTimestamp(),
  };
  if (typeof session.gradeId === 'number' && isSupportedGrade(session.gradeId)) {
    payload.gradeId = session.gradeId;
  }

  await setDoc(doc(db, 'publicLiveSchedule', sessionId), payload).catch(() => {});
}

export async function deletePublicLiveScheduleItem(sessionId: string): Promise<void> {
  if (!sessionId) return;
  await deleteDoc(doc(db, 'publicLiveSchedule', sessionId)).catch(() => {});
}
