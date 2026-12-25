import React from 'react';
import {Link} from 'react-router-dom';
import {ArrowRight, ShieldCheck} from 'lucide-react';
import {useSEO} from '../utils/seo';

export const PrivacyPage: React.FC = () => {
  useSEO({
    title: 'سياسة الخصوصية وشروط الاستخدام',
    description: 'تعرّف على كيفية حماية بيانات الطلاب واستخدامها داخل منصة المذاكرة للصفوف من الرابع الابتدائي حتى الثالث الإعدادي.',
    path: '/privacy',
  });

  return (
    <main className="mx-auto max-w-4xl px-4 sm:px-6 py-5 sm:py-12 space-y-6 sm:space-y-8">
      <div className="space-y-3">
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-400 hover:text-[#0B57D0]"
        >
          <ArrowRight className="w-3.5 h-3.5" />
          العودة للرئيسية
        </Link>
        <div className="flex items-center gap-2.5 text-[#0B57D0] dark:text-blue-400">
          <ShieldCheck className="w-6 h-6" />
          <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white">
            سياسة الخصوصية وشروط الاستخدام
          </h1>
        </div>
        <p className="text-sm text-slate-600 dark:text-slate-400">
          آخر تحديث: {new Date().toLocaleDateString('ar-EG', {year: 'numeric', month: 'long', day: 'numeric'})}
        </p>
      </div>

      <article className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 space-y-7 text-sm leading-8 text-slate-700 dark:text-slate-300">
        <section className="space-y-2">
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">1. البيانات التي نجمعها</h2>
          <p>
            عند تسجيل الدخول باستخدام حساب Google، نحصل على الاسم والبريد الإلكتروني وصورة الحساب الأساسية،
            كما يُطلب من الطالب استكمال رقم التليفون والصف الدراسي (من الرابع الابتدائي حتى الثالث الإعدادي)
            واسم المدرسة لتمكين تخصيص المحتوى والتواصل عند الحاجة التعليمية.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">2. حماية بيانات الطالب والخصوصية</h2>
          <p>
            البيانات الشخصية (البريد الإلكتروني ورقم التليفون واسم المدرسة) محمية بقواعد أمان صارمة ولا تظهر لأي
            طالب آخر، ويقتصر الاطلاع عليها على صاحب الحساب وإدارة المنصة المصرّح لها فقط. كما يمكن للطالب
            إخفاء اسمه من لوحة الشرف في أي وقت من صفحة الملف الشخصي ليظهر برمز مستعار فقط.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">3. التصحيح التلقائي والذكاء الاصطناعي</h2>
          <p>
            تُصحَّح الأسئلة الموضوعية فورًا داخل المنصة، بينما تُرسل نصوص إجابات الأسئلة المقالية فقط عبر
            اتصال آمن وموثّق إلى محرك التصحيح الذكي بغرض التقييم وتقديم ملاحظات تعليمية مساعدة، مع إمكانية
            المراجعة اليدوية من قِبل الإدارة في أي وقت. لا نشارك البريد الإلكتروني أو رقم التليفون مع محرك الذكاء الاصطناعي.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">4. التخزين المحلي والملفات</h2>
          <p>
            تستخدم المنصة التخزين المحلي في المتصفح (LocalStorage) لحفظ تفضيلات المظهر (ليلي/نهاري)،
            والمفضلة، ومسودات إجابات الامتحانات لضمان عدم ضياعها عند انقطاع الإنترنت.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">5. تعديل البيانات أو طلب الحذف</h2>
          <p>
            يحق للطالب تعديل بياناته الدراسية أو إرسال طلب دعم أو حذف حسابه عبر قسم الدعم في{' '}
            <Link to="/profile" className="font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline">
              صفحة الملف الشخصي
            </Link>
            ، وتلتزم الإدارة بمراجعة الطلبات ومعالجتها في أقرب وقت.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">6. شروط الاستخدام العادل</h2>
          <p>
            يلتزم المستخدمون باستخدام المنصة لأغراض المذاكرة والتعلم الشخصي فقط، وعدم إساءة استخدام الخدمات
            الإلكترونية أو مشاركة روابط الملفات المحمية خارج نطاق المنصة أو محاولة التلاعب بنتائج الامتحانات.
          </p>
        </section>
      </article>
    </main>
  );
};
