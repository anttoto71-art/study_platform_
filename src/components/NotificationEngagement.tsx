import React, {useEffect, useMemo, useRef, useState} from 'react';
import {MessageSquare, Send, Shield, SmilePlus, Trash2, Users} from 'lucide-react';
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
  type NotificationComment,
  type NotificationReaction,
} from '../types';
import {formatArabicDate} from '../utils/arabic';
import {triggerPushToAdmin} from '../utils/browserNotifications';

interface NotificationEngagementProps {
  notifId: string;
  notifTitle: string;
  user: User;
  isAdmin: boolean;
  isFullAdmin: boolean;
  displayName: string;
  studentGradeId?: number | null;
  onStudentInteract?: () => void;
  showToast: (text: string, tone?: 'info' | 'success' | 'error') => void;
  defaultOpenComments?: boolean;
}

export const NotificationEngagement: React.FC<NotificationEngagementProps> = ({
  notifId,
  notifTitle,
  user,
  isAdmin,
  isFullAdmin,
  displayName,
  studentGradeId,
  onStudentInteract,
  showToast,
  defaultOpenComments = false,
}) => {
  const [reactions, setReactions] = useState<NotificationReaction[]>([]);
  const [comments, setComments] = useState<NotificationComment[]>([]);
  const [showPicker, setShowPicker] = useState(false);
  const [showReactors, setShowReactors] = useState(false);
  const [showComments, setShowComments] = useState(defaultOpenComments);
  const [commentText, setCommentText] = useState('');
  const [sendingComment, setSendingComment] = useState(false);
  const [savingReaction, setSavingReaction] = useState(false);
  const pickerRef = useRef<HTMLDivElement | null>(null);

  const canWrite = !isAdmin || isFullAdmin;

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
        limit(150),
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

  const safeName = (displayName || user.displayName || (isFullAdmin ? 'إدارة المنصة' : 'طالب'))
    .trim()
    .slice(0, 100);
  const validGradeId =
    !isAdmin && typeof studentGradeId === 'number' && isSupportedGrade(studentGradeId)
      ? studentGradeId
      : null;

  const logStudentActivity = async (params: {
    kind: 'reaction' | 'comment';
    emoji?: string;
    text?: string;
  }) => {
    if (isAdmin || !user.emailVerified) return;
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
      triggerPushToAdmin({
        title: `تعليق جديد من ${safeName}`,
        body: `${safeName}${gradeLabel} علّق على «${shortTitle}»: ${snippet}`,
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
          role: isFullAdmin ? 'admin' : 'student',
          emoji,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (validGradeId !== null) createPayload.gradeId = validGradeId;
        await setDoc(ref, createPayload);
        if (!isAdmin) {
          onStudentInteract?.();
          await logStudentActivity({kind: 'reaction', emoji}).catch(() => {});
        }
      }
    } catch (err) {
      console.error('Reaction save error:', err);
      showToast('تعذر حفظ التفاعل، حاول مرة أخرى.', 'error');
    } finally {
      setSavingReaction(false);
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
    try {
      const commentRef = doc(collection(db, 'notifications', notifId, 'comments'));
      const payload: Record<string, unknown> = {
        uid: user.uid,
        userName: safeName,
        role: isFullAdmin ? 'admin' : 'student',
        text,
        createdAt: serverTimestamp(),
      };
      if (validGradeId !== null) payload.gradeId = validGradeId;
      await setDoc(commentRef, payload);
      setCommentText('');
      if (!isAdmin) {
        onStudentInteract?.();
        await logStudentActivity({kind: 'comment', text}).catch(() => {});
      }
    } catch (err) {
      console.error('Comment save error:', err);
      showToast('تعذر إرسال التعليق، حاول مرة أخرى.', 'error');
    } finally {
      setSendingComment(false);
    }
  };

  const handleDeleteComment = async (commentId: string) => {
    try {
      await deleteDoc(doc(db, 'notifications', notifId, 'comments', commentId));
      showToast('تم حذف التعليق', 'info');
    } catch (err) {
      console.error('Delete comment error:', err);
      showToast('تعذر حذف التعليق.', 'error');
    }
  };

  return (
    <div
      className="mt-3 pt-3 border-t border-slate-200/70 dark:border-slate-800/80 space-y-2.5"
      onClick={(e) => e.stopPropagation()}
    >
      {/* Reaction & Action Bar */}
      <div className="flex flex-wrap items-center gap-1.5">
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
              title={active ? 'إزالة تفاعلك' : 'تفاعل بهذا الرمز'}
            >
              <span className="text-sm leading-none">{emoji}</span>
              <span className="tabular-nums font-mono">{count}</span>
            </button>
          );
        })}

        {canWrite && (
          <div className="relative" ref={pickerRef}>
            <button
              type="button"
              disabled={savingReaction}
              onClick={() => setShowPicker((prev) => !prev)}
              className="inline-flex items-center gap-1 rounded-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer transition-colors"
              aria-label="إضافة تفاعل"
            >
              <SmilePlus className="w-3.5 h-3.5" />
              <span>تفاعل</span>
            </button>
            {showPicker && (
              <div className="absolute right-0 bottom-full mb-1.5 z-20 flex items-center gap-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-1.5 shadow-lg">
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
                      aria-label={`تفاعل ${emoji}`}
                    >
                      {emoji}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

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
          {comments.length > 0 && (
            <span className="tabular-nums font-mono font-bold">({comments.length})</span>
          )}
        </button>

        {isAdmin && reactions.length > 0 && (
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
            <span>المتفاعلون ({reactions.length})</span>
          </button>
        )}
      </div>

      {/* Admin-only Reactor Details List */}
      {isAdmin && showReactors && sortedReactors.length > 0 && (
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 p-3 space-y-2">
          <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
            تفاصيل المتفاعلين مع هذا الإشعار ({sortedReactors.length})
          </div>
          <div className="flex flex-wrap gap-2">
            {sortedReactors.map((r) => (
              <div
                key={r.uid}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs"
              >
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
                <span className="text-[10px] text-slate-400 tabular-nums">
                  {formatArabicDate(r.updatedAt || r.createdAt)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Comments Thread */}
      {showComments && (
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-3 space-y-3">
          {comments.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400 text-center py-2">
              لا توجد تعليقات حتى الآن.
            </p>
          ) : (
            <div className="space-y-2 max-h-72 overflow-y-auto pl-1">
              {comments.map((c) => {
                const canDelete = c.uid === user.uid || isFullAdmin;
                const isAdminComment = c.role === 'admin';
                return (
                  <div
                    key={c.id}
                    className={`rounded-lg border p-2.5 text-xs space-y-1 ${
                      isAdminComment
                        ? 'border-blue-200 bg-blue-50/60 dark:border-blue-900/60 dark:bg-blue-950/30'
                        : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-bold text-slate-900 dark:text-white">
                          {c.userName}
                        </span>
                        {isAdminComment && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-[#0B57D0] px-1.5 py-0.5 text-[10px] font-bold text-white">
                            <Shield className="w-2.5 h-2.5" />
                            إدارة المنصة
                          </span>
                        )}
                        {isAdmin && !isAdminComment && c.gradeId && (
                          <span className="rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-600 dark:text-slate-300">
                            {getGradeShort(c.gradeId)}
                          </span>
                        )}
                        <span className="text-[10px] text-slate-400 tabular-nums">
                          {formatArabicDate(c.createdAt)}
                        </span>
                      </div>
                      {canDelete && (
                        <button
                          type="button"
                          onClick={() => void handleDeleteComment(c.id)}
                          className="p-1 text-slate-400 hover:text-red-600 dark:hover:text-red-400 rounded cursor-pointer shrink-0"
                          aria-label="حذف التعليق"
                          title="حذف التعليق"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                    <p className="text-slate-700 dark:text-slate-200 whitespace-pre-wrap break-words leading-relaxed">
                      {c.text}
                    </p>
                  </div>
                );
              })}
            </div>
          )}

          {canWrite && (
            <form onSubmit={(e) => void handleAddComment(e)} className="flex items-center gap-2">
              <input
                type="text"
                value={commentText}
                onChange={(e) => setCommentText(e.target.value)}
                maxLength={600}
                placeholder={isFullAdmin ? 'اكتب رد الإدارة على الإشعار...' : 'اكتب تعليقًا أو استفسارًا...'}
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
          )}
        </div>
      )}
    </div>
  );
};
