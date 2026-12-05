import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

// Linked Firebase Auth user directory in Cloud SQL
export const cloudUsers = pgTable('cloud_users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  role: text('role').notNull().default('staff'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// Complete SHA-256 verified SQLite binary snapshots ('live_primary' + permanent timestamped backups)
export const permanentSnapshots = pgTable(
  'permanent_snapshots',
  {
    id: serial('id').primaryKey(),
    snapshotKey: text('snapshot_key').notNull().unique(),
    snapshotType: text('snapshot_type').notNull().default('live'), // 'live' | 'backup' | 'pre_restore'
    label: text('label').notNull().default(''),
    revision: text('revision').notNull().default(''),
    sha256: text('sha256').notNull(),
    sizeBytes: integer('size_bytes').notNull().default(0),
    totalRows: integer('total_rows').notNull().default(0),
    schemaVersion: integer('schema_version').notNull().default(13),
    dbBase64: text('db_base64').notNull(),
    createdBy: text('created_by').notNull().default('system'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_permanent_snapshots_type_created').on(table.snapshotType, table.createdAt),
  ]
);

// Row-level relational mirror of all business records across every module
export const permanentRecords = pgTable(
  'permanent_records',
  {
    id: serial('id').primaryKey(),
    recordKey: text('record_key').notNull().unique(),
    tableName: text('table_name').notNull(),
    recordId: text('record_id').notNull(),
    fieldsJson: jsonb('fields_json').$type<Record<string, unknown>>().notNull(),
    isDeleted: boolean('is_deleted').notNull().default(false),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [index('idx_permanent_records_table').on(table.tableName)]
);

// Permanent storage for uploaded documents, bills, KYC proofs, and measurement files
export const permanentFiles = pgTable('permanent_files', {
  id: serial('id').primaryKey(),
  storageName: text('storage_name').notNull().unique(),
  fileId: text('file_id').notNull().default(''),
  originalName: text('original_name').notNull().default(''),
  mimeType: text('mime_type').notNull().default('application/octet-stream'),
  sizeBytes: integer('size_bytes').notNull().default(0),
  sha256: text('sha256').notNull().default(''),
  contentBase64: text('content_base64').notNull(),
  uploadedAt: timestamp('uploaded_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// Singleton sync revision watermark for instant cold-start container-reset detection
export const permanentSyncState = pgTable('permanent_sync_state', {
  id: integer('id').primaryKey(),
  revision: text('revision').notNull().default(''),
  liveSha256: text('live_sha256').notNull().default(''),
  totalRows: integer('total_rows').notNull().default(0),
  totalFiles: integer('total_files').notNull().default(0),
  lastSyncedBy: text('last_synced_by').notNull().default('system'),
  lastSyncedAt: timestamp('last_synced_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});
