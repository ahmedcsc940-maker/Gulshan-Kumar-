import { Router, type NextFunction, type Response } from 'express';
import { checkpointDatabase, db } from '../db.ts';
import { persistNowToCloudSql } from '../cloudSqlPersistence.ts';
import {
  canAccessContract,
  getManagerLocationIds,
  getUserWorkOrderIds,
  hasGranularPermission,
  logActivity,
  requireAuth,
  requireRole,
  type AuthUser,
  type AuthedRequest,
  type GranularPermissions,
} from '../auth.ts';
import { memoryUpload, savePrivateFile } from '../fileStorage.ts';
import { enforceNoDuplicateEntity, findTableDuplicates } from '../duplicateGuard.ts';

export const accommodationKitchenRouter = Router();

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidIsoDate(val: unknown): val is string {
  if (typeof val !== 'string') return false;
  const s = val.trim();
  if (!ISO_DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function addDaysIso(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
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

function parseBool(val: unknown): boolean {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val === 1;
  const s = String(val ?? '').trim().toLowerCase();
  return s === 'true' || s === '1' || s === 'yes';
}

function optionalSingleFileUpload(fieldName: string) {
  const mw = memoryUpload.single(fieldName);
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    if (!contentType.includes('multipart/form-data')) {
      next();
      return;
    }
    mw(req, res, (err: unknown) => {
      if (!err) {
        next();
        return;
      }
      const code =
        typeof err === 'object' && err !== null && 'code' in err ? String((err as { code?: unknown }).code) : '';
      if (code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({ error: 'Receipt/Bill file exceeds the maximum allowed size of 25 MB.' });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to process uploaded receipt/bill.' });
    });
  };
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

function requireAccommodationPermission(perm: keyof GranularPermissions) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (req.user.role === 'staff') {
      res.status(403).json({ error: 'Access denied. Workers cannot access Accommodation & Kitchen Management.' });
      return;
    }
    if (req.user.role === 'admin') {
      next();
      return;
    }
    if (perm === 'accommodation_view') {
      if (!hasAnyAccommodationViewPerm(req.user)) {
        res.status(403).json({ error: 'Access denied. Administrator has not granted Accommodation & Kitchen view permission.' });
        return;
      }
      next();
      return;
    }
    if (!hasGranularPermission(req.user, perm)) {
      res.status(403).json({ error: 'Access denied. Administrator has not granted permission for this action.' });
      return;
    }
    next();
  };
}

interface UserScope {
  isAdmin: boolean;
  locationIds: number[];
  contractIds: number[];
  explicitRoomIds: number[];
  manageRoomIds: number[];
}

function getUserAccommodationScope(user: AuthUser): UserScope {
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

function canUserAccessLocation(scope: UserScope, locationId: number | null | undefined): boolean {
  if (scope.isAdmin) return true;
  if (!locationId) return false;
  return scope.locationIds.includes(Number(locationId));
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

function buildLocationFilterSql(
  scope: UserScope,
  colExpr: string,
  params: unknown[]
): string {
  if (scope.isAdmin) return '1=1';
  if (scope.locationIds.length === 0) return '1=0';
  params.push(...scope.locationIds);
  return `${colExpr} IN (${scope.locationIds.map(() => '?').join(',')})`;
}

function computeRentStatus(
  monthlyRent: number,
  amountPaid: number,
  dueDate: string
): { status: 'Paid' | 'Pending' | 'Partially Paid' | 'Overdue'; balanceDue: number } {
  const rent = Math.max(0, Math.round(monthlyRent * 100) / 100);
  const paid = Math.max(0, Math.round(amountPaid * 100) / 100);
  const balanceDue = Math.max(0, Math.round((rent - paid) * 100) / 100);
  const today = todayIso();

  if (balanceDue <= 0.009) {
    return { status: 'Paid', balanceDue: 0 };
  }
  if (dueDate && dueDate < today) {
    return { status: 'Overdue', balanceDue };
  }
  if (paid > 0) {
    return { status: 'Partially Paid', balanceDue };
  }
  return { status: 'Pending', balanceDue };
}

function computeDefaultDueDate(year: number, month: number, dueDay: number): string {
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const clamped = Math.min(Math.max(1, dueDay || 5), daysInMonth);
  return `${year}-${String(month).padStart(2, '0')}-${String(clamped).padStart(2, '0')}`;
}

// ============================================================================
// 0. WORKER-SAFE ENDPOINT: Own Room Only (Zero Other Workers' Private Info)
// ============================================================================
accommodationKitchenRouter.get(
  '/accommodation/my-room',
  requireAuth,
  (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    if (!user.worker_id) {
      res.json({ assigned: false, room: null });
      return;
    }
    const row = db
      .prepare(
        `SELECT ar.room_code, ar.room_name, ar.address, ar.status,
                l.name as location_name,
                COALESCE(c.work_order_number, '') as work_order_number,
                arw.bed_label, arw.assigned_date
         FROM accommodation_room_workers arw
         JOIN accommodation_rooms ar ON ar.id = arw.room_id
         JOIN locations l ON l.id = ar.location_id
         LEFT JOIN contracts c ON c.id = ar.contract_id
         WHERE arw.worker_id = ? AND arw.is_active = 1 AND ar.is_deleted = 0
         LIMIT 1`
      )
      .get(user.worker_id);

    res.json({ assigned: Boolean(row), room: row || null });
  }
);

// ============================================================================
// 1. META: Locations, Contracts, Existing Workers & Effective Permissions
// ============================================================================
accommodationKitchenRouter.get(
  '/accommodation/meta',
  requireAuth,
  requireAccommodationPermission('accommodation_view'),
  (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const scope = getUserAccommodationScope(user);

    const locParams: unknown[] = [];
    const locWhere = buildLocationFilterSql(scope, 'l.id', locParams);
    const locations = db
      .prepare(
        `SELECT l.id, l.name, l.address, l.work_type
         FROM locations l
         WHERE l.is_deleted = 0 AND ${locWhere}
         ORDER BY l.name ASC`
      )
      .all(...locParams);

    const contractParams: unknown[] = [];
    let contractWhere = 'c.is_deleted = 0';
    if (!scope.isAdmin) {
      if (scope.contractIds.length === 0) {
        contractWhere += ' AND 1=0';
      } else {
        contractParams.push(...scope.contractIds);
        contractWhere += ` AND c.id IN (${scope.contractIds.map(() => '?').join(',')})`;
      }
    }
    const contracts = db
      .prepare(
        `SELECT c.id, c.location_id, c.work_order_number, c.client_name, c.status, l.name as location_name
         FROM contracts c
         JOIN locations l ON l.id = c.location_id
         WHERE ${contractWhere}
         ORDER BY CASE WHEN c.status = 'Active' THEN 0 ELSE 1 END, c.work_order_number ASC`
      )
      .all(...contractParams);

    // Existing active workers within user's authorized scope, with current active room info
    const workerParams: unknown[] = [];
    let workerScopeSql = 'w.is_active = 1 AND w.is_deleted = 0';
    if (!scope.isAdmin) {
      const clauses: string[] = [];
      if (scope.contractIds.length > 0) {
        workerParams.push(...scope.contractIds);
        clauses.push(`w.contract_id IN (${scope.contractIds.map(() => '?').join(',')})`);
      }
      if (scope.locationIds.length > 0) {
        workerParams.push(...scope.locationIds);
        clauses.push(`(w.contract_id IS NULL AND w.location_id IN (${scope.locationIds.map(() => '?').join(',')}))`);
      }
      workerScopeSql += clauses.length > 0 ? ` AND (${clauses.join(' OR ')})` : ' AND 1=0';
    }
    const workers = db
      .prepare(
        `SELECT w.id, w.staff_code, w.name, w.mobile, w.work_type,
                COALESCE(w.joining_date, substr(w.created_at, 1, 10)) as joining_date,
                w.location_id, w.contract_id,
                COALESCE(l.name, '') as location_name,
                COALESCE(c.work_order_number, '') as work_order_number,
                arw.room_id as current_room_id,
                COALESCE(ar.room_code, '') as current_room_code
         FROM workers w
         LEFT JOIN locations l ON l.id = w.location_id
         LEFT JOIN contracts c ON c.id = w.contract_id
         LEFT JOIN accommodation_room_workers arw ON arw.worker_id = w.id AND arw.is_active = 1
         LEFT JOIN accommodation_rooms ar ON ar.id = arw.room_id AND ar.is_deleted = 0
         WHERE ${workerScopeSql}
         ORDER BY w.name ASC`
      )
      .all(...workerParams);

    const managers =
      user.role === 'admin'
        ? db
            .prepare(
              `SELECT id, full_name, email, role, sub_role, is_active
               FROM users
               WHERE role = 'manager' AND is_active = 1
               ORDER BY full_name ASC`
            )
            .all()
        : [];

    res.json({
      locations,
      contracts,
      workers,
      managers,
      permissions: {
        is_admin: user.role === 'admin',
        can_view: hasAnyAccommodationViewPerm(user),
        can_manage_rooms: user.role === 'admin' || hasGranularPermission(user, 'accommodation_manage'),
        can_manage_rent: user.role === 'admin' || hasGranularPermission(user, 'rent_manage'),
        can_manage_kitchen: user.role === 'admin' || hasGranularPermission(user, 'kitchen_manage'),
        can_manage_cylinders: user.role === 'admin' || hasGranularPermission(user, 'cylinder_manage'),
        can_export: user.role === 'admin' || hasGranularPermission(user, 'reports_export') || hasAnyAccommodationViewPerm(user),
      },
    });
  }
);

// ============================================================================
// 2. ROOMS & WORKER ACCOMMODATION
// ============================================================================
accommodationKitchenRouter.get(
  '/accommodation/rooms',
  requireAuth,
  requireAccommodationPermission('accommodation_view'),
  (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const scope = getUserAccommodationScope(user);

    const locationId = toPositiveInt(req.query.location_id);
    const contractId = toPositiveInt(req.query.contract_id);
    const statusFilter = cleanStr(req.query.status, 30);
    const search = cleanStr(req.query.search, 120).toLowerCase();
    const vacantOnly = parseBool(req.query.vacant_only);

    const allRooms = db
      .prepare(
        `SELECT r.*, l.name as location_name, COALESCE(c.work_order_number, '') as work_order_number
         FROM accommodation_rooms r
         JOIN locations l ON l.id = r.location_id
         LEFT JOIN contracts c ON c.id = r.contract_id
         WHERE r.is_deleted = 0
         ORDER BY l.name ASC, r.room_code ASC`
      )
      .all() as Array<Record<string, unknown>>;

    const scopedRooms = allRooms.filter((r) =>
      canUserAccessRoom(scope, {
        id: Number(r.id),
        location_id: Number(r.location_id),
        contract_id: r.contract_id ? Number(r.contract_id) : null,
      })
    );

    const roomIds = scopedRooms.map((r) => Number(r.id));
    const workersByRoom = new Map<number, Array<Record<string, unknown>>>();
    const personsByRoom = new Map<number, Array<Record<string, unknown>>>();
    const inventoryByRoom = new Map<number, Array<Record<string, unknown>>>();

    if (roomIds.length > 0) {
      const ph = roomIds.map(() => '?').join(',');
      const assignedRows = db
        .prepare(
          `SELECT arw.id as assignment_id, arw.room_id, arw.worker_id, arw.bed_label,
                  arw.assigned_date, arw.remarks, arw.assigned_by_name,
                  w.staff_code, w.name as worker_name, w.mobile, w.work_type as job_category,
                  COALESCE(w.joining_date, substr(w.created_at, 1, 10)) as joining_date,
                  w.location_id as worker_location_id, w.contract_id as worker_contract_id,
                  COALESCE(c.work_order_number, '') as worker_work_order_number
           FROM accommodation_room_workers arw
           JOIN workers w ON w.id = arw.worker_id
           LEFT JOIN contracts c ON c.id = w.contract_id
           WHERE arw.is_active = 1
             AND w.is_deleted = 0
             AND arw.room_id IN (${ph})
           ORDER BY w.name ASC`
        )
        .all(...roomIds) as Array<Record<string, unknown>>;

      for (const row of assignedRows) {
        const rid = Number(row.room_id);
        if (!workersByRoom.has(rid)) workersByRoom.set(rid, []);
        workersByRoom.get(rid)!.push(row);
      }

      const assignedPersons = db
        .prepare(
          `SELECT arp.id as assignment_id, arp.room_id, arp.person_id, arp.bed_label,
                  arp.assigned_date, arp.remarks as assignment_remarks, arp.assigned_by_name,
                  p.client_record_id, p.name, p.mobile, p.worker_id_ref, p.linked_worker_id,
                  p.person_type, p.role_title, p.daily_wage, p.joining_date, p.remarks,
                  p.row_version, p.updated_at
           FROM accommodation_room_persons arp
           JOIN accommodation_persons p ON p.id = arp.person_id
           WHERE arp.is_active = 1
             AND p.is_deleted = 0
             AND arp.room_id IN (${ph})
           ORDER BY p.person_type ASC, p.name ASC`
        )
        .all(...roomIds) as Array<Record<string, unknown>>;

      for (const row of assignedPersons) {
        const rid = Number(row.room_id);
        if (!personsByRoom.has(rid)) personsByRoom.set(rid, []);
        personsByRoom.get(rid)!.push(row);
      }

      const roomInvRows = db
        .prepare(
          `SELECT ri.*
           FROM room_inventory_items ri
           WHERE ri.is_deleted = 0 AND ri.room_id IN (${ph})
           ORDER BY ri.item_type ASC, ri.item_name ASC`
        )
        .all(...roomIds) as Array<Record<string, unknown>>;

      for (const row of roomInvRows) {
        const rid = Number(row.room_id);
        if (!inventoryByRoom.has(rid)) inventoryByRoom.set(rid, []);
        inventoryByRoom.get(rid)!.push(row);
      }
    }

    const enriched = scopedRooms
      .map((r): Record<string, unknown> & {
        capacity: number;
        occupied_beds: number;
        available_beds: number;
        is_vacant: boolean;
        workers: Array<Record<string, unknown>>;
        manual_persons: Array<Record<string, unknown>>;
        room_inventory: Array<Record<string, unknown>>;
        labour_count: number;
        staff_count: number;
        total_persons: number;
      } => {
        const rid = Number(r.id);
        const cap = Math.max(1, Number(r.capacity || 1));
        const workers = workersByRoom.get(rid) || [];
        const manualPersons = personsByRoom.get(rid) || [];
        const roomInventory = inventoryByRoom.get(rid) || [];
        const manualLabourCount = manualPersons.filter(
          (p) => String(p.person_type) === 'Labour' || String(p.person_type) === 'Helper'
        ).length;
        const staffCount = manualPersons.length - manualLabourCount;
        const labourCount = workers.length + manualLabourCount;
        const totalPersons = workers.length + manualPersons.length;
        const occupied = totalPersons;
        const available = Math.max(0, cap - occupied);
        return {
          ...r,
          capacity: cap,
          occupied_beds: occupied,
          available_beds: available,
          is_vacant: occupied === 0,
          workers,
          manual_persons: manualPersons,
          room_inventory: roomInventory,
          labour_count: labourCount,
          staff_count: staffCount,
          total_persons: totalPersons,
        };
      })
      .filter((r) => {
        if (locationId && Number(r.location_id) !== locationId) return false;
        if (contractId && Number(r.contract_id || 0) !== contractId) return false;
        if (statusFilter && String(r.status) !== statusFilter) return false;
        if (vacantOnly && !r.is_vacant) return false;
        if (search) {
          const workerHit = r.workers.some(
            (w) =>
              String(w.worker_name || '').toLowerCase().includes(search) ||
              String(w.staff_code || '').toLowerCase().includes(search) ||
              String(w.mobile || '').toLowerCase().includes(search)
          );
          const personHit = r.manual_persons.some(
            (p) =>
              String(p.name || '').toLowerCase().includes(search) ||
              String(p.worker_id_ref || '').toLowerCase().includes(search) ||
              String(p.mobile || '').toLowerCase().includes(search) ||
              String(p.person_type || '').toLowerCase().includes(search) ||
              String(p.role_title || '').toLowerCase().includes(search)
          );
          const roomHit =
            String(r.room_code || '').toLowerCase().includes(search) ||
            String(r.room_name || '').toLowerCase().includes(search) ||
            String(r.address || '').toLowerCase().includes(search) ||
            String(r.location_name || '').toLowerCase().includes(search) ||
            String(r.landlord_name || '').toLowerCase().includes(search);
          if (!roomHit && !workerHit && !personHit) return false;
        }
        return true;
      });

    const summary = {
      total_rooms: enriched.length,
      active_rooms: enriched.filter((r) => r.status === 'Active').length,
      vacant_rooms: enriched.filter((r) => r.is_vacant && r.status === 'Active').length,
      total_capacity: enriched.reduce((sum, r) => sum + r.capacity, 0),
      occupied_beds: enriched.reduce((sum, r) => sum + r.occupied_beds, 0),
      available_beds: enriched.reduce((sum, r) => sum + r.available_beds, 0),
      total_workers: enriched.reduce((sum, r) => sum + r.workers.length, 0),
      total_persons: enriched.reduce((sum, r) => sum + r.total_persons, 0),
      total_labour: enriched.reduce((sum, r) => sum + r.labour_count, 0),
      total_staff: enriched.reduce((sum, r) => sum + r.staff_count, 0),
    };

    res.json({ summary, rooms: enriched });
  }
);

accommodationKitchenRouter.post(
  '/accommodation/rooms',
  requireAuth,
  requireAccommodationPermission('accommodation_manage'),
  (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const scope = getUserAccommodationScope(user);

    const roomCode = cleanStr(req.body?.room_code, 60);
    const roomName = cleanStr(req.body?.room_name, 120);
    const locationId = toPositiveInt(req.body?.location_id);
    const contractId = req.body?.contract_id ? toPositiveInt(req.body.contract_id) : null;
    const address = cleanStr(req.body?.address, 300);
    const capacity = toPositiveInt(req.body?.capacity);
    const status = cleanStr(req.body?.status || 'Active', 20);
    const monthlyRent = toFiniteNumber(req.body?.monthly_rent, 0);
    const rentDueDay = Math.min(31, Math.max(1, Math.round(toFiniteNumber(req.body?.rent_due_day, 5))));
    const landlordName = cleanStr(req.body?.landlord_name, 120);
    const landlordContact = cleanStr(req.body?.landlord_contact, 40);
    const notes = cleanStr(req.body?.notes, 500);

    if (!roomCode) {
      res.status(400).json({ error: 'Room ID / Room Number is required.' });
      return;
    }
    if (!locationId) {
      res.status(400).json({ error: 'Valid Site / Location is required.' });
      return;
    }
    if (!capacity || capacity > 500) {
      res.status(400).json({ error: 'Room capacity must be between 1 and 500 beds.' });
      return;
    }
    if (!['Active', 'Maintenance', 'Inactive'].includes(status)) {
      res.status(400).json({ error: 'Invalid room status.' });
      return;
    }
    if (monthlyRent < 0) {
      res.status(400).json({ error: 'Monthly rent cannot be negative.' });
      return;
    }
    if (!canUserAccessLocation(scope, locationId)) {
      res.status(403).json({ error: 'You do not have access to create a room on this site.' });
      return;
    }
    if (contractId && !scope.isAdmin && !canAccessContract(user, contractId)) {
      res.status(403).json({ error: 'You do not have access to link this Work Order.' });
      return;
    }

    const roomCodeMatches = findTableDuplicates({
      table: 'accommodation_rooms',
      column: 'room_code',
      value: roomCode,
      mode: 'code',
      selectCols: ['room_name', 'status'],
      formatDetails: (r) => [String(r.room_name || ''), String(r.status || '')].filter(Boolean).join(' · '),
    });
    if (
      !enforceNoDuplicateEntity(req, res, {
        entityType: 'Accommodation',
        entityLabel: 'Accommodation Room',
        fieldLabel: 'Room Number / Code',
        attemptedValue: roomCode,
        matches: roomCodeMatches,
        canAdminOverride: false,
      })
    ) {
      return;
    }

    if (roomName) {
      const roomNameMatches = findTableDuplicates({
        table: 'accommodation_rooms',
        column: 'room_name',
        value: roomName,
        extraWhere: [{ sql: 'location_id = ?', params: [locationId] }],
        selectCols: ['room_code', 'status'],
        formatDetails: (r) => [String(r.room_code || ''), String(r.status || '')].filter(Boolean).join(' · '),
      });
      if (
        !enforceNoDuplicateEntity(req, res, {
          entityType: 'Accommodation',
          entityLabel: 'Accommodation Room',
          fieldLabel: 'Room Name',
          attemptedValue: roomName,
          matches: roomNameMatches,
        })
      ) {
        return;
      }
    }

    const locExists = db.prepare(`SELECT id, name FROM locations WHERE id = ? AND is_deleted = 0`).get(locationId) as
      | { id: number; name: string }
      | undefined;
    if (!locExists) {
      res.status(404).json({ error: 'Selected Site / Location not found.' });
      return;
    }

    const info = db
      .prepare(
        `INSERT INTO accommodation_rooms
          (room_code, room_name, location_id, contract_id, address, capacity, status,
           monthly_rent, rent_due_day, landlord_name, landlord_contact, notes,
           created_by, created_by_name, updated_by, updated_by_name)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        roomCode,
        roomName,
        locationId,
        contractId,
        address,
        capacity,
        status,
        monthlyRent,
        rentDueDay,
        landlordName,
        landlordContact,
        notes,
        user.id,
        user.full_name,
        user.id,
        user.full_name
      );

    const newId = Number(info.lastInsertRowid);
    logActivity(
      user,
      'ROOM_CREATED',
      'Accommodation',
      String(newId),
      `Created room ${roomCode} at ${locExists.name} (Capacity: ${capacity}, Rent: INR ${monthlyRent})`
    );
    persistAfterWrite();

    const created = db.prepare(`SELECT * FROM accommodation_rooms WHERE id = ?`).get(newId);
    res.status(201).json({ ok: true, room: created });
  }
);

accommodationKitchenRouter.put(
  '/accommodation/rooms/:id',
  requireAuth,
  requireAccommodationPermission('accommodation_manage'),
  (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const scope = getUserAccommodationScope(user);
    const roomId = toPositiveInt(req.params.id);
    if (!roomId) {
      res.status(400).json({ error: 'Invalid room ID.' });
      return;
    }

    const existing = db
      .prepare(`SELECT * FROM accommodation_rooms WHERE id = ? AND is_deleted = 0`)
      .get(roomId) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Room not found.' });
      return;
    }
    if (
      !canUserAccessRoom(
        scope,
        {
          id: roomId,
          location_id: Number(existing.location_id),
          contract_id: existing.contract_id ? Number(existing.contract_id) : null,
        },
        true
      )
    ) {
      res.status(403).json({ error: 'Access denied to edit this room.' });
      return;
    }

    const roomCode = req.body?.room_code !== undefined ? cleanStr(req.body.room_code, 60) : String(existing.room_code);
    const roomName = req.body?.room_name !== undefined ? cleanStr(req.body.room_name, 120) : String(existing.room_name || '');
    const locationId = req.body?.location_id !== undefined ? toPositiveInt(req.body.location_id) : Number(existing.location_id);
    const contractId =
      req.body?.contract_id !== undefined
        ? req.body.contract_id
          ? toPositiveInt(req.body.contract_id)
          : null
        : existing.contract_id
        ? Number(existing.contract_id)
        : null;
    const address = req.body?.address !== undefined ? cleanStr(req.body.address, 300) : String(existing.address || '');
    const capacity = req.body?.capacity !== undefined ? toPositiveInt(req.body.capacity) : Number(existing.capacity);
    const status = req.body?.status !== undefined ? cleanStr(req.body.status, 20) : String(existing.status);
    const monthlyRent =
      req.body?.monthly_rent !== undefined ? toFiniteNumber(req.body.monthly_rent, 0) : Number(existing.monthly_rent || 0);
    const rentDueDay =
      req.body?.rent_due_day !== undefined
        ? Math.min(31, Math.max(1, Math.round(toFiniteNumber(req.body.rent_due_day, 5))))
        : Number(existing.rent_due_day || 5);
    const landlordName =
      req.body?.landlord_name !== undefined ? cleanStr(req.body.landlord_name, 120) : String(existing.landlord_name || '');
    const landlordContact =
      req.body?.landlord_contact !== undefined ? cleanStr(req.body.landlord_contact, 40) : String(existing.landlord_contact || '');
    const notes = req.body?.notes !== undefined ? cleanStr(req.body.notes, 500) : String(existing.notes || '');

    if (!roomCode) {
      res.status(400).json({ error: 'Room ID / Room Number is required.' });
      return;
    }
    if (!locationId || !canUserAccessLocation(scope, locationId)) {
      res.status(403).json({ error: 'Invalid or unauthorized site/location.' });
      return;
    }
    if (!capacity || capacity > 500) {
      res.status(400).json({ error: 'Room capacity must be between 1 and 500.' });
      return;
    }
    if (!['Active', 'Maintenance', 'Inactive'].includes(status)) {
      res.status(400).json({ error: 'Invalid room status.' });
      return;
    }
    if (monthlyRent < 0) {
      res.status(400).json({ error: 'Monthly rent cannot be negative.' });
      return;
    }

    const occupiedCount = (
      db.prepare(`SELECT COUNT(*) as c FROM accommodation_room_workers WHERE room_id = ? AND is_active = 1`).get(roomId) as {
        c: number;
      }
    ).c;
    if (capacity < occupiedCount) {
      res.status(400).json({
        error: `Room currently has ${occupiedCount} assigned workers. Capacity cannot be reduced below ${occupiedCount}.`,
      });
      return;
    }

    const editRoomCodeMatches = findTableDuplicates({
      table: 'accommodation_rooms',
      column: 'room_code',
      value: roomCode,
      mode: 'code',
      excludeId: roomId,
      selectCols: ['room_name', 'status'],
      formatDetails: (r) => [String(r.room_name || ''), String(r.status || '')].filter(Boolean).join(' · '),
    });
    if (
      !enforceNoDuplicateEntity(req, res, {
        entityType: 'Accommodation',
        entityLabel: 'Accommodation Room',
        fieldLabel: 'Room Number / Code',
        attemptedValue: roomCode,
        matches: editRoomCodeMatches,
        canAdminOverride: false,
      })
    ) {
      return;
    }

    if (roomName) {
      const editRoomNameMatches = findTableDuplicates({
        table: 'accommodation_rooms',
        column: 'room_name',
        value: roomName,
        excludeId: roomId,
        extraWhere: [{ sql: 'location_id = ?', params: [locationId] }],
        selectCols: ['room_code', 'status'],
        formatDetails: (r) => [String(r.room_code || ''), String(r.status || '')].filter(Boolean).join(' · '),
      });
      if (
        !enforceNoDuplicateEntity(req, res, {
          entityType: 'Accommodation',
          entityLabel: 'Accommodation Room',
          fieldLabel: 'Room Name',
          attemptedValue: roomName,
          matches: editRoomNameMatches,
        })
      ) {
        return;
      }
    }

    db.prepare(
      `UPDATE accommodation_rooms
       SET room_code = ?, room_name = ?, location_id = ?, contract_id = ?, address = ?,
           capacity = ?, status = ?, monthly_rent = ?, rent_due_day = ?,
           landlord_name = ?, landlord_contact = ?, notes = ?,
           updated_by = ?, updated_by_name = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      roomCode,
      roomName,
      locationId,
      contractId,
      address,
      capacity,
      status,
      monthlyRent,
      rentDueDay,
      landlordName,
      landlordContact,
      notes,
      user.id,
      user.full_name,
      roomId
    );

    logActivity(user, 'ROOM_UPDATED', 'Accommodation', String(roomId), `Updated room ${roomCode} (Cap: ${capacity}, Status: ${status})`);
    persistAfterWrite();

    const updated = db.prepare(`SELECT * FROM accommodation_rooms WHERE id = ?`).get(roomId);
    res.json({ ok: true, room: updated });
  }
);

accommodationKitchenRouter.delete(
  '/accommodation/rooms/:id',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const roomId = toPositiveInt(req.params.id);
    if (!roomId) {
      res.status(400).json({ error: 'Invalid room ID.' });
      return;
    }
    const room = db
      .prepare(`SELECT id, room_code FROM accommodation_rooms WHERE id = ? AND is_deleted = 0`)
      .get(roomId) as { id: number; room_code: string } | undefined;
    if (!room) {
      res.status(404).json({ error: 'Room not found.' });
      return;
    }
    const activeWorkers = (
      db.prepare(`SELECT COUNT(*) as c FROM accommodation_room_workers WHERE room_id = ? AND is_active = 1`).get(roomId) as {
        c: number;
      }
    ).c;
    if (activeWorkers > 0) {
      res.status(400).json({
        error: `Cannot archive room "${room.room_code}" while ${activeWorkers} worker(s) are assigned. Transfer or vacate them first.`,
      });
      return;
    }

    db.prepare(
      `UPDATE accommodation_rooms SET is_deleted = 1, updated_by = ?, updated_by_name = ?, updated_at = datetime('now') WHERE id = ?`
    ).run(user.id, user.full_name, roomId);
    logActivity(user, 'ROOM_ARCHIVED', 'Accommodation', String(roomId), `Archived room ${room.room_code}`);
    persistAfterWrite();
    res.json({ ok: true });
  }
);

// Assign existing worker(s) to a room (strict duplicate prevention)
accommodationKitchenRouter.post(
  '/accommodation/rooms/:id/assign-worker',
  requireAuth,
  requireAccommodationPermission('accommodation_manage'),
  (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const scope = getUserAccommodationScope(user);
    const roomId = toPositiveInt(req.params.id);
    if (!roomId) {
      res.status(400).json({ error: 'Invalid room ID.' });
      return;
    }

    const room = db
      .prepare(`SELECT * FROM accommodation_rooms WHERE id = ? AND is_deleted = 0`)
      .get(roomId) as Record<string, unknown> | undefined;
    if (!room) {
      res.status(404).json({ error: 'Room not found.' });
      return;
    }
    if (
      !canUserAccessRoom(
        scope,
        {
          id: roomId,
          location_id: Number(room.location_id),
          contract_id: room.contract_id ? Number(room.contract_id) : null,
        },
        true
      )
    ) {
      res.status(403).json({ error: 'Access denied to assign workers to this room.' });
      return;
    }
    if (String(room.status) !== 'Active') {
      res.status(400).json({ error: `Room ${room.room_code} is currently "${room.status}" and cannot accept new workers.` });
      return;
    }

    const rawIds = Array.isArray(req.body?.worker_ids)
      ? req.body.worker_ids
      : req.body?.worker_id !== undefined
      ? [req.body.worker_id]
      : [];
    const workerIds = Array.from(
      new Set(rawIds.map((v: unknown) => toPositiveInt(v)).filter((v: number | null): v is number => v !== null))
    );
    if (workerIds.length === 0) {
      res.status(400).json({ error: 'Please select at least one valid existing worker.' });
      return;
    }

    const assignedDate = isValidIsoDate(req.body?.assigned_date) ? req.body.assigned_date.trim() : todayIso();
    const bedLabel = cleanStr(req.body?.bed_label, 40);
    const remarks = cleanStr(req.body?.remarks, 300);

    try {
      const assignedNames: string[] = [];
      db.transaction(() => {
        const currentOccupied = (
          db.prepare(`SELECT COUNT(*) as c FROM accommodation_room_workers WHERE room_id = ? AND is_active = 1`).get(roomId) as {
            c: number;
          }
        ).c;
        const capacity = Number(room.capacity || 1);
        if (currentOccupied + workerIds.length > capacity) {
          throw Object.assign(
            new Error(
              `Capacity exceeded: Room ${room.room_code} has only ${Math.max(0, capacity - currentOccupied)} available bed(s).`
            ),
            { httpStatus: 400 }
          );
        }

        for (const wid of workerIds) {
          const worker = db
            .prepare(`SELECT id, name, staff_code, location_id, contract_id FROM workers WHERE id = ? AND is_active = 1 AND is_deleted = 0`)
            .get(wid) as { id: number; name: string; staff_code: string; location_id: number; contract_id: number | null } | undefined;
          if (!worker) {
            throw Object.assign(new Error(`Worker #${wid} not found or inactive.`), { httpStatus: 404 });
          }

          if (!scope.isAdmin) {
            const canSeeWorker = worker.contract_id
              ? scope.contractIds.includes(worker.contract_id)
              : scope.locationIds.includes(worker.location_id);
            if (!canSeeWorker) {
              throw Object.assign(new Error(`You do not have access to assign worker ${worker.name}.`), { httpStatus: 403 });
            }
          }

          const existingAssign = db
            .prepare(
              `SELECT arw.id, ar.room_code
               FROM accommodation_room_workers arw
               JOIN accommodation_rooms ar ON ar.id = arw.room_id
               WHERE arw.worker_id = ? AND arw.is_active = 1`
            )
            .get(wid) as { id: number; room_code: string } | undefined;

          if (existingAssign) {
            throw Object.assign(
              new Error(
                `${worker.name} is already actively assigned to Room ${existingAssign.room_code}. Use "Transfer Room" to move this worker.`
              ),
              { httpStatus: 409 }
            );
          }

          db.prepare(
            `INSERT INTO accommodation_room_workers
              (room_id, worker_id, bed_label, assigned_date, is_active, remarks,
               assigned_by, assigned_by_name, updated_by, updated_by_name)
             VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`
          ).run(roomId, wid, bedLabel, assignedDate, remarks, user.id, user.full_name, user.id, user.full_name);

          db.prepare(
            `INSERT INTO accommodation_worker_transfers
              (worker_id, from_room_id, to_room_id, transfer_type, transfer_date, reason, transferred_by, transferred_by_name)
             VALUES (?, NULL, ?, 'Assigned', ?, ?, ?, ?)`
          ).run(wid, roomId, assignedDate, remarks || 'Initial room assignment', user.id, user.full_name);

          assignedNames.push(worker.name);
        }
      })();

      logActivity(
        user,
        'ROOM_WORKER_ASSIGNED',
        'Accommodation',
        String(roomId),
        `Assigned ${assignedNames.join(', ')} to Room ${room.room_code}`
      );
      persistAfterWrite();
      res.status(201).json({ ok: true, assigned_count: assignedNames.length });
    } catch (err: unknown) {
      const status =
        typeof err === 'object' && err !== null && 'httpStatus' in err
          ? Number((err as { httpStatus: number }).httpStatus)
          : 400;
      res.status(status).json({ error: err instanceof Error ? err.message : 'Failed to assign worker to room.' });
    }
  }
);

// Transfer worker between rooms (with transfer history)
accommodationKitchenRouter.post(
  '/accommodation/workers/transfer',
  requireAuth,
  requireAccommodationPermission('accommodation_manage'),
  (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const scope = getUserAccommodationScope(user);
    const workerId = toPositiveInt(req.body?.worker_id);
    const toRoomId = toPositiveInt(req.body?.to_room_id);
    const transferDate = isValidIsoDate(req.body?.transfer_date) ? req.body.transfer_date.trim() : todayIso();
    const bedLabel = cleanStr(req.body?.bed_label, 40);
    const reason = cleanStr(req.body?.reason, 300);

    if (!workerId || !toRoomId) {
      res.status(400).json({ error: 'Valid worker and destination room are required.' });
      return;
    }

    const targetRoom = db
      .prepare(`SELECT * FROM accommodation_rooms WHERE id = ? AND is_deleted = 0`)
      .get(toRoomId) as Record<string, unknown> | undefined;
    if (!targetRoom) {
      res.status(404).json({ error: 'Destination room not found.' });
      return;
    }
    if (String(targetRoom.status) !== 'Active') {
      res.status(400).json({ error: `Destination room ${targetRoom.room_code} is "${targetRoom.status}".` });
      return;
    }
    if (
      !canUserAccessRoom(
        scope,
        {
          id: toRoomId,
          location_id: Number(targetRoom.location_id),
          contract_id: targetRoom.contract_id ? Number(targetRoom.contract_id) : null,
        },
        true
      )
    ) {
      res.status(403).json({ error: 'Access denied to transfer worker into this destination room.' });
      return;
    }

    const currentAssign = db
      .prepare(
        `SELECT arw.*, ar.room_code as from_room_code, ar.location_id as from_location_id, ar.contract_id as from_contract_id,
                w.name as worker_name
         FROM accommodation_room_workers arw
         JOIN accommodation_rooms ar ON ar.id = arw.room_id
         JOIN workers w ON w.id = arw.worker_id
         WHERE arw.worker_id = ? AND arw.is_active = 1
         LIMIT 1`
      )
      .get(workerId) as Record<string, unknown> | undefined;

    if (!currentAssign) {
      res.status(404).json({ error: 'Worker is not currently assigned to any active room.' });
      return;
    }

    const fromRoomId = Number(currentAssign.room_id);
    if (fromRoomId === toRoomId) {
      res.status(400).json({ error: 'Destination room is the same as the worker’s current room.' });
      return;
    }
    if (
      !canUserAccessRoom(
        scope,
        {
          id: fromRoomId,
          location_id: Number(currentAssign.from_location_id),
          contract_id: currentAssign.from_contract_id ? Number(currentAssign.from_contract_id) : null,
        },
        true
      )
    ) {
      res.status(403).json({ error: 'Access denied to transfer worker out of their current room.' });
      return;
    }

    const occupiedTarget = (
      db.prepare(`SELECT COUNT(*) as c FROM accommodation_room_workers WHERE room_id = ? AND is_active = 1`).get(toRoomId) as {
        c: number;
      }
    ).c;
    if (occupiedTarget >= Number(targetRoom.capacity || 1)) {
      res.status(400).json({ error: `Destination room ${targetRoom.room_code} is already full.` });
      return;
    }

    db.transaction(() => {
      db.prepare(
        `UPDATE accommodation_room_workers
         SET is_active = 0, vacated_date = ?, updated_by = ?, updated_by_name = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(transferDate, user.id, user.full_name, Number(currentAssign.id));

      db.prepare(
        `INSERT INTO accommodation_room_workers
          (room_id, worker_id, bed_label, assigned_date, is_active, remarks,
           assigned_by, assigned_by_name, updated_by, updated_by_name)
         VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`
      ).run(
        toRoomId,
        workerId,
        bedLabel,
        transferDate,
        reason || `Transferred from ${currentAssign.from_room_code}`,
        user.id,
        user.full_name,
        user.id,
        user.full_name
      );

      db.prepare(
        `INSERT INTO accommodation_worker_transfers
          (worker_id, from_room_id, to_room_id, transfer_type, transfer_date, reason, transferred_by, transferred_by_name)
         VALUES (?, ?, ?, 'Transfer', ?, ?, ?, ?)`
      ).run(workerId, fromRoomId, toRoomId, transferDate, reason, user.id, user.full_name);
    })();

    logActivity(
      user,
      'ROOM_WORKER_TRANSFERRED',
      'Accommodation',
      String(workerId),
      `Transferred ${currentAssign.worker_name} from Room ${currentAssign.from_room_code} to Room ${targetRoom.room_code}`
    );
    persistAfterWrite();

    res.json({ ok: true });
  }
);

// Vacate worker from room
accommodationKitchenRouter.post(
  '/accommodation/rooms/:id/vacate-worker',
  requireAuth,
  requireAccommodationPermission('accommodation_manage'),
  (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const scope = getUserAccommodationScope(user);
    const roomId = toPositiveInt(req.params.id);
    const workerId = toPositiveInt(req.body?.worker_id);
    const vacatedDate = isValidIsoDate(req.body?.vacated_date) ? req.body.vacated_date.trim() : todayIso();
    const reason = cleanStr(req.body?.reason, 300);

    if (!roomId || !workerId) {
      res.status(400).json({ error: 'Valid room ID and worker ID are required.' });
      return;
    }

    const room = db
      .prepare(`SELECT * FROM accommodation_rooms WHERE id = ? AND is_deleted = 0`)
      .get(roomId) as Record<string, unknown> | undefined;
    if (!room) {
      res.status(404).json({ error: 'Room not found.' });
      return;
    }
    if (
      !canUserAccessRoom(
        scope,
        {
          id: roomId,
          location_id: Number(room.location_id),
          contract_id: room.contract_id ? Number(room.contract_id) : null,
        },
        true
      )
    ) {
      res.status(403).json({ error: 'Access denied to modify this room.' });
      return;
    }

    const activeAssign = db
      .prepare(
        `SELECT arw.id, w.name as worker_name
         FROM accommodation_room_workers arw
         JOIN workers w ON w.id = arw.worker_id
         WHERE arw.room_id = ? AND arw.worker_id = ? AND arw.is_active = 1`
      )
      .get(roomId, workerId) as { id: number; worker_name: string } | undefined;

    if (!activeAssign) {
      res.status(404).json({ error: 'Worker is not actively assigned to this room.' });
      return;
    }

    db.transaction(() => {
      db.prepare(
        `UPDATE accommodation_room_workers
         SET is_active = 0, vacated_date = ?, updated_by = ?, updated_by_name = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(vacatedDate, user.id, user.full_name, activeAssign.id);

      db.prepare(
        `INSERT INTO accommodation_worker_transfers
          (worker_id, from_room_id, to_room_id, transfer_type, transfer_date, reason, transferred_by, transferred_by_name)
         VALUES (?, ?, NULL, 'Vacated', ?, ?, ?, ?)`
      ).run(workerId, roomId, vacatedDate, reason || 'Vacated room', user.id, user.full_name);
    })();

    logActivity(
      user,
      'ROOM_WORKER_VACATED',
      'Accommodation',
      String(roomId),
      `Vacated ${activeAssign.worker_name} from Room ${room.room_code}`
    );
    persistAfterWrite();

    res.json({ ok: true });
  }
);

// Transfer history
accommodationKitchenRouter.get(
  '/accommodation/transfers',
  requireAuth,
  requireAccommodationPermission('accommodation_view'),
  (req: AuthedRequest, res: Response) => {
    const scope = getUserAccommodationScope(req.user!);
    const workerId = toPositiveInt(req.query.worker_id);
    const roomId = toPositiveInt(req.query.room_id);
    const limit = Math.min(200, Math.max(10, toPositiveInt(req.query.limit) || 100));

    const params: unknown[] = [];
    let where = '1=1';
    if (workerId) {
      where += ' AND t.worker_id = ?';
      params.push(workerId);
    }
    if (roomId) {
      where += ' AND (t.from_room_id = ? OR t.to_room_id = ?)';
      params.push(roomId, roomId);
    }

    const rows = db
      .prepare(
        `SELECT t.*, w.name as worker_name, w.staff_code, w.mobile,
                fr.room_code as from_room_code, fr.location_id as from_loc_id, fr.contract_id as from_contract_id,
                fl.name as from_location_name,
                tr.room_code as to_room_code, tr.location_id as to_loc_id, tr.contract_id as to_contract_id,
                tl.name as to_location_name
         FROM accommodation_worker_transfers t
         JOIN workers w ON w.id = t.worker_id
         LEFT JOIN accommodation_rooms fr ON fr.id = t.from_room_id
         LEFT JOIN locations fl ON fl.id = fr.location_id
         LEFT JOIN accommodation_rooms tr ON tr.id = t.to_room_id
         LEFT JOIN locations tl ON tl.id = tr.location_id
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

// Admin-only Room-level Access Assignment for Staff / HR / Supervisors
accommodationKitchenRouter.get(
  '/accommodation/rooms/:id/access',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res: Response) => {
    const roomId = toPositiveInt(req.params.id);
    if (!roomId) {
      res.status(400).json({ error: 'Invalid room ID.' });
      return;
    }
    const assignments = db
      .prepare(
        `SELECT ara.*, u.full_name, u.email, u.role, u.sub_role
         FROM accommodation_room_access ara
         JOIN users u ON u.id = ara.user_id
         WHERE ara.room_id = ?
         ORDER BY u.full_name ASC`
      )
      .all(roomId);
    res.json({ access: assignments });
  }
);

accommodationKitchenRouter.post(
  '/accommodation/rooms/:id/access',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res: Response) => {
    const admin = req.user!;
    const roomId = toPositiveInt(req.params.id);
    const targetUserId = toPositiveInt(req.body?.user_id);
    const canManage = parseBool(req.body?.can_manage ?? true) ? 1 : 0;

    if (!roomId || !targetUserId) {
      res.status(400).json({ error: 'Valid room ID and staff user ID are required.' });
      return;
    }
    const targetUser = db
      .prepare(`SELECT id, full_name, role FROM users WHERE id = ? AND is_active = 1`)
      .get(targetUserId) as { id: number; full_name: string; role: string } | undefined;
    if (!targetUser || targetUser.role !== 'manager') {
      res.status(400).json({ error: 'Room access can only be assigned to active Staff, HR, or Supervisor accounts.' });
      return;
    }

    db.prepare(
      `INSERT INTO accommodation_room_access (room_id, user_id, can_manage, assigned_by, assigned_by_name)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(room_id, user_id) DO UPDATE SET
         can_manage = excluded.can_manage,
         assigned_by = excluded.assigned_by,
         assigned_by_name = excluded.assigned_by_name`
    ).run(roomId, targetUserId, canManage, admin.id, admin.full_name);

    logActivity(admin, 'ROOM_ACCESS_ASSIGNED', 'Accommodation', String(roomId), `Granted room #${roomId} access to ${targetUser.full_name}`);
    persistAfterWrite();
    res.json({ ok: true });
  }
);

accommodationKitchenRouter.delete(
  '/accommodation/rooms/:id/access/:userId',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res: Response) => {
    const admin = req.user!;
    const roomId = toPositiveInt(req.params.id);
    const targetUserId = toPositiveInt(req.params.userId);
    if (!roomId || !targetUserId) {
      res.status(400).json({ error: 'Invalid room or user ID.' });
      return;
    }
    db.prepare(`DELETE FROM accommodation_room_access WHERE room_id = ? AND user_id = ?`).run(roomId, targetUserId);
    logActivity(admin, 'ROOM_ACCESS_REVOKED', 'Accommodation', String(roomId), `Revoked room #${roomId} explicit access from user #${targetUserId}`);
    persistAfterWrite();
    res.json({ ok: true });
  }
);

// ============================================================================
// 3. ROOM RENT REGISTER (With Duplicate Guard, Receipt Uploads & Reminders)
// ============================================================================
accommodationKitchenRouter.get(
  '/accommodation/rent',
  requireAuth,
  requireAccommodationPermission('accommodation_view'),
  (req: AuthedRequest, res: Response) => {
    const scope = getUserAccommodationScope(req.user!);
    const rentMonth = toPositiveInt(req.query.month);
    const rentYear = toPositiveInt(req.query.year);
    const locationId = toPositiveInt(req.query.location_id);
    const roomId = toPositiveInt(req.query.room_id);
    const statusFilter = cleanStr(req.query.status, 30);
    const search = cleanStr(req.query.search, 120).toLowerCase();

    const params: unknown[] = [];
    let where = 'rr.is_deleted = 0 AND ar.is_deleted = 0';
    if (rentMonth && rentMonth >= 1 && rentMonth <= 12) {
      where += ' AND rr.rent_month = ?';
      params.push(rentMonth);
    }
    if (rentYear && rentYear >= 2000 && rentYear <= 2100) {
      where += ' AND rr.rent_year = ?';
      params.push(rentYear);
    }
    if (locationId) {
      where += ' AND rr.location_id = ?';
      params.push(locationId);
    }
    if (roomId) {
      where += ' AND rr.room_id = ?';
      params.push(roomId);
    }

    const rows = db
      .prepare(
        `SELECT rr.*, ar.room_code, ar.room_name, ar.address as room_address,
                l.name as location_name, COALESCE(c.work_order_number, '') as work_order_number,
                COALESCE(f.original_name, '') as receipt_file_name,
                (SELECT COUNT(*) FROM accommodation_rent_payments p WHERE p.rent_record_id = rr.id) as payment_count
         FROM accommodation_rent_records rr
         JOIN accommodation_rooms ar ON ar.id = rr.room_id
         JOIN locations l ON l.id = rr.location_id
         LEFT JOIN contracts c ON c.id = rr.contract_id
         LEFT JOIN files f ON f.id = rr.receipt_file_id AND f.is_deleted = 0
         WHERE ${where}
         ORDER BY rr.rent_year DESC, rr.rent_month DESC, rr.due_date ASC, ar.room_code ASC`
      )
      .all(...params) as Array<Record<string, unknown>>;

    const today = todayIso();
    const upcomingCutoff = addDaysIso(today, 7);

    const processed = rows
      .filter((r) =>
        canUserAccessRoom(scope, {
          id: Number(r.room_id),
          location_id: Number(r.location_id),
          contract_id: r.contract_id ? Number(r.contract_id) : null,
        })
      )
      .map((r): Record<string, unknown> & {
        status: 'Paid' | 'Pending' | 'Partially Paid' | 'Overdue';
        balance_due: number;
        is_overdue: boolean;
        is_upcoming: boolean;
      } => {
        const calc = computeRentStatus(Number(r.monthly_rent || 0), Number(r.amount_paid || 0), String(r.due_date || ''));
        const isOverdue = calc.status === 'Overdue';
        const isUpcoming = !isOverdue && calc.balanceDue > 0 && String(r.due_date || '') >= today && String(r.due_date || '') <= upcomingCutoff;
        return {
          ...r,
          status: calc.status,
          balance_due: calc.balanceDue,
          is_overdue: isOverdue,
          is_upcoming: isUpcoming,
        };
      })
      .filter((r) => {
        if (statusFilter && r.status !== statusFilter) return false;
        if (search) {
          const hit =
            String(r.room_code || '').toLowerCase().includes(search) ||
            String(r.location_name || '').toLowerCase().includes(search) ||
            String(r.landlord_name || '').toLowerCase().includes(search) ||
            String(r.landlord_contact || '').toLowerCase().includes(search) ||
            String(r.remarks || '').toLowerCase().includes(search);
          if (!hit) return false;
        }
        return true;
      });

    // Global reminders across all accessible unpaid records (even when filtered by month)
    const allUnpaid = db
      .prepare(
        `SELECT rr.id, rr.room_id, rr.location_id, rr.contract_id, rr.rent_month, rr.rent_year,
                rr.monthly_rent, rr.amount_paid, rr.due_date, rr.landlord_name, rr.landlord_contact,
                ar.room_code, l.name as location_name
         FROM accommodation_rent_records rr
         JOIN accommodation_rooms ar ON ar.id = rr.room_id
         JOIN locations l ON l.id = rr.location_id
         WHERE rr.is_deleted = 0 AND ar.is_deleted = 0 AND rr.balance_due > 0 AND rr.due_date <= ?
         ORDER BY rr.due_date ASC`
      )
      .all(upcomingCutoff) as Array<Record<string, unknown>>;

    const reminders = allUnpaid
      .filter((r) =>
        canUserAccessRoom(scope, {
          id: Number(r.room_id),
          location_id: Number(r.location_id),
          contract_id: r.contract_id ? Number(r.contract_id) : null,
        })
      )
      .map((r) => {
        const calc = computeRentStatus(Number(r.monthly_rent || 0), Number(r.amount_paid || 0), String(r.due_date || ''));
        return {
          ...r,
          status: calc.status,
          balance_due: calc.balanceDue,
          reminder_type: calc.status === 'Overdue' ? 'overdue' : 'upcoming',
        };
      });

    const summary = {
      total_records: processed.length,
      total_monthly_rent: Math.round(processed.reduce((s, r) => s + Number(r.monthly_rent || 0), 0) * 100) / 100,
      total_paid: Math.round(processed.reduce((s, r) => s + Number(r.amount_paid || 0), 0) * 100) / 100,
      total_pending:
        Math.round(
          processed
            .filter((r) => r.status === 'Pending' || r.status === 'Partially Paid')
            .reduce((s, r) => s + Number(r.balance_due || 0), 0) * 100
        ) / 100,
      total_overdue:
        Math.round(
          processed.filter((r) => r.status === 'Overdue').reduce((s, r) => s + Number(r.balance_due || 0), 0) * 100
        ) / 100,
      overdue_count: reminders.filter((r) => r.reminder_type === 'overdue').length,
      upcoming_count: reminders.filter((r) => r.reminder_type === 'upcoming').length,
    };

    res.json({ summary, reminders, records: processed });
  }
);

accommodationKitchenRouter.post(
  '/accommodation/rent',
  requireAuth,
  requireAccommodationPermission('rent_manage'),
  optionalSingleFileUpload('receipt'),
  (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const scope = getUserAccommodationScope(user);

    const roomId = toPositiveInt(req.body?.room_id);
    const rentMonth = toPositiveInt(req.body?.rent_month);
    const rentYear = toPositiveInt(req.body?.rent_year);
    const monthlyRent = toFiniteNumber(req.body?.monthly_rent, -1);
    const amountPaid = Math.max(0, toFiniteNumber(req.body?.amount_paid, 0));
    const paymentDate = isValidIsoDate(req.body?.payment_date) ? req.body.payment_date.trim() : '';
    const paymentMethod = cleanStr(req.body?.payment_method, 50);
    const remarks = cleanStr(req.body?.remarks, 500);
    const allowDup = parseBool(req.body?.allow_duplicate_authorized);
    const dupReason = cleanStr(req.body?.duplicate_auth_reason, 240);

    if (!roomId) {
      res.status(400).json({ error: 'Valid room is required.' });
      return;
    }
    if (!rentMonth || rentMonth < 1 || rentMonth > 12 || !rentYear || rentYear < 2000 || rentYear > 2100) {
      res.status(400).json({ error: 'Valid rent month (1–12) and year (2000–2100) are required.' });
      return;
    }
    if (monthlyRent < 0) {
      res.status(400).json({ error: 'Valid monthly rent amount is required.' });
      return;
    }
    if (amountPaid > monthlyRent + 0.01) {
      res.status(400).json({ error: 'Amount paid cannot exceed the monthly rent amount.' });
      return;
    }

    const room = db
      .prepare(`SELECT * FROM accommodation_rooms WHERE id = ? AND is_deleted = 0`)
      .get(roomId) as Record<string, unknown> | undefined;
    if (!room) {
      res.status(404).json({ error: 'Selected room not found.' });
      return;
    }
    if (
      !canUserAccessRoom(
        scope,
        {
          id: roomId,
          location_id: Number(room.location_id),
          contract_id: room.contract_id ? Number(room.contract_id) : null,
        },
        true
      )
    ) {
      res.status(403).json({ error: 'Access denied to record rent for this room.' });
      return;
    }

    const dueDate = isValidIsoDate(req.body?.due_date)
      ? req.body.due_date.trim()
      : computeDefaultDueDate(rentYear, rentMonth, Number(room.rent_due_day || 5));

    const landlordName = cleanStr(req.body?.landlord_name || room.landlord_name, 120);
    const landlordContact = cleanStr(req.body?.landlord_contact || room.landlord_contact, 40);

    // Duplicate room + month + year prevention
    const existingDup = db
      .prepare(
        `SELECT id, status, monthly_rent, amount_paid
         FROM accommodation_rent_records
         WHERE room_id = ? AND rent_year = ? AND rent_month = ? AND is_deleted = 0
         LIMIT 1`
      )
      .get(roomId, rentYear, rentMonth) as { id: number; status: string } | undefined;

    if (existingDup) {
      if (!allowDup) {
        res.status(409).json({
          error: `A rent entry for Room ${room.room_code} (${String(rentMonth).padStart(2, '0')}/${rentYear}) already exists. Only Admin can explicitly authorize a duplicate entry.`,
          duplicate_detected: true,
          existing_id: existingDup.id,
        });
        return;
      }
      if (user.role !== 'admin') {
        res.status(403).json({ error: 'Only Admin can explicitly authorize a duplicate rent entry for the same room and month.' });
        return;
      }
      if (dupReason.length < 3) {
        res.status(400).json({ error: 'Please provide a brief authorization reason for allowing a duplicate rent entry.' });
        return;
      }
    }

    let receiptFileId: string | null = null;
    if (req.file) {
      const saved = savePrivateFile({
        file: req.file,
        module: 'accommodation_receipt',
        uploadedBy: user.id,
        locationId: Number(room.location_id),
        contractId: room.contract_id ? Number(room.contract_id) : null,
      });
      receiptFileId = saved.id;
    }

    const { status, balanceDue } = computeRentStatus(monthlyRent, amountPaid, dueDate);
    const effectivePaymentDate = amountPaid > 0 ? paymentDate || todayIso() : '';

    const newId = db.transaction(() => {
      const ins = db
        .prepare(
          `INSERT INTO accommodation_rent_records
            (room_id, location_id, contract_id, rent_month, rent_year, monthly_rent, due_date, payment_date,
             status, amount_paid, balance_due, payment_method, landlord_name, landlord_contact,
             receipt_file_id, remarks, is_duplicate_authorized, duplicate_auth_reason, duplicate_authorized_by,
             created_by, created_by_name, updated_by, updated_by_name)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          roomId,
          Number(room.location_id),
          room.contract_id ? Number(room.contract_id) : null,
          rentMonth,
          rentYear,
          monthlyRent,
          dueDate,
          effectivePaymentDate,
          status,
          amountPaid,
          balanceDue,
          paymentMethod,
          landlordName,
          landlordContact,
          receiptFileId,
          remarks,
          existingDup && allowDup ? 1 : 0,
          existingDup && allowDup ? dupReason : '',
          existingDup && allowDup ? user.id : null,
          user.id,
          user.full_name,
          user.id,
          user.full_name
        );

      const recId = Number(ins.lastInsertRowid);
      if (amountPaid > 0) {
        db.prepare(
          `INSERT INTO accommodation_rent_payments
            (rent_record_id, room_id, payment_date, amount, payment_method, receipt_file_id, remarks, recorded_by, recorded_by_name)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          recId,
          roomId,
          effectivePaymentDate,
          amountPaid,
          paymentMethod || 'Cash',
          receiptFileId,
          remarks || 'Initial rent payment',
          user.id,
          user.full_name
        );
      }
      return recId;
    })();

    logActivity(
      user,
      'RENT_RECORD_CREATED',
      'Accommodation Rent',
      String(newId),
      `Recorded rent for Room ${room.room_code} (${String(rentMonth).padStart(2, '0')}/${rentYear}) — Rent: INR ${monthlyRent}, Paid: INR ${amountPaid}, Status: ${status}`
    );
    persistAfterWrite();

    const created = db.prepare(`SELECT * FROM accommodation_rent_records WHERE id = ?`).get(newId);
    res.status(201).json({ ok: true, record: created });
  }
);

accommodationKitchenRouter.put(
  '/accommodation/rent/:id',
  requireAuth,
  requireAccommodationPermission('rent_manage'),
  optionalSingleFileUpload('receipt'),
  (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const scope = getUserAccommodationScope(user);
    const id = toPositiveInt(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid rent record ID.' });
      return;
    }

    const existing = db
      .prepare(`SELECT * FROM accommodation_rent_records WHERE id = ? AND is_deleted = 0`)
      .get(id) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Rent record not found.' });
      return;
    }
    if (
      !canUserAccessRoom(
        scope,
        {
          id: Number(existing.room_id),
          location_id: Number(existing.location_id),
          contract_id: existing.contract_id ? Number(existing.contract_id) : null,
        },
        true
      )
    ) {
      res.status(403).json({ error: 'Access denied to edit this rent record.' });
      return;
    }

    const monthlyRent =
      req.body?.monthly_rent !== undefined ? toFiniteNumber(req.body.monthly_rent, -1) : Number(existing.monthly_rent || 0);
    const amountPaid =
      req.body?.amount_paid !== undefined ? Math.max(0, toFiniteNumber(req.body.amount_paid, 0)) : Number(existing.amount_paid || 0);
    const dueDate =
      req.body?.due_date !== undefined && isValidIsoDate(req.body.due_date)
        ? req.body.due_date.trim()
        : String(existing.due_date);
    const paymentDate =
      req.body?.payment_date !== undefined
        ? isValidIsoDate(req.body.payment_date)
          ? req.body.payment_date.trim()
          : ''
        : String(existing.payment_date || '');
    const paymentMethod =
      req.body?.payment_method !== undefined ? cleanStr(req.body.payment_method, 50) : String(existing.payment_method || '');
    const landlordName =
      req.body?.landlord_name !== undefined ? cleanStr(req.body.landlord_name, 120) : String(existing.landlord_name || '');
    const landlordContact =
      req.body?.landlord_contact !== undefined ? cleanStr(req.body.landlord_contact, 40) : String(existing.landlord_contact || '');
    const remarks = req.body?.remarks !== undefined ? cleanStr(req.body.remarks, 500) : String(existing.remarks || '');

    if (monthlyRent < 0) {
      res.status(400).json({ error: 'Monthly rent cannot be negative.' });
      return;
    }
    if (amountPaid > monthlyRent + 0.01) {
      res.status(400).json({ error: 'Amount paid cannot exceed monthly rent.' });
      return;
    }

    let receiptFileId = existing.receipt_file_id ? String(existing.receipt_file_id) : null;
    if (req.file) {
      const saved = savePrivateFile({
        file: req.file,
        module: 'accommodation_receipt',
        uploadedBy: user.id,
        locationId: Number(existing.location_id),
        contractId: existing.contract_id ? Number(existing.contract_id) : null,
      });
      receiptFileId = saved.id;
    }

    const { status, balanceDue } = computeRentStatus(monthlyRent, amountPaid, dueDate);

    db.prepare(
      `UPDATE accommodation_rent_records
       SET monthly_rent = ?, due_date = ?, payment_date = ?, status = ?,
           amount_paid = ?, balance_due = ?, payment_method = ?,
           landlord_name = ?, landlord_contact = ?, receipt_file_id = ?, remarks = ?,
           updated_by = ?, updated_by_name = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      monthlyRent,
      dueDate,
      paymentDate,
      status,
      amountPaid,
      balanceDue,
      paymentMethod,
      landlordName,
      landlordContact,
      receiptFileId,
      remarks,
      user.id,
      user.full_name,
      id
    );

    logActivity(user, 'RENT_RECORD_UPDATED', 'Accommodation Rent', String(id), `Updated rent #${id} — Paid: INR ${amountPaid}, Balance: INR ${balanceDue}, Status: ${status}`);
    persistAfterWrite();

    const updated = db.prepare(`SELECT * FROM accommodation_rent_records WHERE id = ?`).get(id);
    res.json({ ok: true, record: updated });
  }
);

accommodationKitchenRouter.post(
  '/accommodation/rent/:id/payments',
  requireAuth,
  requireAccommodationPermission('rent_manage'),
  optionalSingleFileUpload('receipt'),
  (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const scope = getUserAccommodationScope(user);
    const id = toPositiveInt(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid rent record ID.' });
      return;
    }

    const existing = db
      .prepare(`SELECT * FROM accommodation_rent_records WHERE id = ? AND is_deleted = 0`)
      .get(id) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Rent record not found.' });
      return;
    }
    if (
      !canUserAccessRoom(
        scope,
        {
          id: Number(existing.room_id),
          location_id: Number(existing.location_id),
          contract_id: existing.contract_id ? Number(existing.contract_id) : null,
        },
        true
      )
    ) {
      res.status(403).json({ error: 'Access denied to record payment for this rent entry.' });
      return;
    }

    const amount = toFiniteNumber(req.body?.amount, 0);
    const paymentDate = isValidIsoDate(req.body?.payment_date) ? req.body.payment_date.trim() : todayIso();
    const paymentMethod = cleanStr(req.body?.payment_method || 'UPI', 50);
    const referenceNo = cleanStr(req.body?.reference_no, 80);
    const remarks = cleanStr(req.body?.remarks, 300);

    if (amount <= 0) {
      res.status(400).json({ error: 'Payment amount must be greater than zero.' });
      return;
    }

    const newPaid = Math.round((Number(existing.amount_paid || 0) + amount) * 100) / 100;
    const monthlyRent = Number(existing.monthly_rent || 0);
    if (newPaid > monthlyRent + 0.01) {
      res.status(400).json({
        error: `Payment exceeds remaining balance due (Balance: INR ${Math.max(0, monthlyRent - Number(existing.amount_paid || 0)).toFixed(2)}).`,
      });
      return;
    }

    let receiptFileId: string | null = null;
    if (req.file) {
      const saved = savePrivateFile({
        file: req.file,
        module: 'accommodation_receipt',
        uploadedBy: user.id,
        locationId: Number(existing.location_id),
        contractId: existing.contract_id ? Number(existing.contract_id) : null,
      });
      receiptFileId = saved.id;
    }

    const { status, balanceDue } = computeRentStatus(monthlyRent, newPaid, String(existing.due_date || ''));

    db.transaction(() => {
      db.prepare(
        `INSERT INTO accommodation_rent_payments
          (rent_record_id, room_id, payment_date, amount, payment_method, reference_no, receipt_file_id, remarks, recorded_by, recorded_by_name)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        Number(existing.room_id),
        paymentDate,
        amount,
        paymentMethod,
        referenceNo,
        receiptFileId,
        remarks,
        user.id,
        user.full_name
      );

      db.prepare(
        `UPDATE accommodation_rent_records
         SET amount_paid = ?, balance_due = ?, payment_date = ?, payment_method = ?, status = ?,
             receipt_file_id = COALESCE(?, receipt_file_id),
             updated_by = ?, updated_by_name = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(newPaid, balanceDue, paymentDate, paymentMethod, status, receiptFileId, user.id, user.full_name, id);
    })();

    logActivity(
      user,
      'RENT_PAYMENT_RECORDED',
      'Accommodation Rent',
      String(id),
      `Recorded payment of INR ${amount} (${paymentMethod}) on rent #${id}. New status: ${status}`
    );
    persistAfterWrite();

    const updated = db.prepare(`SELECT * FROM accommodation_rent_records WHERE id = ?`).get(id);
    res.status(201).json({ ok: true, record: updated });
  }
);

accommodationKitchenRouter.get(
  '/accommodation/rent/:id/payments',
  requireAuth,
  requireAccommodationPermission('accommodation_view'),
  (req: AuthedRequest, res: Response) => {
    const scope = getUserAccommodationScope(req.user!);
    const id = toPositiveInt(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid rent record ID.' });
      return;
    }
    const existing = db
      .prepare(`SELECT * FROM accommodation_rent_records WHERE id = ? AND is_deleted = 0`)
      .get(id) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Rent record not found.' });
      return;
    }
    if (
      !canUserAccessRoom(scope, {
        id: Number(existing.room_id),
        location_id: Number(existing.location_id),
        contract_id: existing.contract_id ? Number(existing.contract_id) : null,
      })
    ) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }

    const payments = db
      .prepare(
        `SELECT p.*, COALESCE(f.original_name, '') as receipt_file_name
         FROM accommodation_rent_payments p
         LEFT JOIN files f ON f.id = p.receipt_file_id AND f.is_deleted = 0
         WHERE p.rent_record_id = ?
         ORDER BY p.payment_date DESC, p.id DESC`
      )
      .all(id);

    res.json({ payments });
  }
);

accommodationKitchenRouter.delete(
  '/accommodation/rent/:id',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const id = toPositiveInt(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid rent record ID.' });
      return;
    }
    db.prepare(
      `UPDATE accommodation_rent_records SET is_deleted = 1, updated_by = ?, updated_by_name = ?, updated_at = datetime('now') WHERE id = ?`
    ).run(user.id, user.full_name, id);
    logActivity(user, 'RENT_RECORD_ARCHIVED', 'Accommodation Rent', String(id), `Archived rent entry #${id}`);
    persistAfterWrite();
    res.json({ ok: true });
  }
);

// ============================================================================
// 4. KITCHEN INVENTORY REGISTER (Site / Accommodation-wise Stock & Bills)
// ============================================================================
accommodationKitchenRouter.get(
  '/accommodation/kitchen/items',
  requireAuth,
  requireAccommodationPermission('accommodation_view'),
  (req: AuthedRequest, res: Response) => {
    const scope = getUserAccommodationScope(req.user!);
    const locationId = toPositiveInt(req.query.location_id);
    const roomId = toPositiveInt(req.query.room_id);
    const category = cleanStr(req.query.category, 80);
    const lowStockOnly = parseBool(req.query.low_stock_only);
    const search = cleanStr(req.query.search, 120).toLowerCase();
    const month = cleanStr(req.query.month, 7) || todayIso().slice(0, 7);

    const params: unknown[] = [];
    const locWhere = buildLocationFilterSql(scope, 'ki.location_id', params);
    let where = `ki.is_deleted = 0 AND ${locWhere}`;

    if (locationId) {
      where += ' AND ki.location_id = ?';
      params.push(locationId);
    }
    if (roomId) {
      where += ' AND ki.room_id = ?';
      params.push(roomId);
    }
    if (category) {
      where += ' AND ki.category = ?';
      params.push(category);
    }

    const rows = db
      .prepare(
        `SELECT ki.*, l.name as location_name, COALESCE(ar.room_code, '') as room_code,
                COALESCE(c.work_order_number, '') as work_order_number,
                (SELECT MAX(tx.tx_date) FROM kitchen_stock_transactions tx WHERE tx.item_id = ki.id AND tx.tx_type = 'Purchase') as last_purchase_date,
                COALESCE((SELECT SUM(tx.total_cost) FROM kitchen_stock_transactions tx WHERE tx.item_id = ki.id AND tx.tx_type = 'Purchase' AND substr(tx.tx_date, 1, 7) = ?), 0) as month_purchase_cost
         FROM kitchen_inventory_items ki
         JOIN locations l ON l.id = ki.location_id
         LEFT JOIN accommodation_rooms ar ON ar.id = ki.room_id
         LEFT JOIN contracts c ON c.id = ki.contract_id
         WHERE ${where}
         ORDER BY l.name ASC, ki.category ASC, ki.item_name ASC`
      )
      .all(month, ...params) as Array<Record<string, unknown>>;

    const processed = rows
      .map((r): Record<string, unknown> & { is_low_stock: boolean; stock_value: number } => {
        const currentStock = Number(r.current_stock || 0);
        const minStock = Number(r.min_stock_level || 0);
        const isLowStock = currentStock <= minStock;
        return {
          ...r,
          is_low_stock: isLowStock,
          stock_value: Math.round(currentStock * Number(r.last_unit_price || 0) * 100) / 100,
        };
      })
      .filter((r) => {
        if (lowStockOnly && !r.is_low_stock) return false;
        if (search) {
          const hit =
            String(r.item_name || '').toLowerCase().includes(search) ||
            String(r.category || '').toLowerCase().includes(search) ||
            String(r.location_name || '').toLowerCase().includes(search) ||
            String(r.default_supplier || '').toLowerCase().includes(search);
          if (!hit) return false;
        }
        return true;
      });

    const summary = {
      total_items: processed.length,
      low_stock_count: processed.filter((r) => r.is_low_stock).length,
      total_stock_value: Math.round(processed.reduce((s, r) => s + Number(r.stock_value || 0), 0) * 100) / 100,
      month_purchase_cost: Math.round(processed.reduce((s, r) => s + Number(r.month_purchase_cost || 0), 0) * 100) / 100,
    };

    res.json({ summary, items: processed });
  }
);

accommodationKitchenRouter.post(
  '/accommodation/kitchen/items',
  requireAuth,
  requireAccommodationPermission('kitchen_manage'),
  (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const scope = getUserAccommodationScope(user);

    const locationId = toPositiveInt(req.body?.location_id);
    const roomId = req.body?.room_id ? toPositiveInt(req.body.room_id) : null;
    const contractId = req.body?.contract_id ? toPositiveInt(req.body.contract_id) : null;
    const itemName = cleanStr(req.body?.item_name, 120);
    const category = cleanStr(req.body?.category || 'Other Kitchen Essentials', 80);
    const unit = cleanStr(req.body?.unit || 'kg', 30);
    const openingStock = Math.max(0, toFiniteNumber(req.body?.opening_stock, 0));
    const minStockLevel = Math.max(0, toFiniteNumber(req.body?.min_stock_level, 5));
    const lastUnitPrice = Math.max(0, toFiniteNumber(req.body?.last_unit_price, 0));
    const defaultSupplier = cleanStr(req.body?.default_supplier, 120);
    const notes = cleanStr(req.body?.notes, 400);

    if (!locationId) {
      res.status(400).json({ error: 'Site / Location is required.' });
      return;
    }
    if (!itemName) {
      res.status(400).json({ error: 'Item name is required.' });
      return;
    }
    if (!canUserAccessLocation(scope, locationId)) {
      res.status(403).json({ error: 'Access denied to add kitchen items for this site.' });
      return;
    }

    const kitchenMatches = findTableDuplicates({
      table: 'kitchen_inventory_items',
      column: 'item_name',
      value: itemName,
      extraWhere: [{ sql: 'location_id = ?', params: [locationId] }],
      selectCols: ['category', 'unit', 'current_stock'],
      formatDetails: (r) => `${r.category || ''} · Stock: ${r.current_stock ?? 0} ${r.unit || ''}`,
    });
    if (
      !enforceNoDuplicateEntity(req, res, {
        entityType: 'Kitchen Inventory',
        entityLabel: 'Kitchen Stock Item',
        fieldLabel: 'Item Name',
        attemptedValue: itemName,
        matches: kitchenMatches,
      })
    ) {
      return;
    }

    const info = db
      .prepare(
        `INSERT INTO kitchen_inventory_items
          (location_id, room_id, contract_id, item_name, category, unit,
           opening_stock, purchased_qty, consumed_qty, current_stock, min_stock_level,
           last_unit_price, default_supplier, notes,
           created_by, created_by_name, updated_by, updated_by_name)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        locationId,
        roomId,
        contractId,
        itemName,
        category,
        unit,
        openingStock,
        openingStock,
        minStockLevel,
        lastUnitPrice,
        defaultSupplier,
        notes,
        user.id,
        user.full_name,
        user.id,
        user.full_name
      );

    const newId = Number(info.lastInsertRowid);
    logActivity(
      user,
      'KITCHEN_ITEM_CREATED',
      'Kitchen Inventory',
      String(newId),
      `Added kitchen item "${itemName}" (${category}, Opening: ${openingStock} ${unit}, Min Alert: ${minStockLevel})`
    );
    persistAfterWrite();

    const created = db.prepare(`SELECT * FROM kitchen_inventory_items WHERE id = ?`).get(newId);
    res.status(201).json({ ok: true, item: created });
  }
);

accommodationKitchenRouter.put(
  '/accommodation/kitchen/items/:id',
  requireAuth,
  requireAccommodationPermission('kitchen_manage'),
  (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const scope = getUserAccommodationScope(user);
    const id = toPositiveInt(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid kitchen item ID.' });
      return;
    }

    const existing = db
      .prepare(`SELECT * FROM kitchen_inventory_items WHERE id = ? AND is_deleted = 0`)
      .get(id) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Kitchen item not found.' });
      return;
    }
    if (!canUserAccessLocation(scope, Number(existing.location_id))) {
      res.status(403).json({ error: 'Access denied to edit this kitchen item.' });
      return;
    }

    const itemName = req.body?.item_name !== undefined ? cleanStr(req.body.item_name, 120) : String(existing.item_name);
    const category = req.body?.category !== undefined ? cleanStr(req.body.category, 80) : String(existing.category);
    const unit = req.body?.unit !== undefined ? cleanStr(req.body.unit, 30) : String(existing.unit);
    const minStockLevel =
      req.body?.min_stock_level !== undefined
        ? Math.max(0, toFiniteNumber(req.body.min_stock_level, 0))
        : Number(existing.min_stock_level || 0);
    const lastUnitPrice =
      req.body?.last_unit_price !== undefined
        ? Math.max(0, toFiniteNumber(req.body.last_unit_price, 0))
        : Number(existing.last_unit_price || 0);
    const defaultSupplier =
      req.body?.default_supplier !== undefined ? cleanStr(req.body.default_supplier, 120) : String(existing.default_supplier || '');
    const notes = req.body?.notes !== undefined ? cleanStr(req.body.notes, 400) : String(existing.notes || '');

    if (!itemName) {
      res.status(400).json({ error: 'Item name is required.' });
      return;
    }

    const editKitchenMatches = findTableDuplicates({
      table: 'kitchen_inventory_items',
      column: 'item_name',
      value: itemName,
      excludeId: id,
      extraWhere: [{ sql: 'location_id = ?', params: [Number(existing.location_id)] }],
      selectCols: ['category', 'unit', 'current_stock'],
      formatDetails: (r) => `${r.category || ''} · Stock: ${r.current_stock ?? 0} ${r.unit || ''}`,
    });
    if (
      !enforceNoDuplicateEntity(req, res, {
        entityType: 'Kitchen Inventory',
        entityLabel: 'Kitchen Stock Item',
        fieldLabel: 'Item Name',
        attemptedValue: itemName,
        matches: editKitchenMatches,
      })
    ) {
      return;
    }

    db.prepare(
      `UPDATE kitchen_inventory_items
       SET item_name = ?, category = ?, unit = ?, min_stock_level = ?,
           last_unit_price = ?, default_supplier = ?, notes = ?,
           updated_by = ?, updated_by_name = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(itemName, category, unit, minStockLevel, lastUnitPrice, defaultSupplier, notes, user.id, user.full_name, id);

    logActivity(user, 'KITCHEN_ITEM_UPDATED', 'Kitchen Inventory', String(id), `Updated kitchen item "${itemName}" (Min Alert: ${minStockLevel} ${unit})`);
    persistAfterWrite();

    const updated = db.prepare(`SELECT * FROM kitchen_inventory_items WHERE id = ?`).get(id);
    res.json({ ok: true, item: updated });
  }
);

accommodationKitchenRouter.delete(
  '/accommodation/kitchen/items/:id',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const id = toPositiveInt(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid item ID.' });
      return;
    }
    db.prepare(
      `UPDATE kitchen_inventory_items SET is_deleted = 1, updated_by = ?, updated_by_name = ?, updated_at = datetime('now') WHERE id = ?`
    ).run(user.id, user.full_name, id);
    logActivity(user, 'KITCHEN_ITEM_ARCHIVED', 'Kitchen Inventory', String(id), `Archived kitchen item #${id}`);
    persistAfterWrite();
    res.json({ ok: true });
  }
);

accommodationKitchenRouter.post(
  '/accommodation/kitchen/transactions',
  requireAuth,
  requireAccommodationPermission('kitchen_manage'),
  optionalSingleFileUpload('bill'),
  (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const scope = getUserAccommodationScope(user);

    const itemId = toPositiveInt(req.body?.item_id);
    const txType = cleanStr(req.body?.tx_type, 30);
    const txDate = isValidIsoDate(req.body?.tx_date) ? req.body.tx_date.trim() : todayIso();
    const quantity = toFiniteNumber(req.body?.quantity, 0);
    const unitPrice = Math.max(0, toFiniteNumber(req.body?.unit_price, 0));
    const supplier = cleanStr(req.body?.supplier, 120);
    const remarks = cleanStr(req.body?.remarks, 400);

    if (!itemId) {
      res.status(400).json({ error: 'Valid kitchen item is required.' });
      return;
    }
    if (!['Purchase', 'Consumption', 'Adjustment'].includes(txType)) {
      res.status(400).json({ error: 'Transaction type must be Purchase, Consumption, or Adjustment.' });
      return;
    }
    if (txType !== 'Adjustment' && quantity <= 0) {
      res.status(400).json({ error: 'Quantity must be greater than zero.' });
      return;
    }
    if (txType === 'Adjustment' && quantity === 0) {
      res.status(400).json({ error: 'Adjustment quantity cannot be zero (use positive to add, negative to reduce).' });
      return;
    }

    const item = db
      .prepare(`SELECT * FROM kitchen_inventory_items WHERE id = ? AND is_deleted = 0`)
      .get(itemId) as Record<string, unknown> | undefined;
    if (!item) {
      res.status(404).json({ error: 'Kitchen item not found.' });
      return;
    }
    if (!canUserAccessLocation(scope, Number(item.location_id))) {
      res.status(403).json({ error: 'Access denied to update stock for this site.' });
      return;
    }

    const stockBefore = Number(item.current_stock || 0);
    let purchasedQty = Number(item.purchased_qty || 0);
    let consumedQty = Number(item.consumed_qty || 0);
    let stockAfter = stockBefore;

    if (txType === 'Purchase') {
      purchasedQty = Math.round((purchasedQty + quantity) * 1000) / 1000;
      stockAfter = Math.round((stockBefore + quantity) * 1000) / 1000;
    } else if (txType === 'Consumption') {
      if (quantity > stockBefore + 0.0001) {
        res.status(400).json({
          error: `Insufficient stock for ${item.item_name}. Available: ${stockBefore} ${item.unit}, Requested: ${quantity} ${item.unit}.`,
        });
        return;
      }
      consumedQty = Math.round((consumedQty + quantity) * 1000) / 1000;
      stockAfter = Math.max(0, Math.round((stockBefore - quantity) * 1000) / 1000);
    } else {
      stockAfter = Math.round((stockBefore + quantity) * 1000) / 1000;
      if (stockAfter < 0) {
        res.status(400).json({
          error: `Stock adjustment cannot make current stock negative (Current: ${stockBefore} ${item.unit}).`,
        });
        return;
      }
    }

    const rawTotalCost =
      req.body?.total_cost !== undefined && req.body.total_cost !== ''
        ? Math.max(0, toFiniteNumber(req.body.total_cost, 0))
        : Math.round(Math.abs(quantity) * unitPrice * 100) / 100;
    const totalCost = txType === 'Purchase' ? rawTotalCost : 0;

    let billFileId: string | null = null;
    if (req.file) {
      const saved = savePrivateFile({
        file: req.file,
        module: 'accommodation_receipt',
        uploadedBy: user.id,
        locationId: Number(item.location_id),
        contractId: item.contract_id ? Number(item.contract_id) : null,
      });
      billFileId = saved.id;
    }

    const txId = db.transaction(() => {
      const ins = db
        .prepare(
          `INSERT INTO kitchen_stock_transactions
            (item_id, location_id, room_id, tx_type, tx_date, quantity, unit_price, total_cost,
             supplier, bill_file_id, stock_before, stock_after, remarks, created_by, created_by_name)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          itemId,
          Number(item.location_id),
          item.room_id ? Number(item.room_id) : null,
          txType,
          txDate,
          quantity,
          unitPrice,
          totalCost,
          supplier || String(item.default_supplier || ''),
          billFileId,
          stockBefore,
          stockAfter,
          remarks,
          user.id,
          user.full_name
        );

      db.prepare(
        `UPDATE kitchen_inventory_items
         SET purchased_qty = ?, consumed_qty = ?, current_stock = ?,
             last_unit_price = CASE WHEN ? > 0 THEN ? ELSE last_unit_price END,
             default_supplier = CASE WHEN ? != '' THEN ? ELSE default_supplier END,
             updated_by = ?, updated_by_name = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(
        purchasedQty,
        consumedQty,
        stockAfter,
        txType === 'Purchase' ? unitPrice : 0,
        unitPrice,
        supplier,
        supplier,
        user.id,
        user.full_name,
        itemId
      );

      return Number(ins.lastInsertRowid);
    })();

    logActivity(
      user,
      `KITCHEN_${txType.toUpperCase()}`,
      'Kitchen Inventory',
      String(itemId),
      `${txType} ${quantity} ${item.unit} of ${item.item_name} (Stock: ${stockBefore} -> ${stockAfter}${totalCost > 0 ? `, Cost: INR ${totalCost}` : ''})`
    );
    persistAfterWrite();

    const updatedItem = db.prepare(`SELECT * FROM kitchen_inventory_items WHERE id = ?`).get(itemId);
    res.status(201).json({ ok: true, transaction_id: txId, item: updatedItem });
  }
);

accommodationKitchenRouter.get(
  '/accommodation/kitchen/transactions',
  requireAuth,
  requireAccommodationPermission('accommodation_view'),
  (req: AuthedRequest, res: Response) => {
    const scope = getUserAccommodationScope(req.user!);
    const itemId = toPositiveInt(req.query.item_id);
    const locationId = toPositiveInt(req.query.location_id);
    const txType = cleanStr(req.query.tx_type, 30);
    const limit = Math.min(300, Math.max(10, toPositiveInt(req.query.limit) || 150));

    const params: unknown[] = [];
    const locWhere = buildLocationFilterSql(scope, 'tx.location_id', params);
    let where = locWhere;
    if (itemId) {
      where += ' AND tx.item_id = ?';
      params.push(itemId);
    }
    if (locationId) {
      where += ' AND tx.location_id = ?';
      params.push(locationId);
    }
    if (txType) {
      where += ' AND tx.tx_type = ?';
      params.push(txType);
    }

    const transactions = db
      .prepare(
        `SELECT tx.*, ki.item_name, ki.category, ki.unit, l.name as location_name,
                COALESCE(f.original_name, '') as bill_file_name
         FROM kitchen_stock_transactions tx
         JOIN kitchen_inventory_items ki ON ki.id = tx.item_id
         JOIN locations l ON l.id = tx.location_id
         LEFT JOIN files f ON f.id = tx.bill_file_id AND f.is_deleted = 0
         WHERE ${where}
         ORDER BY tx.tx_date DESC, tx.id DESC
         LIMIT ?`
      )
      .all(...params, limit);

    res.json({ transactions });
  }
);

// ============================================================================
// 5. LPG CYLINDER MANAGEMENT (Strict Full vs Empty Separation)
// ============================================================================
accommodationKitchenRouter.get(
  '/accommodation/cylinders',
  requireAuth,
  requireAccommodationPermission('accommodation_view'),
  (req: AuthedRequest, res: Response) => {
    const scope = getUserAccommodationScope(req.user!);
    const locationId = toPositiveInt(req.query.location_id);
    const roomId = toPositiveInt(req.query.room_id);
    const lowOnly = parseBool(req.query.low_stock_only);
    const month = cleanStr(req.query.month, 7) || todayIso().slice(0, 7);

    const params: unknown[] = [];
    const locWhere = buildLocationFilterSql(scope, 'lc.location_id', params);
    let where = `lc.is_deleted = 0 AND ${locWhere}`;
    if (locationId) {
      where += ' AND lc.location_id = ?';
      params.push(locationId);
    }
    if (roomId) {
      where += ' AND lc.room_id = ?';
      params.push(roomId);
    }

    const rows = db
      .prepare(
        `SELECT lc.*, l.name as location_name, COALESCE(ar.room_code, '') as room_code,
                COALESCE(c.work_order_number, '') as work_order_number,
                COALESCE((SELECT SUM(lg.total_cost) FROM lpg_cylinder_logs lg
                          WHERE lg.cylinder_id = lc.id AND substr(lg.action_date, 1, 7) = ?
                            AND lg.action_type IN ('New Full Purchase', 'Refill Received')), 0) as month_refill_cost
         FROM lpg_cylinders lc
         JOIN locations l ON l.id = lc.location_id
         LEFT JOIN accommodation_rooms ar ON ar.id = lc.room_id
         LEFT JOIN contracts c ON c.id = lc.contract_id
         WHERE ${where}
         ORDER BY l.name ASC, lc.cylinder_type ASC, lc.id ASC`
      )
      .all(month, ...params) as Array<Record<string, unknown>>;

    const processed = rows
      .map((r): Record<string, unknown> & {
        full_count: number;
        in_use_count: number;
        empty_count: number;
        refill_pending_count: number;
        total_cylinders: number;
        is_low_full: boolean;
      } => {
        const fullCount = Number(r.full_count || 0);
        const inUseCount = Number(r.in_use_count || 0);
        const emptyCount = Number(r.empty_count || 0);
        const refillPendingCount = Number(r.refill_pending_count || 0);
        const minFullAlert = Number(r.min_full_alert || 0);
        // CRITICAL: Low alert checks ONLY full_count — empty/refill-pending cylinders are NEVER counted as full
        const isLowFull = fullCount <= minFullAlert;
        return {
          ...r,
          full_count: fullCount,
          in_use_count: inUseCount,
          empty_count: emptyCount,
          refill_pending_count: refillPendingCount,
          total_cylinders: fullCount + inUseCount + emptyCount + refillPendingCount,
          is_low_full: isLowFull,
        };
      })
      .filter((r) => (!lowOnly ? true : r.is_low_full));

    const summary = {
      total_registers: processed.length,
      total_full: processed.reduce((s, r) => s + r.full_count, 0),
      total_in_use: processed.reduce((s, r) => s + r.in_use_count, 0),
      total_empty: processed.reduce((s, r) => s + r.empty_count, 0),
      total_refill_pending: processed.reduce((s, r) => s + r.refill_pending_count, 0),
      total_cylinders: processed.reduce((s, r) => s + r.total_cylinders, 0),
      low_full_alerts: processed.filter((r) => r.is_low_full).length,
      month_refill_cost: Math.round(processed.reduce((s, r) => s + Number(r.month_refill_cost || 0), 0) * 100) / 100,
    };

    res.json({ summary, cylinders: processed });
  }
);

accommodationKitchenRouter.post(
  '/accommodation/cylinders',
  requireAuth,
  requireAccommodationPermission('cylinder_manage'),
  optionalSingleFileUpload('receipt'),
  (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const scope = getUserAccommodationScope(user);

    const locationId = toPositiveInt(req.body?.location_id);
    const roomId = req.body?.room_id ? toPositiveInt(req.body.room_id) : null;
    const contractId = req.body?.contract_id ? toPositiveInt(req.body.contract_id) : null;
    const cylinderType = cleanStr(req.body?.cylinder_type || '14.2 kg Domestic', 60);
    const cylinderNumber = cleanStr(req.body?.cylinder_number, 60);
    const fullCount = Math.max(0, Math.floor(toFiniteNumber(req.body?.full_count, 0)));
    const inUseCount = Math.max(0, Math.floor(toFiniteNumber(req.body?.in_use_count, 0)));
    const emptyCount = Math.max(0, Math.floor(toFiniteNumber(req.body?.empty_count, 0)));
    const refillPendingCount = Math.max(0, Math.floor(toFiniteNumber(req.body?.refill_pending_count, 0)));
    const minFullAlert = Math.max(0, Math.floor(toFiniteNumber(req.body?.min_full_alert, 2)));
    const lastRefillDate = isValidIsoDate(req.body?.last_refill_date) ? req.body.last_refill_date.trim() : todayIso();
    const lastCost = Math.max(0, toFiniteNumber(req.body?.last_cost, 0));
    const supplier = cleanStr(req.body?.supplier, 120);
    const notes = cleanStr(req.body?.notes, 400);

    if (!locationId) {
      res.status(400).json({ error: 'Site / Location is required.' });
      return;
    }
    if (!canUserAccessLocation(scope, locationId)) {
      res.status(403).json({ error: 'Access denied to add LPG cylinders on this site.' });
      return;
    }

    let receiptFileId: string | null = null;
    if (req.file) {
      const saved = savePrivateFile({
        file: req.file,
        module: 'accommodation_receipt',
        uploadedBy: user.id,
        locationId,
        contractId,
      });
      receiptFileId = saved.id;
    }

    const newId = db.transaction(() => {
      const ins = db
        .prepare(
          `INSERT INTO lpg_cylinders
            (location_id, room_id, contract_id, cylinder_type, cylinder_number,
             full_count, in_use_count, empty_count, refill_pending_count, min_full_alert,
             last_refill_date, last_cost, supplier, notes,
             created_by, created_by_name, updated_by, updated_by_name)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          locationId,
          roomId,
          contractId,
          cylinderType,
          cylinderNumber,
          fullCount,
          inUseCount,
          emptyCount,
          refillPendingCount,
          minFullAlert,
          lastRefillDate,
          lastCost,
          supplier,
          notes,
          user.id,
          user.full_name,
          user.id,
          user.full_name
        );

      const cylId = Number(ins.lastInsertRowid);
      if (fullCount > 0) {
        db.prepare(
          `INSERT INTO lpg_cylinder_logs
            (cylinder_id, location_id, action_type, action_date, quantity, cylinder_number,
             unit_cost, total_cost, supplier, receipt_file_id,
             full_after, in_use_after, empty_after, refill_pending_after, remarks, created_by, created_by_name)
           VALUES (?, ?, 'New Full Purchase', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          cylId,
          locationId,
          lastRefillDate,
          fullCount,
          cylinderNumber,
          lastCost,
          Math.round(fullCount * lastCost * 100) / 100,
          supplier,
          receiptFileId,
          fullCount,
          inUseCount,
          emptyCount,
          refillPendingCount,
          notes || 'Initial LPG cylinder register setup',
          user.id,
          user.full_name
        );
      }
      return cylId;
    })();

    logActivity(
      user,
      'LPG_CYLINDER_CREATED',
      'LPG Cylinders',
      String(newId),
      `Added ${cylinderType} register (Full: ${fullCount}, In-Use: ${inUseCount}, Empty: ${emptyCount}, Refill Pending: ${refillPendingCount})`
    );
    persistAfterWrite();

    const created = db.prepare(`SELECT * FROM lpg_cylinders WHERE id = ?`).get(newId);
    res.status(201).json({ ok: true, cylinder: created });
  }
);

accommodationKitchenRouter.post(
  '/accommodation/cylinders/:id/action',
  requireAuth,
  requireAccommodationPermission('cylinder_manage'),
  optionalSingleFileUpload('receipt'),
  (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const scope = getUserAccommodationScope(user);
    const id = toPositiveInt(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid cylinder register ID.' });
      return;
    }

    const cyl = db
      .prepare(`SELECT * FROM lpg_cylinders WHERE id = ? AND is_deleted = 0`)
      .get(id) as Record<string, unknown> | undefined;
    if (!cyl) {
      res.status(404).json({ error: 'LPG cylinder register not found.' });
      return;
    }
    if (!canUserAccessLocation(scope, Number(cyl.location_id))) {
      res.status(403).json({ error: 'Access denied to update LPG cylinders for this site.' });
      return;
    }

    const actionType = cleanStr(req.body?.action_type, 60);
    const quantity = toPositiveInt(req.body?.quantity);
    const actionDate = isValidIsoDate(req.body?.action_date) ? req.body.action_date.trim() : todayIso();
    const cylinderNumber = cleanStr(req.body?.cylinder_number || cyl.cylinder_number, 60);
    const unitCost = Math.max(0, toFiniteNumber(req.body?.unit_cost, 0));
    const supplier = cleanStr(req.body?.supplier || cyl.supplier, 120);
    const remarks = cleanStr(req.body?.remarks, 400);

    const validActions = [
      'New Full Purchase',
      'Refill Received',
      'Issue to Kitchen (In-Use)',
      'Mark Empty (Consumed)',
      'Send Empty for Refill',
      'Return/Adjustment',
    ];
    if (!validActions.includes(actionType)) {
      res.status(400).json({ error: 'Invalid LPG cylinder action type.' });
      return;
    }
    if (!quantity || quantity > 500) {
      res.status(400).json({ error: 'Quantity must be a positive integer.' });
      return;
    }

    let fullCount = Number(cyl.full_count || 0);
    let inUseCount = Number(cyl.in_use_count || 0);
    let emptyCount = Number(cyl.empty_count || 0);
    let refillPendingCount = Number(cyl.refill_pending_count || 0);

    if (actionType === 'New Full Purchase') {
      fullCount += quantity;
    } else if (actionType === 'Issue to Kitchen (In-Use)') {
      // CRITICAL RULE: Never treat an empty cylinder as a full cylinder
      if (fullCount < quantity) {
        res.status(400).json({
          error: `Cannot issue ${quantity} cylinder(s): only ${fullCount} Full cylinder(s) available. Empty cylinders (${emptyCount}) cannot be issued as Full.`,
        });
        return;
      }
      fullCount -= quantity;
      inUseCount += quantity;
    } else if (actionType === 'Mark Empty (Consumed)') {
      if (inUseCount < quantity) {
        res.status(400).json({
          error: `Cannot mark ${quantity} cylinder(s) as Empty: only ${inUseCount} cylinder(s) are currently In-Use.`,
        });
        return;
      }
      inUseCount -= quantity;
      emptyCount += quantity;
    } else if (actionType === 'Send Empty for Refill') {
      if (emptyCount < quantity) {
        res.status(400).json({
          error: `Cannot send ${quantity} empty cylinder(s) for refill: only ${emptyCount} Empty cylinder(s) available.`,
        });
        return;
      }
      emptyCount -= quantity;
      refillPendingCount += quantity;
    } else if (actionType === 'Refill Received') {
      const availableForRefill = refillPendingCount + emptyCount;
      if (availableForRefill < quantity) {
        res.status(400).json({
          error: `Refill received (${quantity}) exceeds empty + refill-pending cylinders (${availableForRefill}). Use "New Full Purchase" for additional cylinders.`,
        });
        return;
      }
      const fromPending = Math.min(refillPendingCount, quantity);
      const fromEmpty = quantity - fromPending;
      refillPendingCount -= fromPending;
      emptyCount -= fromEmpty;
      fullCount += quantity;
    } else if (actionType === 'Return/Adjustment') {
      if (user.role !== 'admin') {
        res.status(403).json({ error: 'Only Admin can perform manual LPG stock adjustments.' });
        return;
      }
      fullCount = Math.max(0, Math.floor(toFiniteNumber(req.body?.full_count, fullCount)));
      inUseCount = Math.max(0, Math.floor(toFiniteNumber(req.body?.in_use_count, inUseCount)));
      emptyCount = Math.max(0, Math.floor(toFiniteNumber(req.body?.empty_count, emptyCount)));
      refillPendingCount = Math.max(0, Math.floor(toFiniteNumber(req.body?.refill_pending_count, refillPendingCount)));
    }

    const totalCost =
      actionType === 'New Full Purchase' || actionType === 'Refill Received'
        ? req.body?.total_cost !== undefined && req.body.total_cost !== ''
          ? Math.max(0, toFiniteNumber(req.body.total_cost, 0))
          : Math.round(quantity * unitCost * 100) / 100
        : 0;

    let receiptFileId: string | null = null;
    if (req.file) {
      const saved = savePrivateFile({
        file: req.file,
        module: 'accommodation_receipt',
        uploadedBy: user.id,
        locationId: Number(cyl.location_id),
        contractId: cyl.contract_id ? Number(cyl.contract_id) : null,
      });
      receiptFileId = saved.id;
    }

    const logId = db.transaction(() => {
      db.prepare(
        `UPDATE lpg_cylinders
         SET full_count = ?, in_use_count = ?, empty_count = ?, refill_pending_count = ?,
             cylinder_number = CASE WHEN ? != '' THEN ? ELSE cylinder_number END,
             last_refill_date = CASE WHEN ? IN ('New Full Purchase', 'Refill Received') THEN ? ELSE last_refill_date END,
             last_cost = CASE WHEN ? > 0 THEN ? ELSE last_cost END,
             supplier = CASE WHEN ? != '' THEN ? ELSE supplier END,
             updated_by = ?, updated_by_name = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(
        fullCount,
        inUseCount,
        emptyCount,
        refillPendingCount,
        cylinderNumber,
        cylinderNumber,
        actionType,
        actionDate,
        unitCost,
        unitCost,
        supplier,
        supplier,
        user.id,
        user.full_name,
        id
      );

      const ins = db
        .prepare(
          `INSERT INTO lpg_cylinder_logs
            (cylinder_id, location_id, action_type, action_date, quantity, cylinder_number,
             unit_cost, total_cost, supplier, receipt_file_id,
             full_after, in_use_after, empty_after, refill_pending_after, remarks, created_by, created_by_name)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          Number(cyl.location_id),
          actionType,
          actionDate,
          quantity,
          cylinderNumber,
          unitCost,
          totalCost,
          supplier,
          receiptFileId,
          fullCount,
          inUseCount,
          emptyCount,
          refillPendingCount,
          remarks,
          user.id,
          user.full_name
        );
      return Number(ins.lastInsertRowid);
    })();

    logActivity(
      user,
      'LPG_CYLINDER_ACTION',
      'LPG Cylinders',
      String(id),
      `${actionType} (Qty: ${quantity}) on ${cyl.cylinder_type} -> Full: ${fullCount}, In-Use: ${inUseCount}, Empty: ${emptyCount}, Refill Pending: ${refillPendingCount}`
    );
    persistAfterWrite();

    const updated = db.prepare(`SELECT * FROM lpg_cylinders WHERE id = ?`).get(id);
    res.status(201).json({ ok: true, log_id: logId, cylinder: updated });
  }
);

accommodationKitchenRouter.delete(
  '/accommodation/cylinders/:id',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const id = toPositiveInt(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid cylinder ID.' });
      return;
    }
    db.prepare(
      `UPDATE lpg_cylinders SET is_deleted = 1, updated_by = ?, updated_by_name = ?, updated_at = datetime('now') WHERE id = ?`
    ).run(user.id, user.full_name, id);
    logActivity(user, 'LPG_CYLINDER_ARCHIVED', 'LPG Cylinders', String(id), `Archived LPG cylinder register #${id}`);
    persistAfterWrite();
    res.json({ ok: true });
  }
);

accommodationKitchenRouter.get(
  '/accommodation/cylinders/logs',
  requireAuth,
  requireAccommodationPermission('accommodation_view'),
  (req: AuthedRequest, res: Response) => {
    const scope = getUserAccommodationScope(req.user!);
    const cylinderId = toPositiveInt(req.query.cylinder_id);
    const locationId = toPositiveInt(req.query.location_id);
    const limit = Math.min(300, Math.max(10, toPositiveInt(req.query.limit) || 150));

    const params: unknown[] = [];
    const locWhere = buildLocationFilterSql(scope, 'lg.location_id', params);
    let where = locWhere;
    if (cylinderId) {
      where += ' AND lg.cylinder_id = ?';
      params.push(cylinderId);
    }
    if (locationId) {
      where += ' AND lg.location_id = ?';
      params.push(locationId);
    }

    const logs = db
      .prepare(
        `SELECT lg.*, lc.cylinder_type, l.name as location_name,
                COALESCE(f.original_name, '') as receipt_file_name
         FROM lpg_cylinder_logs lg
         JOIN lpg_cylinders lc ON lc.id = lg.cylinder_id
         JOIN locations l ON l.id = lg.location_id
         LEFT JOIN files f ON f.id = lg.receipt_file_id AND f.is_deleted = 0
         WHERE ${where}
         ORDER BY lg.action_date DESC, lg.id DESC
         LIMIT ?`
      )
      .all(...params, limit);

    res.json({ logs });
  }
);

// ============================================================================
// 6. EXECUTIVE DASHBOARD & REPORTS SUMMARY (Export-ready payload)
// ============================================================================
accommodationKitchenRouter.get(
  '/accommodation/reports/summary',
  requireAuth,
  requireAccommodationPermission('accommodation_view'),
  (req: AuthedRequest, res: Response) => {
    const scope = getUserAccommodationScope(req.user!);
    const monthParam = cleanStr(req.query.month, 7) || todayIso().slice(0, 7);
    const [yearStr, monthStr] = monthParam.split('-');
    const rentYear = Number(yearStr) || new Date().getFullYear();
    const rentMonth = Number(monthStr) || new Date().getMonth() + 1;
    const locationId = toPositiveInt(req.query.location_id);

    // 1. Rooms & Workers grouped by Room and Site
    const rawRooms = db
      .prepare(
        `SELECT r.*, l.name as location_name, COALESCE(c.work_order_number, '') as work_order_number
         FROM accommodation_rooms r
         JOIN locations l ON l.id = r.location_id
         LEFT JOIN contracts c ON c.id = r.contract_id
         WHERE r.is_deleted = 0
         ORDER BY l.name ASC, r.room_code ASC`
      )
      .all() as Array<Record<string, unknown>>;

    const rooms = rawRooms.filter((r) => {
      if (locationId && Number(r.location_id) !== locationId) return false;
      return canUserAccessRoom(scope, {
        id: Number(r.id),
        location_id: Number(r.location_id),
        contract_id: r.contract_id ? Number(r.contract_id) : null,
      });
    });

    const roomIds = rooms.map((r) => Number(r.id));
    const roomWorkerRows =
      roomIds.length > 0
        ? (db
            .prepare(
              `SELECT ar.room_code, ar.room_name, ar.address as room_address, ar.capacity,
                      l.name as location_name, COALESCE(c.work_order_number, '') as work_order_number,
                      w.id as worker_id, w.staff_code, w.name as worker_name, w.mobile,
                      w.work_type as job_category,
                      COALESCE(w.joining_date, substr(w.created_at, 1, 10)) as joining_date,
                      arw.bed_label, arw.assigned_date
               FROM accommodation_room_workers arw
               JOIN accommodation_rooms ar ON ar.id = arw.room_id
               JOIN locations l ON l.id = ar.location_id
               LEFT JOIN contracts c ON c.id = ar.contract_id
               JOIN workers w ON w.id = arw.worker_id
               WHERE arw.is_active = 1 AND w.is_deleted = 0
                 AND arw.room_id IN (${roomIds.map(() => '?').join(',')})
               ORDER BY l.name ASC, ar.room_code ASC, w.name ASC`
            )
            .all(...roomIds) as Array<Record<string, unknown>>)
        : [];

    const occupiedByRoom = new Map<number, number>();
    for (const r of rooms) occupiedByRoom.set(Number(r.id), 0);
    if (roomIds.length > 0) {
      const counts = db
        .prepare(
          `SELECT room_id, COUNT(*) as c FROM accommodation_room_workers WHERE is_active = 1 AND room_id IN (${roomIds.map(() => '?').join(',')}) GROUP BY room_id`
        )
        .all(...roomIds) as Array<{ room_id: number; c: number }>;
      for (const c of counts) occupiedByRoom.set(c.room_id, c.c);
    }

    const totalCapacity = rooms.reduce((s, r) => s + Number(r.capacity || 0), 0);
    const occupiedBeds = Array.from(occupiedByRoom.values()).reduce((s, c) => s + c, 0);
    const vacantRooms = rooms.filter((r) => r.status === 'Active' && (occupiedByRoom.get(Number(r.id)) || 0) === 0).length;

    // 2. Monthly Rent Summary
    const rentRowsRaw = db
      .prepare(
        `SELECT rr.*, ar.room_code, l.name as location_name
         FROM accommodation_rent_records rr
         JOIN accommodation_rooms ar ON ar.id = rr.room_id
         JOIN locations l ON l.id = rr.location_id
         WHERE rr.is_deleted = 0 AND ar.is_deleted = 0 AND rr.rent_year = ? AND rr.rent_month = ?
         ORDER BY l.name ASC, ar.room_code ASC`
      )
      .all(rentYear, rentMonth) as Array<Record<string, unknown>>;

    const rentRows = rentRowsRaw
      .filter((r) => {
        if (locationId && Number(r.location_id) !== locationId) return false;
        return canUserAccessRoom(scope, {
          id: Number(r.room_id),
          location_id: Number(r.location_id),
          contract_id: r.contract_id ? Number(r.contract_id) : null,
        });
      })
      .map((r): Record<string, unknown> & {
        status: 'Paid' | 'Pending' | 'Partially Paid' | 'Overdue';
        balance_due: number;
      } => {
        const calc = computeRentStatus(Number(r.monthly_rent || 0), Number(r.amount_paid || 0), String(r.due_date || ''));
        return { ...r, status: calc.status, balance_due: calc.balanceDue };
      });

    // 3. Kitchen Stock & Monthly Purchases by Site
    const kitchenParams: unknown[] = [];
    const kLocWhere = buildLocationFilterSql(scope, 'ki.location_id', kitchenParams);
    let kWhere = `ki.is_deleted = 0 AND ${kLocWhere}`;
    if (locationId) {
      kWhere += ' AND ki.location_id = ?';
      kitchenParams.push(locationId);
    }

    const kitchenItems = db
      .prepare(
        `SELECT ki.*, l.name as location_name, COALESCE(ar.room_code, '') as room_code
         FROM kitchen_inventory_items ki
         JOIN locations l ON l.id = ki.location_id
         LEFT JOIN accommodation_rooms ar ON ar.id = ki.room_id
         WHERE ${kWhere}
         ORDER BY l.name ASC, ki.category ASC, ki.item_name ASC`
      )
      .all(...kitchenParams) as Array<Record<string, unknown>>;

    const lowStockItems = kitchenItems.filter((i) => Number(i.current_stock || 0) <= Number(i.min_stock_level || 0));

    const kTxParams: unknown[] = [monthParam];
    const kTxLocWhere = buildLocationFilterSql(scope, 'tx.location_id', kTxParams);
    let kTxWhere = `tx.tx_type = 'Purchase' AND substr(tx.tx_date, 1, 7) = ? AND ${kTxLocWhere}`;
    if (locationId) {
      kTxWhere += ' AND tx.location_id = ?';
      kTxParams.push(locationId);
    }
    const kitchenBySite = db
      .prepare(
        `SELECT tx.location_id, l.name as location_name,
                COUNT(*) as purchase_count,
                ROUND(COALESCE(SUM(tx.total_cost), 0), 2) as total_expense
         FROM kitchen_stock_transactions tx
         JOIN locations l ON l.id = tx.location_id
         WHERE ${kTxWhere}
         GROUP BY tx.location_id, l.name
         ORDER BY total_expense DESC`
      )
      .all(...kTxParams) as Array<{ location_id: number; location_name: string; purchase_count: number; total_expense: number }>;

    const kitchenMonthExpense = Math.round(kitchenBySite.reduce((s, r) => s + Number(r.total_expense || 0), 0) * 100) / 100;

    // 4. LPG Cylinder Summary & Refill Expenses
    const cylParams: unknown[] = [];
    const cLocWhere = buildLocationFilterSql(scope, 'lc.location_id', cylParams);
    let cWhere = `lc.is_deleted = 0 AND ${cLocWhere}`;
    if (locationId) {
      cWhere += ' AND lc.location_id = ?';
      cylParams.push(locationId);
    }
    const cylinderRows = db
      .prepare(
        `SELECT lc.*, l.name as location_name, COALESCE(ar.room_code, '') as room_code
         FROM lpg_cylinders lc
         JOIN locations l ON l.id = lc.location_id
         LEFT JOIN accommodation_rooms ar ON ar.id = lc.room_id
         WHERE ${cWhere}
         ORDER BY l.name ASC, lc.cylinder_type ASC`
      )
      .all(...cylParams) as Array<Record<string, unknown>>;

    const lpgExpParams: unknown[] = [monthParam];
    const lpgExpLocWhere = buildLocationFilterSql(scope, 'lg.location_id', lpgExpParams);
    let lpgExpWhere = `substr(lg.action_date, 1, 7) = ? AND lg.action_type IN ('New Full Purchase', 'Refill Received') AND ${lpgExpLocWhere}`;
    if (locationId) {
      lpgExpWhere += ' AND lg.location_id = ?';
      lpgExpParams.push(locationId);
    }
    const lpgRefillExpenseRow = db
      .prepare(
        `SELECT ROUND(COALESCE(SUM(lg.total_cost), 0), 2) as total_expense,
                COALESCE(SUM(lg.quantity), 0) as total_qty
         FROM lpg_cylinder_logs lg
         WHERE ${lpgExpWhere}`
      )
      .get(...lpgExpParams) as { total_expense: number; total_qty: number };

    const rentBilled = Math.round(rentRows.reduce((s, r) => s + Number(r.monthly_rent || 0), 0) * 100) / 100;
    const rentPaid = Math.round(rentRows.reduce((s, r) => s + Number(r.amount_paid || 0), 0) * 100) / 100;
    const rentPending =
      Math.round(
        rentRows
          .filter((r) => r.status === 'Pending' || r.status === 'Partially Paid')
          .reduce((s, r) => s + Number(r.balance_due || 0), 0) * 100
      ) / 100;
    const rentOverdue =
      Math.round(rentRows.filter((r) => r.status === 'Overdue').reduce((s, r) => s + Number(r.balance_due || 0), 0) * 100) / 100;

    res.json({
      month: monthParam,
      kpis: {
        total_rooms: rooms.length,
        active_rooms: rooms.filter((r) => r.status === 'Active').length,
        vacant_rooms: vacantRooms,
        total_capacity: totalCapacity,
        occupied_beds: occupiedBeds,
        available_beds: Math.max(0, totalCapacity - occupiedBeds),
        rent_billed: rentBilled,
        rent_paid: rentPaid,
        rent_pending: rentPending,
        rent_overdue: rentOverdue,
        kitchen_month_expense: kitchenMonthExpense,
        kitchen_low_stock_count: lowStockItems.length,
        lpg_full: cylinderRows.reduce((s, r) => s + Number(r.full_count || 0), 0),
        lpg_in_use: cylinderRows.reduce((s, r) => s + Number(r.in_use_count || 0), 0),
        lpg_empty: cylinderRows.reduce((s, r) => s + Number(r.empty_count || 0), 0),
        lpg_refill_pending: cylinderRows.reduce((s, r) => s + Number(r.refill_pending_count || 0), 0),
        lpg_low_full_count: cylinderRows.filter((r) => Number(r.full_count || 0) <= Number(r.min_full_alert || 0)).length,
        lpg_month_refill_expense: Number(lpgRefillExpenseRow?.total_expense || 0),
        lpg_month_refill_qty: Number(lpgRefillExpenseRow?.total_qty || 0),
      },
      room_worker_rows: roomWorkerRows,
      rent_rows: rentRows,
      kitchen_by_site: kitchenBySite,
      low_stock_items: lowStockItems,
      kitchen_items: kitchenItems,
      cylinder_rows: cylinderRows,
    });
  }
);
