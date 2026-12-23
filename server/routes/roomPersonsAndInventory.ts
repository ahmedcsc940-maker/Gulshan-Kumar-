import { Router, type NextFunction, type Response } from 'express';
import { checkpointDatabase, db } from '../db.ts';
import { persistNowToCloudSql } from '../cloudSqlPersistence.ts';
import {
  getManagerLocationIds,
  getUserWorkOrderIds,
  hasGranularPermission,
  logActivity,
  requireAuth,
  type AuthUser,
  type AuthedRequest,
  type GranularPermissions,
} from '../auth.ts';
import { enforceNoDuplicateEntity, findTableDuplicates } from '../duplicateGuard.ts';

export const roomPersonsAndInventoryRouter = Router();

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const VALID_PERSON_TYPES = ['Labour', 'Owner', 'Owner Staff', 'Kitchen Staff', 'Helper', 'Other'] as const;
const VALID_ITEM_TYPES = [
  'LPG Cylinder',
  'Gas Stove',
  'Utensils',
  'Plates',
  'Buckets',
  'Bedding',
  'Custom Item',
] as const;

function isValidIsoDate(val: unknown): val is string {
  if (typeof val !== 'string') return false;
  const s = val.trim();
  if (!ISO_DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function todayIsoIST(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function toFiniteNumber(val: unknown, fallback = 0): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function toPositiveInt(val: unknown): number | null {
  const n = Number(val);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function cleanStr(val: unknown, maxLen = 200): string {
  return String(val ?? '').trim().slice(0, maxLen);
}

function roundQty(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function persistAfterWrite(): void {
  try {
    checkpointDatabase();
  } catch {
    // non-fatal
  }
  void persistNowToCloudSql().catch(() => {});
}

function hasAnyAccommodationViewPerm(user: AuthUser): boolean {
  if (user.role === 'admin') return true;
  if (user.role !== 'manager') return false;
  return (
    hasGranularPermission(user, 'accommodation_view') ||
    hasGranularPermission(user, 'accommodation_manage') ||
    hasGranularPermission(user, 'rent_manage') ||
    hasGranularPermission(user, 'kitchen_manage') ||
    hasGranularPermission(user, 'cylinder_manage')
  );
}

function requireRoomPermission(perms: Array<keyof GranularPermissions>) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (req.user.role === 'staff') {
      res.status(403).json({ error: 'Access denied. Workers cannot manage room rosters or room inventory.' });
      return;
    }
    if (req.user.role === 'admin') {
      next();
      return;
    }
    if (perms.includes('accommodation_view') && hasAnyAccommodationViewPerm(req.user)) {
      next();
      return;
    }
    if (perms.some((p) => hasGranularPermission(req.user!, p))) {
      next();
      return;
    }
    res.status(403).json({ error: 'Access denied. Administrator has not granted permission for this action.' });
  };
}

interface UserScope {
  isAdmin: boolean;
  locationIds: number[];
  contractIds: number[];
  explicitRoomIds: number[];
  manageRoomIds: number[];
}

function getUserScope(user: AuthUser): UserScope {
  if (user.role === 'admin') {
    return { isAdmin: true, locationIds: [], contractIds: [], explicitRoomIds: [], manageRoomIds: [] };
  }
  const woLocIds = getManagerLocationIds(user.id);
  const contractIds = getUserWorkOrderIds(user.id);
  const explicitRows = db
    .prepare(
      `SELECT ara.room_id, ara.can_manage, ar.location_id
       FROM accommodation_room_access ara
       JOIN accommodation_rooms ar ON ar.id = ara.room_id
       WHERE ara.user_id = ? AND ar.is_deleted = 0`
    )
    .all(user.id) as Array<{ room_id: number; can_manage: number; location_id: number }>;

  const locSet = new Set<number>(woLocIds);
  const explicitRoomIds: number[] = [];
  const manageRoomIds: number[] = [];
  for (const r of explicitRows) {
    explicitRoomIds.push(r.room_id);
    if (r.can_manage === 1) manageRoomIds.push(r.room_id);
    if (r.location_id) locSet.add(r.location_id);
  }
  return {
    isAdmin: false,
    locationIds: Array.from(locSet),
    contractIds,
    explicitRoomIds,
    manageRoomIds,
  };
}

function canUserAccessRoom(
  scope: UserScope,
  room: { id: number; location_id: number; contract_id: number | null },
  requireManage = false
): boolean {
  if (scope.isAdmin) return true;
  if (requireManage && scope.manageRoomIds.includes(room.id)) return true;
  if (!requireManage && scope.explicitRoomIds.includes(room.id)) return true;
  if (room.contract_id) {
    return scope.contractIds.includes(room.contract_id);
  }
  return scope.locationIds.includes(room.location_id);
}

function getRoomIfAccessible(
  scope: UserScope,
  roomId: number,
  requireManage = false
):
  | {
      ok: true;
      room: { id: number; room_code: string; room_name: string; location_id: number; contract_id: number | null; status: string };
    }
  | { ok: false; status: number; error: string } {
  const room = db
    .prepare(`SELECT id, room_code, room_name, location_id, contract_id, status FROM accommodation_rooms WHERE id = ? AND is_deleted = 0`)
    .get(roomId) as
    | { id: number; room_code: string; room_name: string; location_id: number; contract_id: number | null; status: string }
    | undefined;
  if (!room) {
    return { ok: false, status: 404, error: 'Room not found.' };
  }
  if (!canUserAccessRoom(scope, room, requireManage)) {
    return { ok: false, status: 403, error: 'Access denied to this room.' };
  }
  return { ok: true, room };
}

// ============================================================================
// 1. ROOM-WISE LABOUR & PERSON MANAGEMENT (Manual Persons without Worker ID)
// ============================================================================

roomPersonsAndInventoryRouter.get(
  '/accommodation/persons',
  requireAuth,
  requireRoomPermission(['accommodation_view', 'accommodation_manage']),
  (req: AuthedRequest, res: Response) => {
    const scope = getUserScope(req.user!);
    const search = cleanStr(req.query.search, 120).toLowerCase();
    const personType = cleanStr(req.query.person_type, 40);
    const roomId = toPositiveInt(req.query.room_id);
    const unassignedOnly = String(req.query.unassigned_only || '').toLowerCase() === 'true' || req.query.unassigned_only === '1';

    const rows = db
      .prepare(
        `SELECT p.*,
                arp.id as assignment_id,
                arp.room_id as current_room_id,
                arp.bed_label,
                arp.assigned_date,
                COALESCE(ar.room_code, '') as current_room_code,
                COALESCE(ar.room_name, '') as current_room_name,
                ar.location_id as current_location_id,
                ar.contract_id as current_contract_id,
                COALESCE(l.name, '') as current_location_name
         FROM accommodation_persons p
         LEFT JOIN accommodation_room_persons arp ON arp.person_id = p.id AND arp.is_active = 1
         LEFT JOIN accommodation_rooms ar ON ar.id = arp.room_id AND ar.is_deleted = 0
         LEFT JOIN locations l ON l.id = ar.location_id
         WHERE p.is_deleted = 0
         ORDER BY p.name ASC, p.id DESC`
      )
      .all() as Array<Record<string, unknown>>;

    const filtered = rows.filter((row) => {
      if (!scope.isAdmin && row.current_room_id) {
        const canSee = canUserAccessRoom(scope, {
          id: Number(row.current_room_id),
          location_id: Number(row.current_location_id),
          contract_id: row.current_contract_id ? Number(row.current_contract_id) : null,
        });
        if (!canSee) return false;
      }
      if (unassignedOnly && row.current_room_id) return false;
      if (roomId && Number(row.current_room_id || 0) !== roomId) return false;
      if (personType && String(row.person_type) !== personType) return false;
      if (search) {
        const hay = [
          row.name,
          row.mobile,
          row.worker_id_ref,
          row.person_type,
          row.role_title,
          row.current_room_code,
          row.remarks,
        ]
          .map((v) => String(v || '').toLowerCase())
          .join(' ');
        if (!hay.includes(search)) return false;
      }
      return true;
    });

    res.json({ persons: filtered });
  }
);

roomPersonsAndInventoryRouter.post(
  '/accommodation/persons',
  requireAuth,
  requireRoomPermission(['accommodation_manage']),
  (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const scope = getUserScope(user);

    const clientRecordId = cleanStr(req.body?.client_record_id, 100) || null;
    const name = cleanStr(req.body?.name, 140);
    const mobile = cleanStr(req.body?.mobile, 30);
    const workerIdRef = cleanStr(req.body?.worker_id_ref, 60);
    const linkedWorkerId = req.body?.linked_worker_id ? toPositiveInt(req.body.linked_worker_id) : null;
    const personType = cleanStr(req.body?.person_type || 'Labour', 40);
    const roleTitle = cleanStr(req.body?.role_title, 100);
    const rawDailyWage = req.body?.daily_wage;
    const dailyWage =
      rawDailyWage === '' || rawDailyWage === null || rawDailyWage === undefined
        ? null
        : toFiniteNumber(rawDailyWage, -1);
    const joiningDate = isValidIsoDate(req.body?.joining_date) ? req.body.joining_date.trim() : todayIsoIST();
    const remarks = cleanStr(req.body?.remarks, 400);
    const roomId = req.body?.room_id ? toPositiveInt(req.body.room_id) : null;
    const bedLabel = cleanStr(req.body?.bed_label, 40);
    const assignedDate = isValidIsoDate(req.body?.assigned_date) ? req.body.assigned_date.trim() : todayIsoIST();

    // Idempotent offline sync replay protection via client_record_id
    if (clientRecordId) {
      const existingByClient = db
        .prepare(`SELECT * FROM accommodation_persons WHERE client_record_id = ? AND is_deleted = 0`)
        .get(clientRecordId) as Record<string, unknown> | undefined;
      if (existingByClient) {
        res.status(200).json({ ok: true, idempotent_replay: true, person: existingByClient });
        return;
      }
    }

    if (!name) {
      res.status(400).json({ error: 'Person Name is required.' });
      return;
    }
    if (!VALID_PERSON_TYPES.includes(personType as (typeof VALID_PERSON_TYPES)[number])) {
      res.status(400).json({
        error: `Invalid Person Type. Allowed: ${VALID_PERSON_TYPES.join(', ')}.`,
      });
      return;
    }
    if (dailyWage !== null && dailyWage < 0) {
      res.status(400).json({ error: 'Daily wage cannot be negative.' });
      return;
    }

    const personMatches = findTableDuplicates({
      table: 'accommodation_persons',
      column: 'name',
      value: name,
      selectCols: ['person_type', 'mobile', 'worker_id_ref'],
      formatDetails: (r) => [String(r.person_type || ''), String(r.mobile || ''), String(r.worker_id_ref || '')].filter(Boolean).join(' · '),
    });
    if (
      !enforceNoDuplicateEntity(req, res, {
        entityType: 'Accommodation',
        entityLabel: 'Room Person / Occupant',
        fieldLabel: 'Person Name',
        attemptedValue: name,
        matches: personMatches,
      })
    ) {
      return;
    }

    let targetRoom: { id: number; room_code: string; room_name: string; location_id: number; contract_id: number | null; status: string } | null =
      null;
    if (roomId) {
      const access = getRoomIfAccessible(scope, roomId, true);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }
      targetRoom = access.room;
    }

    const personId = db.transaction(() => {
      const ins = db
        .prepare(
          `INSERT INTO accommodation_persons
            (client_record_id, name, mobile, worker_id_ref, linked_worker_id, person_type, role_title,
             daily_wage, joining_date, remarks, is_active, row_version,
             created_by, created_by_name, updated_by, updated_by_name)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?, ?, ?)`
        )
        .run(
          clientRecordId,
          name,
          mobile,
          workerIdRef,
          linkedWorkerId,
          personType,
          roleTitle,
          dailyWage,
          joiningDate,
          remarks,
          user.id,
          user.full_name,
          user.id,
          user.full_name
        );

      const newPersonId = Number(ins.lastInsertRowid);

      if (targetRoom) {
        db.prepare(
          `INSERT INTO accommodation_room_persons
            (room_id, person_id, bed_label, assigned_date, is_active, remarks,
             assigned_by, assigned_by_name, updated_by, updated_by_name)
           VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`
        ).run(
          targetRoom.id,
          newPersonId,
          bedLabel,
          assignedDate,
          remarks,
          user.id,
          user.full_name,
          user.id,
          user.full_name
        );

        db.prepare(
          `INSERT INTO accommodation_person_transfers
            (person_id, from_room_id, to_room_id, transfer_type, transfer_date, reason, transferred_by, transferred_by_name)
           VALUES (?, NULL, ?, 'Assigned', ?, ?, ?, ?)`
        ).run(
          newPersonId,
          targetRoom.id,
          assignedDate,
          remarks || `Added as ${personType} to Room ${targetRoom.room_code}`,
          user.id,
          user.full_name
        );
      }

      return newPersonId;
    })();

    logActivity(
      user,
      'ROOM_PERSON_CREATED',
      'Accommodation',
      String(personId),
      `Added ${personType} "${name}"${targetRoom ? ` to Room ${targetRoom.room_code}` : ' (unassigned profile)'}${workerIdRef ? ` (ID: ${workerIdRef})` : ' (No Worker ID)'}`
    );
    persistAfterWrite();

    const created = db
      .prepare(
        `SELECT p.*, arp.id as assignment_id, arp.room_id as current_room_id, arp.bed_label, arp.assigned_date,
                COALESCE(ar.room_code, '') as current_room_code
         FROM accommodation_persons p
         LEFT JOIN accommodation_room_persons arp ON arp.person_id = p.id AND arp.is_active = 1
         LEFT JOIN accommodation_rooms ar ON ar.id = arp.room_id
         WHERE p.id = ?`
      )
      .get(personId);
    res.status(201).json({ ok: true, person: created });
  }
);

roomPersonsAndInventoryRouter.put(
  '/accommodation/persons/:id',
  requireAuth,
  requireRoomPermission(['accommodation_manage']),
  (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const scope = getUserScope(user);
    const personId = toPositiveInt(req.params.id);
    if (!personId) {
      res.status(400).json({ error: 'Invalid person ID.' });
      return;
    }

    const existing = db
      .prepare(`SELECT * FROM accommodation_persons WHERE id = ? AND is_deleted = 0`)
      .get(personId) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Person profile not found.' });
      return;
    }

    // Optimistic concurrency conflict check for offline sync edits
    const expectedVersion = req.body?.expected_row_version ? Number(req.body.expected_row_version) : null;
    if (expectedVersion && Number(existing.row_version || 1) !== expectedVersion) {
      res.status(409).json({
        error: 'Conflict detected: this person record was updated by another user. Please review the latest server data.',
        conflict: true,
        server_record: existing,
      });
      return;
    }

    const currentAssign = db
      .prepare(
        `SELECT arp.*, ar.room_code, ar.location_id, ar.contract_id
         FROM accommodation_room_persons arp
         JOIN accommodation_rooms ar ON ar.id = arp.room_id
         WHERE arp.person_id = ? AND arp.is_active = 1
         LIMIT 1`
      )
      .get(personId) as Record<string, unknown> | undefined;

    if (currentAssign && !scope.isAdmin) {
      const canEdit = canUserAccessRoom(
        scope,
        {
          id: Number(currentAssign.room_id),
          location_id: Number(currentAssign.location_id),
          contract_id: currentAssign.contract_id ? Number(currentAssign.contract_id) : null,
        },
        true
      );
      if (!canEdit) {
        res.status(403).json({ error: 'Access denied to edit this person profile.' });
        return;
      }
    }

    const name = req.body?.name !== undefined ? cleanStr(req.body.name, 140) : String(existing.name);
    const mobile = req.body?.mobile !== undefined ? cleanStr(req.body.mobile, 30) : String(existing.mobile || '');
    const workerIdRef =
      req.body?.worker_id_ref !== undefined ? cleanStr(req.body.worker_id_ref, 60) : String(existing.worker_id_ref || '');
    const personType =
      req.body?.person_type !== undefined ? cleanStr(req.body.person_type, 40) : String(existing.person_type);
    const roleTitle =
      req.body?.role_title !== undefined ? cleanStr(req.body.role_title, 100) : String(existing.role_title || '');
    let dailyWage: number | null =
      existing.daily_wage === null || existing.daily_wage === undefined ? null : Number(existing.daily_wage);
    if (req.body?.daily_wage !== undefined) {
      dailyWage =
        req.body.daily_wage === '' || req.body.daily_wage === null
          ? null
          : toFiniteNumber(req.body.daily_wage, -1);
    }
    const joiningDate =
      req.body?.joining_date !== undefined
        ? isValidIsoDate(req.body.joining_date)
          ? req.body.joining_date.trim()
          : ''
        : String(existing.joining_date || '');
    const remarks = req.body?.remarks !== undefined ? cleanStr(req.body.remarks, 400) : String(existing.remarks || '');
    const bedLabel = req.body?.bed_label !== undefined ? cleanStr(req.body.bed_label, 40) : String(currentAssign?.bed_label || '');

    if (!name) {
      res.status(400).json({ error: 'Person Name is required.' });
      return;
    }
    const editPersonMatches = findTableDuplicates({
      table: 'accommodation_persons',
      column: 'name',
      value: name,
      excludeId: personId,
      selectCols: ['person_type', 'mobile', 'worker_id_ref'],
      formatDetails: (r) => [String(r.person_type || ''), String(r.mobile || ''), String(r.worker_id_ref || '')].filter(Boolean).join(' · '),
    });
    if (
      !enforceNoDuplicateEntity(req, res, {
        entityType: 'Accommodation',
        entityLabel: 'Room Person / Occupant',
        fieldLabel: 'Person Name',
        attemptedValue: name,
        matches: editPersonMatches,
      })
    ) {
      return;
    }
    if (!VALID_PERSON_TYPES.includes(personType as (typeof VALID_PERSON_TYPES)[number])) {
      res.status(400).json({ error: `Invalid Person Type. Allowed: ${VALID_PERSON_TYPES.join(', ')}.` });
      return;
    }
    if (dailyWage !== null && dailyWage < 0) {
      res.status(400).json({ error: 'Daily wage cannot be negative.' });
      return;
    }

    const requestedRoomId =
      req.body?.room_id !== undefined ? (req.body.room_id ? toPositiveInt(req.body.room_id) : null) : undefined;
    let nextRoom: { id: number; room_code: string } | null = null;
    if (requestedRoomId) {
      const access = getRoomIfAccessible(scope, requestedRoomId, true);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }
      nextRoom = { id: access.room.id, room_code: access.room.room_code };
    }

    const today = todayIsoIST();

    db.transaction(() => {
      db.prepare(
        `UPDATE accommodation_persons
         SET name = ?, mobile = ?, worker_id_ref = ?, person_type = ?, role_title = ?,
             daily_wage = ?, joining_date = ?, remarks = ?,
             row_version = COALESCE(row_version, 1) + 1,
             updated_by = ?, updated_by_name = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(name, mobile, workerIdRef, personType, roleTitle, dailyWage, joiningDate, remarks, user.id, user.full_name, personId);

      // Handle optional room reassignment right from edit without deleting profile
      if (requestedRoomId !== undefined) {
        const curRoomId = currentAssign ? Number(currentAssign.room_id) : null;
        if (requestedRoomId !== curRoomId) {
          if (currentAssign) {
            db.prepare(
              `UPDATE accommodation_room_persons
               SET is_active = 0, vacated_date = ?, updated_by = ?, updated_by_name = ?, updated_at = datetime('now')
               WHERE id = ?`
            ).run(today, user.id, user.full_name, Number(currentAssign.id));
          }
          if (nextRoom) {
            db.prepare(
              `INSERT INTO accommodation_room_persons
                (room_id, person_id, bed_label, assigned_date, is_active, remarks,
                 assigned_by, assigned_by_name, updated_by, updated_by_name)
               VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`
            ).run(
              nextRoom.id,
              personId,
              bedLabel,
              today,
              remarks,
              user.id,
              user.full_name,
              user.id,
              user.full_name
            );
            db.prepare(
              `INSERT INTO accommodation_person_transfers
                (person_id, from_room_id, to_room_id, transfer_type, transfer_date, reason, transferred_by, transferred_by_name)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
            ).run(
              personId,
              curRoomId,
              nextRoom.id,
              curRoomId ? 'Transfer' : 'Assigned',
              today,
              remarks || 'Updated room assignment',
              user.id,
              user.full_name
            );
          } else if (curRoomId) {
            db.prepare(
              `INSERT INTO accommodation_person_transfers
                (person_id, from_room_id, to_room_id, transfer_type, transfer_date, reason, transferred_by, transferred_by_name)
               VALUES (?, ?, NULL, 'Removed', ?, ?, ?, ?)`
            ).run(personId, curRoomId, today, remarks || 'Removed room assignment (profile preserved)', user.id, user.full_name);
          }
        } else if (currentAssign && req.body?.bed_label !== undefined) {
          db.prepare(
            `UPDATE accommodation_room_persons
             SET bed_label = ?, remarks = ?, updated_by = ?, updated_by_name = ?, updated_at = datetime('now')
             WHERE id = ?`
          ).run(bedLabel, remarks, user.id, user.full_name, Number(currentAssign.id));
        }
      }
    })();

    logActivity(user, 'ROOM_PERSON_UPDATED', 'Accommodation', String(personId), `Updated person "${name}" (${personType})`);
    persistAfterWrite();

    const updated = db
      .prepare(
        `SELECT p.*, arp.id as assignment_id, arp.room_id as current_room_id, arp.bed_label, arp.assigned_date,
                COALESCE(ar.room_code, '') as current_room_code
         FROM accommodation_persons p
         LEFT JOIN accommodation_room_persons arp ON arp.person_id = p.id AND arp.is_active = 1
         LEFT JOIN accommodation_rooms ar ON ar.id = arp.room_id
         WHERE p.id = ?`
      )
      .get(personId);
    res.json({ ok: true, person: updated });
  }
);

roomPersonsAndInventoryRouter.post(
  '/accommodation/persons/:id/assign-room',
  requireAuth,
  requireRoomPermission(['accommodation_manage']),
  (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const scope = getUserScope(user);
    const personId = toPositiveInt(req.params.id);
    const toRoomId = toPositiveInt(req.body?.to_room_id || req.body?.room_id);
    const assignedDate = isValidIsoDate(req.body?.assigned_date) ? req.body.assigned_date.trim() : todayIsoIST();
    const bedLabel = cleanStr(req.body?.bed_label, 40);
    const reason = cleanStr(req.body?.reason || req.body?.remarks, 300);

    if (!personId || !toRoomId) {
      res.status(400).json({ error: 'Valid person ID and target room are required.' });
      return;
    }

    const person = db
      .prepare(`SELECT id, name, person_type FROM accommodation_persons WHERE id = ? AND is_deleted = 0`)
      .get(personId) as { id: number; name: string; person_type: string } | undefined;
    if (!person) {
      res.status(404).json({ error: 'Person profile not found.' });
      return;
    }

    const targetAccess = getRoomIfAccessible(scope, toRoomId, true);
    if (!targetAccess.ok) {
      res.status(targetAccess.status).json({ error: targetAccess.error });
      return;
    }

    const currentAssign = db
      .prepare(
        `SELECT arp.*, ar.room_code as from_room_code, ar.location_id as from_location_id, ar.contract_id as from_contract_id
         FROM accommodation_room_persons arp
         JOIN accommodation_rooms ar ON ar.id = arp.room_id
         WHERE arp.person_id = ? AND arp.is_active = 1
         LIMIT 1`
      )
      .get(personId) as Record<string, unknown> | undefined;

    if (currentAssign && Number(currentAssign.room_id) === toRoomId) {
      res.status(400).json({ error: `${person.name} is already assigned to Room ${targetAccess.room.room_code}.` });
      return;
    }

    if (currentAssign && !scope.isAdmin) {
      const canFrom = canUserAccessRoom(
        scope,
        {
          id: Number(currentAssign.room_id),
          location_id: Number(currentAssign.from_location_id),
          contract_id: currentAssign.from_contract_id ? Number(currentAssign.from_contract_id) : null,
        },
        true
      );
      if (!canFrom) {
        res.status(403).json({ error: 'Access denied to move person out of their current room.' });
        return;
      }
    }

    const fromRoomId = currentAssign ? Number(currentAssign.room_id) : null;

    db.transaction(() => {
      if (currentAssign) {
        db.prepare(
          `UPDATE accommodation_room_persons
           SET is_active = 0, vacated_date = ?, updated_by = ?, updated_by_name = ?, updated_at = datetime('now')
           WHERE id = ?`
        ).run(assignedDate, user.id, user.full_name, Number(currentAssign.id));
      }

      db.prepare(
        `INSERT INTO accommodation_room_persons
          (room_id, person_id, bed_label, assigned_date, is_active, remarks,
           assigned_by, assigned_by_name, updated_by, updated_by_name)
         VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`
      ).run(toRoomId, personId, bedLabel, assignedDate, reason, user.id, user.full_name, user.id, user.full_name);

      db.prepare(
        `INSERT INTO accommodation_person_transfers
          (person_id, from_room_id, to_room_id, transfer_type, transfer_date, reason, transferred_by, transferred_by_name)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        personId,
        fromRoomId,
        toRoomId,
        fromRoomId ? 'Transfer' : 'Assigned',
        assignedDate,
        reason || (fromRoomId ? `Moved from ${currentAssign?.from_room_code}` : `Assigned to ${targetAccess.room.room_code}`),
        user.id,
        user.full_name
      );
    })();

    logActivity(
      user,
      fromRoomId ? 'ROOM_PERSON_TRANSFERRED' : 'ROOM_PERSON_ASSIGNED',
      'Accommodation',
      String(personId),
      `${fromRoomId ? 'Moved' : 'Assigned'} ${person.name} (${person.person_type}) to Room ${targetAccess.room.room_code}`
    );
    persistAfterWrite();
    res.json({ ok: true, person_id: personId, room_id: toRoomId });
  }
);

// Removing a room assignment NEVER permanently deletes the person's profile or historical records
roomPersonsAndInventoryRouter.post(
  '/accommodation/rooms/:id/remove-person',
  requireAuth,
  requireRoomPermission(['accommodation_manage']),
  (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const scope = getUserScope(user);
    const roomId = toPositiveInt(req.params.id);
    const personId = toPositiveInt(req.body?.person_id);
    const vacatedDate = isValidIsoDate(req.body?.vacated_date) ? req.body.vacated_date.trim() : todayIsoIST();
    const reason = cleanStr(req.body?.reason, 300);

    if (!roomId || !personId) {
      res.status(400).json({ error: 'Valid room ID and person ID are required.' });
      return;
    }

    const access = getRoomIfAccessible(scope, roomId, true);
    if (!access.ok) {
      res.status(access.status).json({ error: access.error });
      return;
    }

    const activeAssign = db
      .prepare(
        `SELECT arp.id, p.name, p.person_type
         FROM accommodation_room_persons arp
         JOIN accommodation_persons p ON p.id = arp.person_id
         WHERE arp.room_id = ? AND arp.person_id = ? AND arp.is_active = 1`
      )
      .get(roomId, personId) as { id: number; name: string; person_type: string } | undefined;

    if (!activeAssign) {
      res.status(404).json({ error: 'Person is not currently assigned to this room.' });
      return;
    }

    db.transaction(() => {
      db.prepare(
        `UPDATE accommodation_room_persons
         SET is_active = 0, vacated_date = ?, updated_by = ?, updated_by_name = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(vacatedDate, user.id, user.full_name, activeAssign.id);

      db.prepare(
        `INSERT INTO accommodation_person_transfers
          (person_id, from_room_id, to_room_id, transfer_type, transfer_date, reason, transferred_by, transferred_by_name)
         VALUES (?, ?, NULL, 'Removed', ?, ?, ?, ?)`
      ).run(
        personId,
        roomId,
        vacatedDate,
        reason || 'Removed from room (profile and history preserved)',
        user.id,
        user.full_name
      );
    })();

    logActivity(
      user,
      'ROOM_PERSON_REMOVED_ASSIGNMENT',
      'Accommodation',
      String(personId),
      `Removed room assignment of ${activeAssign.name} (${activeAssign.person_type}) from Room ${access.room.room_code} — profile & history preserved`
    );
    persistAfterWrite();
    res.json({ ok: true, profile_preserved: true });
  }
);

roomPersonsAndInventoryRouter.get(
  '/accommodation/persons/transfers',
  requireAuth,
  requireRoomPermission(['accommodation_view', 'accommodation_manage']),
  (req: AuthedRequest, res: Response) => {
    const scope = getUserScope(req.user!);
    const personId = toPositiveInt(req.query.person_id);
    const roomId = toPositiveInt(req.query.room_id);
    const limit = Math.min(200, Math.max(10, toPositiveInt(req.query.limit) || 100));

    const params: unknown[] = [];
    let where = '1=1';
    if (personId) {
      where += ' AND t.person_id = ?';
      params.push(personId);
    }
    if (roomId) {
      where += ' AND (t.from_room_id = ? OR t.to_room_id = ?)';
      params.push(roomId, roomId);
    }

    const rows = db
      .prepare(
        `SELECT t.*, p.name as person_name, p.person_type, p.worker_id_ref, p.mobile,
                fr.room_code as from_room_code, fr.location_id as from_loc_id, fr.contract_id as from_contract_id,
                tr.room_code as to_room_code, tr.location_id as to_loc_id, tr.contract_id as to_contract_id
         FROM accommodation_person_transfers t
         JOIN accommodation_persons p ON p.id = t.person_id
         LEFT JOIN accommodation_rooms fr ON fr.id = t.from_room_id
         LEFT JOIN accommodation_rooms tr ON tr.id = t.to_room_id
         WHERE ${where}
         ORDER BY t.created_at DESC, t.id DESC
         LIMIT ?`
      )
      .all(...params, limit) as Array<Record<string, unknown>>;

    const filtered = rows.filter((row) => {
      if (scope.isAdmin) return true;
      const canFrom = row.from_room_id
        ? canUserAccessRoom(scope, {
            id: Number(row.from_room_id),
            location_id: Number(row.from_loc_id),
            contract_id: row.from_contract_id ? Number(row.from_contract_id) : null,
          })
        : false;
      const canTo = row.to_room_id
        ? canUserAccessRoom(scope, {
            id: Number(row.to_room_id),
            location_id: Number(row.to_loc_id),
            contract_id: row.to_contract_id ? Number(row.to_contract_id) : null,
          })
        : false;
      return canFrom || canTo;
    });

    res.json({ transfers: filtered });
  }
);

// ============================================================================
// 2. ROOM-WISE LPG CYLINDER & KITCHEN INVENTORY (Manual Qty + Issue/Return)
// ============================================================================

roomPersonsAndInventoryRouter.get(
  '/accommodation/room-inventory',
  requireAuth,
  requireRoomPermission(['accommodation_view', 'accommodation_manage', 'kitchen_manage', 'cylinder_manage']),
  (req: AuthedRequest, res: Response) => {
    const scope = getUserScope(req.user!);
    const roomId = toPositiveInt(req.query.room_id);
    const locationId = toPositiveInt(req.query.location_id);
    const itemType = cleanStr(req.query.item_type, 60);
    const search = cleanStr(req.query.search, 120).toLowerCase();

    const rows = db
      .prepare(
        `SELECT ri.*, ar.room_code, ar.room_name, ar.contract_id as room_contract_id,
                l.name as location_name, COALESCE(c.work_order_number, '') as work_order_number
         FROM room_inventory_items ri
         JOIN accommodation_rooms ar ON ar.id = ri.room_id
         JOIN locations l ON l.id = ri.location_id
         LEFT JOIN contracts c ON c.id = ar.contract_id
         WHERE ri.is_deleted = 0 AND ar.is_deleted = 0
         ORDER BY ar.room_code ASC, ri.item_type ASC, ri.item_name ASC`
      )
      .all() as Array<Record<string, unknown>>;

    const filtered = rows.filter((r) => {
      if (
        !canUserAccessRoom(scope, {
          id: Number(r.room_id),
          location_id: Number(r.location_id),
          contract_id: r.room_contract_id ? Number(r.room_contract_id) : null,
        })
      ) {
        return false;
      }
      if (roomId && Number(r.room_id) !== roomId) return false;
      if (locationId && Number(r.location_id) !== locationId) return false;
      if (itemType && String(r.item_type) !== itemType) return false;
      if (search) {
        const hay = [r.room_code, r.room_name, r.item_name, r.item_type, r.condition, r.remarks, r.location_name]
          .map((v) => String(v || '').toLowerCase())
          .join(' ');
        if (!hay.includes(search)) return false;
      }
      return true;
    });

    const summary = {
      total_entries: filtered.length,
      total_stock: roundQty(filtered.reduce((s, r) => s + Number(r.total_stock || 0), 0)),
      total_issued: roundQty(filtered.reduce((s, r) => s + Number(r.issued_qty || 0), 0)),
      total_returned: roundQty(filtered.reduce((s, r) => s + Number(r.returned_qty || 0), 0)),
      total_available: roundQty(filtered.reduce((s, r) => s + Number(r.available_stock || 0), 0)),
      lpg_cylinders_available: roundQty(
        filtered
          .filter((r) => String(r.item_type) === 'LPG Cylinder')
          .reduce((s, r) => s + Number(r.available_stock || 0), 0)
      ),
    };

    res.json({ summary, items: filtered });
  }
);

roomPersonsAndInventoryRouter.post(
  '/accommodation/room-inventory',
  requireAuth,
  requireRoomPermission(['accommodation_manage', 'kitchen_manage', 'cylinder_manage']),
  (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const scope = getUserScope(user);

    const clientRecordId = cleanStr(req.body?.client_record_id, 100) || null;
    if (clientRecordId) {
      const existing = db
        .prepare(`SELECT * FROM room_inventory_items WHERE client_record_id = ? AND is_deleted = 0`)
        .get(clientRecordId) as Record<string, unknown> | undefined;
      if (existing) {
        res.status(200).json({ ok: true, idempotent_replay: true, item: existing });
        return;
      }
    }

    const roomId = toPositiveInt(req.body?.room_id);
    const itemName = cleanStr(req.body?.item_name, 140);
    const itemType = cleanStr(req.body?.item_type || 'LPG Cylinder', 60);
    const unit = cleanStr(req.body?.unit || 'Nos', 30) || 'Nos';
    const quantity = toFiniteNumber(req.body?.total_stock ?? req.body?.quantity, NaN);
    const issuedQty = Math.max(0, roundQty(toFiniteNumber(req.body?.issued_qty, 0)));
    const returnedQty = Math.max(0, roundQty(toFiniteNumber(req.body?.returned_qty, 0)));
    const issueDate = isValidIsoDate(req.body?.issue_date) ? req.body.issue_date.trim() : todayIsoIST();
    const returnDate = isValidIsoDate(req.body?.return_date) ? req.body.return_date.trim() : '';
    const condition = cleanStr(req.body?.condition || 'Good', 60);
    const remarks = cleanStr(req.body?.remarks, 400);

    if (!roomId) {
      res.status(400).json({ error: 'Valid Room Number is required.' });
      return;
    }
    if (!itemName) {
      res.status(400).json({ error: 'Item Name is required.' });
      return;
    }
    if (!VALID_ITEM_TYPES.includes(itemType as (typeof VALID_ITEM_TYPES)[number])) {
      res.status(400).json({ error: `Invalid Item Type. Allowed: ${VALID_ITEM_TYPES.join(', ')}.` });
      return;
    }
    if (!Number.isFinite(quantity) || quantity < 0) {
      res.status(400).json({ error: 'Quantity must be 0 or a valid positive number (negative stock is not allowed).' });
      return;
    }

    const totalStock = roundQty(quantity);
    if (returnedQty > issuedQty + 0.0001) {
      res.status(400).json({ error: 'Returned quantity cannot exceed issued quantity.' });
      return;
    }
    const availableStock = roundQty(totalStock - issuedQty + returnedQty);
    if (availableStock < 0) {
      res.status(400).json({
        error: `Issued quantity (${issuedQty}) exceeds available total stock (${totalStock} ${unit}). Negative stock is not allowed.`,
      });
      return;
    }

    const access = getRoomIfAccessible(scope, roomId, true);
    if (!access.ok) {
      res.status(access.status).json({ error: access.error });
      return;
    }

    const roomInvMatches = findTableDuplicates({
      table: 'room_inventory_items',
      column: 'item_name',
      value: itemName,
      extraWhere: [{ sql: 'room_id = ?', params: [access.room.id] }],
      selectCols: ['item_type', 'total_stock', 'unit'],
      formatDetails: (r) => `${r.item_type || ''} · Qty: ${r.total_stock ?? 0} ${r.unit || ''}`,
    });
    if (
      !enforceNoDuplicateEntity(req, res, {
        entityType: 'Accommodation',
        entityLabel: 'Room Inventory Item',
        fieldLabel: 'Item Name',
        attemptedValue: itemName,
        matches: roomInvMatches,
      })
    ) {
      return;
    }

    const newId = db.transaction(() => {
      const ins = db
        .prepare(
          `INSERT INTO room_inventory_items
            (client_record_id, room_id, location_id, contract_id, item_name, item_type,
             total_stock, issued_qty, returned_qty, available_stock, unit,
             issue_date, return_date, condition, remarks, row_version,
             created_by, created_by_name, updated_by, updated_by_name)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`
        )
        .run(
          clientRecordId,
          access.room.id,
          access.room.location_id,
          access.room.contract_id,
          itemName,
          itemType,
          totalStock,
          issuedQty,
          returnedQty,
          availableStock,
          unit,
          issueDate,
          returnDate,
          condition,
          remarks,
          user.id,
          user.full_name,
          user.id,
          user.full_name
        );

      const itemId = Number(ins.lastInsertRowid);
      db.prepare(
        `INSERT INTO room_inventory_history
          (inventory_item_id, room_id, location_id, action_type, quantity, action_date, condition, remarks,
           total_after, issued_after, returned_after, available_after, created_by, created_by_name)
         VALUES (?, ?, ?, 'Initial Entry', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        itemId,
        access.room.id,
        access.room.location_id,
        totalStock,
        issueDate,
        condition,
        remarks || `Initial room entry for ${itemName}`,
        totalStock,
        issuedQty,
        returnedQty,
        availableStock,
        user.id,
        user.full_name
      );
      return itemId;
    })();

    logActivity(
      user,
      'ROOM_INVENTORY_CREATED',
      'Accommodation',
      String(newId),
      `Added ${itemType} "${itemName}" (Qty: ${totalStock} ${unit}, Available: ${availableStock}) in Room ${access.room.room_code}`
    );
    persistAfterWrite();

    const created = db
      .prepare(
        `SELECT ri.*, ar.room_code, ar.room_name, l.name as location_name
         FROM room_inventory_items ri
         JOIN accommodation_rooms ar ON ar.id = ri.room_id
         JOIN locations l ON l.id = ri.location_id
         WHERE ri.id = ?`
      )
      .get(newId);
    res.status(201).json({ ok: true, item: created });
  }
);

roomPersonsAndInventoryRouter.put(
  '/accommodation/room-inventory/:id',
  requireAuth,
  requireRoomPermission(['accommodation_manage', 'kitchen_manage', 'cylinder_manage']),
  (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const scope = getUserScope(user);
    const id = toPositiveInt(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid room inventory item ID.' });
      return;
    }

    const existing = db
      .prepare(
        `SELECT ri.*, ar.room_code, ar.contract_id as room_contract_id
         FROM room_inventory_items ri
         JOIN accommodation_rooms ar ON ar.id = ri.room_id
         WHERE ri.id = ? AND ri.is_deleted = 0`
      )
      .get(id) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Room inventory item not found.' });
      return;
    }

    const expectedVersion = req.body?.expected_row_version ? Number(req.body.expected_row_version) : null;
    if (expectedVersion && Number(existing.row_version || 1) !== expectedVersion) {
      res.status(409).json({
        error: 'Conflict detected: this room inventory record was modified by another user. Refresh and retry.',
        conflict: true,
        server_record: existing,
      });
      return;
    }

    if (
      !canUserAccessRoom(
        scope,
        {
          id: Number(existing.room_id),
          location_id: Number(existing.location_id),
          contract_id: existing.room_contract_id ? Number(existing.room_contract_id) : null,
        },
        true
      )
    ) {
      res.status(403).json({ error: 'Access denied to edit this room inventory item.' });
      return;
    }

    const itemName = req.body?.item_name !== undefined ? cleanStr(req.body.item_name, 140) : String(existing.item_name);
    const itemType = req.body?.item_type !== undefined ? cleanStr(req.body.item_type, 60) : String(existing.item_type);
    const unit = req.body?.unit !== undefined ? cleanStr(req.body.unit, 30) : String(existing.unit || 'Nos');
    const totalStock =
      req.body?.total_stock !== undefined || req.body?.quantity !== undefined
        ? roundQty(toFiniteNumber(req.body.total_stock ?? req.body.quantity, -1))
        : Number(existing.total_stock || 0);
    const issuedQty =
      req.body?.issued_qty !== undefined
        ? roundQty(toFiniteNumber(req.body.issued_qty, -1))
        : Number(existing.issued_qty || 0);
    const returnedQty =
      req.body?.returned_qty !== undefined
        ? roundQty(toFiniteNumber(req.body.returned_qty, -1))
        : Number(existing.returned_qty || 0);
    const issueDate =
      req.body?.issue_date !== undefined
        ? isValidIsoDate(req.body.issue_date)
          ? req.body.issue_date.trim()
          : ''
        : String(existing.issue_date || '');
    const returnDate =
      req.body?.return_date !== undefined
        ? isValidIsoDate(req.body.return_date)
          ? req.body.return_date.trim()
          : ''
        : String(existing.return_date || '');
    const condition = req.body?.condition !== undefined ? cleanStr(req.body.condition, 60) : String(existing.condition || 'Good');
    const remarks = req.body?.remarks !== undefined ? cleanStr(req.body.remarks, 400) : String(existing.remarks || '');

    if (!itemName) {
      res.status(400).json({ error: 'Item Name is required.' });
      return;
    }
    const editRoomInvMatches = findTableDuplicates({
      table: 'room_inventory_items',
      column: 'item_name',
      value: itemName,
      excludeId: id,
      extraWhere: [{ sql: 'room_id = ?', params: [Number(existing.room_id)] }],
      selectCols: ['item_type', 'total_stock', 'unit'],
      formatDetails: (r) => `${r.item_type || ''} · Qty: ${r.total_stock ?? 0} ${r.unit || ''}`,
    });
    if (
      !enforceNoDuplicateEntity(req, res, {
        entityType: 'Accommodation',
        entityLabel: 'Room Inventory Item',
        fieldLabel: 'Item Name',
        attemptedValue: itemName,
        matches: editRoomInvMatches,
      })
    ) {
      return;
    }
    if (!VALID_ITEM_TYPES.includes(itemType as (typeof VALID_ITEM_TYPES)[number])) {
      res.status(400).json({ error: `Invalid Item Type. Allowed: ${VALID_ITEM_TYPES.join(', ')}.` });
      return;
    }
    if (totalStock < 0 || issuedQty < 0 || returnedQty < 0) {
      res.status(400).json({ error: 'Stock, issued, and returned quantities cannot be negative.' });
      return;
    }
    if (returnedQty > issuedQty + 0.0001) {
      res.status(400).json({ error: 'Returned quantity cannot exceed issued quantity.' });
      return;
    }
    const availableStock = roundQty(totalStock - issuedQty + returnedQty);
    if (availableStock < 0) {
      res.status(400).json({
        error: `Cannot save: net issued (${roundQty(issuedQty - returnedQty)}) exceeds total stock (${totalStock} ${unit}). Negative stock is not allowed.`,
      });
      return;
    }

    db.transaction(() => {
      db.prepare(
        `UPDATE room_inventory_items
         SET item_name = ?, item_type = ?, unit = ?,
             total_stock = ?, issued_qty = ?, returned_qty = ?, available_stock = ?,
             issue_date = ?, return_date = ?, condition = ?, remarks = ?,
             row_version = COALESCE(row_version, 1) + 1,
             updated_by = ?, updated_by_name = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(
        itemName,
        itemType,
        unit,
        totalStock,
        issuedQty,
        returnedQty,
        availableStock,
        issueDate,
        returnDate,
        condition,
        remarks,
        user.id,
        user.full_name,
        id
      );

      db.prepare(
        `INSERT INTO room_inventory_history
          (inventory_item_id, room_id, location_id, action_type, quantity, action_date, condition, remarks,
           total_after, issued_after, returned_after, available_after, created_by, created_by_name)
         VALUES (?, ?, ?, 'Edit Adjustment', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        Number(existing.room_id),
        Number(existing.location_id),
        roundQty(totalStock - Number(existing.total_stock || 0)),
        todayIsoIST(),
        condition,
        remarks || `Edited ${itemName} (Total: ${totalStock}, Issued: ${issuedQty}, Returned: ${returnedQty}, Avail: ${availableStock})`,
        totalStock,
        issuedQty,
        returnedQty,
        availableStock,
        user.id,
        user.full_name
      );
    })();

    logActivity(
      user,
      'ROOM_INVENTORY_UPDATED',
      'Accommodation',
      String(id),
      `Updated ${itemName} in Room ${existing.room_code} (Total: ${totalStock}, Available: ${availableStock} ${unit})`
    );
    persistAfterWrite();

    const updated = db
      .prepare(
        `SELECT ri.*, ar.room_code, ar.room_name, l.name as location_name
         FROM room_inventory_items ri
         JOIN accommodation_rooms ar ON ar.id = ri.room_id
         JOIN locations l ON l.id = ri.location_id
         WHERE ri.id = ?`
      )
      .get(id);
    res.json({ ok: true, item: updated });
  }
);

roomPersonsAndInventoryRouter.post(
  '/accommodation/room-inventory/:id/transaction',
  requireAuth,
  requireRoomPermission(['accommodation_manage', 'kitchen_manage', 'cylinder_manage']),
  (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const scope = getUserScope(user);
    const id = toPositiveInt(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid room inventory item ID.' });
      return;
    }

    const clientRecordId = cleanStr(req.body?.client_record_id, 100) || null;
    if (clientRecordId) {
      const existingHist = db
        .prepare(`SELECT id, inventory_item_id FROM room_inventory_history WHERE client_record_id = ?`)
        .get(clientRecordId) as { id: number; inventory_item_id: number } | undefined;
      if (existingHist) {
        const curItem = db.prepare(`SELECT * FROM room_inventory_items WHERE id = ?`).get(existingHist.inventory_item_id);
        res.status(200).json({ ok: true, idempotent_replay: true, item: curItem });
        return;
      }
    }

    const item = db
      .prepare(
        `SELECT ri.*, ar.room_code, ar.contract_id as room_contract_id
         FROM room_inventory_items ri
         JOIN accommodation_rooms ar ON ar.id = ri.room_id
         WHERE ri.id = ? AND ri.is_deleted = 0`
      )
      .get(id) as Record<string, unknown> | undefined;
    if (!item) {
      res.status(404).json({ error: 'Room inventory item not found.' });
      return;
    }

    if (
      !canUserAccessRoom(
        scope,
        {
          id: Number(item.room_id),
          location_id: Number(item.location_id),
          contract_id: item.room_contract_id ? Number(item.room_contract_id) : null,
        },
        true
      )
    ) {
      res.status(403).json({ error: 'Access denied to update inventory for this room.' });
      return;
    }

    const actionType = cleanStr(req.body?.action_type, 30);
    const quantity = roundQty(toFiniteNumber(req.body?.quantity, NaN));
    const actionDate = isValidIsoDate(req.body?.action_date) ? req.body.action_date.trim() : todayIsoIST();
    const condition = cleanStr(req.body?.condition || item.condition, 60);
    const remarks = cleanStr(req.body?.remarks, 400);

    if (!['Issue', 'Return', 'Restock'].includes(actionType)) {
      res.status(400).json({ error: 'Action type must be Issue, Return, or Restock.' });
      return;
    }
    if (!Number.isFinite(quantity) || quantity <= 0) {
      res.status(400).json({ error: 'Transaction quantity must be greater than 0.' });
      return;
    }

    let totalStock = Number(item.total_stock || 0);
    let issuedQty = Number(item.issued_qty || 0);
    let returnedQty = Number(item.returned_qty || 0);
    let availableStock = Number(item.available_stock || 0);
    let issueDate = String(item.issue_date || '');
    let returnDate = String(item.return_date || '');

    if (actionType === 'Issue') {
      if (quantity > availableStock + 0.0001) {
        res.status(400).json({
          error: `Insufficient stock for ${item.item_name} in Room ${item.room_code}. Available: ${availableStock} ${item.unit}, Requested: ${quantity} ${item.unit}. Negative stock is prevented.`,
        });
        return;
      }
      issuedQty = roundQty(issuedQty + quantity);
      availableStock = Math.max(0, roundQty(totalStock - issuedQty + returnedQty));
      issueDate = actionDate;
    } else if (actionType === 'Return') {
      const currentlyIssuedOut = roundQty(issuedQty - returnedQty);
      if (quantity > currentlyIssuedOut + 0.0001) {
        res.status(400).json({
          error: `Return quantity (${quantity} ${item.unit}) exceeds currently issued quantity (${currentlyIssuedOut} ${item.unit}) for ${item.item_name}.`,
        });
        return;
      }
      returnedQty = roundQty(returnedQty + quantity);
      availableStock = Math.max(0, roundQty(totalStock - issuedQty + returnedQty));
      returnDate = actionDate;
    } else if (actionType === 'Restock') {
      totalStock = roundQty(totalStock + quantity);
      availableStock = Math.max(0, roundQty(totalStock - issuedQty + returnedQty));
    }

    db.transaction(() => {
      db.prepare(
        `UPDATE room_inventory_items
         SET total_stock = ?, issued_qty = ?, returned_qty = ?, available_stock = ?,
             issue_date = ?, return_date = ?, condition = ?,
             row_version = COALESCE(row_version, 1) + 1,
             updated_by = ?, updated_by_name = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(
        totalStock,
        issuedQty,
        returnedQty,
        availableStock,
        issueDate,
        returnDate,
        condition,
        user.id,
        user.full_name,
        id
      );

      db.prepare(
        `INSERT INTO room_inventory_history
          (client_record_id, inventory_item_id, room_id, location_id, action_type, quantity, action_date, condition, remarks,
           total_after, issued_after, returned_after, available_after, created_by, created_by_name)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        clientRecordId,
        id,
        Number(item.room_id),
        Number(item.location_id),
        actionType,
        quantity,
        actionDate,
        condition,
        remarks,
        totalStock,
        issuedQty,
        returnedQty,
        availableStock,
        user.id,
        user.full_name
      );
    })();

    logActivity(
      user,
      `ROOM_INVENTORY_${actionType.toUpperCase()}`,
      'Accommodation',
      String(id),
      `${actionType} ${quantity} ${item.unit} of ${item.item_name} in Room ${item.room_code} (Avail: ${availableStock})`
    );
    persistAfterWrite();

    const updated = db
      .prepare(
        `SELECT ri.*, ar.room_code, ar.room_name, l.name as location_name
         FROM room_inventory_items ri
         JOIN accommodation_rooms ar ON ar.id = ri.room_id
         JOIN locations l ON l.id = ri.location_id
         WHERE ri.id = ?`
      )
      .get(id);
    res.status(201).json({ ok: true, item: updated });
  }
);

roomPersonsAndInventoryRouter.get(
  '/accommodation/room-inventory/history',
  requireAuth,
  requireRoomPermission(['accommodation_view', 'accommodation_manage', 'kitchen_manage', 'cylinder_manage']),
  (req: AuthedRequest, res: Response) => {
    const scope = getUserScope(req.user!);
    const roomId = toPositiveInt(req.query.room_id);
    const itemId = toPositiveInt(req.query.item_id);
    const limit = Math.min(300, Math.max(10, toPositiveInt(req.query.limit) || 150));

    const params: unknown[] = [];
    let where = '1=1';
    if (roomId) {
      where += ' AND h.room_id = ?';
      params.push(roomId);
    }
    if (itemId) {
      where += ' AND h.inventory_item_id = ?';
      params.push(itemId);
    }

    const rows = db
      .prepare(
        `SELECT h.*, ri.item_name, ri.item_type, ri.unit, ar.room_code, ar.contract_id as room_contract_id, l.name as location_name
         FROM room_inventory_history h
         JOIN room_inventory_items ri ON ri.id = h.inventory_item_id
         JOIN accommodation_rooms ar ON ar.id = h.room_id
         JOIN locations l ON l.id = h.location_id
         WHERE ${where}
         ORDER BY h.action_date DESC, h.id DESC
         LIMIT ?`
      )
      .all(...params, limit) as Array<Record<string, unknown>>;

    const filtered = rows.filter((r) =>
      canUserAccessRoom(scope, {
        id: Number(r.room_id),
        location_id: Number(r.location_id),
        contract_id: r.room_contract_id ? Number(r.room_contract_id) : null,
      })
    );

    res.json({ history: filtered });
  }
);
