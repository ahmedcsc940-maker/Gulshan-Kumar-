import { pgDb } from './index.ts';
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
