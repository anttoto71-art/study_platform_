import { useEffect, useMemo, useState } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../lib/firebase';
import { useApp } from '../contexts/AppContext';
import type { TeacherEnrollment } from '../types';

export interface StudentEnrollmentsState {
  enrollments: TeacherEnrollment[];
  approvedTeacherUids: Set<string>;
  approvedTeacherUidList: string[];
  enrollmentByTeacher: Map<string, TeacherEnrollment>;
  loading: boolean;
}

/**
 * Real-time subscription to the signed-in student's teacher join/follow enrollments.
 * Staff accounts do not need student enrollment records here (they view all/own in AdminPage).
 */
export function useStudentEnrollments(): StudentEnrollmentsState {
  const { user, isStaff, authReady } = useApp();
  const [enrollments, setEnrollments] = useState<TeacherEnrollment[]>([]);
  const [loading, setLoading] = useState<boolean>(false);

  const userUid = user?.uid ?? '';
  const shouldListen = authReady && Boolean(userUid) && !isStaff;

  useEffect(() => {
    if (!shouldListen) {
      setEnrollments([]);
      setLoading(false);
      return;
    }

    setLoading(true);
    const q = query(
      collection(db, 'teacherEnrollments'),
      where('studentUid', '==', userUid)
    );

    const unsub = onSnapshot(
      q,
      (snap) => {
        const list: TeacherEnrollment[] = snap.docs.map((d) => ({
          ...(d.data() as Omit<TeacherEnrollment, 'id'>),
          id: d.id,
        }));
        setEnrollments(list);
        setLoading(false);
      },
      (err) => {
        console.warn('[useStudentEnrollments] listener error:', err);
        setEnrollments([]);
        setLoading(false);
      }
    );

    return () => unsub();
  }, [shouldListen, userUid]);

  const approvedTeacherUids = useMemo(() => {
    const set = new Set<string>();
    for (const e of enrollments) {
      if (e.status === 'approved' && e.teacherUid) {
        set.add(e.teacherUid);
      }
    }
    return set;
  }, [enrollments]);

  const approvedTeacherUidList = useMemo(
    () => Array.from(approvedTeacherUids).sort(),
    [approvedTeacherUids]
  );

  const enrollmentByTeacher = useMemo(() => {
    const map = new Map<string, TeacherEnrollment>();
    for (const e of enrollments) {
      if (e.teacherUid) {
        map.set(e.teacherUid, e);
      }
    }
    return map;
  }, [enrollments]);

  return {
    enrollments,
    approvedTeacherUids,
    approvedTeacherUidList,
    enrollmentByTeacher,
    loading,
  };
}

export function canStudentViewItem(
  item: { visibility?: 'public' | 'teacher_students'; teacherUid?: string; createdBy?: string },
  approvedTeacherUids: Set<string>,
  isStaffUser: boolean
): boolean {
  if (isStaffUser) return true;
  if (item.visibility !== 'teacher_students') return true;
  if (item.teacherUid && approvedTeacherUids.has(item.teacherUid)) return true;
  if (item.createdBy && approvedTeacherUids.has(item.createdBy)) return true;
  return false;
}
