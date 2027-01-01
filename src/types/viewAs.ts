import type {User} from 'firebase/auth';
import {
  getGradeShort,
  type AdminMember,
  type StudentProfile,
} from '../types';

export type ViewAsTarget =
  | {kind: 'existing_teacher'; uid: string; member: AdminMember}
  | {kind: 'new_teacher'; uid: string; member: AdminMember}
  | {kind: 'existing_student'; uid: string; student: StudentProfile}
  | {kind: 'new_student'; uid: string; student: StudentProfile}
  | {kind: 'existing_librarian'; uid: string; member: AdminMember}
  | {kind: 'new_librarian'; uid: string; member: AdminMember}
  | {kind: 'guest'};

const VIEW_AS_STORAGE_KEY = 'study_admin_view_as_v1';

export function isViewAsSandbox(target: ViewAsTarget | null): boolean {
  if (!target) return false;
  return (
    target.kind === 'guest' ||
    target.kind === 'new_teacher' ||
    target.kind === 'new_student' ||
    target.kind === 'new_librarian'
  );
}

export function isViewAsExisting(target: ViewAsTarget | null): boolean {
  if (!target) return false;
  return (
    target.kind === 'existing_teacher' ||
    target.kind === 'existing_student' ||
    target.kind === 'existing_librarian'
  );
}

export function getViewAsTargetUid(target: ViewAsTarget | null): string | null {
  if (!target || target.kind === 'guest') return null;
  return target.uid;
}

export function getViewAsDefaultRoute(target: ViewAsTarget): string {
  switch (target.kind) {
    case 'existing_teacher':
    case 'new_teacher':
      return '/admin?tab=teacher_home';
    case 'existing_librarian':
    case 'new_librarian':
      return '/admin?tab=print';
    case 'existing_student':
    case 'new_student':
    case 'guest':
    default:
      return '/';
  }
}

export function getViewAsLabel(target: ViewAsTarget): {roleLabel: string; nameLabel: string} {
  switch (target.kind) {
    case 'existing_teacher':
      return {roleLabel: 'معلم فعلي', nameLabel: target.member.displayName || 'معلم'};
    case 'new_teacher':
      return {roleLabel: 'معلم جديد (محاكاة)', nameLabel: target.member.displayName || 'معلم تجريبي'};
    case 'existing_student':
      return {
        roleLabel: `طالب فعلي · ${getGradeShort(target.student.gradeId)}`,
        nameLabel: target.student.displayName || 'طالب',
      };
    case 'new_student':
      return {
        roleLabel: `طالب جديد · ${getGradeShort(target.student.gradeId)}`,
        nameLabel: target.student.displayName || 'طالب تجريبي',
      };
    case 'existing_librarian':
      return {roleLabel: 'مكتبة فعلية', nameLabel: target.member.displayName || 'مكتبة'};
    case 'new_librarian':
      return {roleLabel: 'مكتبة جديدة (محاكاة)', nameLabel: target.member.displayName || 'مكتبة تجريبية'};
    case 'guest':
      return {roleLabel: 'زائر', nameLabel: 'بدون تسجيل دخول'};
  }
}

export function readStoredViewAs(): ViewAsTarget | null {
  try {
    const raw = sessionStorage.getItem(VIEW_AS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ViewAsTarget;
    if (!parsed || typeof parsed !== 'object' || typeof parsed.kind !== 'string') return null;
    if (parsed.kind === 'guest') return {kind: 'guest'};
    if (
      (parsed.kind === 'existing_teacher' ||
        parsed.kind === 'new_teacher' ||
        parsed.kind === 'existing_librarian' ||
        parsed.kind === 'new_librarian') &&
      typeof parsed.uid === 'string' &&
      parsed.member &&
      typeof parsed.member === 'object'
    ) {
      return parsed;
    }
    if (
      (parsed.kind === 'existing_student' || parsed.kind === 'new_student') &&
      typeof parsed.uid === 'string' &&
      parsed.student &&
      typeof parsed.student === 'object'
    ) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function writeStoredViewAs(target: ViewAsTarget | null): void {
  try {
    if (!target) {
      sessionStorage.removeItem(VIEW_AS_STORAGE_KEY);
      return;
    }
    sessionStorage.setItem(VIEW_AS_STORAGE_KEY, JSON.stringify(target));
  } catch {
    // ignore storage errors
  }
}

export function buildSimulatedFirebaseUser(target: ViewAsTarget, realUser: User): User | null {
  if (target.kind === 'guest') return null;

  let displayName = '';
  let email = '';
  let photoURL = '';
  if (
    target.kind === 'existing_teacher' ||
    target.kind === 'new_teacher' ||
    target.kind === 'existing_librarian' ||
    target.kind === 'new_librarian'
  ) {
    displayName = target.member.displayName || '';
    email = target.member.email || 'preview@local.invalid';
    photoURL = target.member.photoURL || '';
  } else {
    displayName = target.student.displayName || '';
    email = target.student.email || 'preview@local.invalid';
    photoURL = target.student.photoURL || '';
  }

  return {
    uid: target.uid,
    displayName,
    email,
    photoURL,
    emailVerified: true,
    isAnonymous: false,
    providerData: realUser.providerData,
    metadata: realUser.metadata,
    getIdToken: (forceRefresh?: boolean) => realUser.getIdToken(forceRefresh),
    getIdTokenResult: (forceRefresh?: boolean) => realUser.getIdTokenResult(forceRefresh),
    reload: async () => {},
    toJSON: () => ({uid: target.uid, displayName, email, photoURL}),
    delete: async () => {},
    phoneNumber: null,
    providerId: 'google.com',
    refreshToken: '',
    tenantId: null,
  } as unknown as User;
}
