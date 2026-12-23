import React from 'react';
import {Link} from 'react-router-dom';
import {ArrowLeft} from 'lucide-react';
import {HERO_IMAGES} from '../types';

interface HomeHeroBannerProps {
  eyebrow: string;
  title: string;
  description: string;
  primaryAction: {
    label: string;
    to?: string;
    onClick?: () => void;
  };
  secondaryAction?: {
    label: string;
    to: string;
  };
  imageCaptionTitle?: string;
  imageCaptionSubtitle?: string;
}

export const HomeHeroBanner: React.FC<HomeHeroBannerProps> = ({
  eyebrow,
  title,
  description,
  primaryAction,
  secondaryAction,
  imageCaptionTitle = 'حفظ تلقائي للمسودات · مؤقت سيرفر · علامة مائية للحماية',
  imageCaptionSubtitle = 'جاهز على الموبايل والحاسوب ويدعم التثبيت كتطبيق PWA',
}) => {
  return (
    <section className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
      <div className="lg:col-span-7 flex flex-col justify-center space-y-6">
        <div className="space-y-3">
          <p className="text-sm font-semibold text-[#0B57D0] dark:text-blue-400">{eyebrow}</p>
          <h1 className="text-3xl sm:text-5xl font-extrabold tracking-tight text-slate-900 dark:text-white leading-[1.2]">
            {title}
          </h1>
          <p className="text-base text-slate-600 dark:text-slate-300 leading-relaxed max-w-2xl">
            {description}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {primaryAction.onClick ? (
            <button
              type="button"
              onClick={primaryAction.onClick}
              className="inline-flex items-center gap-2 rounded-lg bg-[#0B57D0] px-6 py-3 text-sm font-semibold text-white hover:bg-[#0842A0] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {primaryAction.label}
              <ArrowLeft className="w-4 h-4" />
            </button>
          ) : (
            <Link
              to={primaryAction.to || '/'}
              className="inline-flex items-center gap-2 rounded-lg bg-[#0B57D0] px-6 py-3 text-sm font-semibold text-white hover:bg-[#0842A0] transition-colors whitespace-nowrap shrink-0"
            >
              {primaryAction.label}
              <ArrowLeft className="w-4 h-4" />
            </Link>
          )}

          {secondaryAction && (
            <Link
              to={secondaryAction.to}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-6 py-3 text-sm font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
            >
              {secondaryAction.label}
            </Link>
          )}
        </div>
      </div>

      <div className="lg:col-span-5 relative overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-900 min-h-[260px]">
        <img
          src={HERO_IMAGES.hero}
          alt="مكتب مذاكرة منظم لطلاب منصة المذاكرة"
          referrerPolicy="no-referrer"
          className="w-full h-full object-cover lg:h-full"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-slate-950/75 via-slate-950/15 to-transparent flex flex-col justify-end p-6 text-white">
          <p className="text-sm font-semibold">{imageCaptionTitle}</p>
          <p className="mt-1 text-xs text-slate-200">{imageCaptionSubtitle}</p>
        </div>
      </div>
    </section>
  );
};
