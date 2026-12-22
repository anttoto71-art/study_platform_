import React, {useEffect, useState} from 'react';

export type UserAvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';

interface UserAvatarProps {
  name?: string | null;
  photoURL?: string | null;
  size?: UserAvatarSize;
  className?: string;
  ringClassName?: string;
}

const SIZE_CLASSES: Record<UserAvatarSize, string> = {
  xs: 'w-5 h-5 text-[10px]',
  sm: 'w-7 h-7 text-xs',
  md: 'w-8 h-8 text-xs',
  lg: 'w-11 h-11 text-base',
  xl: 'w-14 h-14 text-xl',
};

const BG_PALETTE = [
  'bg-[#0B57D0] text-white',
  'bg-emerald-600 text-white',
  'bg-amber-600 text-white',
  'bg-indigo-600 text-white',
  'bg-rose-600 text-white',
  'bg-teal-600 text-white',
  'bg-sky-600 text-white',
  'bg-violet-600 text-white',
];

function getInitial(name?: string | null): string {
  const cleaned = (name || '').trim();
  if (!cleaned) return '؟';
  return Array.from(cleaned)[0]?.toUpperCase() || '؟';
}

function getColorClass(seed?: string | null): string {
  const str = (seed || '').trim();
  if (!str) return BG_PALETTE[0];
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
  }
  return BG_PALETTE[hash % BG_PALETTE.length];
}

export const UserAvatar: React.FC<UserAvatarProps> = ({
  name,
  photoURL,
  size = 'sm',
  className = '',
  ringClassName = '',
}) => {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [photoURL]);

  const trimmedPhoto = (photoURL || '').trim();
  const showImage = /^https?:\/\//i.test(trimmedPhoto) && !imgFailed;
  const sizeClass = SIZE_CLASSES[size];

  if (showImage) {
    return (
      <img
        src={trimmedPhoto}
        alt={name || 'صورة الحساب'}
        referrerPolicy="no-referrer"
        loading="lazy"
        onError={() => setImgFailed(true)}
        className={`${sizeClass} rounded-full object-cover shrink-0 border border-slate-200/80 dark:border-slate-700/80 ${ringClassName} ${className}`}
      />
    );
  }

  return (
    <span
      aria-label={name || 'صورة الحساب'}
      className={`${sizeClass} ${getColorClass(name)} rounded-full inline-flex items-center justify-center font-bold shrink-0 select-none ${ringClassName} ${className}`}
    >
      {getInitial(name)}
    </span>
  );
};
