# Security Specification — منصة المذاكرة

## 1. Core Data Invariants
1. **PII Isolation**: `students/{studentId}` holds phone/email and may only be read by the owning UID or a verified admin/viewer. Public grade rankings live strictly in non-PII `leaderboardEntries/{entryId}`.
2. **Role Integrity**: `admins/{adminId}` is writable only by verified admins (`isAdmin()`). Students cannot self-assign `admin` or `viewer` roles on any document. The bootstrapped owner email `anttoto71@gmail.com` requires `email_verified == true`.
3. **Immutable Ownership & Timestamps**: `uid`, `createdAt`, `openedAtMs`, and `submittedAt` are immutable after creation; `createdAt`/`updatedAt` must equal `request.time`.
4. **Content Write Protection**: Only full admins (`isFullAdmin()`) may create/update/delete `libraryItems`, `exams`, `settings`, `alerts`, `admins`, and `adminAudit`. Viewers (`isViewerOrAdmin()`) are strictly read-only.
5. **Exam Integrity**: `examOpens/{openId}` stores a student's start timestamp once and cannot be updated to reset the timer. `attempts/{attemptId}` validates bounded item lists (≤ 50) and forbids student deletion.
6. **Zero-Trust Queries**: Every `allow list` on private collections (`attempts`, `examDrafts`, `examOpens`, `fileViews`, `mistakeLogs`, `notificationReads`, `supportRequests`) enforces `resource.data.uid == request.auth.uid || isViewerOrAdmin()`.

## 2. Dirty Dozen Adversarial Payloads (Must Return PERMISSION_DENIED)
1. **Self-Admin Escalation**: Student creates `/admins/{uid}` with `{ role: "admin" }`.
2. **Shadow Field Injection**: Student updates `/students/{uid}` with extra field `{ isVerified: true }`.
3. **Timer Reset Tampering**: Student updates `/examOpens/{openId}` to shift `openedAtMs` forward.
4. **Attempt Ownership Spoofing**: Student creates `/attempts/{id}` with `uid: "otherUserUid"`.
5. **Cross-Student PII Scraping**: Student calls `get /students/otherUserUid` or `list /students`.
6. **Unverified Admin Email Spoof**: User with email `anttoto71@gmail.com` and `email_verified: false` writes `/settings/platform`.
7. **ID Poisoning**: Creating `/exams/{1500_char_string}` violating `isValidId()`.
8. **Exam Tampering by Student**: Student updates `/exams/{examId}` changing `questions`.
9. **Viewer Write Attempt**: User with `admins/{uid}.role == "viewer"` deletes `/libraryItems/{id}`.
10. **Forged Timestamp**: Creating `/attempts/{id}` with client-supplied past `submittedAt` != `request.time`.
11. **Oversized Array Poisoning**: Creating `/attempts/{id}` with `items.size() == 100`.
12. **Unscoped Notification Tampering**: Student updates `/notifications/{id}` title or deletes it.
