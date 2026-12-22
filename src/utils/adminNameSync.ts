import {
  collection,
  doc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {db} from '../lib/firebase';

export interface PropagateAdminNameOptions {
  uid: string;
  newName: string;
  oldName?: string;
  photoURL?: string;
}

/**
 * Propagates an admin's updated display name (and optional photoURL) to existing
 * notification comments, notification/comment reactions, support chat messages,
 * and hosted live sessions so every user sees the new name immediately.
 */
export async function propagateAdminDisplayName({
  uid,
  newName,
  oldName,
  photoURL,
}: PropagateAdminNameOptions): Promise<void> {
  const cleanName = newName.trim().slice(0, 100);
  if (!uid || !cleanName) return;

  const cleanPhoto = (photoURL || '').trim().slice(0, 500);
  const patchBase: Record<string, unknown> = {userName: cleanName};
  if (cleanPhoto) patchBase.photoURL = cleanPhoto;

  // 1) Notification comments & reactions authored by this admin
  try {
    const notifsSnap = await getDocs(query(collection(db, 'notifications'), limit(100)));
    for (const notifDoc of notifsSnap.docs) {
      const notifId = notifDoc.id;

      // Reaction on notification itself
      try {
        await updateDoc(doc(db, 'notifications', notifId, 'reactions', uid), patchBase);
      } catch {
        // Admin may not have reacted to this notification
      }

      // Comments on notification
      try {
        const commentsSnap = await getDocs(
          query(collection(db, 'notifications', notifId, 'comments'), limit(200))
        );
        const batch = writeBatch(db);
        let ops = 0;

        for (const commentDoc of commentsSnap.docs) {
          const data = commentDoc.data();
          if (data.uid === uid) {
            if (data.userName !== cleanName || (cleanPhoto && data.photoURL !== cleanPhoto)) {
              batch.update(commentDoc.ref, patchBase);
              ops++;
            }
          }

          // Check admin's reaction on this comment
          try {
            await updateDoc(
              doc(db, 'notifications', notifId, 'comments', commentDoc.id, 'reactions', uid),
              patchBase
            );
          } catch {
            // Admin may not have reacted to this comment
          }
        }

        if (ops > 0) {
          await batch.commit();
        }
      } catch (err) {
        console.warn('Admin name sync failed on notification comments:', notifId, err);
      }
    }
  } catch (err) {
    console.warn('Admin name sync failed while scanning notifications:', err);
  }

  // 2) Support chat messages sent by admin
  try {
    const chatsSnap = await getDocs(query(collection(db, 'supportChats'), limit(100)));
    for (const chatDoc of chatsSnap.docs) {
      try {
        const msgsSnap = await getDocs(
          query(
            collection(db, 'supportChats', chatDoc.id, 'messages'),
            where('sender', '==', 'admin'),
            limit(200)
          )
        );
        let batch = writeBatch(db);
        let ops = 0;
        for (const msgDoc of msgsSnap.docs) {
          const data = msgDoc.data();
          const belongsToAdmin = data.senderUid === uid || !data.senderUid;
          if (!belongsToAdmin) continue;
          if (
            data.senderName === cleanName &&
            data.senderUid === uid &&
            (!cleanPhoto || data.senderPhotoURL === cleanPhoto)
          ) {
            continue;
          }
          const msgPatch: Record<string, unknown> = {
            senderName: cleanName,
            senderUid: uid,
          };
          if (cleanPhoto) msgPatch.senderPhotoURL = cleanPhoto;
          batch.update(msgDoc.ref, msgPatch);
          ops++;
          if (ops >= 400) {
            await batch.commit();
            batch = writeBatch(db);
            ops = 0;
          }
        }
        if (ops > 0) {
          await batch.commit();
        }
      } catch (err) {
        console.warn('Admin name sync failed on chat thread:', chatDoc.id, err);
      }
    }
  } catch (err) {
    console.warn('Admin name sync failed while scanning supportChats:', err);
  }

  // 3) Live sessions where this admin is host or creator
  try {
    const hostSnap = await getDocs(
      query(collection(db, 'liveSessions'), where('hostUid', '==', uid), limit(100))
    );
    const createdSnap = await getDocs(
      query(collection(db, 'liveSessions'), where('createdBy', '==', uid), limit(100))
    );
    const handled = new Set<string>();
    const batch = writeBatch(db);
    let ops = 0;

    for (const sDoc of [...hostSnap.docs, ...createdSnap.docs]) {
      if (handled.has(sDoc.id)) continue;
      handled.add(sDoc.id);
      const data = sDoc.data();
      const patch: Record<string, unknown> = {};
      if (data.hostUid === uid && data.hostName !== cleanName) {
        patch.hostName = cleanName;
      }
      if (
        data.createdBy === uid &&
        (!oldName || data.teacherName === oldName || data.teacherName === data.hostName)
      ) {
        if (data.teacherName !== cleanName) {
          patch.teacherName = cleanName;
        }
      }
      if (Object.keys(patch).length > 0) {
        patch.updatedAt = serverTimestamp();
        batch.update(sDoc.ref, patch);
        ops++;
      }
    }
    if (ops > 0) {
      await batch.commit();
    }
  } catch (err) {
    console.warn('Admin name sync failed on liveSessions:', err);
  }
}
