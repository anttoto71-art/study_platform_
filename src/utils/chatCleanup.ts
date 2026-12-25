import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  query,
  writeBatch,
} from 'firebase/firestore';
import {db} from '../lib/firebase';

const DELETE_BATCH_SIZE = 400;

/**
 * Deletes a chat thread's `messages` subcollection in batches FIRST (so parent-existence
 * security rule checks keep passing), then deletes the parent thread document.
 */
export async function deleteChatThreadWithMessages(
  collectionName: 'supportChats' | 'libraryChatThreads' | 'teacherStudentThreads',
  threadId: string,
): Promise<void> {
  const safeId = threadId.trim();
  if (!safeId) {
    throw new Error('Invalid chat thread id');
  }

  const messagesCol = collection(db, collectionName, safeId, 'messages');

  // Guard against accidental infinite loops on unexpected server state
  for (let pass = 0; pass < 50; pass++) {
    const snap = await getDocs(query(messagesCol, limit(DELETE_BATCH_SIZE)));
    if (snap.empty) break;
    const batch = writeBatch(db);
    snap.docs.forEach((msgDoc) => {
      batch.delete(msgDoc.ref);
    });
    await batch.commit();
    if (snap.size < DELETE_BATCH_SIZE) break;
  }

  await deleteDoc(doc(db, collectionName, safeId));
}
