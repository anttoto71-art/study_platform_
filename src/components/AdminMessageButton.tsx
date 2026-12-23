import React from 'react';
import {MessageCircle} from 'lucide-react';
import {openAdminDirectChat, type DirectChatTarget} from '../utils/adminChat';

interface AdminMessageButtonProps {
  target: DirectChatTarget;
  title?: string;
  className?: string;
  label?: string;
}

export const AdminMessageButton: React.FC<AdminMessageButtonProps> = ({
  target,
  title,
  className = '',
  label,
}) => {
  const tooltip = title || `مراسلة ${target.name}`;
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        openAdminDirectChat(target);
      }}
      title={tooltip}
      aria-label={tooltip}
      className={
        className ||
        'inline-flex items-center justify-center gap-1 rounded-md p-1.5 text-emerald-700 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-950/40 transition-colors cursor-pointer shrink-0'
      }
    >
      <MessageCircle className="w-3.5 h-3.5" />
      {label ? <span>{label}</span> : null}
    </button>
  );
};
