import React from 'react';
import {RoleShowcase} from '../components/RoleShowcase';
import {useSEO} from '../utils/seo';

export const ServicesPage: React.FC = () => {
  useSEO({
    title: 'خدماتنا — منصة المذاكرة',
    description:
      'تعرّف على خدمات منصة المذاكرة ومهام كل دور داخل المنصة: الطالب، المعلم، والمكتبة والطباعة.',
    path: '/services',
  });

  return (
    <main className="mx-auto max-w-7xl px-4 sm:px-6 py-8 sm:py-12">
      <RoleShowcase />
    </main>
  );
};
