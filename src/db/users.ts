import { and, eq, sql } from 'drizzle-orm';
import { isCloudSqlConfigured, pgDb } from './index.ts';
import { cloudUsers } from './schema.ts';

export async function getOrCreateCloudUser(uid: string, email: string, role = 'staff') {
  try {
    const result = await pgDb
      .insert(cloudUsers)
      .values({
        uid,
        email,
        role,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: cloudUsers.uid,
        set: {
          email,
          updatedAt: new Date(),
        },
      })
      .returning();

    return result[0];
  } catch (error) {
    console.error('Cloud user upsert failed:', error);
    throw new Error('Unable to synchronize user profile with permanent database.', { cause: error });
  }
}

export async function isCloudAdminEmail(email: string): Promise<boolean> {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !isCloudSqlConfigured()) return false;
  try {
    const rows = await pgDb
      .select({ id: cloudUsers.id })
      .from(cloudUsers)
      .where(and(eq(sql`LOWER(${cloudUsers.email})`, cleanEmail), eq(cloudUsers.role, 'admin')))
      .limit(1);
    return rows.length > 0;
  } catch {
    return false;
  }
}
