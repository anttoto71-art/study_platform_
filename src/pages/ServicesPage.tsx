import React, {useState} from 'react';
import {Link} from 'react-router-dom';
import {ArrowLeft, CheckCircle2, ChevronDown, HelpCircle, ShieldCheck, Sparkles} from 'lucide-react';
import {RoleShowcase} from '../components/RoleShowcase';
import {useSEO} from '../utils/seo';

const FAQS = [
  {
    q: 'هل استخدام منصة المذاكرة مجاني للطلاب؟',
    a: 'نعم، تصفّح المكتبة الرقمية وحل الامتحانات الإلكترونية والتدريب على الأخطاء متاح مجانًا لجميع الطلاب المسجلين بحساب Google.',
  },
  {
    q: 'كيف يتم تصحيح الأسئلة المقالية؟',
    a: 'يتم تصحيح الأسئلة الموضوعية فورًا داخل المتصفح، بينما تُصحَّح الأسئلة المقالية تلقائيًا بالذكاء الاصطناعي مع إمكانية المراجعة والتعديل اليدوي من المعلم أو الإدارة.',
  },
  {
    q: 'هل يمكنني الانضمام كمعلم أو مكتبة طباعة؟',
    a: 'بالتأكيد! يمكنك اختيار نوع الحساب عند التسجيل وتعبئة بياناتك، وستقوم الإدارة بمراجعة الطلب وتفعيل صلاحياتك فور الاعتماد.',
  },
  {
    q: 'هل تعمل الملازم بدون إنترنت؟',
    a: 'نعم، يمكنك حفظ الملفات المدعومة لقراءتها بدون إنترنت من زر «حفظ بدون نت» داخل المكتبة الرقمية، كما يدعم التطبيق التثبيت على الهاتف كـ PWA.',
  },
  {
    q: 'كيف تضمن المنصة خصوصية بيانات الطلاب؟',
    a: 'يتم عزل البيانات الشخصية تمامًا (البريد والهاتف)، بينما تظهر لوحة الشرف بالدرجات فقط مع خيار إخفاء الاسم واستخدام اسم مستعار.',
  },
];

const ONBOARDING_STEPS = [
  {
    title: 'للطلاب',
    steps: [
      'سجّل الدخول بحساب Google في ثانية واحدة.',
      'اختر صفك الدراسي من الرابع الابتدائي حتى الثالث الإعدادي.',
      'ابدأ بالمكتبة الرقمية أو الامتحانات وتابع تقدمك وخطة مذاكرتك اليومية.',
    ],
    cta: {label: 'تصفح الامتحانات', to: '/exams'},
  },
  {
    title: 'للمعلمين',
    steps: [
      'سجّل طلب انضمام كمعلم واختر المواد والصفوف التي تدرّسها.',
      'ارفع الملازم وأنشئ الامتحانات أو استوردها من ملفات Word تلقائيًا.',
      'تابع طلابك، اعتمد طلبات انضمامهم، وقدّم حصص بث مباشر تفاعلية.',
    ],
    cta: {label: 'صفحة المعلمين', to: '/teachers'},
  },
  {
    title: 'لمكتبات الطباعة',
    steps: [
      'أرسل طلب اعتماد لمكتبتك وحدد الأسعار ومواعيد العمل ووسائل التواصل.',
      'استلم طلبات طباعة الملفات مع حساب تلقائي لعدد الصفحات والتكلفة.',
      'حدّث حالة الطلب لحظة بلحظة ليصل تنبيه فوري لصاحب الطلب.',
    ],
    cta: {label: 'مركز الطباعة', to: '/print'},
  },
];

export const ServicesPage: React.FC = () => {
  const [openFaq, setOpenFaq] = useState<number | null>(0);

  useSEO({
    title: 'خدماتنا — منصة المذاكرة',
    description:
      'تعرّف على خدمات منصة المذاكرة ومهام كل دور داخل المنصة: الطالب، المعلم، والمكتبة والطباعة، والأسئلة الشائعة.',
    path: '/services',
  });

  return (
    <main className="mx-auto max-w-7xl px-4 sm:px-6 py-5 sm:py-12 space-y-8 sm:space-y-14">
      {/* Intro Highlights */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-10 space-y-5 sm:space-y-6">
        <div className="max-w-3xl space-y-2.5 sm:space-y-3">
          <div className="inline-flex items-center gap-1.5 text-xs font-bold text-[#0B57D0] dark:text-blue-400">
            <Sparkles className="w-4 h-4 shrink-0" />
            خدمات متكاملة للتعليم الحديث
          </div>
          <h1 className="text-2xl sm:text-4xl font-extrabold text-slate-900 dark:text-white leading-tight">
            كل ما يحتاجه الطالب والمعلم ومكتبة الطباعة في منصة واحدة
          </h1>
          <p className="text-sm sm:text-base text-slate-600 dark:text-slate-300 leading-relaxed">
            منصة المذاكرة تجمع المكتبة الرقمية، الامتحانات الذكية، الحصص المباشرة، ومركز الطباعة ضمن بيئة عربية سريعة وآمنة تعمل على كل الأجهزة.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4 pt-1 sm:pt-2">
          {[
            {icon: CheckCircle2, title: 'تصحيح فوري وذكي', desc: 'نتائج لحظية للموضوعي وتصحيح AI للمقالي مع مراجعة المعلم.'},
            {icon: ShieldCheck, title: 'حماية وخصوصية', desc: 'عزل كامل لبيانات الطلاب مع علامة مائية لحماية الملازم.'},
            {icon: HelpCircle, title: 'دعم ومساعدة متواصلة', desc: 'مساعد ذكي وإمكانية التواصل المباشر مع الإدارة والمكتبات.'},
          ].map((feat) => {
            const Icon = feat.icon;
            return (
              <div
                key={feat.title}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/30 p-3.5 sm:p-4 space-y-1.5 min-w-0"
              >
                <Icon className="w-5 h-5 text-[#0B57D0] dark:text-blue-400 shrink-0" />
                <div className="text-sm font-bold text-slate-900 dark:text-white">{feat.title}</div>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">{feat.desc}</p>
              </div>
            );
          })}
        </div>
      </section>

      {/* Role Showcase */}
      <RoleShowcase />

      {/* Onboarding Steps per Role */}
      <section className="space-y-4 sm:space-y-5">
        <div className="space-y-1">
          <h2 className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white">كيف تبدأ في 3 خطوات؟</h2>
          <p className="text-sm text-slate-600 dark:text-slate-400">خطوات واضحة للانضمام حسب دورك داخل المنصة.</p>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 sm:gap-5">
          {ONBOARDING_STEPS.map((group) => (
            <div
              key={group.title}
              className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 flex flex-col justify-between gap-4 sm:gap-5 min-w-0"
            >
              <div className="space-y-3 sm:space-y-4">
                <h3 className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white">{group.title}</h3>
                <ol className="space-y-2.5 sm:space-y-3 text-xs sm:text-sm text-slate-600 dark:text-slate-300">
                  {group.steps.map((s, idx) => (
                    <li key={s} className="flex items-start gap-2.5">
                      <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-blue-50 dark:bg-blue-950/50 text-[11px] font-bold font-mono text-[#0B57D0] dark:text-blue-400">
                        {idx + 1}
                      </span>
                      <span className="leading-relaxed min-w-0">{s}</span>
                    </li>
                  ))}
                </ol>
              </div>
              <Link
                to={group.cta.to}
                className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                {group.cta.label}
                <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
              </Link>
            </div>
          ))}
        </div>
      </section>

      {/* FAQ Accordion */}
      <section className="max-w-4xl mx-auto space-y-4 sm:space-y-5">
        <div className="text-center space-y-1">
          <h2 className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white">الأسئلة الشائعة</h2>
          <p className="text-sm text-slate-600 dark:text-slate-400">إجابات سريعة لأكثر الأسئلة التي تصلنا.</p>
        </div>
        <div className="space-y-2.5">
          {FAQS.map((faq, idx) => {
            const isOpen = openFaq === idx;
            return (
              <div
                key={faq.q}
                className="rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden"
              >
                <button
                  type="button"
                  onClick={() => setOpenFaq(isOpen ? null : idx)}
                  className="w-full min-h-[52px] flex items-center justify-between gap-3 px-4 sm:px-5 py-3.5 sm:py-4 text-right text-sm font-bold text-slate-900 dark:text-white hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer"
                >
                  <span className="min-w-0 leading-snug">{faq.q}</span>
                  <ChevronDown
                    className={`w-4 h-4 text-slate-400 shrink-0 transition-transform ${isOpen ? 'rotate-180' : ''}`}
                  />
                </button>
                {isOpen && (
                  <div className="px-4 sm:px-5 pb-4 text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed border-t border-slate-100 dark:border-slate-800 pt-3">
                    {faq.a}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>
    </main>
  );
};
