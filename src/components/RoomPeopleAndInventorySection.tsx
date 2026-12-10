import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  Clock,
  Edit3,
  Flame,
  History,
  Package,
  Plus,
  Search,
  UserMinus,
  UserPlus,
  Users,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import {
  exportStructuredReport,
  formatINR,
  TODAY_ISO,
  type ExportFormat,
} from '../lib/exportUtils';
import { enqueueOfflineMutation } from '../lib/offlineQueue';
import {
  generateClientRecordId,
  putPendingOfflineRecord,
} from '../lib/offlineAccommodationStore';
import {
  InlineAlert,
  Modal,
  ReportExportMenu,
  inputCls,
  labelCls,
  primaryBtnCls,
  secondaryBtnCls,
} from './ui';

export const PERSON_TYPES = [
  'Labour',
  'Owner',
  'Owner Staff',
  'Kitchen Staff',
  'Helper',
  'Other',
] as const;

export type ManualPersonType = (typeof PERSON_TYPES)[number];

export const ROOM_INVENTORY_TYPES = [
  'LPG Cylinder',
  'Gas Stove',
  'Utensils',
  'Plates',
  'Buckets',
  'Bedding',
  'Custom Item',
] as const;

export type RoomInventoryItemType = (typeof ROOM_INVENTORY_TYPES)[number];

export const ROOM_INVENTORY_CONDITIONS = [
  'Good',
  'Fair',
  'Needs Repair',
  'Damaged',
  'Empty',
] as const;

export interface ManualRoomPerson {
  id: number;
  client_record_id?: string | null;
  assignment_id?: number | null;
  room_id: number | null;
  room_code?: string;
  name: string;
  mobile: string;
  worker_id_ref: string;
  person_type: ManualPersonType;
  role_title: string;
  daily_wage: number | null;
  joining_date: string;
  remarks: string;
  assigned_date?: string;
  bed_label?: string;
  row_version?: number;
  is_offline_pending?: boolean;
}

export interface RoomInventoryItem {
  id: number;
  client_record_id?: string | null;
  room_id: number;
  room_code?: string;
  location_name?: string;
  item_name: string;
  item_type: RoomInventoryItemType;
  unit: string;
  total_stock: number;
  issued_qty: number;
  returned_qty: number;
  available_stock: number;
  issue_date: string;
  return_date: string;
  condition: string;
  remarks: string;
  row_version?: number;
  updated_at?: string;
  is_offline_pending?: boolean;
}

export interface RoomInventoryHistoryRow {
  id: number;
  inventory_item_id: number;
  room_id: number;
  room_code: string;
  item_name: string;
  item_type: string;
  unit: string;
  action_type: string;
  quantity: number;
  tx_date: string;
  condition: string;
  remarks: string;
  balance_after: number;
  recorded_by_name: string;
  created_at: string;
}

export interface RoomBasicRef {
  id: number;
  room_code: string;
  room_name: string;
  location_name: string;
  workers: Array<{
    assignment_id: number;
    worker_id: number;
    staff_code: string;
    worker_name: string;
    mobile: string;
    job_category: string;
    joining_date: string;
    assigned_date: string;
    bed_label: string;
    remarks: string;
  }>;
  manual_persons?: ManualRoomPerson[];
  room_inventory?: RoomInventoryItem[];
  labour_count?: number;
  staff_count?: number;
  total_persons?: number;
}

function isNetworkFailureError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return true;
  if (err instanceof TypeError) return true;
  const msg = err instanceof Error ? err.message.toLowerCase() : '';
  return msg.includes('failed to fetch') || msg.includes('network') || msg.includes('offline');
}

function personTypeBadgeClass(type: string): string {
  switch (type) {
    case 'Labour':
      return 'bg-blue-50 text-[#0B4EA2] border-blue-200';
    case 'Owner':
      return 'bg-purple-50 text-purple-800 border-purple-200';
    case 'Owner Staff':
      return 'bg-indigo-50 text-indigo-800 border-indigo-200';
    case 'Kitchen Staff':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    case 'Helper':
      return 'bg-teal-50 text-teal-800 border-teal-200';
    default:
      return 'bg-slate-100 text-slate-700 border-slate-200';
  }
}

export function RoomPeopleAndInventorySection({
  room,
  allRooms,
  canManageRooms,
  canManageInventory,
  canExport,
  onReloadRooms,
  onNotify,
}: {
  room: RoomBasicRef;
  allRooms: RoomBasicRef[];
  canManageRooms: boolean;
  canManageInventory: boolean;
  canExport: boolean;
  onReloadRooms: () => Promise<void>;
  onNotify: (type: 'success' | 'error' | 'info', message: string) => void;
}) {
  const manualPersons = room.manual_persons || [];
  const roomInventory = room.room_inventory || [];

  const registeredLabourCount = room.workers.length;
  const manualLabourCount = manualPersons.filter((p) => p.person_type === 'Labour').length;
  const staffCount = manualPersons.filter((p) => p.person_type !== 'Labour').length;
  const labourCount = registeredLabourCount + manualLabourCount;
  const totalPersons = labourCount + staffCount;

  const [personSearch, setPersonSearch] = useState('');
  const [inventoryOpen, setInventoryOpen] = useState(roomInventory.length > 0);

  // Add / Edit Person modal state
  const [personModalOpen, setPersonModalOpen] = useState(false);
  const [editingPerson, setEditingPerson] = useState<ManualRoomPerson | null>(null);
  const [personForm, setPersonForm] = useState({
    name: '',
    mobile: '',
    worker_id_ref: '',
    person_type: 'Labour' as ManualPersonType,
    role_title: '',
    daily_wage: '',
    room_id: String(room.id),
    joining_date: TODAY_ISO(),
    bed_label: '',
    remarks: '',
  });
  const [personSaving, setPersonSaving] = useState(false);
  const [personError, setPersonError] = useState('');

  // Assign Existing Saved Person Directory modal
  const [directoryOpen, setDirectoryOpen] = useState(false);
  const [directoryPersons, setDirectoryPersons] = useState<ManualRoomPerson[]>([]);
  const [directoryLoading, setDirectoryLoading] = useState(false);
  const [directorySearch, setDirectorySearch] = useState('');
  const [assigningPersonId, setAssigningPersonId] = useState<number | null>(null);

  // Move / Reassign Room modal
  const [moveTarget, setMoveTarget] = useState<ManualRoomPerson | null>(null);
  const [moveToRoomId, setMoveToRoomId] = useState('');
  const [moveReason, setMoveReason] = useState('');
  const [moveSaving, setMoveSaving] = useState(false);

  // Remove from Room (preserves profile & history) modal
  const [removeTarget, setRemoveTarget] = useState<ManualRoomPerson | null>(null);
  const [removeReason, setRemoveReason] = useState('');
  const [removeSaving, setRemoveSaving] = useState(false);

  // Room Inventory Add / Edit modal
  const [invModalOpen, setInvModalOpen] = useState(false);
  const [editingInv, setEditingInv] = useState<RoomInventoryItem | null>(null);
  const [invForm, setInvForm] = useState({
    room_id: String(room.id),
    item_type: 'LPG Cylinder' as RoomInventoryItemType,
    item_name: 'LPG Cylinder (14.2 kg)',
    quantity: '1',
    unit: 'Nos',
    issue_date: TODAY_ISO(),
    return_date: '',
    condition: 'Good',
    remarks: '',
  });
  const [invSaving, setInvSaving] = useState(false);
  const [invError, setInvError] = useState('');

  // Inventory Transaction (Issue / Return / Restock) modal
  const [txTarget, setTxTarget] = useState<{
    item: RoomInventoryItem;
    action: 'Issue' | 'Return' | 'Restock';
  } | null>(null);
  const [txQty, setTxQty] = useState('1');
  const [txDate, setTxDate] = useState(TODAY_ISO());
  const [txCondition, setTxCondition] = useState('Good');
  const [txRemarks, setTxRemarks] = useState('');
  const [txSaving, setTxSaving] = useState(false);
  const [txError, setTxError] = useState('');

  // Inventory History modal
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyRows, setHistoryRows] = useState<RoomInventoryHistoryRow[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  const filteredManualPersons = useMemo(() => {
    const q = personSearch.trim().toLowerCase();
    if (!q) return manualPersons;
    return manualPersons.filter((p) =>
      `${p.name} ${p.mobile} ${p.worker_id_ref} ${p.person_type} ${p.role_title} ${p.remarks}`
        .toLowerCase()
        .includes(q)
    );
  }, [manualPersons, personSearch]);

  const invTotals = useMemo(() => {
    return roomInventory.reduce(
      (acc, it) => ({
        total: acc.total + Number(it.total_stock || 0),
        issued: acc.issued + Number(it.issued_qty || 0),
        returned: acc.returned + Number(it.returned_qty || 0),
        available: acc.available + Number(it.available_stock || 0),
      }),
      { total: 0, issued: 0, returned: 0, available: 0 }
    );
  }, [roomInventory]);

  function openAddPerson() {
    setEditingPerson(null);
    setPersonError('');
    setPersonForm({
      name: '',
      mobile: '',
      worker_id_ref: '',
      person_type: 'Labour',
      role_title: '',
      daily_wage: '',
      room_id: String(room.id),
      joining_date: TODAY_ISO(),
      bed_label: '',
      remarks: '',
    });
    setPersonModalOpen(true);
  }

  function openEditPerson(p: ManualRoomPerson) {
    setEditingPerson(p);
    setPersonError('');
    setPersonForm({
      name: p.name,
      mobile: p.mobile || '',
      worker_id_ref: p.worker_id_ref || '',
      person_type: p.person_type,
      role_title: p.role_title || '',
      daily_wage: p.daily_wage !== null && p.daily_wage !== undefined ? String(p.daily_wage) : '',
      room_id: String(p.room_id || room.id),
      joining_date: p.joining_date || TODAY_ISO(),
      bed_label: p.bed_label || '',
      remarks: p.remarks || '',
    });
    setPersonModalOpen(true);
  }

  async function handleSavePerson(e: React.FormEvent) {
    e.preventDefault();
    setPersonError('');
    if (!personForm.name.trim()) {
      setPersonError('Person name is required.');
      return;
    }
    const wageNum =
      personForm.daily_wage.trim() === '' ? null : Number(personForm.daily_wage);
    if (wageNum !== null && (!Number.isFinite(wageNum) || wageNum < 0)) {
      setPersonError('Daily wage must be a valid non-negative number.');
      return;
    }

    setPersonSaving(true);
    const clientRecordId =
      editingPerson?.client_record_id || generateClientRecordId('person');
    const idempotencyKey = `person-${editingPerson ? `upd-${editingPerson.id}-${Date.now()}` : clientRecordId}`;

    const targetRoomId = personForm.room_id ? Number(personForm.room_id) : null;
    const payload: Record<string, unknown> = {
      client_record_id: clientRecordId,
      name: personForm.name.trim(),
      mobile: personForm.mobile.trim(),
      worker_id_ref: personForm.worker_id_ref.trim(),
      person_type: personForm.person_type,
      role_title: personForm.role_title.trim(),
      daily_wage: wageNum,
      room_id: targetRoomId,
      joining_date: personForm.joining_date,
      bed_label: personForm.bed_label.trim(),
      remarks: personForm.remarks.trim(),
      ...(editingPerson && editingPerson.row_version
        ? { expected_row_version: editingPerson.row_version }
        : {}),
    };

    const apiPath =
      editingPerson && editingPerson.id > 0
        ? `/api/accommodation/persons/${editingPerson.id}`
        : '/api/accommodation/persons';
    const method = editingPerson && editingPerson.id > 0 ? 'PUT' : 'POST';

    try {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        throw new TypeError('Offline');
      }
      await apiFetch(apiPath, {
        method,
        body: payload,
        idempotencyKey,
        allowOfflineQueue: false,
        skipActiveWorkOrder: true,
      });
      setPersonModalOpen(false);
      onNotify(
        'success',
        editingPerson
          ? `Updated ${personForm.name.trim()} successfully.`
          : `Added ${personForm.name.trim()} (${personForm.person_type}) to ${room.room_code}.`
      );
      await onReloadRooms();
    } catch (err) {
      if (isNetworkFailureError(err)) {
        await enqueueOfflineMutation(apiPath, method, payload, idempotencyKey, {
          clientRecordId,
          entityLabel: `${editingPerson ? 'Update' : 'Add'} Person: ${personForm.name.trim()} (${room.room_code})`,
        });
        await putPendingOfflineRecord({
          client_record_id: clientRecordId,
          kind: editingPerson ? 'person_update' : 'person_create',
          room_id: targetRoomId,
          payload: {
            ...payload,
            id: editingPerson?.id || -Date.now(),
            room_code: allRooms.find((r) => r.id === targetRoomId)?.room_code || room.room_code,
          },
          created_at: new Date().toISOString(),
        });
        setPersonModalOpen(false);
        onNotify(
          'info',
          `Saved "${personForm.name.trim()}" offline in browser storage. It will sync automatically when internet reconnects.`
        );
        await onReloadRooms();
      } else {
        setPersonError(err instanceof Error ? err.message : 'Failed to save person.');
      }
    } finally {
      setPersonSaving(false);
    }
  }

  async function openDirectoryModal() {
    setDirectoryOpen(true);
    setDirectoryLoading(true);
    setDirectorySearch('');
    try {
      const res = await apiFetch<{ persons: ManualRoomPerson[] }>(
        '/api/accommodation/persons',
        { skipActiveWorkOrder: true }
      );
      setDirectoryPersons(res.persons || []);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to load saved persons directory.');
    } finally {
      setDirectoryLoading(false);
    }
  }

  async function handleAssignExistingPerson(p: ManualRoomPerson) {
    setAssigningPersonId(p.id);
    const idempotencyKey = `assign-person-${p.id}-room-${room.id}-${Date.now()}`;
    try {
      await apiFetch(`/api/accommodation/persons/${p.id}/assign-room`, {
        method: 'POST',
        body: {
          room_id: room.id,
          assigned_date: TODAY_ISO(),
          reason: `Assigned to ${room.room_code}`,
        },
        idempotencyKey,
        skipActiveWorkOrder: true,
      });
      setDirectoryOpen(false);
      onNotify('success', `${p.name} assigned to ${room.room_code}.`);
      await onReloadRooms();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to assign person.');
    } finally {
      setAssigningPersonId(null);
    }
  }

  async function handleMovePerson(e: React.FormEvent) {
    e.preventDefault();
    if (!moveTarget || !moveToRoomId) return;
    setMoveSaving(true);
    const idempotencyKey = `move-person-${moveTarget.id}-to-${moveToRoomId}-${Date.now()}`;
    const body = {
      room_id: Number(moveToRoomId),
      assigned_date: TODAY_ISO(),
      reason: moveReason.trim() || `Transferred from ${room.room_code}`,
    };
    const path = `/api/accommodation/persons/${moveTarget.id}/assign-room`;
    try {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        throw new TypeError('Offline');
      }
      await apiFetch(path, {
        method: 'POST',
        body,
        idempotencyKey,
        allowOfflineQueue: false,
        skipActiveWorkOrder: true,
      });
      setMoveTarget(null);
      setMoveReason('');
      onNotify('success', `Moved ${moveTarget.name} to the selected room.`);
      await onReloadRooms();
    } catch (err) {
      if (isNetworkFailureError(err)) {
        await enqueueOfflineMutation(path, 'POST', body, idempotencyKey, {
          entityLabel: `Move ${moveTarget.name} to another room`,
        });
        setMoveTarget(null);
        setMoveReason('');
        onNotify('info', `Room transfer for ${moveTarget.name} queued offline and will sync automatically.`);
      } else {
        onNotify('error', err instanceof Error ? err.message : 'Failed to move person.');
      }
    } finally {
      setMoveSaving(false);
    }
  }

  async function handleRemoveFromRoom(e: React.FormEvent) {
    e.preventDefault();
    if (!removeTarget) return;
    setRemoveSaving(true);
    const idempotencyKey = `remove-person-${removeTarget.id}-room-${room.id}-${Date.now()}`;
    const body = {
      person_id: removeTarget.id,
      removed_date: TODAY_ISO(),
      reason: removeReason.trim() || 'Removed from room',
    };
    const path = `/api/accommodation/rooms/${room.id}/remove-person`;
    try {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        throw new TypeError('Offline');
      }
      await apiFetch(path, {
        method: 'POST',
        body,
        idempotencyKey,
        allowOfflineQueue: false,
        skipActiveWorkOrder: true,
      });
      setRemoveTarget(null);
      setRemoveReason('');
      onNotify(
        'success',
        `Removed ${removeTarget.name} from ${room.room_code}. Profile and historical records have been preserved.`
      );
      await onReloadRooms();
    } catch (err) {
      if (isNetworkFailureError(err)) {
        await enqueueOfflineMutation(path, 'POST', body, idempotencyKey, {
          entityLabel: `Remove ${removeTarget.name} from ${room.room_code}`,
        });
        setRemoveTarget(null);
        setRemoveReason('');
        onNotify('info', `Removal of ${removeTarget.name} queued offline and will sync automatically.`);
      } else {
        onNotify('error', err instanceof Error ? err.message : 'Failed to remove person from room.');
      }
    } finally {
      setRemoveSaving(false);
    }
  }

  function openAddInventory() {
    setEditingInv(null);
    setInvError('');
    setInvForm({
      room_id: String(room.id),
      item_type: 'LPG Cylinder',
      item_name: 'LPG Cylinder (14.2 kg)',
      quantity: '1',
      unit: 'Nos',
      issue_date: TODAY_ISO(),
      return_date: '',
      condition: 'Good',
      remarks: '',
    });
    setInvModalOpen(true);
  }

  function openEditInventory(item: RoomInventoryItem) {
    setEditingInv(item);
    setInvError('');
    setInvForm({
      room_id: String(item.room_id || room.id),
      item_type: item.item_type,
      item_name: item.item_name,
      quantity: String(item.total_stock),
      unit: item.unit || 'Nos',
      issue_date: item.issue_date || TODAY_ISO(),
      return_date: item.return_date || '',
      condition: item.condition || 'Good',
      remarks: item.remarks || '',
    });
    setInvModalOpen(true);
  }

  function handleItemTypeChange(nextType: RoomInventoryItemType) {
    const defaultNames: Record<RoomInventoryItemType, string> = {
      'LPG Cylinder': 'LPG Cylinder (14.2 kg)',
      'Gas Stove': '2-Burner Gas Stove',
      Utensils: 'Cooking Utensils Set',
      Plates: 'Steel Plates',
      Buckets: 'Plastic / Steel Buckets',
      Bedding: 'Mattress & Bedding Set',
      'Custom Item': '',
    };
    setInvForm((prev) => ({
      ...prev,
      item_type: nextType,
      item_name: editingInv ? prev.item_name : defaultNames[nextType],
    }));
  }

  async function handleSaveInventory(e: React.FormEvent) {
    e.preventDefault();
    setInvError('');
    if (!invForm.item_name.trim()) {
      setInvError('Item name is required.');
      return;
    }
    const qty = Number(invForm.quantity);
    if (invForm.quantity.trim() === '' || !Number.isFinite(qty) || qty < 0) {
      setInvError('Quantity must be 0 or greater (e.g., 0, 1, 2, 3...).');
      return;
    }
    if (editingInv) {
      const netIssued = Math.max(0, Number(editingInv.issued_qty) - Number(editingInv.returned_qty));
      if (qty < netIssued) {
        setInvError(
          `Total stock (${qty}) cannot be less than net currently issued quantity (${netIssued}). Return issued items first to avoid negative stock.`
        );
        return;
      }
    }

    setInvSaving(true);
    const clientRecordId =
      editingInv?.client_record_id || generateClientRecordId('roominv');
    const idempotencyKey = `roominv-${editingInv ? `upd-${editingInv.id}-${Date.now()}` : clientRecordId}`;
    const targetRoomId = Number(invForm.room_id) || room.id;

    const payload: Record<string, unknown> = {
      client_record_id: clientRecordId,
      room_id: targetRoomId,
      item_name: invForm.item_name.trim(),
      item_type: invForm.item_type,
      quantity: qty,
      total_stock: qty,
      unit: invForm.unit.trim() || 'Nos',
      issue_date: invForm.issue_date,
      return_date: invForm.return_date,
      condition: invForm.condition,
      remarks: invForm.remarks.trim(),
      ...(editingInv && editingInv.row_version
        ? { expected_row_version: editingInv.row_version }
        : {}),
    };

    const apiPath =
      editingInv && editingInv.id > 0
        ? `/api/accommodation/room-inventory/${editingInv.id}`
        : '/api/accommodation/room-inventory';
    const method = editingInv && editingInv.id > 0 ? 'PUT' : 'POST';

    try {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        throw new TypeError('Offline');
      }
      await apiFetch(apiPath, {
        method,
        body: payload,
        idempotencyKey,
        allowOfflineQueue: false,
        skipActiveWorkOrder: true,
      });
      setInvModalOpen(false);
      setInventoryOpen(true);
      onNotify(
        'success',
        editingInv
          ? `Updated ${invForm.item_name.trim()} stock (${qty} ${invForm.unit}).`
          : `Added ${invForm.item_name.trim()} (Qty: ${qty} ${invForm.unit}) to ${room.room_code}.`
      );
      await onReloadRooms();
    } catch (err) {
      if (isNetworkFailureError(err)) {
        await enqueueOfflineMutation(apiPath, method, payload, idempotencyKey, {
          clientRecordId,
          entityLabel: `${editingInv ? 'Edit' : 'Add'} ${invForm.item_name.trim()} (${room.room_code})`,
        });
        await putPendingOfflineRecord({
          client_record_id: clientRecordId,
          kind: editingInv ? 'inventory_update' : 'inventory_create',
          room_id: targetRoomId,
          payload: {
            ...payload,
            id: editingInv?.id || -Date.now(),
            issued_qty: editingInv?.issued_qty || 0,
            returned_qty: editingInv?.returned_qty || 0,
            available_stock: editingInv
              ? Math.max(0, qty - Math.max(0, editingInv.issued_qty - editingInv.returned_qty))
              : qty,
            room_code: room.room_code,
          },
          created_at: new Date().toISOString(),
        });
        setInvModalOpen(false);
        setInventoryOpen(true);
        onNotify(
          'info',
          `Saved "${invForm.item_name.trim()}" offline in browser storage. It will sync automatically when online.`
        );
        await onReloadRooms();
      } else {
        setInvError(err instanceof Error ? err.message : 'Failed to save inventory item.');
      }
    } finally {
      setInvSaving(false);
    }
  }

  async function handleInventoryTransaction(e: React.FormEvent) {
    e.preventDefault();
    if (!txTarget) return;
    setTxError('');
    const qty = Number(txQty);
    if (!Number.isFinite(qty) || qty <= 0) {
      setTxError('Quantity must be greater than 0.');
      return;
    }

    const { item, action } = txTarget;
    if (action === 'Issue' && qty > item.available_stock) {
      setTxError(
        `Warning: Cannot issue ${qty} ${item.unit}. Only ${item.available_stock} ${item.unit} currently available (negative stock is blocked).`
      );
      return;
    }
    const netIssued = Math.max(0, item.issued_qty - item.returned_qty);
    if (action === 'Return' && qty > netIssued) {
      setTxError(
        `Warning: Cannot return ${qty} ${item.unit}. Only ${netIssued} ${item.unit} currently issued.`
      );
      return;
    }

    setTxSaving(true);
    const clientRecordId = generateClientRecordId('roominvtx');
    const idempotencyKey = `roominvtx-${item.id}-${clientRecordId}`;
    const apiPath = `/api/accommodation/room-inventory/${item.id}/transaction`;
    const body = {
      client_record_id: clientRecordId,
      action_type: action,
      quantity: qty,
      tx_date: txDate,
      condition: txCondition,
      remarks: txRemarks.trim(),
    };

    try {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        throw new TypeError('Offline');
      }
      await apiFetch(apiPath, {
        method: 'POST',
        body,
        idempotencyKey,
        allowOfflineQueue: false,
        skipActiveWorkOrder: true,
      });
      setTxTarget(null);
      setTxRemarks('');
      onNotify('success', `${action} of ${qty} ${item.unit} recorded for ${item.item_name}.`);
      await onReloadRooms();
    } catch (err) {
      if (isNetworkFailureError(err)) {
        await enqueueOfflineMutation(apiPath, 'POST', body, idempotencyKey, {
          clientRecordId,
          entityLabel: `${action} ${qty} ${item.unit} ${item.item_name} (${room.room_code})`,
        });
        setTxTarget(null);
        setTxRemarks('');
        onNotify('info', `${action} transaction queued offline and will sync automatically when online.`);
      } else {
        setTxError(err instanceof Error ? err.message : 'Failed to record transaction.');
      }
    } finally {
      setTxSaving(false);
    }
  }

  async function openHistoryModal() {
    setHistoryOpen(true);
    setHistoryLoading(true);
    try {
      const res = await apiFetch<{ history: RoomInventoryHistoryRow[] }>(
        `/api/accommodation/room-inventory/history?room_id=${room.id}`,
        { skipActiveWorkOrder: true }
      );
      setHistoryRows(res.history || []);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to load room inventory history.');
    } finally {
      setHistoryLoading(false);
    }
  }

  function exportRoomPeople(format: ExportFormat) {
    const combinedRows: Array<Array<string | number>> = [
      ...room.workers.map((w) => [
        room.room_code,
        w.worker_name,
        w.staff_code || `W-${w.worker_id}`,
        w.mobile || '—',
        'Labour (Registered)',
        w.job_category || 'Manpower',
        '—',
        w.joining_date || '—',
        w.assigned_date || '—',
        w.remarks || '',
      ]),
      ...manualPersons.map((p) => [
        room.room_code,
        p.name,
        p.worker_id_ref || '—',
        p.mobile || '—',
        p.person_type,
        p.role_title || '—',
        p.daily_wage !== null && p.daily_wage !== undefined ? formatINR(p.daily_wage) : '—',
        p.joining_date || '—',
        p.assigned_date || '—',
        p.remarks || '',
      ]),
    ];

    exportStructuredReport({
      format,
      filenameBase: `GK_CMS_Room_${room.room_code}_People_${TODAY_ISO()}`,
      title: `Room ${room.room_code} — Labour & Person Register`,
      subtitle: `${room.location_name} · Total: ${totalPersons} (Labour: ${labourCount}, Staff/Other: ${staffCount})`,
      columns: [
        'Room No.',
        'Name',
        'Worker ID',
        'Mobile',
        'Person Type',
        'Role',
        'Daily Wage',
        'Joining Date',
        'Assigned On',
        'Remarks',
      ],
      rows: combinedRows,
    });
  }

  function exportRoomInventory(format: ExportFormat) {
    exportStructuredReport({
      format,
      filenameBase: `GK_CMS_Room_${room.room_code}_Cylinder_Inventory_${TODAY_ISO()}`,
      title: `Room ${room.room_code} — LPG Cylinder & Kitchen Inventory`,
      subtitle: `${room.location_name} · Total Stock: ${invTotals.total} · Issued: ${invTotals.issued} · Returned: ${invTotals.returned} · Available: ${invTotals.available}`,
      columns: [
        'Room No.',
        'Item Name',
        'Item Type',
        'Unit',
        'Total Stock',
        'Issued Qty',
        'Returned Qty',
        'Available Stock',
        'Issue Date',
        'Return Date',
        'Condition',
        'Remarks',
      ],
      rows: roomInventory.map((it) => [
        room.room_code,
        it.item_name,
        it.item_type,
        it.unit,
        it.total_stock,
        it.issued_qty,
        it.returned_qty,
        it.available_stock,
        it.issue_date || '—',
        it.return_date || '—',
        it.condition || 'Good',
        it.remarks || '',
      ]),
    });
  }

  return (
    <div className="border-t border-slate-200 bg-slate-50/40 divide-y divide-slate-200">
      {/* ================================================================= */}
      {/* 1. ROOM-WISE LABOUR & MANUAL PERSONS (OWNER STAFF, KITCHEN, ETC.) */}
      {/* ================================================================= */}
      <div className="px-5 py-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-900">
              <Users className="w-3.5 h-3.5 text-[#0B4EA2]" />
              Room People &amp; Staff ({room.room_code})
            </span>
            <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-800">
              Total: {totalPersons}
            </span>
            <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-blue-50 border border-blue-200 text-[#0B4EA2]">
              Labour: {labourCount}
            </span>
            <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-indigo-50 border border-indigo-200 text-indigo-800">
              Staff / Other: {staffCount}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {manualPersons.length > 0 && (
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
                <input
                  type="text"
                  value={personSearch}
                  onChange={(e) => setPersonSearch(e.target.value)}
                  placeholder="Filter room people..."
                  className="pl-7 pr-2.5 py-1 text-xs bg-white border border-slate-300 rounded-md w-40 focus:outline-none focus:border-[#0B4EA2]"
                />
              </div>
            )}
            {canExport && (
              <ReportExportMenu
                label="Export Room"
                reportLabel={`Room ${room.room_code} People`}
                onExport={(fmt) => exportRoomPeople(fmt)}
              />
            )}
            {canManageRooms && (
              <>
                <button
                  type="button"
                  onClick={() => void openDirectoryModal()}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap"
                >
                  <Users className="w-3.5 h-3.5" />
                  Saved Directory
                </button>
                <button
                  type="button"
                  onClick={openAddPerson}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-md whitespace-nowrap"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  Add Person
                </button>
              </>
            )}
          </div>
        </div>

        {manualPersons.length === 0 ? (
          <div className="text-xs text-slate-500">
            No manual persons (Owner Staff, Kitchen Staff, Helper, or manual Labour) added to this room yet. Click{' '}
            <strong>Add Person</strong> to add anyone with or without a Worker ID.
          </div>
        ) : (
          <div className="overflow-x-auto bg-white border border-slate-200 rounded-md">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                  <th className="py-2 px-3">Name</th>
                  <th className="py-2 px-3">Person Type</th>
                  <th className="py-2 px-3">Role</th>
                  <th className="py-2 px-3">Worker ID</th>
                  <th className="py-2 px-3">Mobile</th>
                  <th className="py-2 px-3">Daily Wage</th>
                  <th className="py-2 px-3">Joining Date</th>
                  <th className="py-2 px-3">Remarks</th>
                  {canManageRooms && <th className="py-2 px-3 text-right">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {filteredManualPersons.map((p) => (
                  <tr key={`${p.id}-${p.client_record_id || ''}`} className="hover:bg-slate-50/70">
                    <td className="py-2 px-3 font-semibold text-slate-900">
                      <div className="flex items-center gap-1.5">
                        <span>{p.name}</span>
                        {p.is_offline_pending && (
                          <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">
                            <Clock className="w-2.5 h-2.5" />
                            Pending Sync
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-2 px-3">
                      <span
                        className={`inline-block text-[11px] font-semibold px-2 py-0.5 rounded border whitespace-nowrap ${personTypeBadgeClass(
                          p.person_type
                        )}`}
                      >
                        {p.person_type}
                      </span>
                    </td>
                    <td className="py-2 px-3 text-slate-700">{p.role_title || '—'}</td>
                    <td className="py-2 px-3 font-mono text-slate-600">{p.worker_id_ref || '—'}</td>
                    <td className="py-2 px-3 font-mono text-slate-600">{p.mobile || '—'}</td>
                    <td className="py-2 px-3 font-mono text-slate-700">
                      {p.daily_wage !== null && p.daily_wage !== undefined ? formatINR(p.daily_wage) : '—'}
                    </td>
                    <td className="py-2 px-3 font-mono text-slate-600">{p.joining_date || '—'}</td>
                    <td className="py-2 px-3 text-slate-600 max-w-[160px] truncate" title={p.remarks}>
                      {p.remarks || '—'}
                    </td>
                    {canManageRooms && (
                      <td className="py-2 px-3 text-right whitespace-nowrap space-x-2">
                        <button
                          type="button"
                          onClick={() => openEditPerson(p)}
                          className="inline-flex items-center gap-1 text-slate-700 hover:text-[#0B4EA2] font-medium"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          Edit
                        </button>
                        {p.id > 0 && allRooms.length > 1 && (
                          <button
                            type="button"
                            onClick={() => {
                              setMoveTarget(p);
                              const other = allRooms.find((r) => r.id !== room.id);
                              setMoveToRoomId(other ? String(other.id) : '');
                              setMoveReason('');
                            }}
                            className="inline-flex items-center gap-1 text-[#0B4EA2] hover:text-[#083B7D] font-medium"
                          >
                            <ArrowRightLeft className="w-3.5 h-3.5" />
                            Move
                          </button>
                        )}
                        {p.id > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setRemoveTarget(p);
                              setRemoveReason('');
                            }}
                            className="inline-flex items-center gap-1 text-red-700 hover:text-red-900 font-medium"
                            title="Remove from this room (preserves person profile & history)"
                          >
                            <UserMinus className="w-3.5 h-3.5" />
                            Remove
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ================================================================= */}
      {/* 2. ROOM-WISE LPG CYLINDERS & KITCHEN INVENTORY                    */}
      {/* ================================================================= */}
      <div className="px-5 py-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setInventoryOpen((v) => !v)}
            className="inline-flex flex-wrap items-center gap-2 text-left"
          >
            <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-900">
              <Flame className="w-3.5 h-3.5 text-orange-600" />
              Room LPG Cylinders &amp; Kitchen Inventory ({roomInventory.length})
            </span>
            <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700">
              Total: {invTotals.total} · Issued: {invTotals.issued} · Returned: {invTotals.returned} ·{' '}
              <strong className="text-emerald-700">Available: {invTotals.available}</strong>
            </span>
          </button>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void openHistoryModal()}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap"
            >
              <History className="w-3.5 h-3.5" />
              History
            </button>
            {canExport && roomInventory.length > 0 && (
              <ReportExportMenu
                label="Export Stock"
                reportLabel={`Room ${room.room_code} Cylinder & Kitchen Inventory`}
                onExport={(fmt) => exportRoomInventory(fmt)}
              />
            )}
            {canManageInventory && (
              <button
                type="button"
                onClick={openAddInventory}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-orange-600 hover:bg-orange-700 rounded-md whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Cylinder / Item
              </button>
            )}
          </div>
        </div>

        {inventoryOpen && (
          roomInventory.length === 0 ? (
            <div className="text-xs text-slate-500">
              No LPG cylinders or kitchen items recorded in {room.room_code}. Click{' '}
              <strong>Add Cylinder / Item</strong> to enter any manual quantity (0, 1, 2, 3, etc.).
            </div>
          ) : (
            <div className="overflow-x-auto bg-white border border-slate-200 rounded-md">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                    <th className="py-2 px-3">Item Name</th>
                    <th className="py-2 px-3">Type</th>
                    <th className="py-2 px-3 text-right">Total</th>
                    <th className="py-2 px-3 text-right">Issued</th>
                    <th className="py-2 px-3 text-right">Returned</th>
                    <th className="py-2 px-3 text-right">Available</th>
                    <th className="py-2 px-3">Issue / Return Date</th>
                    <th className="py-2 px-3">Condition</th>
                    {canManageInventory && <th className="py-2 px-3 text-right">Actions</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {roomInventory.map((it) => (
                    <tr key={`${it.id}-${it.client_record_id || ''}`} className="hover:bg-slate-50/70">
                      <td className="py-2 px-3 font-semibold text-slate-900">
                        <div className="flex items-center gap-1.5">
                          <Package className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span>{it.item_name}</span>
                          {it.is_offline_pending && (
                            <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">
                              <Clock className="w-2.5 h-2.5" />
                              Pending Sync
                            </span>
                          )}
                        </div>
                        {it.remarks && <div className="text-[11px] font-normal text-slate-500">{it.remarks}</div>}
                      </td>
                      <td className="py-2 px-3 text-slate-700 whitespace-nowrap">{it.item_type}</td>
                      <td className="py-2 px-3 text-right font-mono text-slate-800">
                        {it.total_stock} {it.unit}
                      </td>
                      <td className="py-2 px-3 text-right font-mono text-amber-700">{it.issued_qty}</td>
                      <td className="py-2 px-3 text-right font-mono text-[#0B4EA2]">{it.returned_qty}</td>
                      <td className="py-2 px-3 text-right font-mono font-bold text-emerald-700">
                        {it.available_stock} {it.unit}
                      </td>
                      <td className="py-2 px-3 font-mono text-[11px] text-slate-600 whitespace-nowrap">
                        {it.issue_date || '—'}
                        {it.return_date ? ` → ${it.return_date}` : ''}
                      </td>
                      <td className="py-2 px-3 text-slate-700">{it.condition || 'Good'}</td>
                      {canManageInventory && (
                        <td className="py-2 px-3 text-right whitespace-nowrap space-x-2">
                          {it.id > 0 && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setTxTarget({ item: it, action: 'Issue' });
                                  setTxQty('1');
                                  setTxDate(TODAY_ISO());
                                  setTxCondition(it.condition || 'Good');
                                  setTxRemarks('');
                                  setTxError('');
                                }}
                                className="text-amber-700 hover:text-amber-900 font-semibold"
                              >
                                Issue
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setTxTarget({ item: it, action: 'Return' });
                                  setTxQty('1');
                                  setTxDate(TODAY_ISO());
                                  setTxCondition(it.condition || 'Good');
                                  setTxRemarks('');
                                  setTxError('');
                                }}
                                className="text-[#0B4EA2] hover:text-[#083B7D] font-semibold"
                              >
                                Return
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setTxTarget({ item: it, action: 'Restock' });
                                  setTxQty('1');
                                  setTxDate(TODAY_ISO());
                                  setTxCondition('Good');
                                  setTxRemarks('');
                                  setTxError('');
                                }}
                                className="text-emerald-700 hover:text-emerald-900 font-semibold"
                              >
                                +Stock
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => openEditInventory(it)}
                            className="text-slate-700 hover:text-slate-900 font-medium"
                          >
                            Edit
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        )}
      </div>

      {/* ================================================================= */}
      {/* MODAL 1: ADD / EDIT PERSON                                        */}
      {/* ================================================================= */}
      {personModalOpen && (
        <Modal
          open={personModalOpen}
          title={editingPerson ? `Edit Person — ${editingPerson.name}` : `Add Person to Room ${room.room_code}`}
          onClose={() => setPersonModalOpen(false)}
          maxWidth="max-w-xl"
        >
          <form onSubmit={handleSavePerson} className="space-y-4">
            {personError && <InlineAlert type="error" message={personError} onDismiss={() => setPersonError('')} />}
            <div className="p-2.5 rounded bg-blue-50 border border-blue-200 text-xs text-slate-700">
              Owner staff, kitchen staff, helpers, and manual labour can be added directly without requiring a registered worker account or Worker ID.
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Full Name *</label>
                <input
                  type="text"
                  required
                  value={personForm.name}
                  onChange={(e) => setPersonForm((p) => ({ ...p, name: e.target.value }))}
                  placeholder="Enter person name"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Person Type *</label>
                <select
                  value={personForm.person_type}
                  onChange={(e) =>
                    setPersonForm((p) => ({ ...p, person_type: e.target.value as ManualPersonType }))
                  }
                  className={inputCls}
                >
                  {PERSON_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Role / Designation</label>
                <input
                  type="text"
                  value={personForm.role_title}
                  onChange={(e) => setPersonForm((p) => ({ ...p, role_title: e.target.value }))}
                  placeholder="e.g. Cook, Caretaker, Supervisor, Helper"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Mobile Number (Optional)</label>
                <input
                  type="text"
                  value={personForm.mobile}
                  onChange={(e) => setPersonForm((p) => ({ ...p, mobile: e.target.value }))}
                  placeholder="Optional"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Worker ID (Optional)</label>
                <input
                  type="text"
                  value={personForm.worker_id_ref}
                  onChange={(e) => setPersonForm((p) => ({ ...p, worker_id_ref: e.target.value }))}
                  placeholder="Leave blank for Owner/Kitchen Staff"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Daily Wage INR (Optional)</label>
                <input
                  type="number"
                  min="0"
                  step="any"
                  value={personForm.daily_wage}
                  onChange={(e) => setPersonForm((p) => ({ ...p, daily_wage: e.target.value }))}
                  placeholder="Optional"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Room Number</label>
                <select
                  value={personForm.room_id}
                  onChange={(e) => setPersonForm((p) => ({ ...p, room_id: e.target.value }))}
                  className={inputCls}
                >
                  <option value="">Unassigned (Keep Profile Only)</option>
                  {allRooms.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.room_code} {r.room_name ? `— ${r.room_name}` : ''} ({r.location_name})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Joining Date</label>
                <input
                  type="date"
                  value={personForm.joining_date}
                  onChange={(e) => setPersonForm((p) => ({ ...p, joining_date: e.target.value }))}
                  className={inputCls}
                />
              </div>
            </div>
            <div>
              <label className={labelCls}>Remarks</label>
              <textarea
                rows={2}
                value={personForm.remarks}
                onChange={(e) => setPersonForm((p) => ({ ...p, remarks: e.target.value }))}
                placeholder="Any notes or bed details..."
                className={inputCls}
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setPersonModalOpen(false)} className={secondaryBtnCls}>
                Cancel
              </button>
              <button type="submit" disabled={personSaving} className={primaryBtnCls}>
                {personSaving ? 'Saving...' : editingPerson ? 'Save Changes' : 'Add Person'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* ================================================================= */}
      {/* MODAL 2: SAVED PERSONS DIRECTORY (RE-ASSIGN REMOVED PROFILES)     */}
      {/* ================================================================= */}
      {directoryOpen && (
        <Modal
          open={directoryOpen}
          title={`Saved Persons Directory — Assign to ${room.room_code}`}
          onClose={() => setDirectoryOpen(false)}
          maxWidth="max-w-2xl"
        >
          <div className="space-y-3">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                value={directorySearch}
                onChange={(e) => setDirectorySearch(e.target.value)}
                placeholder="Search saved people by name, type, role, or mobile..."
                className={`${inputCls} pl-9`}
              />
            </div>
            {directoryLoading ? (
              <div className="py-8 text-center text-xs text-slate-500">Loading saved person profiles...</div>
            ) : directoryPersons.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-500">No saved person profiles yet.</div>
            ) : (
              <div className="max-h-80 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-md">
                {directoryPersons
                  .filter((p) =>
                    `${p.name} ${p.person_type} ${p.role_title} ${p.mobile} ${p.worker_id_ref}`
                      .toLowerCase()
                      .includes(directorySearch.trim().toLowerCase())
                  )
                  .map((p) => {
                    const alreadyInThisRoom = p.room_id === room.id;
                    return (
                      <div key={p.id} className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs">
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-900 flex items-center gap-2">
                            <span>{p.name}</span>
                            <span
                              className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border ${personTypeBadgeClass(
                                p.person_type
                              )}`}
                            >
                              {p.person_type}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            {p.role_title || 'No role'} · {p.mobile || 'No mobile'} ·{' '}
                            {p.room_code ? `Currently in ${p.room_code}` : 'Unassigned (Profile Preserved)'}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={alreadyInThisRoom || assigningPersonId === p.id}
                          onClick={() => void handleAssignExistingPerson(p)}
                          className="px-3 py-1.5 text-xs font-semibold rounded bg-[#0B4EA2] text-white hover:bg-[#093E82] disabled:opacity-40 whitespace-nowrap"
                        >
                          {alreadyInThisRoom
                            ? 'In This Room'
                            : assigningPersonId === p.id
                            ? 'Assigning...'
                            : `Assign to ${room.room_code}`}
                        </button>
                      </div>
                    );
                  })}
              </div>
            )}
          </div>
        </Modal>
      )}

      {/* ================================================================= */}
      {/* MODAL 3: MOVE PERSON TO ANOTHER ROOM                              */}
      {/* ================================================================= */}
      {moveTarget && (
        <Modal
          open={Boolean(moveTarget)}
          title={`Move ${moveTarget.name} to Another Room`}
          onClose={() => setMoveTarget(null)}
          maxWidth="max-w-md"
        >
          <form onSubmit={handleMovePerson} className="space-y-4">
            <div className="text-xs text-slate-600">
              Current Room: <strong>{room.room_code}</strong> ({moveTarget.person_type})
            </div>
            <div>
              <label className={labelCls}>Destination Room *</label>
              <select
                required
                value={moveToRoomId}
                onChange={(e) => setMoveToRoomId(e.target.value)}
                className={inputCls}
              >
                <option value="">Select destination room</option>
                {allRooms
                  .filter((r) => r.id !== room.id)
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.room_code} {r.room_name ? `— ${r.room_name}` : ''} ({r.location_name})
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Reason / Remarks</label>
              <input
                type="text"
                value={moveReason}
                onChange={(e) => setMoveReason(e.target.value)}
                placeholder="Reason for room transfer"
                className={inputCls}
              />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setMoveTarget(null)} className={secondaryBtnCls}>
                Cancel
              </button>
              <button type="submit" disabled={moveSaving || !moveToRoomId} className={primaryBtnCls}>
                {moveSaving ? 'Moving...' : 'Confirm Move'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* ================================================================= */}
      {/* MODAL 4: REMOVE FROM ROOM (PRESERVES PROFILE & HISTORY)           */}
      {/* ================================================================= */}
      {removeTarget && (
        <Modal
          open={Boolean(removeTarget)}
          title={`Remove ${removeTarget.name} from Room ${room.room_code}`}
          onClose={() => setRemoveTarget(null)}
          maxWidth="max-w-md"
        >
          <form onSubmit={handleRemoveFromRoom} className="space-y-4">
            <div className="p-3 rounded bg-amber-50 border border-amber-200 text-xs text-amber-900">
              Removing this room assignment will <strong>NOT</strong> delete <strong>{removeTarget.name}</strong>&apos;s
              profile or historical records. You can re-assign them anytime from <strong>Saved Directory</strong>.
            </div>
            <div>
              <label className={labelCls}>Reason (Optional)</label>
              <input
                type="text"
                value={removeReason}
                onChange={(e) => setRemoveReason(e.target.value)}
                placeholder="e.g. Shifted to home / site completed"
                className={inputCls}
              />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setRemoveTarget(null)} className={secondaryBtnCls}>
                Cancel
              </button>
              <button
                type="submit"
                disabled={removeSaving}
                className="px-4 py-2 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 disabled:opacity-50 rounded-md"
              >
                {removeSaving ? 'Removing...' : 'Remove Assignment'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* ================================================================= */}
      {/* MODAL 5: ADD / EDIT ROOM LPG CYLINDER & KITCHEN ITEM              */}
      {/* ================================================================= */}
      {invModalOpen && (
        <Modal
          open={invModalOpen}
          title={
            editingInv
              ? `Edit Inventory — ${editingInv.item_name} (${room.room_code})`
              : `Add LPG Cylinder / Kitchen Item (${room.room_code})`
          }
          onClose={() => setInvModalOpen(false)}
          maxWidth="max-w-xl"
        >
          <form onSubmit={handleSaveInventory} className="space-y-4">
            {invError && <InlineAlert type="error" message={invError} onDismiss={() => setInvError('')} />}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Room Number *</label>
                <select
                  value={invForm.room_id}
                  onChange={(e) => setInvForm((p) => ({ ...p, room_id: e.target.value }))}
                  disabled={Boolean(editingInv)}
                  className={inputCls}
                >
                  {allRooms.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.room_code} {r.room_name ? `— ${r.room_name}` : ''}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Item Type *</label>
                <select
                  value={invForm.item_type}
                  onChange={(e) => handleItemTypeChange(e.target.value as RoomInventoryItemType)}
                  className={inputCls}
                >
                  {ROOM_INVENTORY_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className={labelCls}>Item Name *</label>
                <input
                  type="text"
                  required
                  value={invForm.item_name}
                  onChange={(e) => setInvForm((p) => ({ ...p, item_name: e.target.value }))}
                  placeholder="e.g. LPG Cylinder (14.2 kg), Gas Stove, Steel Plates, Custom Item..."
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>
                  {editingInv ? 'Total Stock Quantity *' : 'Manual Quantity (0, 1, 2, 3...) *'}
                </label>
                <input
                  type="number"
                  min="0"
                  step="any"
                  required
                  value={invForm.quantity}
                  onChange={(e) => setInvForm((p) => ({ ...p, quantity: e.target.value }))}
                  placeholder="Type any quantity: 0, 1, 2, 3..."
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Unit *</label>
                <input
                  type="text"
                  required
                  value={invForm.unit}
                  onChange={(e) => setInvForm((p) => ({ ...p, unit: e.target.value }))}
                  placeholder="Nos / Cylinder / Set / Kg"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Issue Date</label>
                <input
                  type="date"
                  value={invForm.issue_date}
                  onChange={(e) => setInvForm((p) => ({ ...p, issue_date: e.target.value }))}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Return Date (Optional)</label>
                <input
                  type="date"
                  value={invForm.return_date}
                  onChange={(e) => setInvForm((p) => ({ ...p, return_date: e.target.value }))}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Condition</label>
                <select
                  value={invForm.condition}
                  onChange={(e) => setInvForm((p) => ({ ...p, condition: e.target.value }))}
                  className={inputCls}
                >
                  {ROOM_INVENTORY_CONDITIONS.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Remarks</label>
                <input
                  type="text"
                  value={invForm.remarks}
                  onChange={(e) => setInvForm((p) => ({ ...p, remarks: e.target.value }))}
                  placeholder="Optional remarks"
                  className={inputCls}
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setInvModalOpen(false)} className={secondaryBtnCls}>
                Cancel
              </button>
              <button type="submit" disabled={invSaving} className={primaryBtnCls}>
                {invSaving ? 'Saving...' : editingInv ? 'Save Stock Update' : 'Add to Room Inventory'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* ================================================================= */}
      {/* MODAL 6: ISSUE / RETURN / RESTOCK TRANSACTION                     */}
      {/* ================================================================= */}
      {txTarget && (
        <Modal
          open={Boolean(txTarget)}
          title={`${txTarget.action} — ${txTarget.item.item_name} (${room.room_code})`}
          onClose={() => setTxTarget(null)}
          maxWidth="max-w-md"
        >
          <form onSubmit={handleInventoryTransaction} className="space-y-4">
            {txError && <InlineAlert type="error" message={txError} onDismiss={() => setTxError('')} />}
            <div className="grid grid-cols-3 gap-2 text-center bg-slate-50 border border-slate-200 rounded-md p-2.5 text-xs">
              <div>
                <div className="text-[10px] text-slate-500">Total Stock</div>
                <div className="font-mono font-bold text-slate-900">{txTarget.item.total_stock}</div>
              </div>
              <div>
                <div className="text-[10px] text-slate-500">Net Issued</div>
                <div className="font-mono font-bold text-amber-700">
                  {Math.max(0, txTarget.item.issued_qty - txTarget.item.returned_qty)}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-slate-500">Available</div>
                <div className="font-mono font-bold text-emerald-700">{txTarget.item.available_stock}</div>
              </div>
            </div>

            {txTarget.action === 'Issue' && Number(txQty) > txTarget.item.available_stock && (
              <div className="flex items-start gap-2 p-2.5 rounded bg-red-50 border border-red-200 text-xs text-red-800">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  Entered quantity exceeds available stock ({txTarget.item.available_stock} {txTarget.item.unit}). Negative stock is not allowed.
                </span>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Quantity ({txTarget.item.unit}) *</label>
                <input
                  type="number"
                  min="0.01"
                  step="any"
                  required
                  value={txQty}
                  onChange={(e) => setTxQty(e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Date *</label>
                <input
                  type="date"
                  required
                  value={txDate}
                  onChange={(e) => setTxDate(e.target.value)}
                  className={inputCls}
                />
              </div>
            </div>
            <div>
              <label className={labelCls}>Condition</label>
              <select
                value={txCondition}
                onChange={(e) => setTxCondition(e.target.value)}
                className={inputCls}
              >
                {ROOM_INVENTORY_CONDITIONS.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Remarks</label>
              <input
                type="text"
                value={txRemarks}
                onChange={(e) => setTxRemarks(e.target.value)}
                placeholder="Issued to / returned by / refill note"
                className={inputCls}
              />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setTxTarget(null)} className={secondaryBtnCls}>
                Cancel
              </button>
              <button type="submit" disabled={txSaving} className={primaryBtnCls}>
                {txSaving ? 'Saving...' : `Record ${txTarget.action}`}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* ================================================================= */}
      {/* MODAL 7: ROOM INVENTORY ISSUE / RETURN HISTORY                    */}
      {/* ================================================================= */}
      {historyOpen && (
        <Modal
          open={historyOpen}
          title={`Room ${room.room_code} — Cylinder & Kitchen Inventory History`}
          onClose={() => setHistoryOpen(false)}
          maxWidth="max-w-3xl"
        >
          {historyLoading ? (
            <div className="py-8 text-center text-xs text-slate-500">Loading history...</div>
          ) : historyRows.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-500">No inventory history recorded for this room yet.</div>
          ) : (
            <div className="max-h-96 overflow-y-auto border border-slate-200 rounded-md">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600">
                    <th className="py-2 px-3">Date</th>
                    <th className="py-2 px-3">Item</th>
                    <th className="py-2 px-3">Action</th>
                    <th className="py-2 px-3 text-right">Qty</th>
                    <th className="py-2 px-3 text-right">Avail. After</th>
                    <th className="py-2 px-3">Condition / Remarks</th>
                    <th className="py-2 px-3">By</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {historyRows.map((h) => (
                    <tr key={h.id}>
                      <td className="py-2 px-3 font-mono whitespace-nowrap">{h.tx_date}</td>
                      <td className="py-2 px-3 font-medium text-slate-900">
                        {h.item_name} <span className="text-[10px] text-slate-500">({h.item_type})</span>
                      </td>
                      <td className="py-2 px-3 font-semibold text-[#0B4EA2] whitespace-nowrap">{h.action_type}</td>
                      <td className="py-2 px-3 text-right font-mono">
                        {h.quantity} {h.unit}
                      </td>
                      <td className="py-2 px-3 text-right font-mono font-semibold text-emerald-700">
                        {h.balance_after}
                      </td>
                      <td className="py-2 px-3 text-slate-600">
                        {h.condition}
                        {h.remarks ? ` · ${h.remarks}` : ''}
                      </td>
                      <td className="py-2 px-3 text-slate-500">{h.recorded_by_name}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Modal>
      )}
    </div>
  );
}
