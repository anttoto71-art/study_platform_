import React, {useId} from 'react';

export type NavIconKey =
  | 'home'
  | 'library'
  | 'teachers'
  | 'print'
  | 'exams'
  | 'live'
  | 'results'
  | 'services'
  | 'orders'
  | 'products';

interface NavIconProps {
  name: NavIconKey;
  active?: boolean;
  className?: string;
}

export const NavIcon: React.FC<NavIconProps> = ({name, active = false, className = 'w-[22px] h-[22px]'}) => {
  const maskId = useId();
  const baseClass = `${className} shrink-0 transition-transform duration-200 ease-out ${
    active ? 'scale-105' : ''
  }`;

  switch (name) {
    case 'home':
      return active ? (
        <svg viewBox="0 0 24 24" fill="currentColor" className={baseClass} aria-hidden="true">
          <path d="M11.34 3.23a1 1 0 0 1 1.32 0l7.5 6.66a1 1 0 0 1 .34.75V19.5A1.5 1.5 0 0 1 19 21h-4.25a.5.5 0 0 1-.5-.5V15a2.25 2.25 0 0 0-4.5 0v5.5a.5.5 0 0 1-.5.5H5a1.5 1.5 0 0 1-1.5-1.5v-8.86a1 1 0 0 1 .34-.75l7.5-6.66Z" />
        </svg>
      ) : (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.7}
          strokeLinecap="round"
          strokeLinejoin="round"
          className={baseClass}
          aria-hidden="true"
        >
          <path d="M3.75 10.6 12 3.25l8.25 7.35" />
          <path d="M5.5 9.25V19a1.5 1.5 0 0 0 1.5 1.5h10a1.5 1.5 0 0 0 1.5-1.5V9.25" />
          <path d="M9.75 20.5v-5.25a2.25 2.25 0 0 1 4.5 0v5.25" />
        </svg>
      );

    case 'library':
      return active ? (
        <svg viewBox="0 0 24 24" fill="currentColor" className={baseClass} aria-hidden="true">
          <path d="M11.2 6.08C9.8 5.02 7.82 4.5 5.25 4.5c-.7 0-1.36.06-1.95.18A1.25 1.25 0 0 0 2.25 5.9v11.6a1.25 1.25 0 0 0 1.48 1.23c.5-.1 1-.14 1.52-.14 2.13 0 3.92.42 5.25 1.32a.45.45 0 0 0 .7-.37V6.08Z" />
          <path d="M12.8 6.08c1.4-1.06 3.38-1.58 5.95-1.58.7 0 1.36.06 1.95.18a1.25 1.25 0 0 1 1.05 1.22v11.6a1.25 1.25 0 0 1-1.48 1.23c-.5-.1-1-.14-1.52-.14-2.13 0-3.92.42-5.25 1.32a.45.45 0 0 1-.7-.37V6.08Z" />
        </svg>
      ) : (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.7}
          strokeLinecap="round"
          strokeLinejoin="round"
          className={baseClass}
          aria-hidden="true"
        >
          <path d="M12 6.5c-1.4-1.1-3.35-1.75-5.75-1.75-1.05 0-2.05.12-3 .35v12.8c.95-.23 1.95-.35 3-.35 2.4 0 4.35.65 5.75 1.75 1.4-1.1 3.35-1.75 5.75-1.75 1.05 0 2.05.12 3 .35V5.1c-.95-.23-1.95-.35-3-.35-2.4 0-4.35.65-5.75 1.75Z" />
          <path d="M12 6.5v12.8" />
        </svg>
      );

    case 'teachers':
      return active ? (
        <svg viewBox="0 0 24 24" fill="currentColor" className={baseClass} aria-hidden="true">
          <path d="M11.58 4.18a1 1 0 0 1 .84 0l9 4.15a.8.8 0 0 1 0 1.45l-9 4.15a1 1 0 0 1-.84 0l-9-4.15a.8.8 0 0 1 0-1.45l9-4.15Z" />
          <path d="M6.25 12.68V16.4c0 .57.33 1.09.85 1.33 1.48.69 3.16 1.02 4.9 1.02s3.42-.33 4.9-1.02a1.47 1.47 0 0 0 .85-1.33v-3.72l-4.7 2.17a2.5 2.5 0 0 1-2.1 0l-4.7-2.17Z" />
          <path d="M21 10.7v4.3a.85.85 0 0 1-1.7 0v-3.52l1.7-.78Z" />
        </svg>
      ) : (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.7}
          strokeLinecap="round"
          strokeLinejoin="round"
          className={baseClass}
          aria-hidden="true"
        >
          <path d="M2.75 9.25 12 5l9.25 4.25L12 13.5 2.75 9.25Z" />
          <path d="M6.25 11.1v5.15c0 .45.26.86.67 1.05 1.56.73 3.3 1.1 5.08 1.1s3.52-.37 5.08-1.1a1.16 1.16 0 0 0 .67-1.05V11.1" />
          <path d="M20.25 10.25v4.5" />
        </svg>
      );

    case 'print':
      return active ? (
        <svg viewBox="0 0 24 24" fill="currentColor" className={baseClass} aria-hidden="true">
          <path d="M4.85 4h14.3a1.5 1.5 0 0 1 1.42 1.03l1.15 3.45a2.6 2.6 0 0 1-2.47 3.42c-.93 0-1.74-.49-2.2-1.22a2.58 2.58 0 0 1-4.3 0 2.58 2.58 0 0 1-4.3 0 2.58 2.58 0 0 1-2.2 1.22 2.6 2.6 0 0 1-2.47-3.42L3.43 5.03A1.5 1.5 0 0 1 4.85 4Z" />
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M4.25 12.95c.63.3 1.32.45 2 .45.88 0 1.72-.25 2.45-.72a4.08 4.08 0 0 0 6.6 0c.73.47 1.57.72 2.45.72.68 0 1.37-.15 2-.45V19a1.75 1.75 0 0 1-1.75 1.75H6A1.75 1.75 0 0 1 4.25 19v-6.05ZM10 15.75a.75.75 0 0 1 .75-.75h2.5a.75.75 0 0 1 .75.75v3.5h-4v-3.5Z"
          />
        </svg>
      ) : (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.7}
          strokeLinecap="round"
          strokeLinejoin="round"
          className={baseClass}
          aria-hidden="true"
        >
          <path d="M4.5 4.25h15l1.35 4.05a2.1 2.1 0 0 1-2 2.75c-.85 0-1.58-.5-1.92-1.22a2.1 2.1 0 0 1-3.83 0 2.1 2.1 0 0 1-3.83 0 2.1 2.1 0 0 1-1.92 1.22 2.1 2.1 0 0 1-2-2.75L4.5 4.25Z" />
          <path d="M4.75 11.2V19a1.25 1.25 0 0 0 1.25 1.25h12A1.25 1.25 0 0 0 19.25 19v-7.8" />
          <path d="M9.75 20.25V15.5a.75.75 0 0 1 .75-.75h3a.75.75 0 0 1 .75.75v4.75" />
        </svg>
      );

    case 'exams':
      return active ? (
        <svg viewBox="0 0 24 24" fill="currentColor" className={baseClass} aria-hidden="true">
          <defs>
            <mask id={`exams-${maskId}`}>
              <rect width="24" height="24" fill="white" />
              <path
                d="m8.75 13.85 2.15 2.15 4.5-4.5"
                fill="none"
                stroke="black"
                strokeWidth={2.1}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </mask>
          </defs>
          <rect x="8.5" y="2.75" width="7" height="3.2" rx="1.3" />
          <path
            mask={`url(#exams-${maskId})`}
            d="M7.25 4.75H6.5A2 2 0 0 0 4.5 6.75v12.5A2 2 0 0 0 6.5 21.25h11a2 2 0 0 0 2-2V6.75a2 2 0 0 0-2-2h-.75a2.4 2.4 0 0 1-2.35 2h-4.8a2.4 2.4 0 0 1-2.35-2Z"
          />
        </svg>
      ) : (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.7}
          strokeLinecap="round"
          strokeLinejoin="round"
          className={baseClass}
          aria-hidden="true"
        >
          <rect x="8.75" y="3.25" width="6.5" height="3.25" rx="1.1" />
          <path d="M8.75 4.9H6.5a1.75 1.75 0 0 0-1.75 1.75v12.6A1.75 1.75 0 0 0 6.5 21h11a1.75 1.75 0 0 0 1.75-1.75V6.65A1.75 1.75 0 0 0 17.5 4.9h-2.25" />
          <path d="m8.75 13.5 2.1 2.1 4.4-4.4" />
        </svg>
      );

    case 'live':
      return active ? (
        <svg viewBox="0 0 24 24" fill="currentColor" className={baseClass} aria-hidden="true">
          <rect x="2.75" y="6.25" width="13.1" height="11.5" rx="2.75" />
          <path d="M17.25 10.12 20.47 8.1a.95.95 0 0 1 1.46.8v6.2a.95.95 0 0 1-1.46.8l-3.22-2.02a.9.9 0 0 1-.42-.76v-2.24c0-.31.16-.6.42-.76Z" />
        </svg>
      ) : (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.7}
          strokeLinecap="round"
          strokeLinejoin="round"
          className={baseClass}
          aria-hidden="true"
        >
          <rect x="3" y="6.5" width="12.5" height="11" rx="2.4" />
          <path d="m15.5 10.5 4.65-2.6a.7.7 0 0 1 1.05.61v6.98a.7.7 0 0 1-1.05.61L15.5 13.5" />
        </svg>
      );

    case 'results':
      return active ? (
        <svg viewBox="0 0 24 24" fill="currentColor" className={baseClass} aria-hidden="true">
          <path
            d="M6.75 5.75H4.9a1.15 1.15 0 0 0-1.15 1.15v.65a3.7 3.7 0 0 0 3.55 3.7M17.25 5.75h1.85a1.15 1.15 0 0 1 1.15 1.15v.65a3.7 3.7 0 0 1-3.55 3.7"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.75}
            strokeLinecap="round"
          />
          <path d="M6.25 4.75a1.25 1.25 0 0 1 1.25-1.25h9a1.25 1.25 0 0 1 1.25 1.25v4.35a5.75 5.75 0 0 1-4.88 5.68v2.72h2.38a1 1 0 0 1 1 1V20a.75.75 0 0 1-.75.75h-7a.75.75 0 0 1-.75-.75v-1.5a1 1 0 0 1 1-1h2.38v-2.72A5.75 5.75 0 0 1 6.25 9.1V4.75Z" />
        </svg>
      ) : (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.7}
          strokeLinecap="round"
          strokeLinejoin="round"
          className={baseClass}
          aria-hidden="true"
        >
          <path d="M7 4.25h10v5a5 5 0 0 1-10 0v-5Z" />
          <path d="M7 6H5a1.25 1.25 0 0 0-1.25 1.25v.4A3.35 3.35 0 0 0 7.1 11" />
          <path d="M17 6h2a1.25 1.25 0 0 1 1.25 1.25v.4A3.35 3.35 0 0 1 16.9 11" />
          <path d="M12 14.25v4.5" />
          <path d="M8.5 19.75h7" />
        </svg>
      );

    case 'services':
      return active ? (
        <svg viewBox="0 0 24 24" fill="currentColor" className={baseClass} aria-hidden="true">
          <path d="M10.5 3.25c.26 0 .49.17.56.42l1.13 3.96a3.5 3.5 0 0 0 2.41 2.4l3.96 1.14a.58.58 0 0 1 0 1.12l-3.96 1.13a3.5 3.5 0 0 0-2.41 2.41l-1.13 3.96a.58.58 0 0 1-1.12 0L8.8 15.83a3.5 3.5 0 0 0-2.4-2.41l-3.96-1.13a.58.58 0 0 1 0-1.12l3.96-1.14a3.5 3.5 0 0 0 2.4-2.4L9.94 3.67a.58.58 0 0 1 .56-.42Z" />
          <path d="M18.6 3.5c.17 0 .32.11.37.27l.48 1.54a1.5 1.5 0 0 0 .97.97l1.54.48a.39.39 0 0 1 0 .74l-1.54.48a1.5 1.5 0 0 0-.97.97l-.48 1.54a.39.39 0 0 1-.74 0l-.48-1.54a1.5 1.5 0 0 0-.97-.97l-1.54-.48a.39.39 0 0 1 0-.74l1.54-.48a1.5 1.5 0 0 0 .97-.97l.48-1.54a.39.39 0 0 1 .37-.27Z" />
        </svg>
      ) : (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.7}
          strokeLinecap="round"
          strokeLinejoin="round"
          className={baseClass}
          aria-hidden="true"
        >
          <path d="M10.5 4.25 11.75 8.5a2.75 2.75 0 0 0 1.9 1.9l4.25 1.25-4.25 1.25a2.75 2.75 0 0 0-1.9 1.9l-1.25 4.25-1.25-4.25a2.75 2.75 0 0 0-1.9-1.9L3.1 11.65l4.25-1.25a2.75 2.75 0 0 0 1.9-1.9l1.25-4.25Z" />
          <path d="M18.6 3.75v3.5M16.85 5.5h3.5" />
        </svg>
      );

    case 'orders':
      return active ? (
        <svg viewBox="0 0 24 24" fill="currentColor" className={baseClass} aria-hidden="true">
          <path d="M11.38 3.23a1.3 1.3 0 0 1 1.24 0l6.65 3.63a.5.5 0 0 1 0 .88L12 11.7l-7.27-3.96a.5.5 0 0 1 0-.88l6.65-3.63Z" />
          <path d="M3.75 9.1a.45.45 0 0 1 .67-.39l6.83 3.73v7.85a.5.5 0 0 1-.74.44l-6.06-3.3a1.35 1.35 0 0 1-.7-1.19V9.1Z" />
          <path d="M20.25 9.1a.45.45 0 0 0-.67-.39l-6.83 3.73v7.85a.5.5 0 0 0 .74.44l6.06-3.3a1.35 1.35 0 0 0 .7-1.19V9.1Z" />
        </svg>
      ) : (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.7}
          strokeLinecap="round"
          strokeLinejoin="round"
          className={baseClass}
          aria-hidden="true"
        >
          <path d="M12 3.5 19.75 7.7v8.6L12 20.5l-7.75-4.2V7.7L12 3.5Z" />
          <path d="m4.25 7.7 7.75 4.25 7.75-4.25" />
          <path d="M12 11.95v8.55" />
        </svg>
      );

    case 'products':
      return active ? (
        <svg viewBox="0 0 24 24" fill="currentColor" className={baseClass} aria-hidden="true">
          <defs>
            <mask id={`products-${maskId}`}>
              <rect width="24" height="24" fill="white" />
              <circle cx="9" cy="11.2" r="1.1" fill="black" />
              <circle cx="15" cy="11.2" r="1.1" fill="black" />
            </mask>
          </defs>
          <path
            d="M8.5 8V6.75a3.5 3.5 0 0 1 7 0V8"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.85}
            strokeLinecap="round"
          />
          <path
            mask={`url(#products-${maskId})`}
            d="M5.65 7.75h12.7a1.5 1.5 0 0 1 1.49 1.32l.92 7.8a3.25 3.25 0 0 1-3.23 3.63H6.47a3.25 3.25 0 0 1-3.23-3.63l.92-7.8a1.5 1.5 0 0 1 1.49-1.32Z"
          />
        </svg>
      ) : (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.7}
          strokeLinecap="round"
          strokeLinejoin="round"
          className={baseClass}
          aria-hidden="true"
        >
          <path d="M8.5 8V6.5a3.5 3.5 0 0 1 7 0V8" />
          <path d="M5.6 8h12.8a1.2 1.2 0 0 1 1.19 1.06l.9 7.8a2.75 2.75 0 0 1-2.73 3.07H6.24a2.75 2.75 0 0 1-2.73-3.07l.9-7.8A1.2 1.2 0 0 1 5.6 8Z" />
        </svg>
      );
  }
};
