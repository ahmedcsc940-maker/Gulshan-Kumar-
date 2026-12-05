# SiteLedger CMD — Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. **Default Deny**: Any unmatched path under `/databases/{database}/documents` is strictly denied (`allow read, write: if false`).
2. **Verified Email Gate**: Every authenticated write requires `request.auth != null && request.auth.token.email_verified == true`.
3. **No Self-Assigned Admin Privileges**: A regular signed-in user creating `/users/{uid}` may ONLY set `role == 'staff'` (never `'admin'` or `'manager'`), and cannot modify `role` on update unless they are already an Admin.
4. **PII Isolation**: `/users/{userId}` documents (containing email and displayName) are readable ONLY by the document owner (`request.auth.uid == userId`) or an Admin. Blanket `list` on `/users` is forbidden for non-admins.
5. **Path ID Hardening**: Every document ID (`userId`, `recordKey`, `chunkKey`, `backupDate`, `shardId`, `docId`) is validated against `^[a-zA-Z0-9_\-]+$` (or strict `YYYY-MM-DD` for `backupDate`) with strict length caps.
6. **Master Gate on Subcollections**: `/daily_backups/{backupDate}/shards/{shardId}` verifies parent `/daily_backups/{backupDate}` exists via `exists()` (or `existsAfter()` on atomic batch create) and matches `backupDate`.
7. **Strict Schema & No Shadow Fields**: Every create checks `hasAll(...) && hasOnly(...)` and every update enforces `affectedKeys().hasOnly(...)` inside named action branches wrapped by `isValid[Entity](incoming())`.
8. **Immutable Ownership & Temporal Integrity**: `ownerId` and `createdAt` are immutable after create; `createdAt == request.time` on create and `updatedAt == request.time` on create and update.
9. **Terminal State Locking**: Once a `/daily_backups/{backupDate}` document reaches `status == 'Archived'`, non-admins cannot mutate it (only Admin can override).
10. **Soft-Delete Protection**: Standard record sync never hard-deletes `/cmd_records/{recordKey}`; permanent deletion is strictly Admin-only.
11. **Secure List Queries (Zero `get()`/`exists()` in `allow list`)**: Every `allow list` checks `isBootstrapAdmin()` (token email + `email_verified == true`, zero DB reads) OR `resource.data.ownerId == request.auth.uid`.
12. **Bounded Arrays**: `DailyBackupShard.records` is strictly bounded to `.size() <= 80` and validates element type when non-empty.

## 2. The "Dirty Dozen" Attack Payloads (All Must Fail with PERMISSION_DENIED)
1. **Self-Privilege Escalation on User Create**: Regular user creates `/users/{uid}` with `role: "admin"`.
2. **Role Tampering on User Update**: Regular user updates `/users/{uid}` changing `role` from `"staff"` to `"admin"`.
3. **Shadow Field Injection on CmdRecord Create**: Caller includes ghost field `bypassAudit: true` on `/cmd_records/locations__1`.
4. **Email Spoofing Attack**: Token has admin email `siddiquealiahmed123@gmail.com` with `email_verified: false`.
5. **PII Blanket Read**: Non-admin user attempts `get` on another user's `/users/{otherUid}` document.
6. **ID Poisoning Attack**: Caller writes `/cmd_records/{1500-char-id}` or invalid characters `locations$1`.
7. **Identity Spoofing on Record Create**: Non-admin creates `/cmd_records/expenses__99` with `ownerId: "victim_uid"`.
8. **Immutable Field Tampering**: Caller updates `/cmd_records/locations__1` attempting to mutate `createdAt` or `ownerId`.
9. **Client Timestamp Forgery**: Caller sends client-forged `updatedAt` instead of `serverTimestamp()` (`request.time`).
10. **Orphaned Backup Shard Write**: Caller writes `/daily_backups/2026-11-29/shards/shard_0` when parent `/daily_backups/2026-11-29` does not exist.
11. **Array Denial-of-Wallet Overflow**: Caller writes a `DailyBackupShard` with `records.length === 150` (exceeding max 80) or invalid table name `"drop_tables"`.
12. **Unauthorized Permanent Delete / Unscoped List**: Non-admin attempts `delete` on `/cmd_records/locations__1` or unscoped `list` on `/daily_backups` without matching `ownerId`.
