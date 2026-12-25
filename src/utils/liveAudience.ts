import {getGradeShort, type LiveSession, type UserRoleTag} from '../types';
import {canStudentViewItem} from '../hooks/useStudentEnrollments';

export const MAX_CUSTOM_LIVE_INVITEES = 50;

export function getRoleShortLabel(role: UserRoleTag): string {
  switch (role) {
    case 'admin':
      return 'مدير';
    case 'viewer':
      return 'مشرف';
    case 'teacher':
      return 'معلم';
    case 'librarian':
      return 'مكتبة';
    default:
      return 'طالب';
  }
}

export function getEffectiveAudienceType(
  session: Pick<LiveSession, 'audienceType' | 'gradeId'>,
): 'all' | 'grade' | 'teachers' | 'libraries' | 'custom' {
  if (
    session.audienceType === 'teachers' ||
    session.audienceType === 'libraries' ||
    session.audienceType === 'custom' ||
    session.audienceType === 'grade' ||
    session.audienceType === 'all'
  ) {
    return session.audienceType;
  }
  return Number(session.gradeId) > 0 ? 'grade' : 'all';
}

export function getLiveSessionAudienceLabel(
  session: Pick<LiveSession, 'audienceType' | 'gradeId' | 'invitedUids' | 'invitedUsers'>,
): string {
  const type = getEffectiveAudienceType(session);
  if (type === 'teachers') return 'المعلمون';
  if (type === 'libraries') return 'المكتبات';
  if (type === 'custom') {
    const count = Array.isArray(session.invitedUsers) && session.invitedUsers.length > 0
      ? session.invitedUsers.length
      : Array.isArray(session.invitedUids)
        ? session.invitedUids.length
        : 0;
    return count > 0 ? `أشخاص محددون (${count})` : 'أشخاص محددون';
  }
  if (type === 'grade' && Number(session.gradeId) > 0) {
    return getGradeShort(Number(session.gradeId));
  }
  return 'جميع الصفوف';
}

export function getLiveSessionInvitedSummary(
  session: Pick<LiveSession, 'invitedUsers'>,
  maxPreview = 3,
): string {
  if (!Array.isArray(session.invitedUsers) || session.invitedUsers.length === 0) return '';
  const names = session.invitedUsers.slice(0, maxPreview).map((u) => `@${u.name}`);
  const rest = session.invitedUsers.length - names.length;
  return rest > 0 ? `${names.join('، ')} +${rest}` : names.join('، ');
}

export interface LiveSessionAccessContext {
  userUid: string | null;
  isAdmin: boolean;
  isTeacher: boolean;
  isLibrarian: boolean;
  isStaff: boolean;
  studentGradeId: number | null;
  approvedTeacherUids?: Set<string>;
}

export function canUserAccessLiveSession(
  session: LiveSession,
  ctx: LiveSessionAccessContext,
): boolean {
  if (ctx.isAdmin) return true;
  if (ctx.userUid && (session.createdBy === ctx.userUid || session.hostUid === ctx.userUid)) {
    return true;
  }

  const type = getEffectiveAudienceType(session);
  if (type === 'teachers') {
    return ctx.isTeacher;
  }
  if (type === 'libraries') {
    return ctx.isLibrarian;
  }
  if (type === 'custom') {
    return Boolean(
      ctx.userUid &&
        Array.isArray(session.invitedUids) &&
        session.invitedUids.includes(ctx.userUid),
    );
  }

  if (
    ctx.approvedTeacherUids &&
    !canStudentViewItem(
      {visibility: session.visibility, teacherUid: session.hostUid, createdBy: session.createdBy},
      ctx.approvedTeacherUids,
      ctx.isStaff,
    )
  ) {
    return false;
  }

  if (ctx.isTeacher || ctx.isLibrarian) return true;
  return Number(session.gradeId) === 0 || (ctx.studentGradeId !== null && Number(session.gradeId) === ctx.studentGradeId);
}
