/**
 * Phase 0 Payload-First Security TDD specification for SiteLedger CMD Firestore Rules.
 * Verifies all 12 adversarial ("Dirty Dozen") attack payloads are denied by firestore.rules.
 */

export interface SecurityTestCase {
  id: number;
  name: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  auth: {
    uid: string;
    email: string;
    email_verified: boolean;
  } | null;
  payload?: Record<string, unknown>;
  expectedResult: 'PERMISSION_DENIED';
  enforcedByRule: string;
}

export const DIRTY_DOZEN_TESTS: SecurityTestCase[] = [
  {
    id: 1,
    name: 'Self-Privilege Escalation on User Create',
    operation: 'create',
    path: '/users/attacker_uid',
    auth: { uid: 'attacker_uid', email: 'attacker@example.com', email_verified: true },
    payload: {
      uid: 'attacker_uid',
      email: 'attacker@example.com',
      displayName: 'Attacker',
      role: 'admin',
      createdAt: 'SERVER_TIMESTAMP',
      updatedAt: 'SERVER_TIMESTAMP',
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'users.create enforces incoming().role == "staff" for non-admins',
  },
  {
    id: 2,
    name: 'Role Tampering on User Update',
    operation: 'update',
    path: '/users/regular_uid',
    auth: { uid: 'regular_uid', email: 'worker@example.com', email_verified: true },
    payload: { role: 'admin', updatedAt: 'SERVER_TIMESTAMP' },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'users.update non-admin action branch allows only displayName and updatedAt',
  },
  {
    id: 3,
    name: 'Shadow Field Injection on CmdRecord Create',
    operation: 'create',
    path: '/cmd_records/locations__1',
    auth: { uid: 'admin_uid', email: 'siddiquealiahmed123@gmail.com', email_verified: true },
    payload: {
      tableName: 'locations',
      recordId: '1',
      ownerId: 'admin_uid',
      fields: { id: 1, name: 'Site A' },
      isDeleted: false,
      syncedByEmail: 'siddiquealiahmed123@gmail.com',
      bypassAudit: true,
      createdAt: 'SERVER_TIMESTAMP',
      updatedAt: 'SERVER_TIMESTAMP',
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'isValidCmdRecord rejects unknown keys via data.keys().hasOnly(...)',
  },
  {
    id: 4,
    name: 'Email Spoofing Attack (Unverified Admin Email)',
    operation: 'get',
    path: '/cmd_records/locations__1',
    auth: { uid: 'spoof_uid', email: 'siddiquealiahmed123@gmail.com', email_verified: false },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'isBootstrapAdmin requires request.auth.token.email_verified == true',
  },
  {
    id: 5,
    name: 'PII Blanket Read Across Users',
    operation: 'get',
    path: '/users/victim_uid',
    auth: { uid: 'other_uid', email: 'other@example.com', email_verified: true },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'users.get allows only isOwner(userId) || isAdmin()',
  },
  {
    id: 6,
    name: 'Path ID Poisoning Attack',
    operation: 'create',
    path: `/cmd_records/${'a'.repeat(200)}`,
    auth: { uid: 'admin_uid', email: 'siddiquealiahmed123@gmail.com', email_verified: true },
    payload: {
      tableName: 'locations',
      recordId: '1',
      ownerId: 'admin_uid',
      fields: { id: 1 },
      isDeleted: false,
      syncedByEmail: 'siddiquealiahmed123@gmail.com',
      createdAt: 'SERVER_TIMESTAMP',
      updatedAt: 'SERVER_TIMESTAMP',
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'isValidId enforces id.size() <= 128 && id.matches("^[a-zA-Z0-9_\\\\-]+$")',
  },
  {
    id: 7,
    name: 'Identity Spoofing on CmdRecord Create',
    operation: 'create',
    path: '/cmd_records/expenses__99',
    auth: { uid: 'manager_uid', email: 'manager@example.com', email_verified: true },
    payload: {
      tableName: 'expenses',
      recordId: '99',
      ownerId: 'victim_uid',
      fields: { id: 99, amount: 500 },
      isDeleted: false,
      syncedByEmail: 'manager@example.com',
      createdAt: 'SERVER_TIMESTAMP',
      updatedAt: 'SERVER_TIMESTAMP',
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'isValidCmdRecord verifies data.ownerId == request.auth.uid',
  },
  {
    id: 8,
    name: 'Immutable Field Tampering (createdAt / ownerId)',
    operation: 'update',
    path: '/cmd_records/locations__1',
    auth: { uid: 'manager_uid', email: 'manager@example.com', email_verified: true },
    payload: {
      ownerId: 'another_uid',
      createdAt: '1999-01-01T00:00:00Z',
      updatedAt: 'SERVER_TIMESTAMP',
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'cmd_records.update enforces incoming().ownerId == existing().ownerId && incoming().createdAt == existing().createdAt',
  },
  {
    id: 9,
    name: 'Client Timestamp Forgery',
    operation: 'create',
    path: '/cmd_records/contracts__1',
    auth: { uid: 'admin_uid', email: 'siddiquealiahmed123@gmail.com', email_verified: true },
    payload: {
      tableName: 'contracts',
      recordId: '1',
      ownerId: 'admin_uid',
      fields: { id: 1 },
      isDeleted: false,
      syncedByEmail: 'siddiquealiahmed123@gmail.com',
      createdAt: '2020-01-01T00:00:00Z',
      updatedAt: '2020-01-01T00:00:00Z',
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'cmd_records.create mandates incoming().createdAt == request.time && incoming().updatedAt == request.time',
  },
  {
    id: 10,
    name: 'Orphaned Backup Shard Write',
    operation: 'create',
    path: '/daily_backups/2026-11-29/shards/shard_0',
    auth: { uid: 'admin_uid', email: 'siddiquealiahmed123@gmail.com', email_verified: true },
    payload: {
      backupDate: '2026-11-29',
      shardIndex: 0,
      totalShards: 1,
      ownerId: 'admin_uid',
      records: [{ tableName: 'locations', recordId: '1', fields: { id: 1 } }],
      createdAt: 'SERVER_TIMESTAMP',
      updatedAt: 'SERVER_TIMESTAMP',
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'shards.create enforces existsAfter(/databases/$(database)/documents/daily_backups/$(backupDate))',
  },
  {
    id: 11,
    name: 'Array Overflow & Invalid Table Name Poisoning',
    operation: 'create',
    path: '/daily_backups/2026-11-29/shards/shard_0',
    auth: { uid: 'admin_uid', email: 'siddiquealiahmed123@gmail.com', email_verified: true },
    payload: {
      backupDate: '2026-11-29',
      shardIndex: 0,
      totalShards: 1,
      ownerId: 'admin_uid',
      records: Array.from({ length: 150 }, (_, i) => ({ tableName: 'drop_tables', recordId: String(i) })),
      createdAt: 'SERVER_TIMESTAMP',
      updatedAt: 'SERVER_TIMESTAMP',
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'isValidBackupShard enforces data.records.size() <= 80',
  },
  {
    id: 12,
    name: 'Unauthorized Permanent Delete on CmdRecord',
    operation: 'delete',
    path: '/cmd_records/locations__1',
    auth: { uid: 'manager_uid', email: 'manager@example.com', email_verified: true },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'cmd_records.delete requires isAdmin()',
  },
];
