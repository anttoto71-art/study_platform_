import {collection, doc, serverTimestamp, writeBatch} from 'firebase/firestore';
import {db, handleFirestoreError, OperationType} from '../lib/firebase';
import {HERO_IMAGES} from '../types';

/**
 * Explicitly invoked by admin once to seed sample library items and exams strictly for grades 4-9.
 */
export async function seedStarterContent(adminUid: string): Promise<{libraryCount: number; examCount: number}> {
  const batch = writeBatch(db);

  const sampleLibrary = [
    {
      title: 'الكتاب المدرسي — الرياضيات (الفصل الأول) - رابعة ابتدائي',
      category: 'textbooks',
      gradeId: 4,
      folder: 'الفصل الدراسي الأول',
      subject: 'الرياضيات',
      description: 'كتاب الوزارة المعتمد للصف الرابع الابتدائي مع أمثلة وتدريبات على كل درس.',
      fileUrl: HERO_IMAGES.textbooks,
      fileSizeMb: 12.1,
      pagesCount: 140,
      orderIndex: 1,
      isHealthy: true,
    },
    {
      title: 'ملخص العلوم — الطاقة والوقود - خامسة ابتدائي',
      category: 'summaries',
      gradeId: 5,
      folder: 'الوحدة الأولى',
      subject: 'العلوم',
      description: 'ملخص مبسط ومرتب بأهم المفاهيم والمقارنات للصف الخامس الابتدائي.',
      fileUrl: HERO_IMAGES.notes,
      fileSizeMb: 4.3,
      pagesCount: 32,
      orderIndex: 1,
      isHealthy: true,
    },
    {
      title: 'الدرس 1 — الأعداد الطبيعية وترتيبها - سادسة ابتدائي',
      category: 'textbooks',
      gradeId: 6,
      folder: 'الوحدة الأولى',
      subject: 'الرياضيات',
      description: 'شرح واضح للأعداد والعمليات الحسابية الأساسية وتمارين صفية.',
      fileUrl: HERO_IMAGES.exams,
      fileSizeMb: 5.1,
      pagesCount: 34,
      orderIndex: 1,
      isHealthy: true,
    },
    {
      title: 'ملزمة اللغة العربية — القواعد النحوية - أولى إعدادي',
      category: 'notes',
      gradeId: 7,
      folder: 'الفصل الدراسي الأول',
      subject: 'اللغة العربية',
      description: 'مذكرة شاملة لقواعد النحو وتدريبات محلولة للصف الأول الإعدادي.',
      fileUrl: HERO_IMAGES.notes,
      fileSizeMb: 6.2,
      pagesCount: 44,
      orderIndex: 1,
      isHealthy: true,
    },
    {
      title: 'مذكرة شرح الوحدة الأولى — العلوم والفيزياء المبسّطة',
      category: 'notes',
      gradeId: 9,
      folder: 'الوحدة الأولى',
      subject: 'العلوم',
      description: 'شرح مرتب بالقوانين والرسوم التوضيحية وأهم مسائل الامتحانات المتوقعة.',
      fileUrl: HERO_IMAGES.notes,
      fileSizeMb: 6.8,
      pagesCount: 48,
      orderIndex: 1,
      isHealthy: true,
    },
    {
      title: 'الكتاب المدرسي — الرياضيات (الجبر والهندسة) - ثالثة إعدادي',
      category: 'textbooks',
      gradeId: 9,
      folder: 'الفصل الدراسي الأول',
      subject: 'الرياضيات',
      description: 'النسخة الرسمية الكاملة من كتاب الوزارة للرياضيات للصف الثالث الإعدادي.',
      fileUrl: HERO_IMAGES.textbooks,
      fileSizeMb: 14.2,
      pagesCount: 164,
      orderIndex: 2,
      isHealthy: true,
    },
  ];

  for (const item of sampleLibrary) {
    const ref = doc(collection(db, 'libraryItems'));
    batch.set(ref, {
      ...item,
      createdBy: adminUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }

  const sampleExams = [
    {
      title: 'اختبار الدرس الأول — القوى والحركة',
      examType: 'lesson',
      gradeId: 9,
      subject: 'العلوم',
      durationMinutes: 30,
      totalMarks: 10,
      questionsCount: 4,
      sourceFileName: 'علوم_٣إعدادي_الدرس1.docx',
      isPublished: true,
      questions: [
        {
          id: 'q1',
          type: 'mcq',
          prompt: 'وحدة قياس السرعة في النظام الدولي هي:',
          options: ['متر / ثانية', 'متر × ثانية', 'ثانية / متر', 'كيلوجرام / متر'],
          correctAnswer: 'متر / ثانية',
          marks: 2,
          section: 'اختيار من متعدد',
        },
        {
          id: 'q2',
          type: 'true_false',
          prompt: 'تكون السرعة المتوسطة للجسم مساوية لسرعته في أي لحظة عندما يتحرك بسرعة منتظمة.',
          options: ['صح', 'خطأ'],
          correctAnswer: 'صح',
          marks: 2,
          section: 'صح أو خطأ',
        },
        {
          id: 'q3',
          type: 'order',
          prompt: 'رتّب وحدات قياس الزمن التالية من الأصغر إلى الأكبر:',
          options: ['الثانية', 'الدقيقة', 'الساعة', 'اليوم'],
          correctAnswer: 'الثانية | الدقيقة | الساعة | اليوم',
          marks: 3,
          section: 'رتّب العناصر',
        },
        {
          id: 'q4',
          type: 'essay',
          prompt: 'علل: لا يمكن عمليًا أن يتحرك جسم بسرعة منتظمة طوال الوقت في الشوارع المزدحمة.',
          options: [],
          correctAnswer: 'بسبب تغير أحوال الطريق والزحام وإشارات المرور مما يؤدي إلى تغير سرعة الجسم بين الزيادة والنقصان.',
          marks: 3,
          section: 'أسئلة مقالية',
        },
      ],
    },
    {
      title: 'اختبار الوحدة الأولى — العمليات الحسابية والكسور',
      examType: 'unit',
      gradeId: 6,
      subject: 'الرياضيات',
      durationMinutes: 25,
      totalMarks: 6,
      questionsCount: 3,
      sourceFileName: 'رياضيات_٦ابتدائي_وحدة1.docx',
      isPublished: true,
      questions: [
        {
          id: 'q1',
          type: 'mcq',
          prompt: 'ناتج جمع 1/2 + 1/4 يساوي:',
          options: ['3/4', '2/6', '1/3', '5/4'],
          correctAnswer: '3/4',
          marks: 2,
          section: 'اختيار من متعدد',
        },
        {
          id: 'q2',
          type: 'true_false',
          prompt: 'الصفر هو أصغر عدد طبيعي.',
          options: ['صح', 'خطأ'],
          correctAnswer: 'صح',
          marks: 2,
          section: 'صح أو خطأ',
        },
        {
          id: 'q3',
          type: 'essay',
          prompt: 'اذكر خطوتين لتوحيد مقامي كسرين مختلفين.',
          options: [],
          correctAnswer: 'إيجاد المضاعف المشترك الأصغر للمقامين ثم ضرب البسط والمقام في نفس العامل للحصول على كسور متكافئة.',
          marks: 2,
          section: 'أسئلة مقالية',
        },
      ],
    },
    {
      title: 'اختبار سريع — الأعداد الكبيرة والقيمة المكانية',
      examType: 'lesson',
      gradeId: 4,
      subject: 'الرياضيات',
      durationMinutes: 20,
      totalMarks: 4,
      questionsCount: 2,
      sourceFileName: 'رياضيات_٤ابتدائي_درس1.docx',
      isPublished: true,
      questions: [
        {
          id: 'q1',
          type: 'mcq',
          prompt: 'القيمة المكانية للرقم 5 في العدد 5,420 هي:',
          options: ['آحاد الألوف', 'مئات', 'عشرات', 'آحاد'],
          correctAnswer: 'آحاد الألوف',
          marks: 2,
          section: 'اختيار من متعدد',
        },
        {
          id: 'q2',
          type: 'true_false',
          prompt: 'العدد 1000 هو أصغر عدد مكون من 4 أرقام.',
          options: ['صح', 'خطأ'],
          correctAnswer: 'صح',
          marks: 2,
          section: 'صح أو خطأ',
        },
      ],
    },
  ];

  for (const exam of sampleExams) {
    const ref = doc(collection(db, 'exams'));
    batch.set(ref, {
      ...exam,
      createdBy: adminUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }

  batch.set(doc(db, 'settings', 'platform'), {
    showModelAnswers: true,
    aiGradingEnabled: true,
    aiDailyLimit: 250,
    pdfProtection: true,
    activityRetentionDays: 90,
    alertPendingThreshold: 25,
    updatedBy: adminUid,
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'seedStarterContent');
  }

  return {libraryCount: sampleLibrary.length, examCount: sampleExams.length};
}
