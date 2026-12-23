export interface DirectChatTarget {
  uid: string;
  name: string;
  email?: string;
  photoURL?: string;
  gradeId?: number;
  roleLabel?: string;
}

export const OPEN_ADMIN_DIRECT_CHAT_EVENT = 'open-admin-direct-chat';

export function openAdminDirectChat(target: DirectChatTarget): void {
  if (!target.uid || typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<DirectChatTarget>(OPEN_ADMIN_DIRECT_CHAT_EVENT, {detail: target}),
  );
}
