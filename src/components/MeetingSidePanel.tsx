import React, {useEffect, useMemo, useRef, useState} from 'react';
import {Hand, MessageSquare, Mic, MicOff, Send, ShieldCheck, Trash2, Users, X} from 'lucide-react';
import {type LiveChatMessage, type LiveRaisedHand} from '../types';
import {formatArabicDate} from '../utils/arabic';

export type MeetingPanelTab = 'chat' | 'hands' | 'participants' | null;
export type MeetingParticipantRole = 'admin' | 'teacher' | 'host' | 'student';

export interface MeetingParticipant {
  id: string;
  name: string;
  role: MeetingParticipantRole;
  isHost?: boolean;
  isLocal?: boolean;
  avatarUrl?: string;
  isMuted?: boolean;
  isSpeaking?: boolean;
  isHandRaised?: boolean;
}

export interface MeetingSidePanelProps {
  activeTab: MeetingPanelTab;
  onClose: () => void;
  onSwitchTab: (tab: 'chat' | 'hands' | 'participants') => void;
  userUid: string | null;
  canControl: boolean;
  // Participants
  participants?: MeetingParticipant[];
  // Chat
  chatMessages: LiveChatMessage[];
  chatError?: string | null;
  chatInput: string;
  onChatInputChange: (val: string) => void;
  onSendChat: (e?: React.FormEvent) => void;
  sendingChat: boolean;
  onDeleteChat: (msg: LiveChatMessage) => void;
  unreadChatCount: number;
  // Raised hands
  raisedHands: LiveRaisedHand[];
  myHandRaised: boolean;
  togglingHand: boolean;
  onToggleRaiseHand: () => void;
  onLowerHand: (targetUid: string) => void;
}

const getRoleInfo = (p: MeetingParticipant): {label: string; cls: string; isStaffOrHost: boolean} => {
  if (p.role === 'admin') {
    return {
      label: p.isHost ? 'إدارة · مضيف' : 'إدارة',
      cls: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/35',
      isStaffOrHost: true,
    };
  }
  if (p.role === 'teacher') {
    return {
      label: p.isHost ? 'معلم · مضيف' : 'معلم',
      cls: 'bg-blue-500/20 text-blue-300 border-blue-500/35',
      isStaffOrHost: true,
    };
  }
  if (p.isHost || p.role === 'host') {
    return {
      label: 'مضيف',
      cls: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/35',
      isStaffOrHost: true,
    };
  }
  return {
    label: 'طالب',
    cls: 'bg-slate-700/70 text-slate-300 border-slate-600/70',
    isStaffOrHost: false,
  };
};

const ParticipantAvatar: React.FC<{name: string; avatarUrl?: string; isSpeaking?: boolean; isHost?: boolean}> = ({
  name,
  avatarUrl,
  isSpeaking,
  isHost,
}) => {
  const [imgFailed, setImgFailed] = useState(false);
  const initial = name.trim().charAt(0) || 'م';
  const showImg = Boolean(avatarUrl && !imgFailed);

  return (
    <div
      className={`relative h-9 w-9 shrink-0 rounded-full overflow-hidden flex items-center justify-center text-xs font-extrabold border ${
        isSpeaking
          ? 'border-emerald-400 ring-2 ring-emerald-400/40'
          : isHost
            ? 'border-blue-400/70'
            : 'border-slate-600'
      } ${showImg ? 'bg-slate-800' : isHost ? 'bg-blue-600/30 text-blue-100' : 'bg-slate-700 text-white'}`}
    >
      {showImg ? (
        <img
          src={avatarUrl}
          alt={name}
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className="h-full w-full object-cover"
        />
      ) : (
        <span>{initial}</span>
      )}
    </div>
  );
};

export const MeetingSidePanel: React.FC<MeetingSidePanelProps> = ({
  activeTab,
  onClose,
  onSwitchTab,
  userUid,
  canControl,
  participants = [],
  chatMessages,
  chatError,
  chatInput,
  onChatInputChange,
  onSendChat,
  sendingChat,
  onDeleteChat,
  unreadChatCount,
  raisedHands,
  myHandRaised,
  togglingHand,
  onToggleRaiseHand,
  onLowerHand,
}) => {
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const sortedParticipants = useMemo(() => {
    const rank = (p: MeetingParticipant) => {
      if (p.isHost || p.role === 'host') return 0;
      if (p.role === 'admin') return 1;
      if (p.role === 'teacher') return 2;
      if (p.isHandRaised) return 3;
      if (p.isLocal) return 4;
      return 5;
    };
    return [...participants].sort((a, b) => {
      const ra = rank(a);
      const rb = rank(b);
      if (ra !== rb) return ra - rb;
      if (a.isLocal && !b.isLocal) return -1;
      if (!a.isLocal && b.isLocal) return 1;
      return a.name.localeCompare(b.name, 'ar');
    });
  }, [participants]);

  useEffect(() => {
    if (activeTab !== 'chat') return;
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [activeTab, chatMessages.length]);

  if (!activeTab) return null;

  return (
    <>
      {/* Mobile backdrop inside meeting frame */}
      <div
        className="md:hidden absolute inset-0 z-20 bg-black/55 backdrop-blur-[1px]"
        onClick={onClose}
        aria-hidden="true"
      />

      <aside
        aria-label={
          activeTab === 'chat'
            ? 'شات الميتنج'
            : activeTab === 'hands'
              ? 'طابور رفع اليد'
              : 'المشاركون في الحصة'
        }
        className="absolute inset-y-0 left-0 z-30 w-[88%] max-w-[340px] md:static md:w-80 lg:w-[340px] md:shrink-0 h-full flex flex-col bg-slate-900 border-r border-slate-700/80 text-white shadow-2xl md:shadow-none min-h-0"
      >
        {/* Panel Header with quick tabs */}
        <div className="flex items-center justify-between gap-1.5 px-2.5 py-2 border-b border-slate-800 bg-slate-950/60 shrink-0">
          <div className="flex items-center gap-1 min-w-0">
            <button
              type="button"
              onClick={() => onSwitchTab('participants')}
              className={`inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[11px] font-bold transition-colors cursor-pointer shrink-0 ${
                activeTab === 'participants'
                  ? 'bg-emerald-600 text-white'
                  : 'text-slate-300 hover:bg-slate-800'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              <span>الأشخاص</span>
              <span
                className={`inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-bold font-mono ${
                  activeTab === 'participants' ? 'bg-black/25 text-white' : 'bg-slate-800 text-slate-300'
                }`}
              >
                {participants.length}
              </span>
            </button>

            <button
              type="button"
              onClick={() => onSwitchTab('chat')}
              className={`inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[11px] font-bold transition-colors cursor-pointer shrink-0 ${
                activeTab === 'chat'
                  ? 'bg-[#0B57D0] text-white'
                  : 'text-slate-300 hover:bg-slate-800'
              }`}
            >
              <MessageSquare className="w-3.5 h-3.5" />
              <span>الشات</span>
              {activeTab !== 'chat' && unreadChatCount > 0 && (
                <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-bold font-mono text-white">
                  {unreadChatCount > 99 ? '99+' : unreadChatCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => onSwitchTab('hands')}
              className={`inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[11px] font-bold transition-colors cursor-pointer shrink-0 ${
                activeTab === 'hands'
                  ? 'bg-amber-500 text-slate-950'
                  : 'text-slate-300 hover:bg-slate-800'
              }`}
            >
              <Hand className="w-3.5 h-3.5" />
              <span>رفع اليد</span>
              {raisedHands.length > 0 && (
                <span
                  className={`inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-bold font-mono ${
                    activeTab === 'hands' ? 'bg-slate-950/20 text-slate-950' : 'bg-amber-500 text-slate-950'
                  }`}
                >
                  {raisedHands.length}
                </span>
              )}
            </button>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق اللوحة الجانبية"
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-800 hover:text-white cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Panel Body */}
        {activeTab === 'participants' ? (
          <div className="flex-1 flex flex-col min-h-0">
            <div className="px-3 py-2 border-b border-slate-800 text-[11px] font-semibold text-slate-400 shrink-0">
              المتواجدون الآن ({sortedParticipants.length})
            </div>
            <div className="flex-1 overflow-y-auto p-3 space-y-2 min-h-0">
              {sortedParticipants.length === 0 ? (
                <div className="h-full min-h-[140px] flex flex-col items-center justify-center text-center gap-2 text-slate-400 px-4">
                  <Users className="w-8 h-8 opacity-40" />
                  <p className="text-xs font-semibold">لا يوجد مشاركون ظاهرون حاليًا</p>
                </div>
              ) : (
                sortedParticipants.map((p) => {
                  const roleInfo = getRoleInfo(p);
                  return (
                    <div
                      key={p.id}
                      className={`flex items-center justify-between gap-2.5 rounded-xl border px-3 py-2 ${
                        p.isLocal
                          ? 'border-blue-500/40 bg-blue-500/10'
                          : 'border-slate-700/80 bg-slate-800/75'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <ParticipantAvatar
                          name={p.name}
                          avatarUrl={p.avatarUrl}
                          isSpeaking={p.isSpeaking}
                          isHost={roleInfo.isStaffOrHost}
                        />
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-white truncate">
                            {p.name}
                            {p.isLocal ? ' (أنت)' : ''}
                          </div>
                          <span
                            className={`mt-0.5 inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-bold ${roleInfo.cls}`}
                          >
                            {roleInfo.isStaffOrHost && <ShieldCheck className="w-2.5 h-2.5" />}
                            {roleInfo.label}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {p.isHandRaised && (
                          <span
                            title="رافع يده"
                            className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-amber-500/20 text-amber-300"
                          >
                            <Hand className="w-3.5 h-3.5" />
                          </span>
                        )}
                        {p.isMuted !== undefined && (
                          <span
                            title={p.isMuted ? 'المايك مكتوم' : 'المايك مفتوح'}
                            className={`inline-flex h-6 w-6 items-center justify-center rounded-md ${
                              p.isMuted ? 'bg-red-500/20 text-red-300' : 'bg-emerald-500/20 text-emerald-300'
                            }`}
                          >
                            {p.isMuted ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        ) : activeTab === 'chat' ? (
          <>
            <div ref={scrollRef} className="flex-1 overflow-y-auto p-3 space-y-2.5 min-h-[180px]">
              {chatError && (
                <div className="rounded-lg border border-red-500/40 bg-red-500/15 px-3 py-2 text-[11px] font-semibold text-red-200">
                  {chatError}
                </div>
              )}

              {chatMessages.length === 0 ? (
                <div className="h-full min-h-[160px] flex flex-col items-center justify-center text-center gap-2 text-slate-400 px-4">
                  <MessageSquare className="w-8 h-8 opacity-40" />
                  <p className="text-xs font-semibold">لا توجد رسائل بعد</p>
                  <p className="text-[11px] text-slate-500">
                    الرسائل هنا مرئية للجميع داخل الحصة (الطلاب والمضيف).
                  </p>
                </div>
              ) : (
                chatMessages.map((msg) => {
                  const isMine = Boolean(userUid && msg.senderUid === userUid);
                  const isHostMsg = msg.senderRole === 'host';
                  return (
                    <div key={msg.id} className={`flex ${isMine ? 'justify-start' : 'justify-end'}`}>
                      <div
                        className={`max-w-[90%] rounded-xl px-3 py-2 text-xs border ${
                          isHostMsg
                            ? 'bg-blue-600/20 border-blue-500/40 text-blue-50'
                            : isMine
                              ? 'bg-slate-700/90 border-slate-600 text-white'
                              : 'bg-slate-800/95 border-slate-700 text-slate-100'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 mb-0.5 flex-wrap">
                          <span className="font-bold text-[11px] text-white">
                            {msg.senderName}
                            {isMine ? ' (أنت)' : ''}
                          </span>
                          {isHostMsg && (
                            <span className="inline-flex items-center gap-0.5 rounded bg-blue-500/30 text-blue-200 px-1.5 py-0.5 text-[9px] font-bold">
                              <ShieldCheck className="w-2.5 h-2.5" />
                              مضيف
                            </span>
                          )}
                          {(canControl || isMine) && !msg.id.startsWith('lk_') && (
                            <button
                              type="button"
                              onClick={() => onDeleteChat(msg)}
                              title="حذف الرسالة"
                              className="mr-auto text-slate-400 hover:text-red-400 cursor-pointer"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                        <p className="whitespace-pre-wrap break-words leading-relaxed text-xs">
                          {msg.text}
                        </p>
                        {msg.createdAt && (
                          <div className="mt-1 text-[9.5px] text-slate-400 tabular-nums">
                            {formatArabicDate(msg.createdAt)}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            <form
              onSubmit={onSendChat}
              className="p-2.5 border-t border-slate-800 bg-slate-950/60 flex items-center gap-2 shrink-0"
            >
              <input
                type="text"
                maxLength={500}
                value={chatInput}
                onChange={(e) => onChatInputChange(e.target.value)}
                placeholder="اكتب رسالة للجميع..."
                className="flex-1 min-w-0 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500/50"
              />
              <button
                type="submit"
                disabled={sendingChat || !chatInput.trim()}
                title="إرسال"
                aria-label="إرسال رسالة"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-[#0B57D0] hover:bg-[#0842A0] text-white cursor-pointer disabled:opacity-40 shrink-0"
              >
                <Send className="w-4 h-4" />
              </button>
            </form>
          </>
        ) : (
          <div className="flex-1 flex flex-col min-h-0">
            <div className="p-3 border-b border-slate-800 shrink-0">
              <button
                type="button"
                disabled={togglingHand}
                onClick={onToggleRaiseHand}
                className={`w-full inline-flex items-center justify-center gap-2 rounded-xl px-3.5 py-2.5 text-xs font-bold cursor-pointer disabled:opacity-50 transition-colors ${
                  myHandRaised
                    ? 'bg-amber-500 hover:bg-amber-600 text-slate-950'
                    : 'bg-[#0B57D0] hover:bg-[#0842A0] text-white'
                }`}
              >
                <Hand className="w-4 h-4" />
                {myHandRaised ? 'خفض يدي الآن' : 'رفع يدي للمشاركة'}
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-2 min-h-[160px]">
              {raisedHands.length === 0 ? (
                <div className="h-full min-h-[140px] flex flex-col items-center justify-center text-center gap-2 text-slate-400 px-4">
                  <Hand className="w-8 h-8 opacity-40" />
                  <p className="text-xs font-semibold">لا توجد أيدٍ مرفوعة حاليًا</p>
                  <p className="text-[11px] text-slate-500">
                    اضغط «رفع يدي للمشاركة» ليظهر اسمك بالترتيب أمام المضيف والجميع.
                  </p>
                </div>
              ) : (
                raisedHands.map((h, idx) => {
                  const isMine = Boolean(userUid && h.uid === userUid);
                  return (
                    <div
                      key={h.uid}
                      className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs ${
                        isMine
                          ? 'border-amber-500/50 bg-amber-500/15'
                          : 'border-slate-700 bg-slate-800/80'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-amber-500/20 text-amber-300 font-mono text-[10px] font-bold">
                          {idx + 1}
                        </span>
                        <div className="min-w-0">
                          <div className="font-bold text-white truncate">
                            {h.studentName}
                            {isMine ? ' (أنت)' : ''}
                          </div>
                          {h.note && <div className="text-[11px] text-slate-400 truncate">{h.note}</div>}
                        </div>
                      </div>
                      {(canControl || isMine) && (
                        <button
                          type="button"
                          onClick={() => onLowerHand(h.uid)}
                          className="rounded-lg bg-slate-700 hover:bg-slate-600 px-2.5 py-1 text-[11px] font-bold text-amber-300 cursor-pointer shrink-0"
                        >
                          {isMine ? 'خفض يدي' : 'خفض'}
                        </button>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}
      </aside>
    </>
  );
};
