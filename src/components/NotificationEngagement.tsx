import React, {useEffect, useMemo, useRef, useState} from 'react';
import {
  AtSign,
  Ban,
  Check,
  ChevronDown,
  ChevronUp,
  CornerUpLeft,
  MessageSquare,
  Pencil,
  Pin,
  Send,
  Shield,
  ShieldCheck,
  SmilePlus,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import type {User} from 'firebase/auth';
import {db} from '../lib/firebase';
import {
  getGradeShort,
  isSupportedGrade,
  NOTIFICATION_REACTION_EMOJIS,
  type ClassmateEntry,
  type NotificationComment,
  type NotificationReaction,
  type UserRoleTag,
} from '../types';
import {formatArabicDate} from '../utils/arabic';
import {triggerPushToAdmin, triggerPushToStudents} from '../utils/browserNotifications';
import {UserAvatar} from './UserAvatar';

interface NotificationEngagementProps {
  notifId: string;
  notifTitle: string;
  user: User;
  isAdmin: boolean;
  isFullAdmin: boolean;
  userRoleTag?: UserRoleTag;
  displayName: string;
  photoURL?: string;
  studentGradeId?: number | null;
  gradeClassmates?: ClassmateEntry[];
  isCurrentUserBlocked?: boolean;
  blockedUids?: Set<string>;
  onToggleBlockStudent?: (params: {
    uid: string;
    studentName: string;
    gradeId?: number;
    currentlyBlocked: boolean;
  }) => Promise<void>;
  onStudentInteract?: () => void;
  showToast: (text: string, tone?: 'info' | 'success' | 'error') => void;
  defaultOpenComments?: boolean;
  initialHighlightCommentId?: string | null;
}

interface ReplyTarget {
  id: string;
  uid: string;
  userName: string;
  text: string;
}

function renderTextWithMentions(text: string): React.ReactNode {
  const parts = text.split(/(@[\u0600-\u06FFa-zA-Z0-9_]+(?:\s+[\u0600-\u06FFa-zA-Z0-9_]+)?)/g);
  return parts.map((part, i) => {
    if (part.startsWith('@') && part.length > 1) {
      return (
        <span
          key={i}
          className="font-semibold text-[#0B57D0] dark:text-blue-400"
        >
          {part}
        </span>
      );
    }
    return <React.Fragment key={i}>{part}</React.Fragment>;
  });
}

interface CommentReactionsProps {
  notifId: string;
  notifTitle: string;
  comment: NotificationComment;
  user: User;
  isAdmin: boolean;
  isFullAdmin: boolean;
  userRoleTag: UserRoleTag;
  canWrite: boolean;
  safeName: string;
  safePhotoURL: string;
  validGradeId: number | null;
  isCurrentUserBlocked: boolean;
  onStudentInteract?: () => void;
  showToast: (text: string, tone?: 'info' | 'success' | 'error') => void;
}

const CommentReactions: React.FC<CommentReactionsProps> = ({
  notifId,
  notifTitle,
  comment,
  user,
  isAdmin,
  userRoleTag,
  canWrite,
  safeName,
  safePhotoURL,
  validGradeId,
  isCurrentUserBlocked,
  onStudentInteract,
  showToast,
}) => {
  const [reactions, setReactions] = useState<NotificationReaction[]>([]);
  const [showPicker, setShowPicker] = useState(false);
  const [showReactors, setShowReactors] = useState(false);
  const [saving, setSaving] = useState(false);
  const pickerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const unsub = onSnapshot(
      query(collection(db, 'notifications', notifId, 'comments', comment.id, 'reactions'), limit(150)),
      (snap) => {
        setReactions(snap.docs.map((d) => d.data() as NotificationReaction));
      },
      (err) => {
        console.error('Comment reactions listener error:', err);
      },
    );
    return unsub;
  }, [notifId, comment.id]);

  useEffect(() => {
    if (!showPicker) return;
    const handleOutside = (e: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) {
        setShowPicker(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [showPicker]);

  const myReaction = useMemo(
    () => reactions.find((r) => r.uid === user.uid) ?? null,
    [reactions, user.uid],
  );

  const reactionCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of reactions) {
      map.set(r.emoji, (map.get(r.emoji) ?? 0) + 1);
    }
    return NOTIFICATION_REACTION_EMOJIS.filter((e) => (map.get(e) ?? 0) > 0).map((emoji) => ({
      emoji,
      count: map.get(emoji) ?? 0,
    }));
  }, [reactions]);

  const logCommentReactionActivity = async (emoji: string) => {
    if (isAdmin || !user.emailVerified || isCurrentUserBlocked) return;
    const actRef = doc(collection(db, 'notificationActivity'));
    const snippet = (comment.text || '').trim().slice(0, 140);
    const payload: Record<string, unknown> = {
      notifId,
      notifTitle: (notifTitle || 'إشعار').trim().slice(0, 140),
      uid: user.uid,
      userName: safeName,
      role: 'student',
      kind: 'comment_reaction',
      emoji,
      commentId: comment.id,
      commentText: snippet,
      createdAt: serverTimestamp(),
    };
    if (validGradeId !== null) payload.gradeId = validGradeId;
    await setDoc(actRef, payload);

    const gradeLabel = validGradeId !== null ? ` (${getGradeShort(validGradeId)})` : '';
    const shortTitle = (notifTitle || 'إشعار').trim().slice(0, 50);
    triggerPushToAdmin({
      title: `تفاعل على تعليق من ${safeName}`,
      body: `${safeName}${gradeLabel} تفاعل بـ ${emoji} على تعليق في «${shortTitle}»: ${snippet.slice(0, 80)}`,
      url: '/admin?tab=notifications',
      tag: `comment-reaction-${comment.id}-${user.uid}`,
    });
  };

  const handleToggle = async (emoji: string) => {
    if (!canWrite || saving) return;
    if (!user.emailVerified) {
      showToast('يجب توثيق البريد الإلكتروني للتفاعل مع التعليقات.', 'error');
      return;
    }
    setSaving(true);
    setShowPicker(false);
    const ref = doc(db, 'notifications', notifId, 'comments', comment.id, 'reactions', user.uid);
    try {
      if (myReaction && myReaction.emoji === emoji) {
        await deleteDoc(ref);
      } else if (myReaction) {
        const updatePayload: Record<string, unknown> = {
          emoji,
          userName: safeName,
          updatedAt: serverTimestamp(),
        };
        if (safePhotoURL) updatePayload.photoURL = safePhotoURL;
        if (validGradeId !== null) updatePayload.gradeId = validGradeId;
        await updateDoc(ref, updatePayload);
        if (!isAdmin) {
          onStudentInteract?.();
          await logCommentReactionActivity(emoji).catch(() => {});
        }
      } else {
        const createPayload: Record<string, unknown> = {
          uid: user.uid,
          userName: safeName,
          role: userRoleTag,
          emoji,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (safePhotoURL) createPayload.photoURL = safePhotoURL;
        if (validGradeId !== null) createPayload.gradeId = validGradeId;
        await setDoc(ref, createPayload);
        if (!isAdmin) {
          onStudentInteract?.();
          await logCommentReactionActivity(emoji).catch(() => {});
        }
      }
    } catch (err) {
      console.error('Comment reaction save error:', err);
      showToast('تعذر حفظ التفاعل على التعليق.', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-1.5 pt-0.5">
      <div className="flex flex-wrap items-center gap-1.5">
        {canWrite && (
          <div className="relative inline-flex items-center" ref={pickerRef}>
            {myReaction ? (
              <div className="inline-flex items-center rounded-full border border-[#0B57D0] bg-blue-50 text-[#0B57D0] dark:border-blue-400 dark:bg-blue-950/50 dark:text-blue-300 overflow-hidden">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleToggle(myReaction.emoji)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-bold hover:bg-blue-100/70 dark:hover:bg-blue-900/50 cursor-pointer transition-colors"
                  title="اضغط لإزالة تفاعلك"
                  aria-label={`إزالة تفاعلك ${myReaction.emoji}`}
                >
                  <span className="text-xs leading-none">{myReaction.emoji}</span>
                  <span>أزِل</span>
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setShowPicker((prev) => !prev)}
                  className="inline-flex items-center px-1 py-0.5 border-r border-[#0B57D0]/30 dark:border-blue-400/30 hover:bg-blue-100/70 dark:hover:bg-blue-900/50 cursor-pointer"
                  title="تغيير رمز التفاعل"
                  aria-label="تغيير رمز التفاعل على التعليق"
                >
                  <ChevronDown className="w-3 h-3" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={saving}
                onClick={() => setShowPicker((prev) => !prev)}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-500 hover:text-[#0B57D0] dark:text-slate-400 dark:hover:text-blue-400 cursor-pointer"
                title="تفاعل مع التعليق"
                aria-label="تفاعل مع التعليق"
              >
                <SmilePlus className="w-3 h-3" />
                <span>تفاعل</span>
              </button>
            )}

            {showPicker && (
              <div className="absolute right-0 bottom-full mb-1 z-30 flex items-center gap-0.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-1 shadow-lg">
                {NOTIFICATION_REACTION_EMOJIS.map((emoji) => {
                  const selected = myReaction?.emoji === emoji;
                  return (
                    <button
                      key={emoji}
                      type="button"
                      onClick={() => void handleToggle(emoji)}
                      className={`h-7 w-7 rounded-lg flex items-center justify-center text-sm hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer transition-transform hover:scale-110 ${
                        selected ? 'bg-blue-50 ring-1 ring-[#0B57D0] dark:bg-blue-950/60 dark:ring-blue-400' : ''
                      }`}
                      title={selected ? 'إزالة التفاعل' : `تفاعل بـ ${emoji}`}
                    >
                      {emoji}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {reactionCounts.map(({emoji, count}) => {
          const active = myReaction?.emoji === emoji;
          return (
            <button
              key={emoji}
              type="button"
              disabled={!canWrite || saving}
              onClick={() => void handleToggle(emoji)}
              className={`inline-flex items-center gap-0.5 rounded-full border px-1.5 py-0 text-[10px] font-semibold transition-colors ${
                active
                  ? 'border-[#0B57D0] bg-blue-50 text-[#0B57D0] dark:border-blue-400 dark:bg-blue-950/50 dark:text-blue-300'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800'
              } ${canWrite ? 'cursor-pointer' : 'cursor-default'}`}
              title={active ? 'اضغط لإزالة تفاعلك' : 'تفاعل بهذا الرمز'}
            >
              <span className="leading-none">{emoji}</span>
              <span className="tabular-nums font-mono">{count}</span>
            </button>
          );
        })}

        {reactions.length > 0 && (
          <button
            type="button"
            onClick={() => setShowReactors((prev) => !prev)}
            className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-slate-500 hover:text-[#0B57D0] dark:text-slate-400 dark:hover:text-blue-400 cursor-pointer"
          >
            <span className="tabular-nums font-mono">({reactions.length})</span>
            {showReactors ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          </button>
        )}
      </div>

      {showReactors && reactions.length > 0 && (
        <div className="flex flex-wrap gap-1.5 rounded-md border border-slate-200/80 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-950/60 p-1.5">
          {reactions.map((r) => (
            <span
              key={r.uid}
              className="inline-flex items-center gap-1 rounded bg-white dark:bg-slate-900 border border-slate-200/70 dark:border-slate-800 px-1.5 py-0.5 text-[10px] text-slate-700 dark:text-slate-200"
            >
              <UserAvatar name={r.userName} photoURL={r.photoURL} size="xs" />
              <span>{r.emoji}</span>
              <span className="font-semibold">{r.userName}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
};

export const NotificationEngagement: React.FC<NotificationEngagementProps> = ({
  notifId,
  notifTitle,
  user,
  isAdmin,
  isFullAdmin,
  userRoleTag,
  displayName,
  photoURL,
  studentGradeId,
  gradeClassmates = [],
  isCurrentUserBlocked = false,
  blockedUids,
  onToggleBlockStudent,
  onStudentInteract,
  showToast,
  defaultOpenComments = false,
  initialHighlightCommentId = null,
}) => {
  const [reactions, setReactions] = useState<NotificationReaction[]>([]);
  const [comments, setComments] = useState<NotificationComment[]>([]);
  const [showPicker, setShowPicker] = useState(false);
  const [showReactors, setShowReactors] = useState(false);
  const [showComments, setShowComments] = useState(defaultOpenComments || Boolean(initialHighlightCommentId));
  const [showMentionMenu, setShowMentionMenu] = useState(false);
  const [mentionQuery, setMentionQuery] = useState('');
  const [commentText, setCommentText] = useState('');
  const [replyTarget, setReplyTarget] = useState<ReplyTarget | null>(null);
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [pinningCommentId, setPinningCommentId] = useState<string | null>(null);
  const [highlightedCommentId, setHighlightedCommentId] = useState<string | null>(null);
  const [confirmBlockUid, setConfirmBlockUid] = useState<string | null>(null);
  const [sendingComment, setSendingComment] = useState(false);
  const [savingReaction, setSavingReaction] = useState(false);
  const [togglingBlockUid, setTogglingBlockUid] = useState<string | null>(null);
  const deepLinkHandledRef = useRef<string | null>(null);

  const pickerRef = useRef<HTMLDivElement | null>(null);
  const mentionRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const commentsListRef = useRef<HTMLDivElement | null>(null);

  const resolvedRoleTag: UserRoleTag = userRoleTag ?? (isFullAdmin ? 'admin' : isAdmin ? 'viewer' : 'student');
  const isViewerOnly = isAdmin && !isFullAdmin;
  const canWrite = !isViewerOnly && (isFullAdmin || resolvedRoleTag === 'teacher' || resolvedRoleTag === 'librarian' || !isCurrentUserBlocked);

  useEffect(() => {
    const unsubReactions = onSnapshot(
      query(collection(db, 'notifications', notifId, 'reactions'), limit(200)),
      (snap) => {
        setReactions(snap.docs.map((d) => d.data() as NotificationReaction));
      },
      (err) => {
        console.error('Notification reactions listener error:', err);
      },
    );

    const unsubComments = onSnapshot(
      query(
        collection(db, 'notifications', notifId, 'comments'),
        orderBy('createdAt', 'asc'),
        limit(200),
      ),
      (snap) => {
        setComments(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<NotificationComment, 'id'>),
          })),
        );
      },
      (err) => {
        console.error('Notification comments listener error:', err);
      },
    );

    return () => {
      unsubReactions();
      unsubComments();
    };
  }, [notifId]);

  useEffect(() => {
    if (!showPicker && !showMentionMenu) return;
    const handleOutside = (e: MouseEvent) => {
      if (showPicker && pickerRef.current && !pickerRef.current.contains(e.target as Node)) {
        setShowPicker(false);
      }
      if (showMentionMenu && mentionRef.current && !mentionRef.current.contains(e.target as Node)) {
        setShowMentionMenu(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [showPicker, showMentionMenu]);

  const myReaction = useMemo(
    () => reactions.find((r) => r.uid === user.uid) ?? null,
    [reactions, user.uid],
  );

  const reactionCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of reactions) {
      map.set(r.emoji, (map.get(r.emoji) ?? 0) + 1);
    }
    return NOTIFICATION_REACTION_EMOJIS.filter((e) => (map.get(e) ?? 0) > 0).map((emoji) => ({
      emoji,
      count: map.get(emoji) ?? 0,
    }));
  }, [reactions]);

  const sortedComments = useMemo(() => {
    return [...comments].sort((a, b) => {
      if (Boolean(a.isPinned) !== Boolean(b.isPinned)) return a.isPinned ? -1 : 1;
      const am = typeof a.createdAt?.toMillis === 'function' ? a.createdAt.toMillis() : (a.createdAt?.seconds ?? 0) * 1000;
      const bm = typeof b.createdAt?.toMillis === 'function' ? b.createdAt.toMillis() : (b.createdAt?.seconds ?? 0) * 1000;
      return am - bm;
    });
  }, [comments]);

  useEffect(() => {
    if (!initialHighlightCommentId || comments.length === 0) return;
    if (deepLinkHandledRef.current === initialHighlightCommentId) return;
    if (!comments.some((c) => c.id === initialHighlightCommentId)) return;
    deepLinkHandledRef.current = initialHighlightCommentId;
    setShowComments(true);
    window.setTimeout(() => {
      const container = commentsListRef.current;
      const el = container?.querySelector(`[data-comment-id="${initialHighlightCommentId}"]`);
      if (el instanceof HTMLElement) {
        el.scrollIntoView({behavior: 'smooth', block: 'center'});
        setHighlightedCommentId(initialHighlightCommentId);
        window.setTimeout(() => {
          setHighlightedCommentId((curr) => (curr === initialHighlightCommentId ? null : curr));
        }, 2500);
      }
    }, 120);
  }, [initialHighlightCommentId, comments]);

  const sortedReactors = useMemo(() => {
    return [...reactions].sort((a, b) => {
      const am =
        typeof a.updatedAt?.toMillis === 'function'
          ? a.updatedAt.toMillis()
          : (a.updatedAt?.seconds ?? 0) * 1000;
      const bm =
        typeof b.updatedAt?.toMillis === 'function'
          ? b.updatedAt.toMillis()
          : (b.updatedAt?.seconds ?? 0) * 1000;
      return bm - am;
    });
  }, [reactions]);

  // Mentionable users:
  // - For students: ONLY students in their same grade + users who commented on this notification
  // - For admins: all classmates + users who commented on this notification
  const mentionableUsers = useMemo(() => {
    const map = new Map<
      string,
      {uid: string; name: string; photoURL?: string; role: UserRoleTag; gradeId?: number; source: 'comment' | 'classmate'}
    >();

    for (const mate of gradeClassmates) {
      if (!mate.uid || mate.uid === user.uid || !mate.displayName?.trim()) continue;
      if (!isAdmin && typeof studentGradeId === 'number' && mate.gradeId !== studentGradeId) continue;
      map.set(mate.uid, {
        uid: mate.uid,
        name: mate.displayName.trim(),
        photoURL: mate.photoURL,
        role: 'student',
        gradeId: mate.gradeId,
        source: 'classmate',
      });
    }

    for (const c of comments) {
      if (!c.uid || c.uid === user.uid || !c.userName?.trim()) continue;
      map.set(c.uid, {
        uid: c.uid,
        name: c.userName.trim(),
        photoURL: c.photoURL || map.get(c.uid)?.photoURL,
        role: c.role,
        gradeId: c.gradeId,
        source: 'comment',
      });
    }

    return Array.from(map.values()).sort((a, b) => {
      if (a.source !== b.source) return a.source === 'comment' ? -1 : 1;
      return a.name.localeCompare(b.name, 'ar');
    });
  }, [gradeClassmates, comments, user.uid, isAdmin, studentGradeId]);

  const filteredMentionUsers = useMemo(() => {
    const q = mentionQuery.trim().toLowerCase();
    if (!q) return mentionableUsers;
    return mentionableUsers.filter((m) => m.name.toLowerCase().includes(q));
  }, [mentionableUsers, mentionQuery]);

  const safeName = (displayName || user.displayName || (isFullAdmin ? 'إدارة المنصة' : 'طالب'))
    .trim()
    .slice(0, 100);
  const safePhotoURL = (photoURL || user.photoURL || '').trim().slice(0, 500);
  const validGradeId =
    !isAdmin && typeof studentGradeId === 'number' && isSupportedGrade(studentGradeId)
      ? studentGradeId
      : null;

  const logStudentActivity = async (params: {
    kind: 'reaction' | 'comment';
    emoji?: string;
    text?: string;
    replyToName?: string;
  }) => {
    if (isAdmin || !user.emailVerified || isCurrentUserBlocked) return;
    const actRef = doc(collection(db, 'notificationActivity'));
    const payload: Record<string, unknown> = {
      notifId,
      notifTitle: (notifTitle || 'إشعار').trim().slice(0, 140),
      uid: user.uid,
      userName: safeName,
      role: 'student',
      kind: params.kind,
      createdAt: serverTimestamp(),
    };
    if (validGradeId !== null) payload.gradeId = validGradeId;
    if (params.emoji) payload.emoji = params.emoji;
    if (params.text) payload.text = params.text.slice(0, 600);
    if (params.replyToName) payload.replyToName = params.replyToName.slice(0, 100);
    await setDoc(actRef, payload);

    const gradeLabel = validGradeId !== null ? ` (${getGradeShort(validGradeId)})` : '';
    const shortTitle = (notifTitle || 'إشعار').trim().slice(0, 60);
    if (params.kind === 'reaction') {
      triggerPushToAdmin({
        title: `تفاعل جديد من ${safeName}`,
        body: `${safeName}${gradeLabel} تفاعل بـ ${params.emoji} على: ${shortTitle}`,
        url: '/admin?tab=notifications',
        tag: `notif-reaction-${notifId}-${user.uid}`,
      });
    } else {
      const snippet = (params.text || '').slice(0, 100);
      const replyInfo = params.replyToName ? ` (رد على ${params.replyToName})` : '';
      triggerPushToAdmin({
        title: `تعليق جديد من ${safeName}`,
        body: `${safeName}${gradeLabel}${replyInfo} علّق على «${shortTitle}»: ${snippet}`,
        url: '/admin?tab=notifications',
        tag: `notif-comment-${actRef.id}`,
      });
    }
  };

  const handleToggleReaction = async (emoji: string) => {
    if (!canWrite || savingReaction) return;
    if (!user.emailVerified) {
      showToast('يجب توثيق البريد الإلكتروني للتفاعل مع الإشعارات.', 'error');
      return;
    }

    setSavingReaction(true);
    setShowPicker(false);
    const ref = doc(db, 'notifications', notifId, 'reactions', user.uid);

    try {
      if (myReaction && myReaction.emoji === emoji) {
        await deleteDoc(ref);
      } else if (myReaction) {
        const updatePayload: Record<string, unknown> = {
          emoji,
          userName: safeName,
          updatedAt: serverTimestamp(),
        };
        if (safePhotoURL) updatePayload.photoURL = safePhotoURL;
        if (validGradeId !== null) updatePayload.gradeId = validGradeId;
        await updateDoc(ref, updatePayload);
        if (!isAdmin) {
          onStudentInteract?.();
          await logStudentActivity({kind: 'reaction', emoji}).catch(() => {});
        }
      } else {
        const createPayload: Record<string, unknown> = {
          uid: user.uid,
          userName: safeName,
          role: resolvedRoleTag,
          emoji,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (safePhotoURL) createPayload.photoURL = safePhotoURL;
        if (validGradeId !== null) createPayload.gradeId = validGradeId;
        await setDoc(ref, createPayload);
        if (!isAdmin) {
          onStudentInteract?.();
          await logStudentActivity({kind: 'reaction', emoji}).catch(() => {});
        }
      }
    } catch (err) {
      console.error('Reaction save error:', err);
      showToast('تعذر حفظ التفاعل. قد يكون التفاعل موقوفًا لحسابك.', 'error');
    } finally {
      setSavingReaction(false);
    }
  };

  const handleInsertMention = (name: string) => {
    const clean = name.trim();
    if (!clean) return;
    setCommentText((prev) => {
      // Replace active trailing @query if present
      const replaced = prev.replace(/@[^\s@]*$/, `@${clean} `);
      if (replaced !== prev) return replaced.slice(0, 600);
      if (prev.includes(`@${clean}`)) return prev;
      const needsSpace = prev.length > 0 && !prev.endsWith(' ');
      return `${prev}${needsSpace ? ' ' : ''}@${clean} `.slice(0, 600);
    });
    setMentionQuery('');
    setShowMentionMenu(false);
    setShowComments(true);
    window.setTimeout(() => inputRef.current?.focus(), 20);
  };

  const handleStartReply = (comment: NotificationComment) => {
    if (!canWrite) return;
    setReplyTarget({
      id: comment.id,
      uid: comment.uid,
      userName: comment.userName,
      text: comment.text.slice(0, 140),
    });
    setShowComments(true);
    window.setTimeout(() => inputRef.current?.focus(), 20);
  };

  const handleScrollToComment = (targetId: string) => {
    const container = commentsListRef.current;
    if (!container) return;
    const el = container.querySelector(`[data-comment-id="${targetId}"]`);
    if (el instanceof HTMLElement) {
      el.scrollIntoView({behavior: 'smooth', block: 'center'});
      setHighlightedCommentId(targetId);
      window.setTimeout(() => {
        setHighlightedCommentId((curr) => (curr === targetId ? null : curr));
      }, 1800);
    }
  };

  const handleAddComment = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = commentText.trim().slice(0, 600);
    if (!text || !canWrite || sendingComment) return;
    if (!user.emailVerified) {
      showToast('يجب توثيق البريد الإلكتروني لإضافة تعليق.', 'error');
      return;
    }

    setSendingComment(true);
    const activeReply = replyTarget;
    try {
      const commentRef = doc(collection(db, 'notifications', notifId, 'comments'));
      const payload: Record<string, unknown> = {
        uid: user.uid,
        userName: safeName,
        role: resolvedRoleTag,
        text,
        createdAt: serverTimestamp(),
      };
      if (safePhotoURL) payload.photoURL = safePhotoURL;
      if (validGradeId !== null) payload.gradeId = validGradeId;
      if (activeReply) {
        payload.replyToId = activeReply.id;
        payload.replyToName = activeReply.userName.slice(0, 100);
        payload.replyToText = activeReply.text.slice(0, 140);
      }
      await setDoc(commentRef, payload);
      setCommentText('');
      setReplyTarget(null);
      setShowMentionMenu(false);

      // Dispatch targeted reply_mention notifications to replied author and @mentioned users
      const targets = new Map<string, {uid: string; reason: 'reply' | 'mention'}>();
      if (activeReply && activeReply.uid && activeReply.uid !== user.uid) {
        targets.set(activeReply.uid, {uid: activeReply.uid, reason: 'reply'});
      }
      for (const m of mentionableUsers) {
        if (m.uid === user.uid || m.role === 'admin' || m.role === 'viewer') continue;
        if (text.includes(`@${m.name}`) && !targets.has(m.uid)) {
          targets.set(m.uid, {uid: m.uid, reason: 'mention'});
        }
      }
      const targetList = Array.from(targets.values()).slice(0, 5);
      const shortNotifTitle = (notifTitle || 'إشعار').trim().slice(0, 60);
      for (const t of targetList) {
        const alertTitle =
          t.reason === 'reply' ? `رد جديد من ${safeName}` : `أشار إليك ${safeName} في تعليق`;
        const alertBody =
          t.reason === 'reply'
            ? `ردّ ${safeName} على تعليقك في «${shortNotifTitle}»: ${text.slice(0, 120)}`
            : `ذكرك ${safeName} في تعليق على «${shortNotifTitle}»: ${text.slice(0, 120)}`;
        void setDoc(doc(collection(db, 'notifications')), {
          target: `user_${t.uid}`,
          targetUid: t.uid,
          title: alertTitle.slice(0, 140),
          body: alertBody.slice(0, 500),
          type: 'reply_mention',
          link: `/notifications?notif=${notifId}&comment=${commentRef.id}`,
          createdBy: user.uid,
          createdAt: serverTimestamp(),
        }).catch(() => {});
        if (isFullAdmin) {
          triggerPushToStudents({
            target: 'student',
            targetUid: t.uid,
            title: alertTitle.slice(0, 120),
            body: alertBody.slice(0, 260),
            url: `/notifications?notif=${notifId}&comment=${commentRef.id}`,
            tag: `reply-${commentRef.id}-${t.uid}`,
          });
        }
      }

      if (!isAdmin) {
        onStudentInteract?.();
        await logStudentActivity({
          kind: 'comment',
          text,
          replyToName: activeReply?.userName,
        }).catch(() => {});
      }
      window.setTimeout(() => {
        commentsListRef.current?.scrollTo({
          top: commentsListRef.current.scrollHeight,
          behavior: 'smooth',
        });
      }, 60);
    } catch (err) {
      console.error('Comment save error:', err);
      showToast('تعذر إرسال التعليق. قد يكون التعليق موقوفًا لحسابك.', 'error');
    } finally {
      setSendingComment(false);
    }
  };

  const handleSaveEditComment = async (commentId: string) => {
    const clean = editingText.trim().slice(0, 600);
    if (!clean || savingEdit) return;
    setSavingEdit(true);
    try {
      await updateDoc(doc(db, 'notifications', notifId, 'comments', commentId), {
        text: clean,
        editedAt: serverTimestamp(),
      });
      setEditingCommentId(null);
      setEditingText('');
      showToast('تم تعديل التعليق بنجاح', 'success');
    } catch (err) {
      console.error('Edit comment error:', err);
      showToast('تعذر تعديل التعليق.', 'error');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleTogglePinComment = async (comment: NotificationComment) => {
    if (!isFullAdmin || pinningCommentId) return;
    setPinningCommentId(comment.id);
    try {
      const nextPinned = !Boolean(comment.isPinned);
      await updateDoc(doc(db, 'notifications', notifId, 'comments', comment.id), {
        isPinned: nextPinned,
      });
      showToast(nextPinned ? 'تم تثبيت التعليق أعلى الإشعار' : 'تم إلغاء تثبيت التعليق', 'info');
    } catch (err) {
      console.error('Pin comment error:', err);
      showToast('تعذر تحديث تثبيت التعليق.', 'error');
    } finally {
      setPinningCommentId(null);
    }
  };

  const handleDeleteComment = async (commentId: string) => {
    try {
      await deleteDoc(doc(db, 'notifications', notifId, 'comments', commentId));
      if (replyTarget?.id === commentId) setReplyTarget(null);
      if (editingCommentId === commentId) {
        setEditingCommentId(null);
        setEditingText('');
      }
      showToast('تم حذف التعليق', 'info');
    } catch (err) {
      console.error('Delete comment error:', err);
      showToast('تعذر حذف التعليق.', 'error');
    }
  };

  const handleBlockAction = async (target: {
    uid: string;
    studentName: string;
    gradeId?: number;
    currentlyBlocked: boolean;
  }) => {
    if (!isFullAdmin || !onToggleBlockStudent || togglingBlockUid) return;
    setTogglingBlockUid(target.uid);
    setConfirmBlockUid(null);
    try {
      await onToggleBlockStudent(target);
    } finally {
      setTogglingBlockUid(null);
    }
  };

  return (
    <div
      className="mt-3 pt-3 border-t border-slate-200/70 dark:border-slate-800/80 space-y-2.5"
      onClick={(e) => e.stopPropagation()}
    >
      {/* Blocked Notice for Student */}
      {!isAdmin && isCurrentUserBlocked && (
        <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200">
          <Ban className="w-3.5 h-3.5 shrink-0" />
          <span>تم إيقاف إمكانية التفاعل والتعليق لحسابك مؤقتًا من قِبل الإدارة.</span>
        </div>
      )}

      {/* Reaction & Action Bar */}
      <div className="flex flex-wrap items-center gap-1.5">
        {/* Main dynamic reaction button — transforms to user's emoji; clicking again removes it immediately */}
        {canWrite && (
          <div className="relative" ref={pickerRef}>
            {myReaction ? (
              <div className="inline-flex items-center rounded-full border border-[#0B57D0] bg-blue-50 text-[#0B57D0] dark:border-blue-400 dark:bg-blue-950/50 dark:text-blue-300 overflow-hidden">
                <button
                  type="button"
                  disabled={savingReaction}
                  onClick={() => void handleToggleReaction(myReaction.emoji)}
                  className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-bold hover:bg-blue-100/80 dark:hover:bg-blue-900/50 cursor-pointer transition-colors"
                  aria-label={`إزالة تفاعلك ${myReaction.emoji}`}
                  title="اضغط مرة أخرى لإزالة تفاعلك"
                >
                  <span className="text-sm leading-none">{myReaction.emoji}</span>
                  <span>تفاعلت</span>
                  {reactions.length > 0 && (
                    <span className="tabular-nums font-mono text-[11px] opacity-90">
                      {reactions.length}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  disabled={savingReaction}
                  onClick={() => setShowPicker((prev) => !prev)}
                  className="inline-flex items-center px-1.5 py-1 border-r border-[#0B57D0]/30 dark:border-blue-400/30 hover:bg-blue-100/80 dark:hover:bg-blue-900/50 cursor-pointer transition-colors"
                  aria-label="تغيير رمز التفاعل"
                  title="تغيير رمز التفاعل"
                >
                  <ChevronDown className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={savingReaction}
                onClick={() => setShowPicker((prev) => !prev)}
                className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 px-3 py-1 text-xs font-semibold cursor-pointer transition-colors"
                aria-label="إضافة تفاعل"
                title="إضافة تفاعل"
              >
                <SmilePlus className="w-3.5 h-3.5" />
                <span>تفاعل</span>
                {reactions.length > 0 && (
                  <span className="tabular-nums font-mono text-[11px] text-slate-500 dark:text-slate-400">
                    ({reactions.length})
                  </span>
                )}
              </button>
            )}

            {showPicker && (
              <div className="absolute right-0 bottom-full mb-1.5 z-30 flex items-center gap-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-1.5 shadow-lg">
                {NOTIFICATION_REACTION_EMOJIS.map((emoji) => {
                  const selected = myReaction?.emoji === emoji;
                  return (
                    <button
                      key={emoji}
                      type="button"
                      onClick={() => void handleToggleReaction(emoji)}
                      className={`h-8 w-8 rounded-lg flex items-center justify-center text-base hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer transition-transform hover:scale-110 ${
                        selected ? 'bg-blue-50 ring-1 ring-[#0B57D0] dark:bg-blue-950/60 dark:ring-blue-400' : ''
                      }`}
                      aria-label={selected ? `إزالة ${emoji}` : `تفاعل ${emoji}`}
                      title={selected ? 'اضغط مرة أخرى لإزالة التفاعل' : 'تفاعل'}
                    >
                      {emoji}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Active emoji summary chips (clicking your own removes it; clicking another switches) */}
        {reactionCounts.map(({emoji, count}) => {
          const active = myReaction?.emoji === emoji;
          return (
            <button
              key={emoji}
              type="button"
              disabled={!canWrite || savingReaction}
              onClick={() => void handleToggleReaction(emoji)}
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold transition-colors ${
                active
                  ? 'border-[#0B57D0] bg-blue-50 text-[#0B57D0] dark:border-blue-400 dark:bg-blue-950/50 dark:text-blue-300'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800'
              } ${canWrite ? 'cursor-pointer' : 'cursor-default opacity-90'}`}
              title={active ? 'اضغط لإزالة تفاعلك' : 'تفاعل بهذا الرمز'}
            >
              <span className="text-sm leading-none">{emoji}</span>
              <span className="tabular-nums font-mono">{count}</span>
            </button>
          );
        })}

        {/* Total reactors list toggle — visible to ALL students and admins */}
        {reactions.length > 0 && (
          <button
            type="button"
            onClick={() => setShowReactors((prev) => !prev)}
            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium cursor-pointer transition-colors ${
              showReactors
                ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
                : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            <span>المتفاعلون</span>
            <span className="tabular-nums font-mono font-bold">({reactions.length})</span>
            {showReactors ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        )}

        {/* Comments toggle button with arrow icon next to label */}
        <button
          type="button"
          onClick={() => setShowComments((prev) => !prev)}
          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium cursor-pointer transition-colors ${
            showComments
              ? 'border-[#0B57D0]/40 bg-blue-50/70 text-[#0B57D0] dark:border-blue-500/40 dark:bg-blue-950/30 dark:text-blue-300'
              : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
          }`}
        >
          <MessageSquare className="w-3.5 h-3.5" />
          <span>التعليقات</span>
          <span className="tabular-nums font-mono font-bold">({comments.length})</span>
          {showComments ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </button>
      </div>

      {/* Reactor Breakdown List — visible to ALL students and admins */}
      {showReactors && sortedReactors.length > 0 && (
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 p-3 space-y-2">
          <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
            قائمة المتفاعلين ({sortedReactors.length})
          </div>
          <div className="max-h-48 overflow-y-auto flex flex-wrap gap-2 pl-1">
            {sortedReactors.map((r) => {
              const isBlocked = Boolean(blockedUids?.has(r.uid));
              const isConfirming = confirmBlockUid === `r_${r.uid}`;
              return (
                <div
                  key={r.uid}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs ${
                    isBlocked
                      ? 'border-red-200 bg-red-50/70 dark:border-red-900/60 dark:bg-red-950/30'
                      : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900'
                  }`}
                >
                  <UserAvatar name={r.userName} photoURL={r.photoURL} size="xs" />
                  <span className="text-sm leading-none">{r.emoji}</span>
                  <span className="font-semibold text-slate-900 dark:text-white">{r.userName}</span>
                  {r.role === 'admin' ? (
                    <span className="rounded bg-blue-50 dark:bg-blue-950/50 px-1.5 py-0.5 text-[10px] font-bold text-[#0B57D0] dark:text-blue-300">
                      الإدارة
                    </span>
                  ) : r.gradeId ? (
                    <span className="rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-600 dark:text-slate-300">
                      {getGradeShort(r.gradeId)}
                    </span>
                  ) : null}
                  {isBlocked && (
                    <span className="rounded bg-red-100 dark:bg-red-900/50 px-1.5 py-0.5 text-[10px] font-bold text-red-700 dark:text-red-300">
                      محجوب
                    </span>
                  )}
                  <span className="text-[10px] text-slate-400 tabular-nums">
                    {formatArabicDate(r.updatedAt || r.createdAt)}
                  </span>
                  {isFullAdmin && r.role === 'student' && onToggleBlockStudent && (
                    isConfirming ? (
                      <span className="inline-flex items-center gap-1 mr-1">
                        <button
                          type="button"
                          disabled={togglingBlockUid === r.uid}
                          onClick={() =>
                            void handleBlockAction({
                              uid: r.uid,
                              studentName: r.userName,
                              gradeId: r.gradeId,
                              currentlyBlocked: isBlocked,
                            })
                          }
                          className="rounded bg-red-600 px-1.5 py-0.5 text-[10px] font-semibold text-white cursor-pointer"
                        >
                          تأكيد
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmBlockUid(null)}
                          className="rounded border border-slate-300 dark:border-slate-700 px-1 py-0.5 text-[10px] cursor-pointer"
                        >
                          لا
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={togglingBlockUid === r.uid}
                        onClick={() => {
                          if (isBlocked) {
                            void handleBlockAction({
                              uid: r.uid,
                              studentName: r.userName,
                              gradeId: r.gradeId,
                              currentlyBlocked: true,
                            });
                          } else {
                            setConfirmBlockUid(`r_${r.uid}`);
                          }
                        }}
                        className={`p-1 rounded cursor-pointer ${
                          isBlocked
                            ? 'text-emerald-700 hover:bg-emerald-100 dark:text-emerald-400 dark:hover:bg-emerald-950/50'
                            : 'text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:text-red-400 dark:hover:bg-red-950/40'
                        }`}
                        title={isBlocked ? 'إلغاء حجب الطالب' : 'حجب الطالب من التفاعل والتعليق'}
                        aria-label={isBlocked ? 'إلغاء حجب الطالب' : 'حجب الطالب'}
                      >
                        {isBlocked ? <ShieldCheck className="w-3.5 h-3.5" /> : <Ban className="w-3.5 h-3.5" />}
                      </button>
                    )
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Scrollable Comments Thread */}
      {showComments && (
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-3 space-y-3">
          {comments.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400 text-center py-3">
              لا توجد تعليقات حتى الآن. كن أول من يعلّق!
            </p>
          ) : (
            <div
              ref={commentsListRef}
              className="space-y-2 max-h-80 overflow-y-auto pl-1 scroll-smooth"
            >
              {sortedComments.map((c) => {
                const canDelete = c.uid === user.uid || isFullAdmin;
                const canEdit = canWrite && (c.uid === user.uid || isFullAdmin);
                const isAdminComment = c.role === 'admin';
                const isAuthorBlocked = Boolean(blockedUids?.has(c.uid));
                const isConfirmingBlock = confirmBlockUid === `c_${c.id}`;
                const isHighlighted = highlightedCommentId === c.id;
                const isEditing = editingCommentId === c.id;
                return (
                  <div
                    key={c.id}
                    data-comment-id={c.id}
                    className={`rounded-lg border p-2.5 text-xs space-y-1.5 transition-all ${
                      isHighlighted
                        ? 'ring-2 ring-[#0B57D0] border-[#0B57D0] bg-blue-50/90 dark:bg-blue-950/50'
                        : c.isPinned
                          ? 'border-[#0B57D0]/50 bg-blue-50/80 dark:border-blue-600/50 dark:bg-blue-950/35'
                          : isAdminComment
                            ? 'border-blue-200 bg-blue-50/60 dark:border-blue-900/60 dark:bg-blue-950/30'
                            : isAuthorBlocked
                              ? 'border-red-200 bg-red-50/50 dark:border-red-900/60 dark:bg-red-950/20'
                              : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {c.isPinned && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-amber-100 dark:bg-amber-900/50 px-1.5 py-0.5 text-[10px] font-bold text-amber-800 dark:text-amber-300">
                            <Pin className="w-2.5 h-2.5" />
                            مثبّت
                          </span>
                        )}
                        <UserAvatar name={c.userName} photoURL={c.photoURL} size="sm" />
                        <span className="font-bold text-slate-900 dark:text-white">
                          {c.userName}
                        </span>
                        {isAdminComment && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-[#0B57D0] px-1.5 py-0.5 text-[10px] font-bold text-white">
                            <Shield className="w-2.5 h-2.5" />
                            إدارة المنصة
                          </span>
                        )}
                        {!isAdminComment && c.gradeId && (
                          <span className="rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-600 dark:text-slate-300">
                            {getGradeShort(c.gradeId)}
                          </span>
                        )}
                        {isAdmin && isAuthorBlocked && (
                          <span className="rounded bg-red-100 dark:bg-red-900/50 px-1.5 py-0.5 text-[10px] font-bold text-red-700 dark:text-red-300">
                            محجوب
                          </span>
                        )}
                        <span className="text-[10px] text-slate-400 tabular-nums">
                          {formatArabicDate(c.createdAt)}
                        </span>
                        {c.editedAt && (
                          <span className="text-[10px] text-slate-400 italic">(تم التعديل)</span>
                        )}
                      </div>

                      <div className="flex items-center gap-0.5 shrink-0">
                        {isFullAdmin && c.role === 'student' && onToggleBlockStudent && (
                          isConfirmingBlock ? (
                            <span className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                disabled={togglingBlockUid === c.uid}
                                onClick={() =>
                                  void handleBlockAction({
                                    uid: c.uid,
                                    studentName: c.userName,
                                    gradeId: c.gradeId,
                                    currentlyBlocked: isAuthorBlocked,
                                  })
                                }
                                className="rounded bg-red-600 px-1.5 py-0.5 text-[10px] font-semibold text-white cursor-pointer"
                              >
                                تأكيد الحجب
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmBlockUid(null)}
                                className="rounded border border-slate-300 dark:border-slate-700 px-1 py-0.5 text-[10px] cursor-pointer"
                              >
                                إلغاء
                              </button>
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={togglingBlockUid === c.uid}
                              onClick={() => {
                                if (isAuthorBlocked) {
                                  void handleBlockAction({
                                    uid: c.uid,
                                    studentName: c.userName,
                                    gradeId: c.gradeId,
                                    currentlyBlocked: true,
                                  });
                                } else {
                                  setConfirmBlockUid(`c_${c.id}`);
                                }
                              }}
                              className={`p-1 rounded cursor-pointer ${
                                isAuthorBlocked
                                  ? 'text-emerald-700 hover:bg-emerald-100 dark:text-emerald-400 dark:hover:bg-emerald-950/50'
                                  : 'text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:text-red-400 dark:hover:bg-red-950/40'
                              }`}
                              title={isAuthorBlocked ? 'إلغاء حجب الطالب' : 'حجب الطالب من التفاعل والتعليق'}
                              aria-label={isAuthorBlocked ? 'إلغاء حجب الطالب' : 'حجب الطالب'}
                            >
                              {isAuthorBlocked ? (
                                <ShieldCheck className="w-3.5 h-3.5" />
                              ) : (
                                <Ban className="w-3.5 h-3.5" />
                              )}
                            </button>
                          )
                        )}
                        {isFullAdmin && (
                          <button
                            type="button"
                            disabled={pinningCommentId === c.id}
                            onClick={() => void handleTogglePinComment(c)}
                            className={`p-1 rounded cursor-pointer ${
                              c.isPinned
                                ? 'text-amber-600 hover:bg-amber-100 dark:text-amber-400 dark:hover:bg-amber-950/50'
                                : 'text-slate-400 hover:text-amber-600 hover:bg-amber-50 dark:hover:text-amber-400 dark:hover:bg-amber-950/40'
                            }`}
                            aria-label={c.isPinned ? 'إلغاء التثبيت' : 'تثبيت التعليق'}
                            title={c.isPinned ? 'إلغاء تثبيت التعليق' : 'تثبيت التعليق في الأعلى'}
                          >
                            <Pin className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {canEdit && !isEditing && (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingCommentId(c.id);
                              setEditingText(c.text);
                            }}
                            className="p-1 text-slate-400 hover:text-[#0B57D0] dark:hover:text-blue-400 rounded cursor-pointer"
                            aria-label="تعديل التعليق"
                            title="تعديل التعليق"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {canDelete && (
                          <button
                            type="button"
                            onClick={() => void handleDeleteComment(c.id)}
                            className="p-1 text-slate-400 hover:text-red-600 dark:hover:text-red-400 rounded cursor-pointer"
                            aria-label="حذف التعليق"
                            title="حذف التعليق"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Quoted Reply Target (clickable to jump to parent comment) */}
                    {c.replyToName && (
                      <button
                        type="button"
                        onClick={() => {
                          if (c.replyToId) handleScrollToComment(c.replyToId);
                        }}
                        className="w-full text-right rounded-md border-r-2 border-[#0B57D0] bg-slate-100/90 dark:bg-slate-800/80 px-2.5 py-1.5 text-[11px] text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer transition-colors"
                      >
                        <span className="font-bold text-[#0B57D0] dark:text-blue-400">
                          رد على {c.replyToName}
                        </span>
                        {c.replyToText && (
                          <span className="block truncate opacity-80">{c.replyToText}</span>
                        )}
                      </button>
                    )}

                    {isEditing ? (
                      <div className="flex items-center gap-1.5 pt-1">
                        <input
                          type="text"
                          value={editingText}
                          onChange={(e) => setEditingText(e.target.value)}
                          maxLength={600}
                          autoFocus
                          className="flex-1 rounded-lg border border-[#0B57D0] bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-white focus:outline-none"
                        />
                        <button
                          type="button"
                          disabled={savingEdit || !editingText.trim()}
                          onClick={() => void handleSaveEditComment(c.id)}
                          className="inline-flex items-center gap-1 rounded-lg bg-[#0B57D0] px-2.5 py-1.5 text-[11px] font-semibold text-white cursor-pointer disabled:opacity-50"
                        >
                          <Check className="w-3 h-3" />
                          حفظ
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingCommentId(null);
                            setEditingText('');
                          }}
                          className="rounded-lg border border-slate-300 dark:border-slate-700 px-2 py-1.5 text-[11px] cursor-pointer"
                        >
                          إلغاء
                        </button>
                      </div>
                    ) : (
                      <p className="text-slate-700 dark:text-slate-200 whitespace-pre-wrap break-words leading-relaxed">
                        {renderTextWithMentions(c.text)}
                      </p>
                    )}

                    {/* Comment Reactions + Reply & Mention Actions on each comment */}
                    <div className="space-y-1.5 pt-0.5">
                      <CommentReactions
                        notifId={notifId}
                        notifTitle={notifTitle}
                        comment={c}
                        user={user}
                        isAdmin={isAdmin}
                        isFullAdmin={isFullAdmin}
                        userRoleTag={resolvedRoleTag}
                        canWrite={canWrite}
                        safeName={safeName}
                        safePhotoURL={safePhotoURL}
                        validGradeId={validGradeId}
                        isCurrentUserBlocked={isCurrentUserBlocked}
                        onStudentInteract={onStudentInteract}
                        showToast={showToast}
                      />

                      {canWrite && (
                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            onClick={() => handleStartReply(c)}
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-500 hover:text-[#0B57D0] dark:text-slate-400 dark:hover:text-blue-400 cursor-pointer"
                          >
                            <CornerUpLeft className="w-3 h-3" />
                            <span>رد</span>
                          </button>
                          {c.uid !== user.uid && (
                            <button
                              type="button"
                              onClick={() => handleInsertMention(c.userName)}
                              className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-500 hover:text-[#0B57D0] dark:text-slate-400 dark:hover:text-blue-400 cursor-pointer"
                            >
                              <AtSign className="w-3 h-3" />
                              <span>إشارة</span>
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Composer */}
          {canWrite && (
            <div className="space-y-2">
              {replyTarget && (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-blue-200 bg-blue-50/80 dark:border-blue-900/60 dark:bg-blue-950/40 px-2.5 py-1.5 text-[11px]">
                  <div className="min-w-0">
                    <span className="font-bold text-[#0B57D0] dark:text-blue-300">
                      جاري الرد على {replyTarget.userName}:{' '}
                    </span>
                    <span className="text-slate-600 dark:text-slate-300 truncate">
                      {replyTarget.text}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setReplyTarget(null)}
                    className="p-0.5 text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer shrink-0"
                    aria-label="إلغاء الرد"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              <form onSubmit={(e) => void handleAddComment(e)} className="flex items-center gap-1.5">
                <div className="relative" ref={mentionRef}>
                  <button
                    type="button"
                    onClick={() => {
                      setMentionQuery('');
                      setShowMentionMenu((prev) => !prev);
                    }}
                    className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
                    title="الإشارة إلى زميل (@)"
                    aria-label="الإشارة إلى زميل"
                  >
                    <AtSign className="w-3.5 h-3.5" />
                  </button>
                  {showMentionMenu && (
                    <div className="absolute right-0 bottom-full mb-1.5 z-30 w-60 max-h-56 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-1 shadow-lg">
                      <div className="px-2 py-1 text-[10px] font-bold text-slate-400">
                        {isAdmin ? 'إشارة إلى طالب أو مشارك' : 'زملاء صفّك والمعلّقون على الإشعار'}
                      </div>
                      {filteredMentionUsers.length === 0 ? (
                        <div className="px-2 py-2 text-[11px] text-slate-500 dark:text-slate-400 text-center">
                          لا يوجد طلاب مطابقون حاليًا
                        </div>
                      ) : (
                        filteredMentionUsers.map((m) => (
                          <button
                            key={m.uid}
                            type="button"
                            onClick={() => handleInsertMention(m.name)}
                            className="w-full flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-right text-xs text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            <span className="flex items-center gap-1.5 min-w-0">
                              <UserAvatar name={m.name} photoURL={m.photoURL} size="xs" />
                              <span className="truncate font-medium">{m.name}</span>
                            </span>
                            {m.role === 'admin' ? (
                              <span className="text-[10px] text-[#0B57D0] dark:text-blue-400 shrink-0">
                                الإدارة
                              </span>
                            ) : m.source === 'comment' ? (
                              <span className="text-[10px] text-emerald-700 dark:text-emerald-400 shrink-0">
                                معلّق
                              </span>
                            ) : m.gradeId ? (
                              <span className="text-[10px] text-slate-400 shrink-0">
                                {getGradeShort(m.gradeId)}
                              </span>
                            ) : null}
                          </button>
                        ))
                      )}
                    </div>
                  )}
                </div>

                <input
                  ref={inputRef}
                  type="text"
                  value={commentText}
                  onChange={(e) => {
                    const val = e.target.value;
                    setCommentText(val);
                    const match = val.match(/(?:^|\s)@([^\s@]*)$/);
                    if (match) {
                      setMentionQuery(match[1] || '');
                      setShowMentionMenu(true);
                    } else if (showMentionMenu) {
                      setMentionQuery('');
                      setShowMentionMenu(false);
                    }
                  }}
                  maxLength={600}
                  placeholder={
                    replyTarget
                      ? `اكتب ردك على ${replyTarget.userName}...`
                      : isFullAdmin
                        ? 'اكتب رد الإدارة على الإشعار...'
                        : 'اكتب تعليقًا أو استخدم @ للإشارة لزميل...'
                  }
                  className="flex-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#0B57D0]/30"
                />
                <button
                  type="submit"
                  disabled={sendingComment || !commentText.trim()}
                  className="inline-flex items-center gap-1 rounded-lg bg-[#0B57D0] px-3 py-2 text-xs font-semibold text-white hover:bg-[#0842A0] disabled:opacity-50 cursor-pointer shrink-0"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>{sendingComment ? '...' : 'إرسال'}</span>
                </button>
              </form>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
