import React from 'react';
import {Link} from 'react-router-dom';
import {useSEO} from '../utils/seo';

export const NotFoundPage: React.FC = () => {
  useSEO({
    title: 'الصفحة غير موجودة',
    description: 'الصفحة المطلوبة غير متوفرة على منصة المذاكرة.',
  });

  return (
    <main className="mx-auto max-w-xl px-4 py-24 text-center space-y-5">
      <div className="text-5xl font-extrabold font-mono text-slate-300 dark:text-slate-700">404</div>
      <h1 className="text-2xl font-bold text-slate-900 dark:text-white">الصفحة غير موجودة</h1>
      <p className="text-sm text-slate-600 dark:text-slate-400">
        يبدو أن الرابط الذي فتحته غير صحيح أو تم نقل المحتوى.
      </p>
      <Link
        to="/"
        className="inline-block rounded-lg bg-[#0B57D0] px-6 py-2.5 text-sm font-semibold text-white hover:bg-[#0842A0] transition-colors"
      >
        العودة للصفحة الرئيسية
      </Link>
    </main>
  );
};
