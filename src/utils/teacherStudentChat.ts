export const OPEN_TEACHER_STUDENT_CHAT_EVENT = 'open-teacher-student-chat';
export const OPEN_TEACHER_STUDENT_INBOX_EVENT = 'open-teacher-student-inbox';

export interface TeacherStudentChatTarget {
  teacherUid: string;
  teacherName: string;
  teacherPhotoURL?: string;
  teacherSubject?: string;
  studentUid: string;
  studentName: string;
  studentPhotoURL?: string;
  studentGradeId?: number;
}

export function buildTeacherStudentThreadId(teacherUid: string, studentUid: string): string {
  return `${teacherUid.trim()}__${studentUid.trim()}`;
}

export function dispatchOpenTeacherStudentChat(target: TeacherStudentChatTarget): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<TeacherStudentChatTarget>(OPEN_TEACHER_STUDENT_CHAT_EVENT, {detail: target}));
}

export function dispatchOpenTeacherStudentInbox(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(OPEN_TEACHER_STUDENT_INBOX_EVENT));
}
