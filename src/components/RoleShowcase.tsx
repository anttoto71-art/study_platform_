import React, {useState} from 'react';
import {Link} from 'react-router-dom';
import {ArrowLeft, BookOpen, GraduationCap, Printer} from 'lucide-react';
import {useApp} from '../contexts/AppContext';

interface RoleCardItem {
  id: 'student' | 'teacher' | 'library';
  title: string;
  description: string;
  tasks: string;
  image: string;
  alt: string;
  ctaLabel: string;
  to: string;
  fallbackIcon: React.ReactNode;
}

const RoleImage: React.FC<{src: string; alt: string; fallbackIcon: React.ReactNode}> = ({
  src,
  alt,
  fallbackIcon,
}) => {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <div className="w-full h-full min-h-[170px] flex items-center justify-center bg-slate-100 dark:bg-slate-800 text-slate-400">
        {fallbackIcon}
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="w-full h-full object-cover object-center transition-transform duration-300 group-hover:scale-[1.02]"
    />
  );
};

export const RoleShowcase: React.FC = () => {
  const {user, isTeacher, isLibrarian, isAdmin} = useApp();

  const roles: RoleCardItem[] = [
    {
      id: 'student',
      title: 'الطالب',
      description: 'مكانك للمذاكرة اليومية ومتابعة مستواك في كل مادة وصف دراسي بسهولة.',
      tasks: 'تصفح الكتب والملازم · حل الامتحانات وتدريب الأخطاء · حضور الحصص المباشرة · متابعة النتائج ولوحة الشرف',
      image: '/src/assets/images/role_student_study_1798034538297.jpg',
      alt: 'طالب يذاكر من الكتب والدفتر وجهاز الحاسوب',
      ctaLabel: user && !isTeacher && !isLibrarian && !isAdmin ? 'ابدأ امتحانًا' : 'تصفح المناهج والامتحانات',
      to: user && !isTeacher && !isLibrarian && !isAdmin ? '/exams' : '/library',
      fallbackIcon: <BookOpen className="w-8 h-8" />,
    },
    {
      id: 'teacher',
      title: 'المعلم',
      description: 'مساحة متكاملة لرفع محتواك، متابعة طلابك، وإدارة حصصك واختباراتك من مكان واحد.',
      tasks: 'رفع الملازم والملخصات · إنشاء الامتحانات وتصحيح الإجابات · تقديم الحصص المباشرة · الرد على بلاغات الأسئلة',
      image: '/src/assets/images/role_teacher_lesson_1798034539153.jpg',
      alt: 'معلمة تراجع أوراق الامتحانات وتُعدّ الدرس',
      ctaLabel: isTeacher || isAdmin ? 'فتح لوحة المعلم' : 'عرض الحصص المباشرة',
      to: isTeacher || isAdmin ? '/admin?tab=exams' : '/live',
      fallbackIcon: <GraduationCap className="w-8 h-8" />,
    },
    {
      id: 'library',
      title: 'المكتبة والطباعة',
      description: 'استقبال طلبات طباعة الملازم والملفات، عرض المنتجات، والتواصل المباشر مع الطلاب والمعلمين.',
      tasks: 'متابعة حالة طلبات الطباعة · إدارة المنتجات والأسعار · استقبال الملفات الكبيرة · رسائل العملاء الفورية',
      image: '/src/assets/images/role_print_library_1798034537367.jpg',
      alt: 'مكتبة طباعة منظمة مع ملازم مطبوعة وطابعة حديثة',
      ctaLabel: isLibrarian ? 'إدارة طلبات الطباعة' : 'فتح مركز الطباعة',
      to: isLibrarian ? '/admin?tab=print' : '/print',
      fallbackIcon: <Printer className="w-8 h-8" />,
    },
  ];

  return (
    <section aria-label="أدوار ومهام منصة المذاكرة" className="space-y-4">
      <div className="space-y-1">
        <h2 className="text-xl sm:text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white">
          منصة واحدة لكل من الطالب والمعلم والمكتبة
        </h2>
        <p className="text-sm text-slate-600 dark:text-slate-400">
          تعرّف بسرعة على مهام كل دور داخل منصة المذاكرة.
        </p>
      </div>

      <div className="space-y-4">
        {roles.map((role) => (
          <article
            key={role.id}
            className="group grid grid-cols-1 md:grid-cols-12 items-stretch rounded-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden hover:border-[#0B57D0]/60 transition-colors min-w-0"
          >
            <div className="md:col-span-5 lg:col-span-4 aspect-[16/10] md:aspect-auto md:h-[196px] overflow-hidden bg-slate-100 dark:bg-slate-800">
              <RoleImage src={role.image} alt={role.alt} fallbackIcon={role.fallbackIcon} />
            </div>

            <div className="md:col-span-7 lg:col-span-8 p-4 sm:p-6 flex flex-col justify-center gap-2 min-w-0">
              <h3 className="text-base sm:text-xl font-extrabold text-slate-900 dark:text-white">
                {role.title}
              </h3>
              <p className="text-sm text-slate-700 dark:text-slate-200 leading-relaxed max-w-2xl">
                {role.description}
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                {role.tasks}
              </p>
              <div className="pt-1">
                <Link
                  to={role.to}
                  className="inline-flex min-h-[36px] items-center gap-1.5 text-sm font-semibold text-[#0B57D0] dark:text-blue-400 hover:underline whitespace-nowrap"
                >
                  {role.ctaLabel}
                  <ArrowLeft className="w-4 h-4 shrink-0" />
                </Link>
              </div>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
};
