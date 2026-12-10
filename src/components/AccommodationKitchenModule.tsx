import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  BedDouble,
  Building2,
  Download,
  Edit3,
  Eye,
  Flame,
  History,
  Home,
  Package,
  Plus,
  Receipt,
  RefreshCw,
  Search,
  Shield,
  Trash2,
  UserMinus,
  UserPlus,
  Users,
  UtensilsCrossed,
  BarChart3,
  CheckCircle2,
  Clock,
} from 'lucide-react';
import { apiFetch, downloadPrivateFile, type AuthUser } from '../lib/api';
import {
  CURRENT_MONTH_ISO,
  exportStructuredReport,
  formatINR,
  TODAY_ISO,
  type ExportFormat,
} from '../lib/exportUtils';
import {
  ConfirmDeleteModal,
  EmptyState,
  FileInputWithRemove,
  InlineAlert,
  Modal,
  ReportExportMenu,
  SectionHeader,
  StatCell,
  StatusText,
  dangerBtnCls,
  inputCls,
  labelCls,
  primaryBtnCls,
  secondaryBtnCls,
} from './ui';
import {
  RoomPeopleAndInventorySection,
  type ManualRoomPerson,
  type RoomInventoryItem,
} from './RoomPeopleAndInventorySection';
import {
  listPendingOfflineRecords,
  loadRoomsOfflineSnapshot,
  saveRoomsOfflineSnapshot,
} from '../lib/offlineAccommodationStore';

export type AccommodationTab = 'rooms' | 'rent' | 'kitchen' | 'cylinders' | 'reports';

interface MetaLocation {
  id: number;
  name: string;
  address: string;
  work_type: string;
}

interface MetaContract {
  id: number;
  location_id: number;
  work_order_number: string;
  client_name: string;
  status: string;
  location_name: string;
}

interface MetaWorker {
  id: number;
  staff_code: string;
  name: string;
  mobile: string;
  work_type: string;
  joining_date: string;
  location_id: number;
  contract_id: number | null;
  location_name: string;
  work_order_number: string;
  current_room_id: number | null;
  current_room_code: string;
}

interface MetaManager {
  id: number;
  full_name: string;
  email: string;
  role: string;
  sub_role?: string;
}

interface AccommodationPerms {
  is_admin: boolean;
  can_view: boolean;
  can_manage_rooms: boolean;
  can_manage_rent: boolean;
  can_manage_kitchen: boolean;
  can_manage_cylinders: boolean;
  can_export: boolean;
}

interface RoomWorkerRow {
  assignment_id: number;
  room_id: number;
  worker_id: number;
  bed_label: string;
  assigned_date: string;
  remarks: string;
  assigned_by_name: string;
  staff_code: string;
  worker_name: string;
  mobile: string;
  job_category: string;
  joining_date: string;
  worker_work_order_number: string;
}

interface RoomRecord {
  id: number;
  room_code: string;
  room_name: string;
  location_id: number;
  location_name: string;
  contract_id: number | null;
  work_order_number: string;
  address: string;
  capacity: number;
  status: 'Active' | 'Maintenance' | 'Inactive';
  monthly_rent: number;
  rent_due_day: number;
  landlord_name: string;
  landlord_contact: string;
  notes: string;
  occupied_beds: number;
  available_beds: number;
  is_vacant: boolean;
  created_by_name: string;
  updated_by_name: string;
  updated_at: string;
  workers: RoomWorkerRow[];
  manual_persons?: ManualRoomPerson[];
  room_inventory?: RoomInventoryItem[];
  labour_count?: number;
  staff_count?: number;
  total_persons?: number;
}

interface RoomSummary {
  total_rooms: number;
  active_rooms: number;
  vacant_rooms: number;
  total_capacity: number;
  occupied_beds: number;
  available_beds: number;
  total_workers: number;
  total_persons?: number;
  total_labour?: number;
  total_staff?: number;
}

interface TransferRecord {
  id: number;
  worker_id: number;
  worker_name: string;
  staff_code: string;
  mobile: string;
  from_room_code: string | null;
  from_location_name: string | null;
  to_room_code: string | null;
  to_location_name: string | null;
  transfer_type: 'Assigned' | 'Transfer' | 'Vacated';
  transfer_date: string;
  reason: string;
  transferred_by_name: string;
  created_at: string;
}

interface RoomAccessRow {
  id: number;
  room_id: number;
  user_id: number;
  can_manage: number;
  full_name: string;
  email: string;
  sub_role?: string;
}

interface RentRecord {
  id: number;
  room_id: number;
  room_code: string;
  room_name: string;
  location_id: number;
  location_name: string;
  contract_id: number | null;
  work_order_number: string;
  rent_month: number;
  rent_year: number;
  monthly_rent: number;
  due_date: string;
  payment_date: string;
  status: 'Paid' | 'Pending' | 'Partially Paid' | 'Overdue';
  amount_paid: number;
  balance_due: number;
  payment_method: string;
  landlord_name: string;
  landlord_contact: string;
  receipt_file_id: string | null;
  receipt_file_name: string;
  remarks: string;
  payment_count: number;
  is_overdue: boolean;
  is_upcoming: boolean;
  is_duplicate_authorized: number;
  duplicate_auth_reason: string;
  created_by_name: string;
  updated_by_name: string;
  updated_at: string;
}

interface RentReminder {
  id: number;
  room_id: number;
  room_code: string;
  location_name: string;
  rent_month: number;
  rent_year: number;
  due_date: string;
  balance_due: number;
  status: string;
  reminder_type: 'overdue' | 'upcoming';
}

interface RentPaymentRow {
  id: number;
  payment_date: string;
  amount: number;
  payment_method: string;
  reference_no: string;
  receipt_file_id: string | null;
  receipt_file_name: string;
  remarks: string;
  recorded_by_name: string;
  created_at: string;
}

interface KitchenItem {
  id: number;
  location_id: number;
  location_name: string;
  room_id: number | null;
  room_code: string;
  item_name: string;
  category: string;
  unit: string;
  opening_stock: number;
  purchased_qty: number;
  consumed_qty: number;
  current_stock: number;
  min_stock_level: number;
  last_unit_price: number;
  stock_value: number;
  default_supplier: string;
  notes: string;
  is_low_stock: boolean;
  last_purchase_date: string | null;
  month_purchase_cost: number;
  created_by_name: string;
  updated_by_name: string;
  updated_at: string;
}

interface KitchenTx {
  id: number;
  item_id: number;
  item_name: string;
  category: string;
  unit: string;
  location_name: string;
  tx_type: 'Purchase' | 'Consumption' | 'Adjustment';
  tx_date: string;
  quantity: number;
  unit_price: number;
  total_cost: number;
  supplier: string;
  bill_file_id: string | null;
  bill_file_name: string;
  stock_before: number;
  stock_after: number;
  remarks: string;
  created_by_name: string;
  created_at: string;
}

interface CylinderRecord {
  id: number;
  location_id: number;
  location_name: string;
  room_id: number | null;
  room_code: string;
  cylinder_type: string;
  cylinder_number: string;
  full_count: number;
  in_use_count: number;
  empty_count: number;
  refill_pending_count: number;
  total_cylinders: number;
  min_full_alert: number;
  is_low_full: boolean;
  last_refill_date: string;
  last_cost: number;
  supplier: string;
  notes: string;
  month_refill_cost: number;
  created_by_name: string;
  updated_by_name: string;
  updated_at: string;
}

interface CylinderLog {
  id: number;
  cylinder_id: number;
  cylinder_type: string;
  location_name: string;
  action_type: string;
  action_date: string;
  quantity: number;
  cylinder_number: string;
  unit_cost: number;
  total_cost: number;
  supplier: string;
  receipt_file_id: string | null;
  receipt_file_name: string;
  full_after: number;
  in_use_after: number;
  empty_after: number;
  refill_pending_after: number;
  remarks: string;
  created_by_name: string;
  created_at: string;
}

interface ReportSummaryPayload {
  month: string;
  kpis: {
    total_rooms: number;
    active_rooms: number;
    vacant_rooms: number;
    total_capacity: number;
    occupied_beds: number;
    available_beds: number;
    rent_billed: number;
    rent_paid: number;
    rent_pending: number;
    rent_overdue: number;
    kitchen_month_expense: number;
    kitchen_low_stock_count: number;
    lpg_full: number;
    lpg_in_use: number;
    lpg_empty: number;
    lpg_refill_pending: number;
    lpg_low_full_count: number;
    lpg_month_refill_expense: number;
    lpg_month_refill_qty: number;
  };
  room_worker_rows: Array<{
    room_code: string;
    room_name: string;
    room_address: string;
    capacity: number;
    location_name: string;
    work_order_number: string;
    worker_id: number;
    staff_code: string;
    worker_name: string;
    mobile: string;
    job_category: string;
    joining_date: string;
    bed_label: string;
    assigned_date: string;
  }>;
  rent_rows: RentRecord[];
  kitchen_by_site: Array<{
    location_id: number;
    location_name: string;
    purchase_count: number;
    total_expense: number;
  }>;
  low_stock_items: KitchenItem[];
  kitchen_items: KitchenItem[];
  cylinder_rows: CylinderRecord[];
}

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const KITCHEN_CATEGORIES = [
  'Rice & Grains',
  'Dal & Pulses',
  'Cooking Oil',
  'Flour / Atta',
  'Vegetables',
  'Spices & Masala',
  'Plates & Utensils',
  'Cleaning Supplies',
  'Tea / Sugar / Dairy',
  'Other Kitchen Essentials',
];

const KITCHEN_UNITS = ['kg', 'litre', 'packet', 'piece', 'bag', 'box', 'bottle', 'dozen', 'gram'];

const CYLINDER_TYPES = [
  '14.2 kg Domestic',
  '19 kg Commercial',
  '5 kg Small',
  '47.5 kg Industrial',
];

const PAYMENT_METHODS = ['UPI', 'Bank Transfer / NEFT', 'Cash', 'Cheque', 'IMPS'];

function formatMonthYear(m: number, y: number): string {
  const name = MONTH_NAMES[m - 1] || `M${m}`;
  return `${name.slice(0, 3)} ${y}`;
}

function RentStatusBadge({ status }: { status: string }) {
  if (status === 'Overdue') {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-red-700 bg-red-50 border border-red-200 px-2 py-0.5 rounded whitespace-nowrap">
        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
        Overdue
      </span>
    );
  }
  return <StatusText status={status} />;
}

export function AccommodationKitchenModule({
  user,
  initialTab = 'rooms',
  onTabChange,
}: {
  user: AuthUser;
  initialTab?: AccommodationTab;
  onTabChange?: (tab: AccommodationTab) => void;
}) {
  const [activeTab, setActiveTab] = useState<AccommodationTab>(initialTab);
  const [alert, setAlert] = useState<{ type: 'error' | 'success' | 'info'; message: string } | null>(null);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  function switchTab(next: AccommodationTab) {
    setActiveTab(next);
    onTabChange?.(next);
  }

  // Meta state
  const [locations, setLocations] = useState<MetaLocation[]>([]);
  const [contracts, setContracts] = useState<MetaContract[]>([]);
  const [workers, setWorkers] = useState<MetaWorker[]>([]);
  const [managers, setManagers] = useState<MetaManager[]>([]);
  const [perms, setPerms] = useState<AccommodationPerms>({
    is_admin: user.role === 'admin',
    can_view: true,
    can_manage_rooms: user.role === 'admin',
    can_manage_rent: user.role === 'admin',
    can_manage_kitchen: user.role === 'admin',
    can_manage_cylinders: user.role === 'admin',
    can_export: true,
  });

  // Rooms state
  const [rooms, setRooms] = useState<RoomRecord[]>([]);
  const [roomSummary, setRoomSummary] = useState<RoomSummary>({
    total_rooms: 0,
    active_rooms: 0,
    vacant_rooms: 0,
    total_capacity: 0,
    occupied_beds: 0,
    available_beds: 0,
    total_workers: 0,
  });
  const [roomsLoading, setRoomsLoading] = useState(false);
  const [roomLocFilter, setRoomLocFilter] = useState('');
  const [roomStatusFilter, setRoomStatusFilter] = useState('');
  const [roomVacantOnly, setRoomVacantOnly] = useState(false);
  const [roomSearch, setRoomSearch] = useState('');

  // Room modals
  const [roomModalOpen, setRoomModalOpen] = useState(false);
  const [editingRoom, setEditingRoom] = useState<RoomRecord | null>(null);
  const [roomForm, setRoomForm] = useState({
    room_code: '',
    room_name: '',
    location_id: '',
    contract_id: '',
    address: '',
    capacity: '6',
    status: 'Active',
    monthly_rent: '0',
    rent_due_day: '5',
    landlord_name: '',
    landlord_contact: '',
    notes: '',
  });
  const [roomSaving, setRoomSaving] = useState(false);

  const [assignModalRoom, setAssignModalRoom] = useState<RoomRecord | null>(null);
  const [assignWorkerSearch, setAssignWorkerSearch] = useState('');
  const [selectedWorkerIds, setSelectedWorkerIds] = useState<number[]>([]);
  const [assignBedLabel, setAssignBedLabel] = useState('');
  const [assignDate, setAssignDate] = useState(TODAY_ISO());
  const [assignRemarks, setAssignRemarks] = useState('');
  const [assignSaving, setAssignSaving] = useState(false);

  const [transferTarget, setTransferTarget] = useState<{ room: RoomRecord; worker: RoomWorkerRow } | null>(null);
  const [transferToRoomId, setTransferToRoomId] = useState('');
  const [transferDate, setTransferDate] = useState(TODAY_ISO());
  const [transferBedLabel, setTransferBedLabel] = useState('');
  const [transferReason, setTransferReason] = useState('');
  const [transferSaving, setTransferSaving] = useState(false);

  const [vacateTarget, setVacateTarget] = useState<{ room: RoomRecord; worker: RoomWorkerRow } | null>(null);
  const [vacateDate, setVacateDate] = useState(TODAY_ISO());
  const [vacateReason, setVacateReason] = useState('');
  const [vacateSaving, setVacateSaving] = useState(false);

  const [transferHistoryOpen, setTransferHistoryOpen] = useState(false);
  const [transfers, setTransfers] = useState<TransferRecord[]>([]);
  const [transfersLoading, setTransfersLoading] = useState(false);

  const [accessModalRoom, setAccessModalRoom] = useState<RoomRecord | null>(null);
  const [roomAccessList, setRoomAccessList] = useState<RoomAccessRow[]>([]);
  const [accessUserId, setAccessUserId] = useState('');
  const [accessCanManage, setAccessCanManage] = useState(true);
  const [accessSaving, setAccessSaving] = useState(false);

  const [deleteRoomTarget, setDeleteRoomTarget] = useState<RoomRecord | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);

  // Rent state
  const nowDate = new Date();
  const [rentMonthFilter, setRentMonthFilter] = useState(String(nowDate.getMonth() + 1));
  const [rentYearFilter, setRentYearFilter] = useState(String(nowDate.getFullYear()));
  const [rentLocFilter, setRentLocFilter] = useState('');
  const [rentRoomFilter, setRentRoomFilter] = useState('');
  const [rentStatusFilter, setRentStatusFilter] = useState('');
  const [rentSearch, setRentSearch] = useState('');
  const [rentRecords, setRentRecords] = useState<RentRecord[]>([]);
  const [rentReminders, setRentReminders] = useState<RentReminder[]>([]);
  const [rentSummary, setRentSummary] = useState({
    total_records: 0,
    total_monthly_rent: 0,
    total_paid: 0,
    total_pending: 0,
    total_overdue: 0,
    overdue_count: 0,
    upcoming_count: 0,
  });
  const [rentLoading, setRentLoading] = useState(false);

  // Rent modals
  const [rentModalOpen, setRentModalOpen] = useState(false);
  const [editingRent, setEditingRent] = useState<RentRecord | null>(null);
  const [rentForm, setRentForm] = useState({
    room_id: '',
    rent_month: String(nowDate.getMonth() + 1),
    rent_year: String(nowDate.getFullYear()),
    monthly_rent: '',
    due_date: '',
    amount_paid: '0',
    payment_date: '',
    payment_method: 'UPI',
    landlord_name: '',
    landlord_contact: '',
    remarks: '',
    allow_duplicate_authorized: false,
    duplicate_auth_reason: '',
  });
  const [rentDuplicatePrompt, setRentDuplicatePrompt] = useState(false);
  const [rentReceiptFile, setRentReceiptFile] = useState<File | null>(null);
  const [rentSaving, setRentSaving] = useState(false);

  const [payModalRent, setPayModalRent] = useState<RentRecord | null>(null);
  const [payForm, setPayForm] = useState({
    amount: '',
    payment_date: TODAY_ISO(),
    payment_method: 'UPI',
    reference_no: '',
    remarks: '',
  });
  const [payReceiptFile, setPayReceiptFile] = useState<File | null>(null);
  const [paySaving, setPaySaving] = useState(false);

  const [payHistoryRent, setPayHistoryRent] = useState<RentRecord | null>(null);
  const [payHistoryRows, setPayHistoryRows] = useState<RentPaymentRow[]>([]);
  const [payHistoryLoading, setPayHistoryLoading] = useState(false);

  const [deleteRentTarget, setDeleteRentTarget] = useState<RentRecord | null>(null);

  // Kitchen state
  const [kitchenMonthFilter, setKitchenMonthFilter] = useState(CURRENT_MONTH_ISO());
  const [kitchenLocFilter, setKitchenLocFilter] = useState('');
  const [kitchenCatFilter, setKitchenCatFilter] = useState('');
  const [kitchenLowOnly, setKitchenLowOnly] = useState(false);
  const [kitchenSearch, setKitchenSearch] = useState('');
  const [kitchenItems, setKitchenItems] = useState<KitchenItem[]>([]);
  const [kitchenSummary, setKitchenSummary] = useState({
    total_items: 0,
    low_stock_count: 0,
    total_stock_value: 0,
    month_purchase_cost: 0,
  });
  const [kitchenLoading, setKitchenLoading] = useState(false);

  const [kitchenItemModalOpen, setKitchenItemModalOpen] = useState(false);
  const [editingKitchenItem, setEditingKitchenItem] = useState<KitchenItem | null>(null);
  const [kitchenItemForm, setKitchenItemForm] = useState({
    location_id: '',
    room_id: '',
    item_name: '',
    category: 'Rice & Grains',
    unit: 'kg',
    opening_stock: '0',
    min_stock_level: '5',
    last_unit_price: '0',
    default_supplier: '',
    notes: '',
  });
  const [kitchenItemSaving, setKitchenItemSaving] = useState(false);

  const [kitchenTxTarget, setKitchenTxTarget] = useState<{
    item: KitchenItem;
    tx_type: 'Purchase' | 'Consumption' | 'Adjustment';
  } | null>(null);
  const [kitchenTxForm, setKitchenTxForm] = useState({
    tx_date: TODAY_ISO(),
    quantity: '',
    unit_price: '',
    total_cost: '',
    supplier: '',
    remarks: '',
  });
  const [kitchenTxFile, setKitchenTxFile] = useState<File | null>(null);
  const [kitchenTxSaving, setKitchenTxSaving] = useState(false);

  const [kitchenHistoryOpen, setKitchenHistoryOpen] = useState(false);
  const [kitchenHistoryTitle, setKitchenHistoryTitle] = useState('Kitchen Stock History');
  const [kitchenTransactions, setKitchenTransactions] = useState<KitchenTx[]>([]);
  const [kitchenTxLoading, setKitchenTxLoading] = useState(false);

  const [deleteKitchenTarget, setDeleteKitchenTarget] = useState<KitchenItem | null>(null);

  // LPG state
  const [cylMonthFilter, setCylMonthFilter] = useState(CURRENT_MONTH_ISO());
  const [cylLocFilter, setCylLocFilter] = useState('');
  const [cylLowOnly, setCylLowOnly] = useState(false);
  const [cylinders, setCylinders] = useState<CylinderRecord[]>([]);
  const [cylSummary, setCylSummary] = useState({
    total_registers: 0,
    total_full: 0,
    total_in_use: 0,
    total_empty: 0,
    total_refill_pending: 0,
    total_cylinders: 0,
    low_full_alerts: 0,
    month_refill_cost: 0,
  });
  const [cylLoading, setCylLoading] = useState(false);

  const [cylModalOpen, setCylModalOpen] = useState(false);
  const [cylForm, setCylForm] = useState({
    location_id: '',
    room_id: '',
    cylinder_type: '14.2 kg Domestic',
    cylinder_number: '',
    full_count: '2',
    in_use_count: '1',
    empty_count: '0',
    refill_pending_count: '0',
    min_full_alert: '2',
    last_refill_date: TODAY_ISO(),
    last_cost: '0',
    supplier: '',
    notes: '',
  });
  const [cylReceiptFile, setCylReceiptFile] = useState<File | null>(null);
  const [cylSaving, setCylSaving] = useState(false);

  const [cylActionTarget, setCylActionTarget] = useState<{
    cylinder: CylinderRecord;
    action_type: string;
  } | null>(null);
  const [cylActionForm, setCylActionForm] = useState({
    action_type: 'Issue to Kitchen (In-Use)',
    action_date: TODAY_ISO(),
    quantity: '1',
    cylinder_number: '',
    unit_cost: '0',
    total_cost: '',
    supplier: '',
    remarks: '',
    full_count: '0',
    in_use_count: '0',
    empty_count: '0',
    refill_pending_count: '0',
  });
  const [cylActionFile, setCylActionFile] = useState<File | null>(null);
  const [cylActionSaving, setCylActionSaving] = useState(false);

  const [cylLogsOpen, setCylLogsOpen] = useState(false);
  const [cylLogsTitle, setCylLogsTitle] = useState('LPG Refill & Usage History');
  const [cylLogs, setCylLogs] = useState<CylinderLog[]>([]);
  const [cylLogsLoading, setCylLogsLoading] = useState(false);

  const [deleteCylTarget, setDeleteCylTarget] = useState<CylinderRecord | null>(null);

  // Reports state
  const [reportMonth, setReportMonth] = useState(CURRENT_MONTH_ISO());
  const [reportLocFilter, setReportLocFilter] = useState('');
  const [reportData, setReportData] = useState<ReportSummaryPayload | null>(null);
  const [reportLoading, setReportLoading] = useState(false);

  // Load metadata
  const loadMeta = useCallback(async () => {
    try {
      const res = await apiFetch<{
        locations: MetaLocation[];
        contracts: MetaContract[];
        workers: MetaWorker[];
        managers: MetaManager[];
        permissions: AccommodationPerms;
      }>('/api/accommodation/meta', { skipActiveWorkOrder: true });
      setLocations(res.locations || []);
      setContracts(res.contracts || []);
      setWorkers(res.workers || []);
      setManagers(res.managers || []);
      if (res.permissions) setPerms(res.permissions);
    } catch (err) {
      setAlert({ type: 'error', message: err instanceof Error ? err.message : 'Failed to load accommodation metadata.' });
    }
  }, []);

  const mergeOfflinePendingIntoRooms = useCallback(async (baseRooms: RoomRecord[]): Promise<RoomRecord[]> => {
    const pending = await listPendingOfflineRecords();
    if (!pending.length) return baseRooms;
    return baseRooms.map((r) => {
      const mergedPersons = [...(r.manual_persons || [])];
      const mergedInv = [...(r.room_inventory || [])];

      for (const rec of pending) {
        if (rec.room_id !== r.id) continue;
        if (rec.kind === 'person_create' || rec.kind === 'person_update') {
          const p = rec.payload as unknown as ManualRoomPerson;
          const existsIdx = mergedPersons.findIndex(
            (m) =>
              (m.client_record_id && m.client_record_id === rec.client_record_id) ||
              (p.id > 0 && m.id === p.id)
          );
          const hydrated: ManualRoomPerson = {
            ...p,
            client_record_id: rec.client_record_id,
            room_id: r.id,
            room_code: r.room_code,
            is_offline_pending: true,
          };
          if (existsIdx >= 0) mergedPersons[existsIdx] = { ...mergedPersons[existsIdx], ...hydrated };
          else mergedPersons.push(hydrated);
        } else if (rec.kind === 'inventory_create' || rec.kind === 'inventory_update') {
          const inv = rec.payload as unknown as RoomInventoryItem;
          const existsIdx = mergedInv.findIndex(
            (m) =>
              (m.client_record_id && m.client_record_id === rec.client_record_id) ||
              (inv.id > 0 && m.id === inv.id)
          );
          const hydrated: RoomInventoryItem = {
            ...inv,
            client_record_id: rec.client_record_id,
            room_id: r.id,
            room_code: r.room_code,
            is_offline_pending: true,
          };
          if (existsIdx >= 0) mergedInv[existsIdx] = { ...mergedInv[existsIdx], ...hydrated };
          else mergedInv.push(hydrated);
        }
      }

      const labourCount =
        r.workers.length + mergedPersons.filter((m) => m.person_type === 'Labour').length;
      const staffCount = mergedPersons.filter((m) => m.person_type !== 'Labour').length;

      return {
        ...r,
        manual_persons: mergedPersons,
        room_inventory: mergedInv,
        labour_count: labourCount,
        staff_count: staffCount,
        total_persons: labourCount + staffCount,
      };
    });
  }, []);

  const loadRooms = useCallback(async () => {
    setRoomsLoading(true);
    try {
      const params = new URLSearchParams();
      if (roomLocFilter) params.set('location_id', roomLocFilter);
      if (roomStatusFilter) params.set('status', roomStatusFilter);
      if (roomVacantOnly) params.set('vacant_only', 'true');
      if (roomSearch.trim()) params.set('search', roomSearch.trim());
      const qs = params.toString();
      const res = await apiFetch<{ summary: RoomSummary; rooms: RoomRecord[] }>(
        `/api/accommodation/rooms${qs ? `?${qs}` : ''}`,
        { skipActiveWorkOrder: true }
      );
      const mergedRooms = await mergeOfflinePendingIntoRooms(res.rooms || []);
      setRooms(mergedRooms);
      if (res.summary) setRoomSummary(res.summary);
      if (!qs) {
        void saveRoomsOfflineSnapshot('rooms_list', { summary: res.summary, rooms: res.rooms || [] });
      }
    } catch (err) {
      const cached = await loadRoomsOfflineSnapshot<{ summary: RoomSummary; rooms: RoomRecord[] }>('rooms_list');
      if (cached?.data) {
        const mergedRooms = await mergeOfflinePendingIntoRooms(cached.data.rooms || []);
        setRooms(mergedRooms);
        if (cached.data.summary) setRoomSummary(cached.data.summary);
        setAlert({
          type: 'info',
          message: 'Offline mode: showing locally saved rooms and pending offline changes. Changes will sync automatically when online.',
        });
      } else {
        setAlert({ type: 'error', message: err instanceof Error ? err.message : 'Failed to load rooms.' });
      }
    } finally {
      setRoomsLoading(false);
    }
  }, [roomLocFilter, roomStatusFilter, roomVacantOnly, roomSearch, mergeOfflinePendingIntoRooms]);

  useEffect(() => {
    const onOfflineSynced = () => {
      void loadRooms();
    };
    window.addEventListener('gk-offline-synced', onOfflineSynced);
    return () => window.removeEventListener('gk-offline-synced', onOfflineSynced);
  }, [loadRooms]);

  const loadRent = useCallback(async () => {
    setRentLoading(true);
    try {
      const params = new URLSearchParams();
      if (rentMonthFilter) params.set('month', rentMonthFilter);
      if (rentYearFilter) params.set('year', rentYearFilter);
      if (rentLocFilter) params.set('location_id', rentLocFilter);
      if (rentRoomFilter) params.set('room_id', rentRoomFilter);
      if (rentStatusFilter) params.set('status', rentStatusFilter);
      if (rentSearch.trim()) params.set('search', rentSearch.trim());
      const qs = params.toString();
      const res = await apiFetch<{
        summary: typeof rentSummary;
        reminders: RentReminder[];
        records: RentRecord[];
      }>(`/api/accommodation/rent${qs ? `?${qs}` : ''}`, { skipActiveWorkOrder: true });
      setRentRecords(res.records || []);
      setRentReminders(res.reminders || []);
      if (res.summary) setRentSummary(res.summary);
    } catch (err) {
      setAlert({ type: 'error', message: err instanceof Error ? err.message : 'Failed to load rent register.' });
    } finally {
      setRentLoading(false);
    }
  }, [rentMonthFilter, rentYearFilter, rentLocFilter, rentRoomFilter, rentStatusFilter, rentSearch]);

  const loadKitchen = useCallback(async () => {
    setKitchenLoading(true);
    try {
      const params = new URLSearchParams();
      if (kitchenMonthFilter) params.set('month', kitchenMonthFilter);
      if (kitchenLocFilter) params.set('location_id', kitchenLocFilter);
      if (kitchenCatFilter) params.set('category', kitchenCatFilter);
      if (kitchenLowOnly) params.set('low_stock_only', 'true');
      if (kitchenSearch.trim()) params.set('search', kitchenSearch.trim());
      const qs = params.toString();
      const res = await apiFetch<{ summary: typeof kitchenSummary; items: KitchenItem[] }>(
        `/api/accommodation/kitchen/items${qs ? `?${qs}` : ''}`,
        { skipActiveWorkOrder: true }
      );
      setKitchenItems(res.items || []);
      if (res.summary) setKitchenSummary(res.summary);
    } catch (err) {
      setAlert({ type: 'error', message: err instanceof Error ? err.message : 'Failed to load kitchen inventory.' });
    } finally {
      setKitchenLoading(false);
    }
  }, [kitchenMonthFilter, kitchenLocFilter, kitchenCatFilter, kitchenLowOnly, kitchenSearch]);

  const loadCylinders = useCallback(async () => {
    setCylLoading(true);
    try {
      const params = new URLSearchParams();
      if (cylMonthFilter) params.set('month', cylMonthFilter);
      if (cylLocFilter) params.set('location_id', cylLocFilter);
      if (cylLowOnly) params.set('low_stock_only', 'true');
      const qs = params.toString();
      const res = await apiFetch<{ summary: typeof cylSummary; cylinders: CylinderRecord[] }>(
        `/api/accommodation/cylinders${qs ? `?${qs}` : ''}`,
        { skipActiveWorkOrder: true }
      );
      setCylinders(res.cylinders || []);
      if (res.summary) setCylSummary(res.summary);
    } catch (err) {
      setAlert({ type: 'error', message: err instanceof Error ? err.message : 'Failed to load LPG cylinder register.' });
    } finally {
      setCylLoading(false);
    }
  }, [cylMonthFilter, cylLocFilter, cylLowOnly]);

  const loadReports = useCallback(async () => {
    setReportLoading(true);
    try {
      const params = new URLSearchParams();
      if (reportMonth) params.set('month', reportMonth);
      if (reportLocFilter) params.set('location_id', reportLocFilter);
      const qs = params.toString();
      const res = await apiFetch<ReportSummaryPayload>(
        `/api/accommodation/reports/summary${qs ? `?${qs}` : ''}`,
        { skipActiveWorkOrder: true }
      );
      setReportData(res);
    } catch (err) {
      setAlert({ type: 'error', message: err instanceof Error ? err.message : 'Failed to load reports summary.' });
    } finally {
      setReportLoading(false);
    }
  }, [reportMonth, reportLocFilter]);

  useEffect(() => {
    void loadMeta();
  }, [loadMeta]);

  useEffect(() => {
    if (activeTab === 'rooms') void loadRooms();
    else if (activeTab === 'rent') {
      void loadRooms();
      void loadRent();
    } else if (activeTab === 'kitchen') {
      void loadRooms();
      void loadKitchen();
    } else if (activeTab === 'cylinders') {
      void loadRooms();
      void loadCylinders();
    } else if (activeTab === 'reports') {
      void loadReports();
    }
  }, [activeTab, loadRooms, loadRent, loadKitchen, loadCylinders, loadReports]);

  // Helper: contracts filtered by selected location in modals
  const filteredContractsForRoomModal = useMemo(() => {
    if (!roomForm.location_id) return contracts;
    return contracts.filter((c) => String(c.location_id) === String(roomForm.location_id));
  }, [contracts, roomForm.location_id]);

  // =========================================================================
  // ROOMS & WORKERS HANDLERS
  // =========================================================================
  function openCreateRoom() {
    setEditingRoom(null);
    setRoomForm({
      room_code: '',
      room_name: '',
      location_id: locations[0] ? String(locations[0].id) : '',
      contract_id: '',
      address: '',
      capacity: '6',
      status: 'Active',
      monthly_rent: '0',
      rent_due_day: '5',
      landlord_name: '',
      landlord_contact: '',
      notes: '',
    });
    setRoomModalOpen(true);
  }

  function openEditRoom(room: RoomRecord) {
    setEditingRoom(room);
    setRoomForm({
      room_code: room.room_code,
      room_name: room.room_name || '',
      location_id: String(room.location_id),
      contract_id: room.contract_id ? String(room.contract_id) : '',
      address: room.address || '',
      capacity: String(room.capacity),
      status: room.status,
      monthly_rent: String(room.monthly_rent || 0),
      rent_due_day: String(room.rent_due_day || 5),
      landlord_name: room.landlord_name || '',
      landlord_contact: room.landlord_contact || '',
      notes: room.notes || '',
    });
    setRoomModalOpen(true);
  }

  async function handleSaveRoom(e: React.FormEvent) {
    e.preventDefault();
    setRoomSaving(true);
    try {
      const payload = {
        room_code: roomForm.room_code.trim(),
        room_name: roomForm.room_name.trim(),
        location_id: Number(roomForm.location_id),
        contract_id: roomForm.contract_id ? Number(roomForm.contract_id) : null,
        address: roomForm.address.trim(),
        capacity: Number(roomForm.capacity),
        status: roomForm.status,
        monthly_rent: Number(roomForm.monthly_rent || 0),
        rent_due_day: Number(roomForm.rent_due_day || 5),
        landlord_name: roomForm.landlord_name.trim(),
        landlord_contact: roomForm.landlord_contact.trim(),
        notes: roomForm.notes.trim(),
      };
      if (editingRoom) {
        await apiFetch(`/api/accommodation/rooms/${editingRoom.id}`, { method: 'PUT', body: payload });
        setAlert({ type: 'success', message: `Room "${payload.room_code}" updated successfully.` });
      } else {
        await apiFetch('/api/accommodation/rooms', { method: 'POST', body: payload });
        setAlert({ type: 'success', message: `Room "${payload.room_code}" created successfully.` });
      }
      setRoomModalOpen(false);
      await Promise.all([loadRooms(), loadMeta()]);
    } catch (err) {
      setAlert({ type: 'error', message: err instanceof Error ? err.message : 'Failed to save room.' });
    } finally {
      setRoomSaving(false);
    }
  }

  function openAssignModal(room: RoomRecord) {
    setAssignModalRoom(room);
    setAssignWorkerSearch('');
    setSelectedWorkerIds([]);
    setAssignBedLabel('');
    setAssignDate(TODAY_ISO());
    setAssignRemarks('');
  }

  async function handleAssignWorkers(e: React.FormEvent) {
    e.preventDefault();
    if (!assignModalRoom || selectedWorkerIds.length === 0) return;
    setAssignSaving(true);
    try {
      await apiFetch(`/api/accommodation/rooms/${assignModalRoom.id}/assign-worker`, {
        method: 'POST',
        body: {
          worker_ids: selectedWorkerIds,
          assigned_date: assignDate,
          bed_label: assignBedLabel.trim(),
          remarks: assignRemarks.trim(),
        },
      });
      setAlert({
        type: 'success',
        message: `Assigned ${selectedWorkerIds.length} worker(s) to Room ${assignModalRoom.room_code}.`,
      });
      setAssignModalRoom(null);
      await Promise.all([loadRooms(), loadMeta()]);
    } catch (err) {
      setAlert({ type: 'error', message: err instanceof Error ? err.message : 'Failed to assign worker(s).' });
    } finally {
      setAssignSaving(false);
    }
  }

  function openTransferModal(room: RoomRecord, worker: RoomWorkerRow) {
    setTransferTarget({ room, worker });
    const otherRooms = rooms.filter((r) => r.id !== room.id && r.status === 'Active' && r.available_beds > 0);
    setTransferToRoomId(otherRooms[0] ? String(otherRooms[0].id) : '');
    setTransferDate(TODAY_ISO());
    setTransferBedLabel('');
    setTransferReason('');
  }

  async function handleTransferWorker(e: React.FormEvent) {
    e.preventDefault();
    if (!transferTarget || !transferToRoomId) return;
    setTransferSaving(true);
    try {
      await apiFetch('/api/accommodation/workers/transfer', {
        method: 'POST',
        body: {
          worker_id: transferTarget.worker.worker_id,
          to_room_id: Number(transferToRoomId),
          transfer_date: transferDate,
          bed_label: transferBedLabel.trim(),
          reason: transferReason.trim(),
        },
      });
      setAlert({
        type: 'success',
        message: `Transferred ${transferTarget.worker.worker_name} to the new room.`,
      });
      setTransferTarget(null);
      await Promise.all([loadRooms(), loadMeta()]);
    } catch (err) {
      setAlert({ type: 'error', message: err instanceof Error ? err.message : 'Failed to transfer worker.' });
    } finally {
      setTransferSaving(false);
    }
  }

  function openVacateModal(room: RoomRecord, worker: RoomWorkerRow) {
    setVacateTarget({ room, worker });
    setVacateDate(TODAY_ISO());
    setVacateReason('');
  }

  async function handleVacateWorker(e: React.FormEvent) {
    e.preventDefault();
    if (!vacateTarget) return;
    setVacateSaving(true);
    try {
      await apiFetch(`/api/accommodation/rooms/${vacateTarget.room.id}/vacate-worker`, {
        method: 'POST',
        body: {
          worker_id: vacateTarget.worker.worker_id,
          vacated_date: vacateDate,
          reason: vacateReason.trim(),
        },
      });
      setAlert({
        type: 'success',
        message: `${vacateTarget.worker.worker_name} vacated from Room ${vacateTarget.room.room_code}.`,
      });
      setVacateTarget(null);
      await Promise.all([loadRooms(), loadMeta()]);
    } catch (err) {
      setAlert({ type: 'error', message: err instanceof Error ? err.message : 'Failed to vacate worker.' });
    } finally {
      setVacateSaving(false);
    }
  }

  async function openTransferHistory(roomId?: number) {
    setTransferHistoryOpen(true);
    setTransfersLoading(true);
    try {
      const qs = roomId ? `?room_id=${roomId}` : '';
      const res = await apiFetch<{ transfers: TransferRecord[] }>(`/api/accommodation/transfers${qs}`, {
        skipActiveWorkOrder: true,
      });
      setTransfers(res.transfers || []);
    } catch (err) {
      setAlert({ type: 'error', message: err instanceof Error ? err.message : 'Failed to load transfer history.' });
    } finally {
      setTransfersLoading(false);
    }
  }

  async function openRoomAccessModal(room: RoomRecord) {
    setAccessModalRoom(room);
    setAccessUserId(managers[0] ? String(managers[0].id) : '');
    setAccessCanManage(true);
    try {
      const res = await apiFetch<{ access: RoomAccessRow[] }>(`/api/accommodation/rooms/${room.id}/access`, {
        skipActiveWorkOrder: true,
      });
      setRoomAccessList(res.access || []);
    } catch (err) {
      setAlert({ type: 'error', message: err instanceof Error ? err.message : 'Failed to load room permissions.' });
    }
  }

  async function handleGrantRoomAccess(e: React.FormEvent) {
    e.preventDefault();
    if (!accessModalRoom || !accessUserId) return;
    setAccessSaving(true);
    try {
      await apiFetch(`/api/accommodation/rooms/${accessModalRoom.id}/access`, {
        method: 'POST',
        body: { user_id: Number(accessUserId), can_manage: accessCanManage },
      });
      const res = await apiFetch<{ access: RoomAccessRow[] }>(
        `/api/accommodation/rooms/${accessModalRoom.id}/access`,
        { skipActiveWorkOrder: true }
      );
      setRoomAccessList(res.access || []);
      setAlert({ type: 'success', message: 'Room access updated.' });
    } catch (err) {
      setAlert({ type: 'error', message: err instanceof Error ? err.message : 'Failed to grant room access.' });
    } finally {
      setAccessSaving(false);
    }
  }

  async function handleRevokeRoomAccess(userId: number) {
    if (!accessModalRoom) return;
    try {
      await apiFetch(`/api/accommodation/rooms/${accessModalRoom.id}/access/${userId}`, { method: 'DELETE' });
      setRoomAccessList((prev) => prev.filter((r) => r.user_id !== userId));
      setAlert({ type: 'success', message: 'Room access revoked.' });
    } catch (err) {
      setAlert({ type: 'error', message: err instanceof Error ? err.message : 'Failed to revoke access.' });
    }
  }

  async function handleArchiveRoom() {
    if (!deleteRoomTarget) return;
    setDeletingBusy(true);
    try {
      await apiFetch(`/api/accommodation/rooms/${deleteRoomTarget.id}`, { method: 'DELETE' });
      setAlert({ type: 'success', message: `Room ${deleteRoomTarget.room_code} archived.` });
      setDeleteRoomTarget(null);
      await loadRooms();
    } catch (err) {
      setAlert({ type: 'error', message: err instanceof Error ? err.message : 'Failed to archive room.' });
    } finally {
      setDeletingBusy(false);
    }
  }

  // =========================================================================
  // RENT REGISTER HANDLERS
  // =========================================================================
  function openCreateRent(prefillRoomId?: number) {
    const selectedRoom = rooms.find((r) => r.id === prefillRoomId) || rooms[0];
    const m = Number(rentMonthFilter) || nowDate.getMonth() + 1;
    const y = Number(rentYearFilter) || nowDate.getFullYear();
    const dueDay = selectedRoom ? selectedRoom.rent_due_day || 5 : 5;
    const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const defaultDue = `${y}-${String(m).padStart(2, '0')}-${String(Math.min(dueDay, daysInMonth)).padStart(2, '0')}`;

    setEditingRent(null);
    setRentDuplicatePrompt(false);
    setRentReceiptFile(null);
    setRentForm({
      room_id: selectedRoom ? String(selectedRoom.id) : '',
      rent_month: String(m),
      rent_year: String(y),
      monthly_rent: selectedRoom ? String(selectedRoom.monthly_rent || 0) : '',
      due_date: defaultDue,
      amount_paid: '0',
      payment_date: '',
      payment_method: 'UPI',
      landlord_name: selectedRoom?.landlord_name || '',
      landlord_contact: selectedRoom?.landlord_contact || '',
      remarks: '',
      allow_duplicate_authorized: false,
      duplicate_auth_reason: '',
    });
    setRentModalOpen(true);
  }

  function openEditRent(rec: RentRecord) {
    setEditingRent(rec);
    setRentDuplicatePrompt(false);
    setRentReceiptFile(null);
    setRentForm({
      room_id: String(rec.room_id),
      rent_month: String(rec.rent_month),
      rent_year: String(rec.rent_year),
      monthly_rent: String(rec.monthly_rent),
      due_date: rec.due_date,
      amount_paid: String(rec.amount_paid),
      payment_date: rec.payment_date || '',
      payment_method: rec.payment_method || 'UPI',
      landlord_name: rec.landlord_name || '',
      landlord_contact: rec.landlord_contact || '',
      remarks: rec.remarks || '',
      allow_duplicate_authorized: false,
      duplicate_auth_reason: '',
    });
    setRentModalOpen(true);
  }

  function handleRentRoomSelect(roomIdStr: string) {
    const rm = rooms.find((r) => String(r.id) === roomIdStr);
    const m = Number(rentForm.rent_month) || nowDate.getMonth() + 1;
    const y = Number(rentForm.rent_year) || nowDate.getFullYear();
    const dueDay = rm ? rm.rent_due_day || 5 : 5;
    const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const defaultDue = `${y}-${String(m).padStart(2, '0')}-${String(Math.min(dueDay, daysInMonth)).padStart(2, '0')}`;
    setRentDuplicatePrompt(false);
    setRentForm((prev) => ({
      ...prev,
      room_id: roomIdStr,
      monthly_rent: rm ? String(rm.monthly_rent || 0) : prev.monthly_rent,
      due_date: defaultDue,
      landlord_name: rm?.landlord_name || prev.landlord_name,
      landlord_contact: rm?.landlord_contact || prev.landlord_contact,
      allow_duplicate_authorized: false,
      duplicate_auth_reason: '',
    }));
  }

  async function handleSaveRent(e: React.FormEvent) {
    e.preventDefault();
    setRentSaving(true);
    try {
      const fd = new FormData();
      fd.append('room_id', rentForm.room_id);
      fd.append('rent_month', rentForm.rent_month);
      fd.append('rent_year', rentForm.rent_year);
      fd.append('monthly_rent', rentForm.monthly_rent || '0');
      fd.append('due_date', rentForm.due_date);
      fd.append('amount_paid', rentForm.amount_paid || '0');
      if (rentForm.payment_date) fd.append('payment_date', rentForm.payment_date);
      fd.append('payment_method', rentForm.payment_method);
      fd.append('landlord_name', rentForm.landlord_name.trim());
      fd.append('landlord_contact', rentForm.landlord_contact.trim());
      fd.append('remarks', rentForm.remarks.trim());
      if (rentForm.allow_duplicate_authorized) {
        fd.append('allow_duplicate_authorized', 'true');
        fd.append('duplicate_auth_reason', rentForm.duplicate_auth_reason.trim());
      }
      if (rentReceiptFile) fd.append('receipt', rentReceiptFile);

      if (editingRent) {
        await apiFetch(`/api/accommodation/rent/${editingRent.id}`, {
          method: 'PUT',
          body: fd,
          isFormData: true,
        });
        setAlert({ type: 'success', message: 'Rent record updated successfully.' });
      } else {
        await apiFetch('/api/accommodation/rent', {
          method: 'POST',
          body: fd,
          isFormData: true,
        });
        setAlert({ type: 'success', message: 'Monthly rent entry recorded successfully.' });
      }
      setRentModalOpen(false);
      await loadRent();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save rent record.';
      if (!editingRent && msg.toLowerCase().includes('already exists')) {
        setRentDuplicatePrompt(true);
      }
      setAlert({ type: 'error', message: msg });
    } finally {
      setRentSaving(false);
    }
  }

  function openPayModal(rec: RentRecord) {
    setPayModalRent(rec);
    setPayReceiptFile(null);
    setPayForm({
      amount: String(rec.balance_due),
      payment_date: TODAY_ISO(),
      payment_method: rec.payment_method || 'UPI',
      reference_no: '',
      remarks: '',
    });
  }

  async function handleRecordRentPayment(e: React.FormEvent) {
    e.preventDefault();
    if (!payModalRent) return;
    setPaySaving(true);
    try {
      const fd = new FormData();
      fd.append('amount', payForm.amount);
      fd.append('payment_date', payForm.payment_date);
      fd.append('payment_method', payForm.payment_method);
      fd.append('reference_no', payForm.reference_no.trim());
      fd.append('remarks', payForm.remarks.trim());
      if (payReceiptFile) fd.append('receipt', payReceiptFile);

      await apiFetch(`/api/accommodation/rent/${payModalRent.id}/payments`, {
        method: 'POST',
        body: fd,
        isFormData: true,
      });
      setAlert({ type: 'success', message: `Payment recorded for Room ${payModalRent.room_code}.` });
      setPayModalRent(null);
      await loadRent();
    } catch (err) {
      setAlert({ type: 'error', message: err instanceof Error ? err.message : 'Failed to record payment.' });
    } finally {
      setPaySaving(false);
    }
  }

  async function openPaymentHistory(rec: RentRecord) {
    setPayHistoryRent(rec);
    setPayHistoryLoading(true);
    try {
      const res = await apiFetch<{ payments: RentPaymentRow[] }>(
        `/api/accommodation/rent/${rec.id}/payments`,
        { skipActiveWorkOrder: true }
      );
      setPayHistoryRows(res.payments || []);
    } catch (err) {
      setAlert({ type: 'error', message: err instanceof Error ? err.message : 'Failed to load payment history.' });
    } finally {
      setPayHistoryLoading(false);
    }
  }

  async function handleArchiveRent() {
    if (!deleteRentTarget) return;
    setDeletingBusy(true);
    try {
      await apiFetch(`/api/accommodation/rent/${deleteRentTarget.id}`, { method: 'DELETE' });
      setAlert({ type: 'success', message: 'Rent record archived.' });
      setDeleteRentTarget(null);
      await loadRent();
    } catch (err) {
      setAlert({ type: 'error', message: err instanceof Error ? err.message : 'Failed to archive rent record.' });
    } finally {
      setDeletingBusy(false);
    }
  }

  // =========================================================================
  // KITCHEN INVENTORY HANDLERS
  // =========================================================================
  function openCreateKitchenItem() {
    setEditingKitchenItem(null);
    setKitchenItemForm({
      location_id: locations[0] ? String(locations[0].id) : '',
      room_id: '',
      item_name: '',
      category: 'Rice & Grains',
      unit: 'kg',
      opening_stock: '0',
      min_stock_level: '5',
      last_unit_price: '0',
      default_supplier: '',
      notes: '',
    });
    setKitchenItemModalOpen(true);
  }

  function openEditKitchenItem(item: KitchenItem) {
    setEditingKitchenItem(item);
    setKitchenItemForm({
      location_id: String(item.location_id),
      room_id: item.room_id ? String(item.room_id) : '',
      item_name: item.item_name,
      category: item.category,
      unit: item.unit,
      opening_stock: String(item.opening_stock),
      min_stock_level: String(item.min_stock_level),
      last_unit_price: String(item.last_unit_price),
      default_supplier: item.default_supplier || '',
      notes: item.notes || '',
    });
    setKitchenItemModalOpen(true);
  }

  async function handleSaveKitchenItem(e: React.FormEvent) {
    e.preventDefault();
    setKitchenItemSaving(true);
    try {
      const payload = {
        location_id: Number(kitchenItemForm.location_id),
        room_id: kitchenItemForm.room_id ? Number(kitchenItemForm.room_id) : null,
        item_name: kitchenItemForm.item_name.trim(),
        category: kitchenItemForm.category,
        unit: kitchenItemForm.unit,
        opening_stock: Number(kitchenItemForm.opening_stock || 0),
        min_stock_level: Number(kitchenItemForm.min_stock_level || 0),
        last_unit_price: Number(kitchenItemForm.last_unit_price || 0),
        default_supplier: kitchenItemForm.default_supplier.trim(),
        notes: kitchenItemForm.notes.trim(),
      };
      if (editingKitchenItem) {
        await apiFetch(`/api/accommodation/kitchen/items/${editingKitchenItem.id}`, {
          method: 'PUT',
          body: payload,
        });
        setAlert({ type: 'success', message: `Kitchen item "${payload.item_name}" updated.` });
      } else {
        await apiFetch('/api/accommodation/kitchen/items', { method: 'POST', body: payload });
        setAlert({ type: 'success', message: `Kitchen item "${payload.item_name}" added.` });
      }
      setKitchenItemModalOpen(false);
      await loadKitchen();
    } catch (err) {
      setAlert({ type: 'error', message: err instanceof Error ? err.message : 'Failed to save kitchen item.' });
    } finally {
      setKitchenItemSaving(false);
    }
  }

  function openKitchenTxModal(item: KitchenItem, txType: 'Purchase' | 'Consumption' | 'Adjustment') {
    setKitchenTxTarget({ item, tx_type: txType });
    setKitchenTxFile(null);
    setKitchenTxForm({
      tx_date: TODAY_ISO(),
      quantity: '',
      unit_price: txType === 'Purchase' ? String(item.last_unit_price || '') : '0',
      total_cost: '',
      supplier: item.default_supplier || '',
      remarks: '',
    });
  }

  async function handleSaveKitchenTx(e: React.FormEvent) {
    e.preventDefault();
    if (!kitchenTxTarget) return;
    setKitchenTxSaving(true);
    try {
      const fd = new FormData();
      fd.append('item_id', String(kitchenTxTarget.item.id));
      fd.append('tx_type', kitchenTxTarget.tx_type);
      fd.append('tx_date', kitchenTxForm.tx_date);
      fd.append('quantity', kitchenTxForm.quantity);
      if (kitchenTxTarget.tx_type === 'Purchase') {
        fd.append('unit_price', kitchenTxForm.unit_price || '0');
        if (kitchenTxForm.total_cost !== '') fd.append('total_cost', kitchenTxForm.total_cost);
        fd.append('supplier', kitchenTxForm.supplier.trim());
      }
      fd.append('remarks', kitchenTxForm.remarks.trim());
      if (kitchenTxFile) fd.append('bill', kitchenTxFile);

      await apiFetch('/api/accommodation/kitchen/transactions', {
        method: 'POST',
        body: fd,
        isFormData: true,
      });
      setAlert({
        type: 'success',
        message: `${kitchenTxTarget.tx_type} recorded for ${kitchenTxTarget.item.item_name}.`,
      });
      setKitchenTxTarget(null);
      await loadKitchen();
    } catch (err) {
      setAlert({ type: 'error', message: err instanceof Error ? err.message : 'Failed to record stock movement.' });
    } finally {
      setKitchenTxSaving(false);
    }
  }

  async function openKitchenHistory(item?: KitchenItem) {
    setKitchenHistoryTitle(item ? `Stock History — ${item.item_name} (${item.location_name})` : 'All Kitchen Stock Movements');
    setKitchenHistoryOpen(true);
    setKitchenTxLoading(true);
    try {
      const params = new URLSearchParams();
      if (item) params.set('item_id', String(item.id));
      else if (kitchenLocFilter) params.set('location_id', kitchenLocFilter);
      const qs = params.toString();
      const res = await apiFetch<{ transactions: KitchenTx[] }>(
        `/api/accommodation/kitchen/transactions${qs ? `?${qs}` : ''}`,
        { skipActiveWorkOrder: true }
      );
      setKitchenTransactions(res.transactions || []);
    } catch (err) {
      setAlert({ type: 'error', message: err instanceof Error ? err.message : 'Failed to load stock history.' });
    } finally {
      setKitchenTxLoading(false);
    }
  }

  async function handleArchiveKitchenItem() {
    if (!deleteKitchenTarget) return;
    setDeletingBusy(true);
    try {
      await apiFetch(`/api/accommodation/kitchen/items/${deleteKitchenTarget.id}`, { method: 'DELETE' });
      setAlert({ type: 'success', message: `Kitchen item "${deleteKitchenTarget.item_name}" archived.` });
      setDeleteKitchenTarget(null);
      await loadKitchen();
    } catch (err) {
      setAlert({ type: 'error', message: err instanceof Error ? err.message : 'Failed to archive kitchen item.' });
    } finally {
      setDeletingBusy(false);
    }
  }

  // =========================================================================
  // LPG CYLINDER HANDLERS
  // =========================================================================
  function openCreateCylinder() {
    setCylReceiptFile(null);
    setCylForm({
      location_id: locations[0] ? String(locations[0].id) : '',
      room_id: '',
      cylinder_type: '14.2 kg Domestic',
      cylinder_number: '',
      full_count: '2',
      in_use_count: '1',
      empty_count: '0',
      refill_pending_count: '0',
      min_full_alert: '2',
      last_refill_date: TODAY_ISO(),
      last_cost: '0',
      supplier: '',
      notes: '',
    });
    setCylModalOpen(true);
  }

  async function handleSaveCylinder(e: React.FormEvent) {
    e.preventDefault();
    setCylSaving(true);
    try {
      const fd = new FormData();
      fd.append('location_id', cylForm.location_id);
      if (cylForm.room_id) fd.append('room_id', cylForm.room_id);
      fd.append('cylinder_type', cylForm.cylinder_type);
      fd.append('cylinder_number', cylForm.cylinder_number.trim());
      fd.append('full_count', cylForm.full_count || '0');
      fd.append('in_use_count', cylForm.in_use_count || '0');
      fd.append('empty_count', cylForm.empty_count || '0');
      fd.append('refill_pending_count', cylForm.refill_pending_count || '0');
      fd.append('min_full_alert', cylForm.min_full_alert || '2');
      fd.append('last_refill_date', cylForm.last_refill_date);
      fd.append('last_cost', cylForm.last_cost || '0');
      fd.append('supplier', cylForm.supplier.trim());
      fd.append('notes', cylForm.notes.trim());
      if (cylReceiptFile) fd.append('receipt', cylReceiptFile);

      await apiFetch('/api/accommodation/cylinders', {
        method: 'POST',
        body: fd,
        isFormData: true,
      });
      setAlert({ type: 'success', message: 'LPG cylinder register added.' });
      setCylModalOpen(false);
      await loadCylinders();
    } catch (err) {
      setAlert({ type: 'error', message: err instanceof Error ? err.message : 'Failed to add LPG register.' });
    } finally {
      setCylSaving(false);
    }
  }

  function openCylActionModal(cyl: CylinderRecord, actionType: string) {
    setCylActionTarget({ cylinder: cyl, action_type: actionType });
    setCylActionFile(null);
    setCylActionForm({
      action_type: actionType,
      action_date: TODAY_ISO(),
      quantity: '1',
      cylinder_number: cyl.cylinder_number || '',
      unit_cost: String(cyl.last_cost || 0),
      total_cost: '',
      supplier: cyl.supplier || '',
      remarks: '',
      full_count: String(cyl.full_count),
      in_use_count: String(cyl.in_use_count),
      empty_count: String(cyl.empty_count),
      refill_pending_count: String(cyl.refill_pending_count),
    });
  }

  async function handleSaveCylAction(e: React.FormEvent) {
    e.preventDefault();
    if (!cylActionTarget) return;
    setCylActionSaving(true);
    try {
      const fd = new FormData();
      fd.append('action_type', cylActionForm.action_type);
      fd.append('action_date', cylActionForm.action_date);
      fd.append('quantity', cylActionForm.quantity || '1');
      fd.append('cylinder_number', cylActionForm.cylinder_number.trim());
      if (cylActionForm.action_type === 'New Full Purchase' || cylActionForm.action_type === 'Refill Received') {
        fd.append('unit_cost', cylActionForm.unit_cost || '0');
        if (cylActionForm.total_cost !== '') fd.append('total_cost', cylActionForm.total_cost);
        fd.append('supplier', cylActionForm.supplier.trim());
      }
      if (cylActionForm.action_type === 'Return/Adjustment') {
        fd.append('full_count', cylActionForm.full_count);
        fd.append('in_use_count', cylActionForm.in_use_count);
        fd.append('empty_count', cylActionForm.empty_count);
        fd.append('refill_pending_count', cylActionForm.refill_pending_count);
      }
      fd.append('remarks', cylActionForm.remarks.trim());
      if (cylActionFile) fd.append('receipt', cylActionFile);

      await apiFetch(`/api/accommodation/cylinders/${cylActionTarget.cylinder.id}/action`, {
        method: 'POST',
        body: fd,
        isFormData: true,
      });
      setAlert({ type: 'success', message: `${cylActionForm.action_type} recorded.` });
      setCylActionTarget(null);
      await loadCylinders();
    } catch (err) {
      setAlert({ type: 'error', message: err instanceof Error ? err.message : 'Failed to update LPG status.' });
    } finally {
      setCylActionSaving(false);
    }
  }

  async function openCylLogs(cyl?: CylinderRecord) {
    setCylLogsTitle(cyl ? `LPG Logs — ${cyl.cylinder_type} (${cyl.location_name})` : 'All LPG Refill & Consumption Logs');
    setCylLogsOpen(true);
    setCylLogsLoading(true);
    try {
      const params = new URLSearchParams();
      if (cyl) params.set('cylinder_id', String(cyl.id));
      else if (cylLocFilter) params.set('location_id', cylLocFilter);
      const qs = params.toString();
      const res = await apiFetch<{ logs: CylinderLog[] }>(
        `/api/accommodation/cylinders/logs${qs ? `?${qs}` : ''}`,
        { skipActiveWorkOrder: true }
      );
      setCylLogs(res.logs || []);
    } catch (err) {
      setAlert({ type: 'error', message: err instanceof Error ? err.message : 'Failed to load LPG history.' });
    } finally {
      setCylLogsLoading(false);
    }
  }

  async function handleArchiveCylinder() {
    if (!deleteCylTarget) return;
    setDeletingBusy(true);
    try {
      await apiFetch(`/api/accommodation/cylinders/${deleteCylTarget.id}`, { method: 'DELETE' });
      setAlert({ type: 'success', message: 'LPG cylinder register archived.' });
      setDeleteCylTarget(null);
      await loadCylinders();
    } catch (err) {
      setAlert({ type: 'error', message: err instanceof Error ? err.message : 'Failed to archive register.' });
    } finally {
      setDeletingBusy(false);
    }
  }

  // =========================================================================
  // EXPORTS (Excel .xlsx, PDF .pdf, CSV)
  // =========================================================================
  async function exportRoomsWorkerList(format: ExportFormat, sourceRows?: ReportSummaryPayload['room_worker_rows']) {
    const rows: (string | number)[][] = [];
    if (sourceRows) {
      for (const r of sourceRows) {
        rows.push([
          r.location_name,
          r.room_code,
          r.room_name || '',
          r.room_address || '',
          r.work_order_number || 'General',
          r.staff_code || `W-${r.worker_id}`,
          r.worker_name,
          r.mobile || '',
          r.job_category || '',
          r.joining_date || '',
          r.bed_label || '',
          r.assigned_date || '',
        ]);
      }
    } else {
      for (const room of rooms) {
        if (room.workers.length === 0) {
          rows.push([
            room.location_name,
            room.room_code,
            room.room_name || '',
            room.address || '',
            room.work_order_number || 'General',
            '—',
            '(Vacant Room)',
            '',
            '',
            '',
            '',
            '',
          ]);
        } else {
          for (const w of room.workers) {
            rows.push([
              room.location_name,
              room.room_code,
              room.room_name || '',
              room.address || '',
              room.work_order_number || w.worker_work_order_number || 'General',
              w.staff_code || `W-${w.worker_id}`,
              w.worker_name,
              w.mobile || '',
              w.job_category || '',
              w.joining_date || '',
              w.bed_label || '',
              w.assigned_date || '',
            ]);
          }
        }
      }
    }

    await exportStructuredReport({
      format,
      filenameBase: `room-wise-worker-list-${TODAY_ISO()}`,
      title: 'Room-Wise Worker Accommodation List',
      subtitle: `Total Rooms: ${roomSummary.total_rooms || rooms.length} | Assigned Workers: ${rows.length}`,
      sheetName: 'Room Worker List',
      columns: [
        'Site / Location',
        'Room ID',
        'Room Name',
        'Address',
        'Work Order',
        'Worker ID',
        'Worker Name',
        'Mobile',
        'Job Category',
        'Joining Date',
        'Bed',
        'Assigned Date',
      ],
      rows,
    });
  }

  async function exportRentRegister(format: ExportFormat, recordsOverride?: RentRecord[], periodLabel?: string) {
    const list = recordsOverride || rentRecords;
    const rows = list.map((r) => [
      r.location_name,
      r.room_code,
      formatMonthYear(r.rent_month, r.rent_year),
      r.landlord_name || '',
      r.landlord_contact || '',
      Number(r.monthly_rent || 0),
      r.due_date || '',
      Number(r.amount_paid || 0),
      Number(r.balance_due || 0),
      r.status,
      r.payment_date || '',
      r.payment_method || '',
      r.remarks || '',
    ]);
    await exportStructuredReport({
      format,
      filenameBase: `room-rent-register-${periodLabel || `${rentYearFilter}-${rentMonthFilter || 'all'}`}`,
      title: 'Room Rent Register',
      subtitle: periodLabel ? `Period: ${periodLabel}` : `Month: ${rentMonthFilter ? MONTH_NAMES[Number(rentMonthFilter) - 1] : 'All'} ${rentYearFilter}`,
      sheetName: 'Rent Register',
      columns: [
        'Site / Location',
        'Room ID',
        'Period',
        'Landlord Name',
        'Landlord Contact',
        'Monthly Rent (INR)',
        'Due Date',
        'Amount Paid (INR)',
        'Balance Due (INR)',
        'Status',
        'Payment Date',
        'Payment Method',
        'Remarks',
      ],
      rows,
    });
  }

  async function exportKitchenInventory(format: ExportFormat, itemsOverride?: KitchenItem[]) {
    const list = itemsOverride || kitchenItems;
    const rows = list.map((i) => [
      i.location_name,
      i.room_code || 'Site Kitchen',
      i.item_name,
      i.category,
      i.unit,
      Number(i.opening_stock || 0),
      Number(i.purchased_qty || 0),
      Number(i.consumed_qty || 0),
      Number(i.current_stock || 0),
      Number(i.min_stock_level || 0),
      Number(i.current_stock || 0) <= Number(i.min_stock_level || 0) ? 'LOW STOCK' : 'OK',
      Number(i.last_unit_price || 0),
      i.default_supplier || '',
    ]);
    await exportStructuredReport({
      format,
      filenameBase: `kitchen-inventory-${TODAY_ISO()}`,
      title: 'Kitchen Inventory & Stock Register',
      subtitle: `Total Items: ${list.length} | Low Stock Items: ${list.filter((x) => Number(x.current_stock) <= Number(x.min_stock_level)).length}`,
      sheetName: 'Kitchen Stock',
      columns: [
        'Site / Location',
        'Kitchen / Room',
        'Item Name',
        'Category',
        'Unit',
        'Opening',
        'Purchased',
        'Consumed',
        'Current Stock',
        'Min Alert',
        'Stock Status',
        'Last Unit Price (INR)',
        'Supplier',
      ],
      rows,
    });
  }

  async function exportLpgRegister(format: ExportFormat, cylOverride?: CylinderRecord[]) {
    const list = cylOverride || cylinders;
    const rows = list.map((c) => [
      c.location_name,
      c.room_code || 'Site Kitchen',
      c.cylinder_type,
      c.cylinder_number || '',
      Number(c.full_count || 0),
      Number(c.in_use_count || 0),
      Number(c.empty_count || 0),
      Number(c.refill_pending_count || 0),
      Number(c.full_count || 0) + Number(c.in_use_count || 0) + Number(c.empty_count || 0) + Number(c.refill_pending_count || 0),
      Number(c.min_full_alert || 0),
      Number(c.full_count || 0) <= Number(c.min_full_alert || 0) ? 'LOW FULL' : 'OK',
      c.last_refill_date || '',
      Number(c.last_cost || 0),
      c.supplier || '',
    ]);
    await exportStructuredReport({
      format,
      filenameBase: `lpg-cylinder-register-${TODAY_ISO()}`,
      title: 'LPG Gas Cylinder Register (Full / In-Use / Empty / Refill Pending)',
      subtitle: `Total Registers: ${list.length} | Note: Empty cylinders are tracked separately and never counted as Full`,
      sheetName: 'LPG Cylinders',
      columns: [
        'Site / Location',
        'Kitchen / Room',
        'Cylinder Type',
        'Cylinder No',
        'Full',
        'In-Use',
        'Empty',
        'Refill Pending',
        'Total',
        'Min Full Alert',
        'Alert Status',
        'Last Refill Date',
        'Last Cost (INR)',
        'Supplier',
      ],
      rows,
    });
  }

  async function handleFileAccess(fileId: string, fileName: string, mode: 'view' | 'download') {
    try {
      await downloadPrivateFile(fileId, fileName || 'receipt', mode);
    } catch (err) {
      setAlert({ type: 'error', message: err instanceof Error ? err.message : 'Unable to open receipt/bill.' });
    }
  }

  // Workers filtered for assignment modal
  const filteredWorkersForAssign = useMemo(() => {
    const q = assignWorkerSearch.trim().toLowerCase();
    return workers.filter((w) => {
      if (!q) return true;
      return (
        w.name.toLowerCase().includes(q) ||
        (w.staff_code || '').toLowerCase().includes(q) ||
        (w.mobile || '').toLowerCase().includes(q) ||
        (w.work_type || '').toLowerCase().includes(q)
      );
    });
  }, [workers, assignWorkerSearch]);

  const TABS: Array<{ id: AccommodationTab; label: string; icon: React.ReactNode }> = [
    { id: 'rooms', label: 'Rooms & Workers', icon: <BedDouble className="w-4 h-4" /> },
    { id: 'rent', label: 'Rent Register', icon: <Receipt className="w-4 h-4" /> },
    { id: 'kitchen', label: 'Kitchen Stock', icon: <UtensilsCrossed className="w-4 h-4" /> },
    { id: 'cylinders', label: 'LPG Cylinders', icon: <Flame className="w-4 h-4" /> },
    { id: 'reports', label: 'Reports', icon: <BarChart3 className="w-4 h-4" /> },
  ];

  const yearsList = [
    nowDate.getFullYear() - 1,
    nowDate.getFullYear(),
    nowDate.getFullYear() + 1,
  ];

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Accommodation & Kitchen Management"
        subtitle="Manage worker rooms, monthly rent register, site kitchen stock, and LPG cylinders with full audit trail."
        actions={
          <button
            type="button"
            onClick={() => {
              void loadMeta();
              if (activeTab === 'rooms') void loadRooms();
              else if (activeTab === 'rent') void loadRent();
              else if (activeTab === 'kitchen') void loadKitchen();
              else if (activeTab === 'cylinders') void loadCylinders();
              else void loadReports();
            }}
            className={secondaryBtnCls}
          >
            <RefreshCw className="w-4 h-4" />
            Refresh
          </button>
        }
      />

      {alert && (
        <InlineAlert
          type={alert.type}
          message={alert.message}
          onDismiss={() => setAlert(null)}
        />
      )}

      {/* 5-Tab Bar */}
      <div className="border-b border-slate-200 overflow-x-auto">
        <div className="flex items-center gap-1 min-w-max">
          {TABS.map((t) => {
            const isActive = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => switchTab(t.id)}
                className={`inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors whitespace-nowrap ${
                  isActive
                    ? 'border-[#0B4EA2] text-[#0B4EA2] bg-[#0B4EA2]/5'
                    : 'border-transparent text-slate-600 hover:text-slate-900 hover:bg-slate-50'
                }`}
              >
                {t.icon}
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* =================================================================== */}
      {/* TAB 1: ROOMS & WORKERS                                              */}
      {/* =================================================================== */}
      {activeTab === 'rooms' && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <StatCell
              label="Total Rooms"
              value={roomSummary.total_rooms}
              subtext={`${roomSummary.active_rooms} Active · ${roomSummary.vacant_rooms} Vacant`}
            />
            <StatCell
              label="Total Persons in Rooms"
              value={roomSummary.total_persons ?? roomSummary.total_workers}
              subtext={`Labour: ${roomSummary.total_labour ?? roomSummary.total_workers} · Staff/Other: ${roomSummary.total_staff ?? 0}`}
              tone="positive"
            />
            <StatCell
              label="Occupied / Total Beds"
              value={`${roomSummary.occupied_beds} / ${roomSummary.total_capacity}`}
              subtext={`${roomSummary.total_capacity > 0 ? Math.round((roomSummary.occupied_beds / roomSummary.total_capacity) * 100) : 0}% occupancy`}
            />
            <StatCell
              label="Available Beds"
              value={roomSummary.available_beds}
              subtext={`${roomSummary.vacant_rooms} vacant room(s)`}
              tone={roomSummary.available_beds === 0 && roomSummary.total_rooms > 0 ? 'warning' : 'default'}
            />
          </div>

          {/* Filters & Actions */}
          <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-end justify-between gap-3">
            <div className="flex flex-wrap items-end gap-3 flex-1 min-w-[260px]">
              <div className="w-48">
                <label className={labelCls}>Site / Location</label>
                <select
                  value={roomLocFilter}
                  onChange={(e) => setRoomLocFilter(e.target.value)}
                  className={inputCls}
                >
                  <option value="">All Sites</option>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="w-40">
                <label className={labelCls}>Room Status</label>
                <select
                  value={roomStatusFilter}
                  onChange={(e) => setRoomStatusFilter(e.target.value)}
                  className={inputCls}
                >
                  <option value="">All Statuses</option>
                  <option value="Active">Active</option>
                  <option value="Maintenance">Maintenance</option>
                  <option value="Inactive">Inactive</option>
                </select>
              </div>
              <div className="flex-1 min-w-[200px]">
                <label className={labelCls}>Search Room / Worker / Landlord</label>
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                  <input
                    type="text"
                    value={roomSearch}
                    onChange={(e) => setRoomSearch(e.target.value)}
                    placeholder="Room ID, worker name, Worker ID, mobile..."
                    className={`${inputCls} pl-9`}
                  />
                </div>
              </div>
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 pb-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={roomVacantOnly}
                  onChange={(e) => setRoomVacantOnly(e.target.checked)}
                  className="rounded border-slate-300 text-[#0B4EA2]"
                />
                Vacant rooms only
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={() => void openTransferHistory()} className={secondaryBtnCls}>
                <History className="w-4 h-4" />
                Transfer History
              </button>
              {perms.can_export && (
                <ReportExportMenu
                  label="Export List"
                  reportLabel="Room-Wise Worker List"
                  onExport={(fmt) => exportRoomsWorkerList(fmt)}
                />
              )}
              {perms.can_manage_rooms && (
                <button type="button" onClick={openCreateRoom} className={primaryBtnCls}>
                  <Plus className="w-4 h-4" />
                  Add Room
                </button>
              )}
            </div>
          </div>

          {/* Room Cards */}
          {roomsLoading ? (
            <div className="bg-white border border-slate-200 rounded-lg p-10 text-center text-sm text-slate-500">
              Loading rooms and worker assignments...
            </div>
          ) : rooms.length === 0 ? (
            <EmptyState
              title="No accommodation rooms found"
              description="Create worker rooms by site and assign existing workers using their Worker ID."
              actionLabel={perms.can_manage_rooms ? 'Create First Room' : undefined}
              onAction={perms.can_manage_rooms ? openCreateRoom : undefined}
            />
          ) : (
            <div className="space-y-4">
              {rooms.map((room) => {
                const pct = room.capacity > 0 ? Math.min(100, Math.round((room.occupied_beds / room.capacity) * 100)) : 0;
                return (
                  <div key={room.id} className="bg-white border border-slate-200 rounded-lg overflow-hidden shadow-xs">
                    {/* Room Header */}
                    <div className="px-5 py-4 bg-slate-50/80 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <span className="inline-flex items-center gap-1.5 text-sm font-bold text-[#0B4EA2]">
                            <Home className="w-4 h-4" />
                            {room.room_code}
                          </span>
                          {room.room_name && (
                            <span className="text-sm font-semibold text-slate-900">— {room.room_name}</span>
                          )}
                          <StatusText status={room.status} />
                          {room.is_vacant && room.status === 'Active' && (
                            <span className="text-[11px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded">
                              Vacant
                            </span>
                          )}
                          {room.work_order_number && (
                            <span className="text-[11px] font-mono text-slate-600 bg-white border border-slate-200 px-2 py-0.5 rounded">
                              WO: {room.work_order_number}
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-600 flex flex-wrap items-center gap-x-4 gap-y-1">
                          <span className="inline-flex items-center gap-1">
                            <Building2 className="w-3.5 h-3.5 text-slate-400" />
                            <strong className="font-medium text-slate-800">{room.location_name}</strong>
                          </span>
                          {room.address && <span>Address: {room.address}</span>}
                          <span>
                            Monthly Rent:{' '}
                            <strong className="font-mono text-slate-800">{formatINR(room.monthly_rent)}</strong> (Due Day{' '}
                            {room.rent_due_day})
                          </span>
                          {room.landlord_name && (
                            <span>
                              Landlord: <strong className="font-medium text-slate-800">{room.landlord_name}</strong>
                              {room.landlord_contact ? ` (${room.landlord_contact})` : ''}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {/* Capacity Progress */}
                        <div className="mr-2 min-w-[140px]">
                          <div className="flex items-center justify-between text-[11px] text-slate-600 mb-1">
                            <span>Beds Occupied</span>
                            <span className="font-mono font-semibold text-slate-900">
                              {room.occupied_beds}/{room.capacity} ({room.available_beds} free)
                            </span>
                          </div>
                          <div className="h-2 bg-slate-200 rounded-full overflow-hidden">
                            <div
                              className={`h-full transition-all ${
                                pct >= 100 ? 'bg-red-600' : pct >= 75 ? 'bg-amber-500' : 'bg-[#0B4EA2]'
                              }`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>

                        {perms.can_manage_rooms && room.status === 'Active' && room.available_beds > 0 && (
                          <button
                            type="button"
                            onClick={() => openAssignModal(room)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#0B4EA2] hover:bg-[#083B7D] rounded-md whitespace-nowrap"
                          >
                            <UserPlus className="w-3.5 h-3.5" />
                            Assign Worker
                          </button>
                        )}
                        {perms.can_manage_rooms && (
                          <button
                            type="button"
                            onClick={() => openEditRoom(room)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            Edit
                          </button>
                        )}
                        {perms.is_admin && (
                          <button
                            type="button"
                            onClick={() => void openRoomAccessModal(room)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap"
                            title="Assign staff/supervisor access to this room"
                          >
                            <Shield className="w-3.5 h-3.5 text-[#0B4EA2]" />
                            Access
                          </button>
                        )}
                        {perms.is_admin && room.occupied_beds === 0 && (
                          <button
                            type="button"
                            onClick={() => setDeleteRoomTarget(room)}
                            className={dangerBtnCls}
                            title="Archive empty room"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Assigned Workers Table */}
                    {room.workers.length === 0 ? (
                      <div className="px-5 py-4 text-xs text-slate-500 flex items-center justify-between">
                        <span>No workers currently assigned to this room ({room.available_beds} beds available).</span>
                        <span className="text-[11px] text-slate-400">
                          Updated by {room.updated_by_name || room.created_by_name || 'Admin'}
                        </span>
                      </div>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-left border-collapse">
                          <thead>
                            <tr className="border-b border-slate-200 bg-slate-50/40 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                              <th className="py-2.5 px-4">Worker Name</th>
                              <th className="py-2.5 px-3">Worker ID</th>
                              <th className="py-2.5 px-3">Mobile</th>
                              <th className="py-2.5 px-3">Job Category</th>
                              <th className="py-2.5 px-3">Joining Date</th>
                              <th className="py-2.5 px-3">Room / Bed</th>
                              <th className="py-2.5 px-3">Assigned On</th>
                              {perms.can_manage_rooms && <th className="py-2.5 px-4 text-right">Actions</th>}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 text-xs">
                            {room.workers.map((w) => (
                              <tr key={w.assignment_id} className="hover:bg-slate-50/70">
                                <td className="py-2.5 px-4 font-semibold text-slate-900">{w.worker_name}</td>
                                <td className="py-2.5 px-3 font-mono text-slate-700">{w.staff_code || `W-${w.worker_id}`}</td>
                                <td className="py-2.5 px-3 font-mono text-slate-600">{w.mobile || '—'}</td>
                                <td className="py-2.5 px-3 text-slate-700">{w.job_category || 'Manpower'}</td>
                                <td className="py-2.5 px-3 font-mono text-slate-600">{w.joining_date || '—'}</td>
                                <td className="py-2.5 px-3 text-slate-700">
                                  {room.room_code}
                                  {w.bed_label ? ` · ${w.bed_label}` : ''}
                                </td>
                                <td className="py-2.5 px-3 font-mono text-slate-600">{w.assigned_date || '—'}</td>
                                {perms.can_manage_rooms && (
                                  <td className="py-2.5 px-4 text-right whitespace-nowrap space-x-2">
                                    <button
                                      type="button"
                                      onClick={() => openTransferModal(room, w)}
                                      className="inline-flex items-center gap-1 text-[#0B4EA2] hover:text-[#083B7D] font-medium"
                                    >
                                      <ArrowRightLeft className="w-3.5 h-3.5" />
                                      Transfer
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => openVacateModal(room, w)}
                                      className="inline-flex items-center gap-1 text-red-700 hover:text-red-900 font-medium"
                                    >
                                      <UserMinus className="w-3.5 h-3.5" />
                                      Vacate
                                    </button>
                                  </td>
                                )}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                        <div className="px-4 py-2 bg-slate-50/50 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-400">
                          <span>{room.notes ? `Note: ${room.notes}` : ''}</span>
                          <span>Last updated by {room.updated_by_name || room.created_by_name || 'Admin'}</span>
                        </div>
                      </div>
                    )}

                    {/* Room-Wise Manual Persons (Owner Staff, Kitchen Staff, Helper, Labour) & Room LPG/Kitchen Inventory */}
                    <RoomPeopleAndInventorySection
                      room={room}
                      allRooms={rooms}
                      canManageRooms={perms.can_manage_rooms}
                      canManageInventory={
                        perms.can_manage_cylinders || perms.can_manage_kitchen || perms.can_manage_rooms
                      }
                      canExport={perms.can_export}
                      onReloadRooms={loadRooms}
                      onNotify={(type, message) => setAlert({ type, message })}
                    />
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 2: ROOM RENT REGISTER                                           */}
      {/* =================================================================== */}
      {activeTab === 'rent' && (
        <div className="space-y-5">
          {/* Overdue & Upcoming Rent Reminders */}
          {rentReminders.length > 0 && (
            <div className="bg-amber-50/80 border border-amber-200 rounded-lg p-4 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-amber-900">
                  <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
                  <span>
                    Rent Payment Reminders: {rentSummary.overdue_count} Overdue · {rentSummary.upcoming_count} Due Within 7 Days
                  </span>
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
                {rentReminders.slice(0, 6).map((rem) => (
                  <div
                    key={rem.id}
                    className={`px-3 py-2 rounded-md border text-xs flex items-center justify-between gap-2 ${
                      rem.reminder_type === 'overdue'
                        ? 'bg-red-50 border-red-200 text-red-900'
                        : 'bg-white border-amber-200 text-amber-950'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-semibold truncate">
                        {rem.room_code} · {rem.location_name}
                      </div>
                      <div className="text-[11px] opacity-80">
                        {formatMonthYear(rem.rent_month, rem.rent_year)} · Due {rem.due_date}
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="font-mono font-bold">{formatINR(rem.balance_due)}</div>
                      <div className="text-[10px] uppercase font-semibold">
                        {rem.reminder_type === 'overdue' ? 'Overdue' : 'Upcoming'}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <StatCell
              label="Total Monthly Rent"
              value={formatINR(rentSummary.total_monthly_rent)}
              subtext={`${rentSummary.total_records} rent entry(ies)`}
            />
            <StatCell
              label="Amount Paid"
              value={formatINR(rentSummary.total_paid)}
              tone="positive"
            />
            <StatCell
              label="Pending / Partial Due"
              value={formatINR(rentSummary.total_pending)}
              tone={rentSummary.total_pending > 0 ? 'warning' : 'default'}
            />
            <StatCell
              label="Overdue Rent"
              value={formatINR(rentSummary.total_overdue)}
              subtext={`${rentSummary.overdue_count} overdue globally`}
              tone={rentSummary.total_overdue > 0 ? 'danger' : 'default'}
            />
          </div>

          {/* Filters & Actions */}
          <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-end justify-between gap-3">
            <div className="flex flex-wrap items-end gap-3 flex-1">
              <div className="w-36">
                <label className={labelCls}>Month</label>
                <select
                  value={rentMonthFilter}
                  onChange={(e) => setRentMonthFilter(e.target.value)}
                  className={inputCls}
                >
                  <option value="">All Months</option>
                  {MONTH_NAMES.map((m, idx) => (
                    <option key={m} value={idx + 1}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
              <div className="w-28">
                <label className={labelCls}>Year</label>
                <select
                  value={rentYearFilter}
                  onChange={(e) => setRentYearFilter(e.target.value)}
                  className={inputCls}
                >
                  <option value="">All</option>
                  {yearsList.map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </select>
              </div>
              <div className="w-44">
                <label className={labelCls}>Site / Location</label>
                <select
                  value={rentLocFilter}
                  onChange={(e) => setRentLocFilter(e.target.value)}
                  className={inputCls}
                >
                  <option value="">All Sites</option>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="w-40">
                <label className={labelCls}>Room</label>
                <select
                  value={rentRoomFilter}
                  onChange={(e) => setRentRoomFilter(e.target.value)}
                  className={inputCls}
                >
                  <option value="">All Rooms</option>
                  {rooms.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.room_code} ({r.location_name})
                    </option>
                  ))}
                </select>
              </div>
              <div className="w-36">
                <label className={labelCls}>Status</label>
                <select
                  value={rentStatusFilter}
                  onChange={(e) => setRentStatusFilter(e.target.value)}
                  className={inputCls}
                >
                  <option value="">All</option>
                  <option value="Paid">Paid</option>
                  <option value="Pending">Pending</option>
                  <option value="Partially Paid">Partially Paid</option>
                  <option value="Overdue">Overdue</option>
                </select>
              </div>
              <div className="flex-1 min-w-[160px]">
                <label className={labelCls}>Search</label>
                <input
                  type="text"
                  value={rentSearch}
                  onChange={(e) => setRentSearch(e.target.value)}
                  placeholder="Room, landlord, remarks..."
                  className={inputCls}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {perms.can_export && (
                <ReportExportMenu
                  label="Export Register"
                  reportLabel="Monthly Room Rent Register"
                  onExport={(fmt) => exportRentRegister(fmt)}
                />
              )}
              {perms.can_manage_rent && (
                <button type="button" onClick={() => openCreateRent()} className={primaryBtnCls}>
                  <Plus className="w-4 h-4" />
                  Record Monthly Rent
                </button>
              )}
            </div>
          </div>

          {/* Rent Table */}
          {rentLoading ? (
            <div className="bg-white border border-slate-200 rounded-lg p-10 text-center text-sm text-slate-500">
              Loading room rent register...
            </div>
          ) : rentRecords.length === 0 ? (
            <EmptyState
              title="No rent entries found for this filter"
              description="Record monthly rent bills, track landlord details, upload receipts, and log partial or full payments."
              actionLabel={perms.can_manage_rent ? 'Add Monthly Rent Entry' : undefined}
              onAction={perms.can_manage_rent ? () => openCreateRent() : undefined}
            />
          ) : (
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                      <th className="py-3 px-4">Room &amp; Site</th>
                      <th className="py-3 px-3">Period</th>
                      <th className="py-3 px-3">Landlord</th>
                      <th className="py-3 px-3 text-right">Monthly Rent</th>
                      <th className="py-3 px-3 text-right">Paid</th>
                      <th className="py-3 px-3 text-right">Balance</th>
                      <th className="py-3 px-3">Due / Paid Date</th>
                      <th className="py-3 px-3">Status</th>
                      <th className="py-3 px-3">Receipt</th>
                      <th className="py-3 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {rentRecords.map((rec) => (
                      <tr key={rec.id} className="hover:bg-slate-50/70">
                        <td className="py-3 px-4">
                          <div className="font-semibold text-slate-900">{rec.room_code}</div>
                          <div className="text-[11px] text-slate-500">{rec.location_name}</div>
                        </td>
                        <td className="py-3 px-3 font-medium text-slate-800 whitespace-nowrap">
                          {formatMonthYear(rec.rent_month, rec.rent_year)}
                          {rec.is_duplicate_authorized === 1 && (
                            <div className="text-[10px] text-amber-700 font-medium">Admin Auth Dup</div>
                          )}
                        </td>
                        <td className="py-3 px-3">
                          <div className="text-slate-800 font-medium">{rec.landlord_name || '—'}</div>
                          {rec.landlord_contact && (
                            <div className="text-[11px] font-mono text-slate-500">{rec.landlord_contact}</div>
                          )}
                        </td>
                        <td className="py-3 px-3 text-right font-mono font-semibold text-slate-900">
                          {formatINR(rec.monthly_rent)}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-emerald-700 font-medium">
                          {formatINR(rec.amount_paid)}
                        </td>
                        <td
                          className={`py-3 px-3 text-right font-mono font-semibold ${
                            rec.balance_due > 0 ? 'text-red-700' : 'text-slate-400'
                          }`}
                        >
                          {formatINR(rec.balance_due)}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <div className="font-mono text-slate-700">Due: {rec.due_date}</div>
                          {rec.payment_date && (
                            <div className="text-[11px] font-mono text-emerald-700">
                              Paid: {rec.payment_date} {rec.payment_method ? `(${rec.payment_method})` : ''}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-3">
                          <RentStatusBadge status={rec.status} />
                        </td>
                        <td className="py-3 px-3">
                          {rec.receipt_file_id ? (
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() =>
                                  void handleFileAccess(rec.receipt_file_id!, rec.receipt_file_name || 'rent-receipt', 'view')
                                }
                                className="inline-flex items-center gap-1 text-[#0B4EA2] hover:underline font-medium"
                              >
                                <Eye className="w-3.5 h-3.5" />
                                View
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  void handleFileAccess(
                                    rec.receipt_file_id!,
                                    rec.receipt_file_name || 'rent-receipt',
                                    'download'
                                  )
                                }
                                className="text-slate-500 hover:text-slate-900"
                                title="Download receipt"
                              >
                                <Download className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                          {perms.can_manage_rent && rec.balance_due > 0 && (
                            <button
                              type="button"
                              onClick={() => openPayModal(rec)}
                              className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded"
                            >
                              Pay
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void openPaymentHistory(rec)}
                            className="inline-flex items-center gap-1 text-slate-600 hover:text-slate-900 font-medium"
                            title="Payment history"
                          >
                            <History className="w-3.5 h-3.5" />
                            ({rec.payment_count || 0})
                          </button>
                          {perms.can_manage_rent && (
                            <button
                              type="button"
                              onClick={() => openEditRent(rec)}
                              className="text-[#0B4EA2] hover:underline font-medium"
                            >
                              Edit
                            </button>
                          )}
                          {perms.is_admin && (
                            <button
                              type="button"
                              onClick={() => setDeleteRentTarget(rec)}
                              className="text-red-700 hover:underline font-medium"
                            >
                              Archive
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 3: KITCHEN STOCK REGISTER                                       */}
      {/* =================================================================== */}
      {activeTab === 'kitchen' && (
        <div className="space-y-5">
          {kitchenSummary.low_stock_count > 0 && (
            <div className="bg-red-50 border border-red-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-red-800">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>
                  Low Kitchen Stock Alert: {kitchenSummary.low_stock_count} item(s) are at or below minimum stock level!
                </span>
              </div>
              <button
                type="button"
                onClick={() => setKitchenLowOnly((v) => !v)}
                className="px-3 py-1 text-xs font-semibold text-red-800 bg-white border border-red-300 hover:bg-red-100 rounded-md"
              >
                {kitchenLowOnly ? 'Show All Items' : 'Filter Low Stock Only'}
              </button>
            </div>
          )}

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <StatCell label="Total Kitchen Items" value={kitchenSummary.total_items} />
            <StatCell
              label="Low-Stock Alerts"
              value={kitchenSummary.low_stock_count}
              tone={kitchenSummary.low_stock_count > 0 ? 'danger' : 'positive'}
            />
            <StatCell
              label="Current Stock Value"
              value={formatINR(kitchenSummary.total_stock_value)}
              subtext="Based on last purchase price"
            />
            <StatCell
              label={`Purchases (${kitchenMonthFilter})`}
              value={formatINR(kitchenSummary.month_purchase_cost)}
            />
          </div>

          {/* Filters & Actions */}
          <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-end justify-between gap-3">
            <div className="flex flex-wrap items-end gap-3 flex-1">
              <div className="w-36">
                <label className={labelCls}>Purchase Month</label>
                <input
                  type="month"
                  value={kitchenMonthFilter}
                  onChange={(e) => setKitchenMonthFilter(e.target.value)}
                  className={inputCls}
                />
              </div>
              <div className="w-44">
                <label className={labelCls}>Site / Location</label>
                <select
                  value={kitchenLocFilter}
                  onChange={(e) => setKitchenLocFilter(e.target.value)}
                  className={inputCls}
                >
                  <option value="">All Sites</option>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="w-44">
                <label className={labelCls}>Category</label>
                <select
                  value={kitchenCatFilter}
                  onChange={(e) => setKitchenCatFilter(e.target.value)}
                  className={inputCls}
                >
                  <option value="">All Categories</option>
                  {KITCHEN_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex-1 min-w-[180px]">
                <label className={labelCls}>Search Item / Supplier</label>
                <input
                  type="text"
                  value={kitchenSearch}
                  onChange={(e) => setKitchenSearch(e.target.value)}
                  placeholder="Rice, dal, oil, supplier..."
                  className={inputCls}
                />
              </div>
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 pb-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={kitchenLowOnly}
                  onChange={(e) => setKitchenLowOnly(e.target.checked)}
                  className="rounded border-slate-300 text-[#0B4EA2]"
                />
                Low stock only
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={() => void openKitchenHistory()} className={secondaryBtnCls}>
                <History className="w-4 h-4" />
                Movement History
              </button>
              {perms.can_export && (
                <ReportExportMenu
                  label="Export Stock"
                  reportLabel="Kitchen Inventory Register"
                  onExport={(fmt) => exportKitchenInventory(fmt)}
                />
              )}
              {perms.can_manage_kitchen && (
                <button type="button" onClick={openCreateKitchenItem} className={primaryBtnCls}>
                  <Plus className="w-4 h-4" />
                  Add Kitchen Item
                </button>
              )}
            </div>
          </div>

          {/* Kitchen Stock Table */}
          {kitchenLoading ? (
            <div className="bg-white border border-slate-200 rounded-lg p-10 text-center text-sm text-slate-500">
              Loading kitchen inventory...
            </div>
          ) : kitchenItems.length === 0 ? (
            <EmptyState
              title="No kitchen inventory items found"
              description="Add rice, dal, cooking oil, flour, vegetables, spices, plates, utensils, and cleaning supplies for each site kitchen."
              actionLabel={perms.can_manage_kitchen ? 'Add First Kitchen Item' : undefined}
              onAction={perms.can_manage_kitchen ? openCreateKitchenItem : undefined}
            />
          ) : (
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                      <th className="py-3 px-4">Item &amp; Category</th>
                      <th className="py-3 px-3">Site / Kitchen</th>
                      <th className="py-3 px-3 text-right">Opening</th>
                      <th className="py-3 px-3 text-right">Purchased</th>
                      <th className="py-3 px-3 text-right">Consumed</th>
                      <th className="py-3 px-3 text-right">Current Stock</th>
                      <th className="py-3 px-3 text-right">Min Alert</th>
                      <th className="py-3 px-3 text-right">Unit Price</th>
                      <th className="py-3 px-3">Supplier</th>
                      <th className="py-3 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {kitchenItems.map((item) => (
                      <tr key={item.id} className={item.is_low_stock ? 'bg-red-50/40 hover:bg-red-50/70' : 'hover:bg-slate-50/70'}>
                        <td className="py-3 px-4">
                          <div className="font-semibold text-slate-900 flex items-center gap-2">
                            <span>{item.item_name}</span>
                            {item.is_low_stock && (
                              <span className="text-[10px] font-semibold text-red-700 bg-red-100 px-1.5 py-0.5 rounded">
                                LOW
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500">{item.category}</div>
                        </td>
                        <td className="py-3 px-3">
                          <div className="text-slate-800 font-medium">{item.location_name}</div>
                          <div className="text-[11px] text-slate-500">{item.room_code || 'Site Kitchen'}</div>
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-slate-600">
                          {item.opening_stock} {item.unit}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-emerald-700">
                          +{item.purchased_qty} {item.unit}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-slate-700">
                          -{item.consumed_qty} {item.unit}
                        </td>
                        <td
                          className={`py-3 px-3 text-right font-mono font-bold ${
                            item.is_low_stock ? 'text-red-700' : 'text-slate-900'
                          }`}
                        >
                          {item.current_stock} {item.unit}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-slate-500">
                          {item.min_stock_level} {item.unit}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-slate-800">
                          {formatINR(item.last_unit_price)}
                        </td>
                        <td className="py-3 px-3 text-slate-700">{item.default_supplier || '—'}</td>
                        <td className="py-3 px-4 text-right whitespace-nowrap space-x-1.5">
                          {perms.can_manage_kitchen && (
                            <>
                              <button
                                type="button"
                                onClick={() => openKitchenTxModal(item, 'Purchase')}
                                className="px-2 py-1 text-[11px] font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded"
                              >
                                + Buy
                              </button>
                              <button
                                type="button"
                                onClick={() => openKitchenTxModal(item, 'Consumption')}
                                className="px-2 py-1 text-[11px] font-medium text-slate-800 bg-amber-100 hover:bg-amber-200 rounded"
                              >
                                - Use
                              </button>
                              <button
                                type="button"
                                onClick={() => openKitchenTxModal(item, 'Adjustment')}
                                className="px-2 py-1 text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded"
                              >
                                Adj
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => void openKitchenHistory(item)}
                            className="text-slate-600 hover:text-slate-900 p-1"
                            title="View stock history"
                          >
                            <History className="w-3.5 h-3.5 inline" />
                          </button>
                          {perms.can_manage_kitchen && (
                            <button
                              type="button"
                              onClick={() => openEditKitchenItem(item)}
                              className="text-[#0B4EA2] hover:underline font-medium"
                            >
                              Edit
                            </button>
                          )}
                          {perms.is_admin && (
                            <button
                              type="button"
                              onClick={() => setDeleteKitchenTarget(item)}
                              className="text-red-700 hover:underline font-medium"
                            >
                              Archive
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 4: LPG CYLINDER MANAGEMENT                                      */}
      {/* =================================================================== */}
      {activeTab === 'cylinders' && (
        <div className="space-y-5">
          {cylSummary.low_full_alerts > 0 && (
            <div className="bg-red-50 border border-red-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-red-800">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>
                  Low Full LPG Cylinder Alert: {cylSummary.low_full_alerts} register(s) have low available Full cylinders!
                  (Empty &amp; Refill-Pending cylinders are never counted as Full.)
                </span>
              </div>
              <button
                type="button"
                onClick={() => setCylLowOnly((v) => !v)}
                className="px-3 py-1 text-xs font-semibold text-red-800 bg-white border border-red-300 hover:bg-red-100 rounded-md"
              >
                {cylLowOnly ? 'Show All Registers' : 'Show Low Full Only'}
              </button>
            </div>
          )}

          {/* Strict 4-Status Separation Cards */}
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
            <StatCell
              label="Full Cylinders (Ready)"
              value={cylSummary.total_full}
              subtext="Available for kitchen issue"
              tone={cylSummary.low_full_alerts > 0 ? 'danger' : 'positive'}
            />
            <StatCell
              label="In-Use Cylinders"
              value={cylSummary.total_in_use}
              subtext="Currently connected"
            />
            <StatCell
              label="Empty Cylinders"
              value={cylSummary.total_empty}
              subtext="Not usable until refilled"
              tone={cylSummary.total_empty > 0 ? 'warning' : 'default'}
            />
            <StatCell
              label="Refill Pending"
              value={cylSummary.total_refill_pending}
              subtext="Sent to gas agency"
              tone={cylSummary.total_refill_pending > 0 ? 'warning' : 'default'}
            />
            <StatCell
              label={`Refill Expense (${cylMonthFilter})`}
              value={formatINR(cylSummary.month_refill_cost)}
              subtext={`${cylSummary.total_cylinders} total cylinders`}
            />
          </div>

          {/* Filters & Actions */}
          <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-end justify-between gap-3">
            <div className="flex flex-wrap items-end gap-3">
              <div className="w-36">
                <label className={labelCls}>Expense Month</label>
                <input
                  type="month"
                  value={cylMonthFilter}
                  onChange={(e) => setCylMonthFilter(e.target.value)}
                  className={inputCls}
                />
              </div>
              <div className="w-48">
                <label className={labelCls}>Site / Location</label>
                <select
                  value={cylLocFilter}
                  onChange={(e) => setCylLocFilter(e.target.value)}
                  className={inputCls}
                >
                  <option value="">All Sites</option>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </div>
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 pb-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={cylLowOnly}
                  onChange={(e) => setCylLowOnly(e.target.checked)}
                  className="rounded border-slate-300 text-[#0B4EA2]"
                />
                Low Full cylinders only
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={() => void openCylLogs()} className={secondaryBtnCls}>
                <History className="w-4 h-4" />
                Refill &amp; Usage History
              </button>
              {perms.can_export && (
                <ReportExportMenu
                  label="Export LPG"
                  reportLabel="LPG Gas Cylinder Register"
                  onExport={(fmt) => exportLpgRegister(fmt)}
                />
              )}
              {perms.can_manage_cylinders && (
                <button type="button" onClick={openCreateCylinder} className={primaryBtnCls}>
                  <Plus className="w-4 h-4" />
                  Add LPG Register
                </button>
              )}
            </div>
          </div>

          {/* LPG Register Table */}
          {cylLoading ? (
            <div className="bg-white border border-slate-200 rounded-lg p-10 text-center text-sm text-slate-500">
              Loading LPG cylinder register...
            </div>
          ) : cylinders.length === 0 ? (
            <EmptyState
              title="No LPG cylinder registers found"
              description="Track Full, In-Use, Empty, and Refill Pending gas cylinders separately per site with refill receipts and low-stock alerts."
              actionLabel={perms.can_manage_cylinders ? 'Add First LPG Register' : undefined}
              onAction={perms.can_manage_cylinders ? openCreateCylinder : undefined}
            />
          ) : (
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                      <th className="py-3 px-4">Site &amp; Cylinder Type</th>
                      <th className="py-3 px-3 text-center">Full</th>
                      <th className="py-3 px-3 text-center">In-Use</th>
                      <th className="py-3 px-3 text-center">Empty</th>
                      <th className="py-3 px-3 text-center">Refill Pending</th>
                      <th className="py-3 px-3 text-center">Min Full Alert</th>
                      <th className="py-3 px-3">Last Refill &amp; Supplier</th>
                      <th className="py-3 px-4 text-right">Workflow Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {cylinders.map((c) => (
                      <tr key={c.id} className={c.is_low_full ? 'bg-red-50/40 hover:bg-red-50/70' : 'hover:bg-slate-50/70'}>
                        <td className="py-3 px-4">
                          <div className="font-semibold text-slate-900 flex items-center gap-2">
                            <span>{c.cylinder_type}</span>
                            {c.is_low_full && (
                              <span className="text-[10px] font-semibold text-red-700 bg-red-100 px-1.5 py-0.5 rounded">
                                LOW FULL
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {c.location_name}
                            {c.room_code ? ` · ${c.room_code}` : ''}
                            {c.cylinder_number ? ` · No: ${c.cylinder_number}` : ''}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-center">
                          <span
                            className={`inline-block min-w-[2.2rem] px-2 py-0.5 rounded font-mono font-bold ${
                              c.is_low_full ? 'bg-red-100 text-red-800' : 'bg-emerald-100 text-emerald-800'
                            }`}
                          >
                            {c.full_count}
                          </span>
                        </td>
                        <td className="py-3 px-3 text-center">
                          <span className="inline-block min-w-[2.2rem] px-2 py-0.5 rounded font-mono font-bold bg-blue-100 text-blue-800">
                            {c.in_use_count}
                          </span>
                        </td>
                        <td className="py-3 px-3 text-center">
                          <span className="inline-block min-w-[2.2rem] px-2 py-0.5 rounded font-mono font-bold bg-slate-200 text-slate-800">
                            {c.empty_count}
                          </span>
                        </td>
                        <td className="py-3 px-3 text-center">
                          <span className="inline-block min-w-[2.2rem] px-2 py-0.5 rounded font-mono font-bold bg-amber-100 text-amber-800">
                            {c.refill_pending_count}
                          </span>
                        </td>
                        <td className="py-3 px-3 text-center font-mono text-slate-600">{c.min_full_alert}</td>
                        <td className="py-3 px-3">
                          <div className="font-mono text-slate-800">
                            {c.last_refill_date || '—'} · {formatINR(c.last_cost)}
                          </div>
                          <div className="text-[11px] text-slate-500">{c.supplier || '—'}</div>
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap space-x-1">
                          {perms.can_manage_cylinders && (
                            <>
                              <button
                                type="button"
                                disabled={c.full_count <= 0}
                                onClick={() => openCylActionModal(c, 'Issue to Kitchen (In-Use)')}
                                title={
                                  c.full_count <= 0
                                    ? 'No Full cylinders available (Empty cylinders cannot be issued as Full)'
                                    : 'Issue a Full cylinder to kitchen'
                                }
                                className="px-2 py-1 text-[11px] font-medium text-white bg-[#0B4EA2] hover:bg-[#083B7D] rounded disabled:opacity-40"
                              >
                                Issue Full
                              </button>
                              <button
                                type="button"
                                disabled={c.in_use_count <= 0}
                                onClick={() => openCylActionModal(c, 'Mark Empty (Consumed)')}
                                className="px-2 py-1 text-[11px] font-medium text-slate-800 bg-slate-200 hover:bg-slate-300 rounded disabled:opacity-40"
                              >
                                Mark Empty
                              </button>
                              <button
                                type="button"
                                disabled={c.empty_count <= 0}
                                onClick={() => openCylActionModal(c, 'Send Empty for Refill')}
                                className="px-2 py-1 text-[11px] font-medium text-amber-900 bg-amber-100 hover:bg-amber-200 rounded disabled:opacity-40"
                              >
                                Send Refill
                              </button>
                              <button
                                type="button"
                                disabled={c.refill_pending_count + c.empty_count <= 0}
                                onClick={() => openCylActionModal(c, 'Refill Received')}
                                className="px-2 py-1 text-[11px] font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded disabled:opacity-40"
                              >
                                Refill In
                              </button>
                              <button
                                type="button"
                                onClick={() => openCylActionModal(c, 'New Full Purchase')}
                                className="px-2 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded"
                              >
                                + Buy
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => void openCylLogs(c)}
                            className="text-slate-600 hover:text-slate-900 p-1"
                            title="Refill & consumption logs"
                          >
                            <History className="w-3.5 h-3.5 inline" />
                          </button>
                          {perms.is_admin && (
                            <>
                              <button
                                type="button"
                                onClick={() => openCylActionModal(c, 'Return/Adjustment')}
                                className="text-[#0B4EA2] hover:underline font-medium ml-1"
                              >
                                Adj
                              </button>
                              <button
                                type="button"
                                onClick={() => setDeleteCylTarget(c)}
                                className="text-red-700 hover:underline font-medium ml-1"
                              >
                                Archive
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 5: EXECUTIVE DASHBOARD & REPORTS                                */}
      {/* =================================================================== */}
      {activeTab === 'reports' && (
        <div className="space-y-5">
          {/* Filter + One-Click Export Bar */}
          <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-end justify-between gap-4">
            <div className="flex flex-wrap items-end gap-3">
              <div className="w-40">
                <label className={labelCls}>Report Month</label>
                <input
                  type="month"
                  value={reportMonth}
                  onChange={(e) => setReportMonth(e.target.value)}
                  className={inputCls}
                />
              </div>
              <div className="w-52">
                <label className={labelCls}>Site / Location</label>
                <select
                  value={reportLocFilter}
                  onChange={(e) => setReportLocFilter(e.target.value)}
                  className={inputCls}
                >
                  <option value="">All Authorized Sites</option>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {perms.can_export && reportData && (
              <div className="flex flex-wrap items-center gap-2">
                <ReportExportMenu
                  label="Room Workers"
                  reportLabel="Room-Wise Worker List"
                  onExport={(fmt) => exportRoomsWorkerList(fmt, reportData.room_worker_rows)}
                />
                <ReportExportMenu
                  label="Rent Register"
                  reportLabel={`Monthly Rent Register (${reportData.month})`}
                  onExport={(fmt) => exportRentRegister(fmt, reportData.rent_rows, reportData.month)}
                />
                <ReportExportMenu
                  label="Kitchen Stock"
                  reportLabel="Kitchen Inventory Stock"
                  onExport={(fmt) => exportKitchenInventory(fmt, reportData.kitchen_items)}
                />
                <ReportExportMenu
                  label="LPG Cylinders"
                  reportLabel="LPG Cylinder Register"
                  onExport={(fmt) => exportLpgRegister(fmt, reportData.cylinder_rows)}
                />
              </div>
            )}
          </div>

          {reportLoading || !reportData ? (
            <div className="bg-white border border-slate-200 rounded-lg p-10 text-center text-sm text-slate-500">
              Compiling accommodation, rent, kitchen, and LPG reports...
            </div>
          ) : (
            <>
              {/* Executive KPI Grid */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <StatCell
                  label="Rooms & Bed Occupancy"
                  value={`${reportData.kpis.occupied_beds} / ${reportData.kpis.total_capacity}`}
                  subtext={`${reportData.kpis.total_rooms} rooms · ${reportData.kpis.vacant_rooms} vacant · ${reportData.kpis.available_beds} free beds`}
                />
                <StatCell
                  label={`Rent Billed (${reportData.month})`}
                  value={formatINR(reportData.kpis.rent_billed)}
                  subtext={`Paid: ${formatINR(reportData.kpis.rent_paid)} | Overdue: ${formatINR(reportData.kpis.rent_overdue)}`}
                  tone={reportData.kpis.rent_overdue > 0 ? 'danger' : 'positive'}
                />
                <StatCell
                  label={`Kitchen Purchases (${reportData.month})`}
                  value={formatINR(reportData.kpis.kitchen_month_expense)}
                  subtext={`${reportData.kpis.kitchen_low_stock_count} low-stock kitchen item(s)`}
                  tone={reportData.kpis.kitchen_low_stock_count > 0 ? 'warning' : 'default'}
                />
                <StatCell
                  label="LPG Status & Refill Spend"
                  value={formatINR(reportData.kpis.lpg_month_refill_expense)}
                  subtext={`Full: ${reportData.kpis.lpg_full} | In-Use: ${reportData.kpis.lpg_in_use} | Empty: ${reportData.kpis.lpg_empty} | Pending: ${reportData.kpis.lpg_refill_pending}`}
                  tone={reportData.kpis.lpg_low_full_count > 0 ? 'danger' : 'default'}
                />
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                {/* Site-wise Kitchen Expenses */}
                <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                  <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-slate-900">
                      Kitchen Purchases by Site ({reportData.month})
                    </h3>
                    <span className="text-xs font-mono font-semibold text-[#0B4EA2]">
                      {formatINR(reportData.kpis.kitchen_month_expense)}
                    </span>
                  </div>
                  {reportData.kitchen_by_site.length === 0 ? (
                    <div className="p-6 text-xs text-slate-500 text-center">
                      No kitchen purchases recorded for {reportData.month}.
                    </div>
                  ) : (
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 text-[11px] text-slate-500 uppercase">
                          <th className="py-2.5 px-4">Site / Location</th>
                          <th className="py-2.5 px-3 text-right">Purchase Bills</th>
                          <th className="py-2.5 px-4 text-right">Total Expense</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {reportData.kitchen_by_site.map((row) => (
                          <tr key={row.location_id}>
                            <td className="py-2.5 px-4 font-medium text-slate-900">{row.location_name}</td>
                            <td className="py-2.5 px-3 text-right font-mono text-slate-600">{row.purchase_count}</td>
                            <td className="py-2.5 px-4 text-right font-mono font-semibold text-slate-900">
                              {formatINR(row.total_expense)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>

                {/* Low-Stock & Low-LPG Watchlist */}
                <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                  <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-slate-900">Low Stock &amp; Low LPG Alerts</h3>
                    <span className="text-xs font-semibold text-red-700">
                      {reportData.low_stock_items.length + reportData.kpis.lpg_low_full_count} Alert(s)
                    </span>
                  </div>
                  {reportData.low_stock_items.length === 0 && reportData.kpis.lpg_low_full_count === 0 ? (
                    <div className="p-6 text-xs text-emerald-700 flex items-center justify-center gap-2">
                      <CheckCircle2 className="w-4 h-4" />
                      All kitchen stocks and full LPG cylinders are above minimum alert levels.
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-100 text-xs max-h-64 overflow-y-auto">
                      {reportData.cylinder_rows
                        .filter((c) => Number(c.full_count) <= Number(c.min_full_alert))
                        .map((c) => (
                          <div key={`lpg-${c.id}`} className="px-4 py-2.5 flex items-center justify-between gap-2 bg-red-50/40">
                            <div>
                              <span className="font-semibold text-red-800">LPG: {c.cylinder_type}</span>
                              <span className="text-slate-600"> · {c.location_name}</span>
                            </div>
                            <span className="font-mono font-bold text-red-700">
                              Full: {c.full_count} (Min: {c.min_full_alert}) · Empty: {c.empty_count}
                            </span>
                          </div>
                        ))}
                      {reportData.low_stock_items.map((item) => (
                        <div key={`k-${item.id}`} className="px-4 py-2.5 flex items-center justify-between gap-2">
                          <div>
                            <span className="font-semibold text-slate-900">{item.item_name}</span>
                            <span className="text-slate-500"> · {item.location_name}</span>
                          </div>
                          <span className="font-mono font-bold text-red-700">
                            {item.current_stock} / {item.min_stock_level} {item.unit}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Room-Wise Worker Grouping Table */}
              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-900">
                    Workers Grouped by Room &amp; Site ({reportData.room_worker_rows.length} assigned)
                  </h3>
                </div>
                {reportData.room_worker_rows.length === 0 ? (
                  <div className="p-6 text-xs text-slate-500 text-center">No workers assigned to rooms yet.</div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50/60 text-[11px] font-semibold text-slate-500 uppercase">
                          <th className="py-2.5 px-4">Site</th>
                          <th className="py-2.5 px-3">Room ID</th>
                          <th className="py-2.5 px-3">Worker Name</th>
                          <th className="py-2.5 px-3">Worker ID</th>
                          <th className="py-2.5 px-3">Mobile</th>
                          <th className="py-2.5 px-3">Category</th>
                          <th className="py-2.5 px-3">Bed</th>
                          <th className="py-2.5 px-4">Assigned On</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {reportData.room_worker_rows.map((row) => (
                          <tr key={`${row.room_code}-${row.worker_id}`} className="hover:bg-slate-50/70">
                            <td className="py-2.5 px-4 text-slate-700">{row.location_name}</td>
                            <td className="py-2.5 px-3 font-semibold text-[#0B4EA2]">{row.room_code}</td>
                            <td className="py-2.5 px-3 font-semibold text-slate-900">{row.worker_name}</td>
                            <td className="py-2.5 px-3 font-mono text-slate-700">{row.staff_code || `W-${row.worker_id}`}</td>
                            <td className="py-2.5 px-3 font-mono text-slate-600">{row.mobile || '—'}</td>
                            <td className="py-2.5 px-3 text-slate-700">{row.job_category || 'Manpower'}</td>
                            <td className="py-2.5 px-3 text-slate-600">{row.bed_label || '—'}</td>
                            <td className="py-2.5 px-4 font-mono text-slate-600">{row.assigned_date || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* =================================================================== */}
      {/* MODALS                                                              */}
      {/* =================================================================== */}

      {/* 1. Create / Edit Room Modal */}
      <Modal
        open={roomModalOpen}
        title={editingRoom ? `Edit Room — ${editingRoom.room_code}` : 'Create Accommodation Room'}
        subtitle="Unique Room ID/Number per accommodation unit. Existing workers are linked via Worker ID."
        onClose={() => setRoomModalOpen(false)}
        maxWidth="max-w-2xl"
      >
        <form onSubmit={handleSaveRoom} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Room ID / Room Number *</label>
              <input
                type="text"
                required
                value={roomForm.room_code}
                onChange={(e) => setRoomForm({ ...roomForm, room_code: e.target.value })}
                placeholder="e.g. GHY-R01"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Room Label / Building Name</label>
              <input
                type="text"
                value={roomForm.room_name}
                onChange={(e) => setRoomForm({ ...roomForm, room_name: e.target.value })}
                placeholder="e.g. Noonmati Camp Room 1"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Site / Location *</label>
              <select
                required
                value={roomForm.location_id}
                onChange={(e) => setRoomForm({ ...roomForm, location_id: e.target.value, contract_id: '' })}
                className={inputCls}
              >
                <option value="">Select Site</option>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Linked Work Order (Optional)</label>
              <select
                value={roomForm.contract_id}
                onChange={(e) => setRoomForm({ ...roomForm, contract_id: e.target.value })}
                className={inputCls}
              >
                <option value="">General Site Accommodation</option>
                {filteredContractsForRoomModal.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.work_order_number} ({c.location_name})
                  </option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className={labelCls}>Full Room Address</label>
              <input
                type="text"
                value={roomForm.address}
                onChange={(e) => setRoomForm({ ...roomForm, address: e.target.value })}
                placeholder="House/Building No, Lane, Area, Landmark"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Bed Capacity *</label>
              <input
                type="number"
                required
                min={1}
                max={500}
                value={roomForm.capacity}
                onChange={(e) => setRoomForm({ ...roomForm, capacity: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Room Status *</label>
              <select
                value={roomForm.status}
                onChange={(e) => setRoomForm({ ...roomForm, status: e.target.value })}
                className={inputCls}
              >
                <option value="Active">Active</option>
                <option value="Maintenance">Maintenance</option>
                <option value="Inactive">Inactive</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>Monthly Rent (INR)</label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={roomForm.monthly_rent}
                onChange={(e) => setRoomForm({ ...roomForm, monthly_rent: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Monthly Rent Due Day (1–31)</label>
              <input
                type="number"
                min={1}
                max={31}
                value={roomForm.rent_due_day}
                onChange={(e) => setRoomForm({ ...roomForm, rent_due_day: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Landlord / Owner Name</label>
              <input
                type="text"
                value={roomForm.landlord_name}
                onChange={(e) => setRoomForm({ ...roomForm, landlord_name: e.target.value })}
                placeholder="Owner full name"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Landlord Contact Number</label>
              <input
                type="text"
                value={roomForm.landlord_contact}
                onChange={(e) => setRoomForm({ ...roomForm, landlord_contact: e.target.value })}
                placeholder="10-digit mobile"
                className={inputCls}
              />
            </div>
            <div className="sm:col-span-2">
              <label className={labelCls}>Notes / Remarks</label>
              <input
                type="text"
                value={roomForm.notes}
                onChange={(e) => setRoomForm({ ...roomForm, notes: e.target.value })}
                placeholder="Electricity arrangement, security deposit, water supply, etc."
                className={inputCls}
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setRoomModalOpen(false)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" disabled={roomSaving} className={primaryBtnCls}>
              {roomSaving ? 'Saving...' : editingRoom ? 'Update Room' : 'Create Room'}
            </button>
          </div>
        </form>
      </Modal>

      {/* 2. Assign Existing Workers Modal */}
      <Modal
        open={Boolean(assignModalRoom)}
        title={`Assign Workers to Room ${assignModalRoom?.room_code || ''}`}
        subtitle={`Available beds: ${assignModalRoom?.available_beds || 0} of ${assignModalRoom?.capacity || 0}. Workers already in another active room are locked to prevent duplicates.`}
        onClose={() => setAssignModalRoom(null)}
        maxWidth="max-w-2xl"
      >
        <form onSubmit={handleAssignWorkers} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className={labelCls}>Assigned Date</label>
              <input
                type="date"
                value={assignDate}
                onChange={(e) => setAssignDate(e.target.value)}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Bed Label (Optional)</label>
              <input
                type="text"
                value={assignBedLabel}
                onChange={(e) => setAssignBedLabel(e.target.value)}
                placeholder="e.g. Bed B-1"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Remarks</label>
              <input
                type="text"
                value={assignRemarks}
                onChange={(e) => setAssignRemarks(e.target.value)}
                placeholder="Optional note"
                className={inputCls}
              />
            </div>
          </div>

          <div>
            <label className={labelCls}>Select Existing Workers ({selectedWorkerIds.length} selected)</label>
            <input
              type="text"
              value={assignWorkerSearch}
              onChange={(e) => setAssignWorkerSearch(e.target.value)}
              placeholder="Filter workers by name, Worker ID, mobile, or category..."
              className={`${inputCls} mb-2`}
            />
            <div className="border border-slate-200 rounded-md max-h-64 overflow-y-auto divide-y divide-slate-100">
              {filteredWorkersForAssign.length === 0 ? (
                <div className="p-4 text-xs text-slate-500 text-center">No matching existing workers found.</div>
              ) : (
                filteredWorkersForAssign.map((w) => {
                  const alreadyAssigned = Boolean(w.current_room_id);
                  const checked = selectedWorkerIds.includes(w.id);
                  return (
                    <label
                      key={w.id}
                      className={`flex items-center justify-between gap-3 px-3 py-2 text-xs ${
                        alreadyAssigned ? 'bg-slate-50 text-slate-400 cursor-not-allowed' : 'hover:bg-slate-50 cursor-pointer'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <input
                          type="checkbox"
                          disabled={alreadyAssigned}
                          checked={checked}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedWorkerIds((prev) => [...prev, w.id]);
                            } else {
                              setSelectedWorkerIds((prev) => prev.filter((id) => id !== w.id));
                            }
                          }}
                          className="rounded border-slate-300 text-[#0B4EA2]"
                        />
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-900 truncate">
                            {w.name}{' '}
                            <span className="font-mono font-normal text-slate-500">({w.staff_code || `W-${w.id}`})</span>
                          </div>
                          <div className="text-[11px] text-slate-500 truncate">
                            {w.work_type || 'Manpower'} · {w.mobile || 'No mobile'} · {w.location_name || '—'}
                          </div>
                        </div>
                      </div>
                      {alreadyAssigned && (
                        <span className="text-[11px] font-medium text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded shrink-0">
                          In Room {w.current_room_code}
                        </span>
                      )}
                    </label>
                  );
                })
              )}
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setAssignModalRoom(null)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button
              type="submit"
              disabled={assignSaving || selectedWorkerIds.length === 0}
              className={primaryBtnCls}
            >
              {assignSaving ? 'Assigning...' : `Assign ${selectedWorkerIds.length || ''} Worker(s)`}
            </button>
          </div>
        </form>
      </Modal>

      {/* 3. Transfer Worker Modal */}
      <Modal
        open={Boolean(transferTarget)}
        title={`Transfer Worker — ${transferTarget?.worker.worker_name || ''}`}
        subtitle={`Currently in Room ${transferTarget?.room.room_code || ''}. Transfer history is automatically preserved.`}
        onClose={() => setTransferTarget(null)}
        maxWidth="max-w-md"
      >
        <form onSubmit={handleTransferWorker} className="space-y-4">
          <div>
            <label className={labelCls}>Destination Room *</label>
            <select
              required
              value={transferToRoomId}
              onChange={(e) => setTransferToRoomId(e.target.value)}
              className={inputCls}
            >
              <option value="">Select destination room</option>
              {rooms
                .filter((r) => r.id !== transferTarget?.room.id && r.status === 'Active' && r.available_beds > 0)
                .map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.room_code} — {r.location_name} ({r.available_beds} bed(s) free)
                  </option>
                ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>Transfer Date</label>
              <input
                type="date"
                value={transferDate}
                onChange={(e) => setTransferDate(e.target.value)}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>New Bed Label</label>
              <input
                type="text"
                value={transferBedLabel}
                onChange={(e) => setTransferBedLabel(e.target.value)}
                placeholder="Optional"
                className={inputCls}
              />
            </div>
          </div>
          <div>
            <label className={labelCls}>Reason for Transfer</label>
            <input
              type="text"
              value={transferReason}
              onChange={(e) => setTransferReason(e.target.value)}
              placeholder="e.g. Site shift change or work order transfer"
              className={inputCls}
            />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setTransferTarget(null)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" disabled={transferSaving || !transferToRoomId} className={primaryBtnCls}>
              {transferSaving ? 'Transferring...' : 'Confirm Transfer'}
            </button>
          </div>
        </form>
      </Modal>

      {/* 4. Vacate Worker Modal */}
      <Modal
        open={Boolean(vacateTarget)}
        title={`Vacate Worker — ${vacateTarget?.worker.worker_name || ''}`}
        subtitle={`Remove active occupancy from Room ${vacateTarget?.room.room_code || ''}.`}
        onClose={() => setVacateTarget(null)}
        maxWidth="max-w-md"
      >
        <form onSubmit={handleVacateWorker} className="space-y-4">
          <div>
            <label className={labelCls}>Vacated Date</label>
            <input
              type="date"
              value={vacateDate}
              onChange={(e) => setVacateDate(e.target.value)}
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>Reason</label>
            <input
              type="text"
              value={vacateReason}
              onChange={(e) => setVacateReason(e.target.value)}
              placeholder="e.g. Left job / moved to own accommodation"
              className={inputCls}
            />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setVacateTarget(null)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button
              type="submit"
              disabled={vacateSaving}
              className="px-4 py-2 text-sm font-medium text-white bg-red-600 hover:bg-red-700 rounded-md"
            >
              {vacateSaving ? 'Updating...' : 'Confirm Vacate'}
            </button>
          </div>
        </form>
      </Modal>

      {/* 5. Transfer History Modal */}
      <Modal
        open={transferHistoryOpen}
        title="Worker Room Assignment & Transfer History"
        onClose={() => setTransferHistoryOpen(false)}
        maxWidth="max-w-4xl"
      >
        {transfersLoading ? (
          <div className="py-8 text-center text-sm text-slate-500">Loading transfer log...</div>
        ) : transfers.length === 0 ? (
          <div className="py-8 text-center text-sm text-slate-500">No room assignment or transfer events recorded yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-500 uppercase">
                  <th className="py-2.5 px-3">Date</th>
                  <th className="py-2.5 px-3">Event</th>
                  <th className="py-2.5 px-3">Worker</th>
                  <th className="py-2.5 px-3">From Room</th>
                  <th className="py-2.5 px-3">To Room</th>
                  <th className="py-2.5 px-3">Reason</th>
                  <th className="py-2.5 px-3">Recorded By</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {transfers.map((t) => (
                  <tr key={t.id}>
                    <td className="py-2.5 px-3 font-mono text-slate-600 whitespace-nowrap">{t.transfer_date}</td>
                    <td className="py-2.5 px-3 font-semibold text-slate-800">{t.transfer_type}</td>
                    <td className="py-2.5 px-3">
                      <div className="font-semibold text-slate-900">{t.worker_name}</div>
                      <div className="text-[11px] font-mono text-slate-500">{t.staff_code}</div>
                    </td>
                    <td className="py-2.5 px-3 text-slate-700">{t.from_room_code || '—'}</td>
                    <td className="py-2.5 px-3 font-medium text-[#0B4EA2]">{t.to_room_code || '—'}</td>
                    <td className="py-2.5 px-3 text-slate-600">{t.reason || '—'}</td>
                    <td className="py-2.5 px-3 text-slate-600">{t.transferred_by_name}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Modal>

      {/* 6. Admin Room Access Modal */}
      <Modal
        open={Boolean(accessModalRoom)}
        title={`Room Access Permissions — ${accessModalRoom?.room_code || ''}`}
        subtitle="Grant specific Staff, HR, or Supervisors explicit view/manage permission for this room."
        onClose={() => setAccessModalRoom(null)}
        maxWidth="max-w-lg"
      >
        <div className="space-y-4">
          <form onSubmit={handleGrantRoomAccess} className="space-y-3 p-3.5 bg-slate-50 border border-slate-200 rounded-md">
            <div>
              <label className={labelCls}>Staff / HR / Supervisor User</label>
              <select
                required
                value={accessUserId}
                onChange={(e) => setAccessUserId(e.target.value)}
                className={inputCls}
              >
                <option value="">Select user</option>
                {managers.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.full_name} ({m.sub_role || 'Staff'} · {m.email})
                  </option>
                ))}
              </select>
            </div>
            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={accessCanManage}
                onChange={(e) => setAccessCanManage(e.target.checked)}
                className="rounded border-slate-300 text-[#0B4EA2]"
              />
              Allow managing workers &amp; rent for this room (uncheck for View Only)
            </label>
            <div className="flex justify-end">
              <button type="submit" disabled={accessSaving || !accessUserId} className={primaryBtnCls}>
                {accessSaving ? 'Saving...' : 'Grant Room Access'}
              </button>
            </div>
          </form>

          <div className="space-y-2">
            <div className="text-xs font-semibold text-slate-700">Assigned Staff for this Room</div>
            {roomAccessList.length === 0 ? (
              <div className="text-xs text-slate-500 py-3">
                No explicit room-level overrides. Users with site/work-order access follow their global permissions.
              </div>
            ) : (
              <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
                {roomAccessList.map((row) => (
                  <div key={row.id} className="px-3 py-2 flex items-center justify-between text-xs">
                    <div>
                      <div className="font-semibold text-slate-900">{row.full_name}</div>
                      <div className="text-[11px] text-slate-500">
                        {row.email} · {row.can_manage === 1 ? 'Manage Access' : 'View Only'}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleRevokeRoomAccess(row.user_id)}
                      className="text-red-700 hover:underline font-medium"
                    >
                      Revoke
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </Modal>

      {/* 7. Create / Edit Rent Modal */}
      <Modal
        open={rentModalOpen}
        title={editingRent ? `Edit Rent — ${editingRent.room_code}` : 'Record Monthly Room Rent'}
        subtitle="Duplicate rent entries for the same room & month are blocked unless explicitly authorized by Admin."
        onClose={() => setRentModalOpen(false)}
        maxWidth="max-w-2xl"
      >
        <form onSubmit={handleSaveRent} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="sm:col-span-2">
              <label className={labelCls}>Room *</label>
              <select
                required
                disabled={Boolean(editingRent)}
                value={rentForm.room_id}
                onChange={(e) => handleRentRoomSelect(e.target.value)}
                className={inputCls}
              >
                <option value="">Select Room</option>
                {rooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.room_code} — {r.location_name} (Default: {formatINR(r.monthly_rent)})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Rent Month *</label>
              <select
                required
                disabled={Boolean(editingRent)}
                value={rentForm.rent_month}
                onChange={(e) => {
                  setRentDuplicatePrompt(false);
                  setRentForm({ ...rentForm, rent_month: e.target.value });
                }}
                className={inputCls}
              >
                {MONTH_NAMES.map((m, idx) => (
                  <option key={m} value={idx + 1}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Rent Year *</label>
              <input
                type="number"
                required
                disabled={Boolean(editingRent)}
                min={2000}
                max={2100}
                value={rentForm.rent_year}
                onChange={(e) => {
                  setRentDuplicatePrompt(false);
                  setRentForm({ ...rentForm, rent_year: e.target.value });
                }}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Monthly Rent Amount (INR) *</label>
              <input
                type="number"
                required
                min={0}
                step="0.01"
                value={rentForm.monthly_rent}
                onChange={(e) => setRentForm({ ...rentForm, monthly_rent: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Rent Due Date *</label>
              <input
                type="date"
                required
                value={rentForm.due_date}
                onChange={(e) => setRentForm({ ...rentForm, due_date: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Amount Paid Now (INR)</label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={rentForm.amount_paid}
                onChange={(e) => setRentForm({ ...rentForm, amount_paid: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Payment Date</label>
              <input
                type="date"
                value={rentForm.payment_date}
                onChange={(e) => setRentForm({ ...rentForm, payment_date: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Payment Method</label>
              <select
                value={rentForm.payment_method}
                onChange={(e) => setRentForm({ ...rentForm, payment_method: e.target.value })}
                className={inputCls}
              >
                {PAYMENT_METHODS.map((pm) => (
                  <option key={pm} value={pm}>
                    {pm}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Landlord / Owner Name</label>
              <input
                type="text"
                value={rentForm.landlord_name}
                onChange={(e) => setRentForm({ ...rentForm, landlord_name: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Landlord Contact</label>
              <input
                type="text"
                value={rentForm.landlord_contact}
                onChange={(e) => setRentForm({ ...rentForm, landlord_contact: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Remarks</label>
              <input
                type="text"
                value={rentForm.remarks}
                onChange={(e) => setRentForm({ ...rentForm, remarks: e.target.value })}
                placeholder="Electricity/water included, advance adjustment, etc."
                className={inputCls}
              />
            </div>
            <div className="sm:col-span-2">
              <label className={labelCls}>Upload Rent Receipt (PDF or Image)</label>
              <FileInputWithRemove
                file={rentReceiptFile}
                onChange={setRentReceiptFile}
                accept=".pdf,.jpg,.jpeg,.png,.webp"
              />
            </div>
          </div>

          {rentDuplicatePrompt && perms.is_admin && !editingRent && (
            <div className="p-3.5 bg-amber-50 border border-amber-300 rounded-md space-y-2.5">
              <div className="text-xs font-semibold text-amber-900">
                Duplicate Entry Detected for Same Room &amp; Month
              </div>
              <label className="inline-flex items-center gap-2 text-xs font-medium text-amber-950 cursor-pointer">
                <input
                  type="checkbox"
                  checked={rentForm.allow_duplicate_authorized}
                  onChange={(e) => setRentForm({ ...rentForm, allow_duplicate_authorized: e.target.checked })}
                  className="rounded border-amber-400 text-[#0B4EA2]"
                />
                Admin Explicit Authorization: Allow duplicate rent record for this room &amp; month
              </label>
              {rentForm.allow_duplicate_authorized && (
                <div>
                  <label className={labelCls}>Authorization Reason *</label>
                  <input
                    type="text"
                    required
                    value={rentForm.duplicate_auth_reason}
                    onChange={(e) => setRentForm({ ...rentForm, duplicate_auth_reason: e.target.value })}
                    placeholder="e.g. Additional annex room / supplementary utility bill"
                    className={inputCls}
                  />
                </div>
              )}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setRentModalOpen(false)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" disabled={rentSaving} className={primaryBtnCls}>
              {rentSaving ? 'Saving...' : editingRent ? 'Update Rent' : 'Save Rent Entry'}
            </button>
          </div>
        </form>
      </Modal>

      {/* 8. Record Rent Payment Modal */}
      <Modal
        open={Boolean(payModalRent)}
        title={`Record Payment — Room ${payModalRent?.room_code || ''}`}
        subtitle={
          payModalRent
            ? `Rent: ${formatINR(payModalRent.monthly_rent)} · Paid: ${formatINR(payModalRent.amount_paid)} · Remaining Balance: ${formatINR(payModalRent.balance_due)}`
            : ''
        }
        onClose={() => setPayModalRent(null)}
        maxWidth="max-w-md"
      >
        <form onSubmit={handleRecordRentPayment} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>Payment Amount (INR) *</label>
              <input
                type="number"
                required
                min={1}
                step="0.01"
                max={payModalRent?.balance_due}
                value={payForm.amount}
                onChange={(e) => setPayForm({ ...payForm, amount: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Payment Date *</label>
              <input
                type="date"
                required
                value={payForm.payment_date}
                onChange={(e) => setPayForm({ ...payForm, payment_date: e.target.value })}
                className={inputCls}
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>Payment Method</label>
              <select
                value={payForm.payment_method}
                onChange={(e) => setPayForm({ ...payForm, payment_method: e.target.value })}
                className={inputCls}
              >
                {PAYMENT_METHODS.map((pm) => (
                  <option key={pm} value={pm}>
                    {pm}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>UTR / Reference No</label>
              <input
                type="text"
                value={payForm.reference_no}
                onChange={(e) => setPayForm({ ...payForm, reference_no: e.target.value })}
                placeholder="Optional"
                className={inputCls}
              />
            </div>
          </div>
          <div>
            <label className={labelCls}>Remarks</label>
            <input
              type="text"
              value={payForm.remarks}
              onChange={(e) => setPayForm({ ...payForm, remarks: e.target.value })}
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>Upload Receipt (PDF or Image)</label>
            <FileInputWithRemove
              file={payReceiptFile}
              onChange={setPayReceiptFile}
              accept=".pdf,.jpg,.jpeg,.png,.webp"
            />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setPayModalRent(null)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" disabled={paySaving} className={primaryBtnCls}>
              {paySaving ? 'Recording...' : 'Save Payment'}
            </button>
          </div>
        </form>
      </Modal>

      {/* 9. Rent Payment History Modal */}
      <Modal
        open={Boolean(payHistoryRent)}
        title={`Payment History — Room ${payHistoryRent?.room_code || ''}`}
        subtitle={
          payHistoryRent ? `${formatMonthYear(payHistoryRent.rent_month, payHistoryRent.rent_year)} · ${payHistoryRent.location_name}` : ''
        }
        onClose={() => setPayHistoryRent(null)}
        maxWidth="max-w-3xl"
      >
        {payHistoryLoading ? (
          <div className="py-6 text-center text-sm text-slate-500">Loading payment history...</div>
        ) : payHistoryRows.length === 0 ? (
          <div className="py-6 text-center text-sm text-slate-500">No payments recorded for this rent entry yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-500 uppercase">
                  <th className="py-2.5 px-3">Date</th>
                  <th className="py-2.5 px-3 text-right">Amount</th>
                  <th className="py-2.5 px-3">Method &amp; Ref</th>
                  <th className="py-2.5 px-3">Receipt</th>
                  <th className="py-2.5 px-3">Remarks</th>
                  <th className="py-2.5 px-3">Recorded By</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {payHistoryRows.map((p) => (
                  <tr key={p.id}>
                    <td className="py-2.5 px-3 font-mono text-slate-700">{p.payment_date}</td>
                    <td className="py-2.5 px-3 text-right font-mono font-semibold text-emerald-700">
                      {formatINR(p.amount)}
                    </td>
                    <td className="py-2.5 px-3 text-slate-700">
                      {p.payment_method}
                      {p.reference_no ? ` · ${p.reference_no}` : ''}
                    </td>
                    <td className="py-2.5 px-3">
                      {p.receipt_file_id ? (
                        <button
                          type="button"
                          onClick={() => void handleFileAccess(p.receipt_file_id!, p.receipt_file_name || 'receipt', 'view')}
                          className="text-[#0B4EA2] hover:underline font-medium"
                        >
                          View Receipt
                        </button>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-slate-600">{p.remarks || '—'}</td>
                    <td className="py-2.5 px-3 text-slate-600">{p.recorded_by_name}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Modal>

      {/* 10. Add / Edit Kitchen Item Modal */}
      <Modal
        open={kitchenItemModalOpen}
        title={editingKitchenItem ? `Edit Kitchen Item — ${editingKitchenItem.item_name}` : 'Add Kitchen Inventory Item'}
        onClose={() => setKitchenItemModalOpen(false)}
        maxWidth="max-w-xl"
      >
        <form onSubmit={handleSaveKitchenItem} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Site / Location *</label>
              <select
                required
                disabled={Boolean(editingKitchenItem)}
                value={kitchenItemForm.location_id}
                onChange={(e) => setKitchenItemForm({ ...kitchenItemForm, location_id: e.target.value, room_id: '' })}
                className={inputCls}
              >
                <option value="">Select Site</option>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Specific Room / Kitchen (Optional)</label>
              <select
                disabled={Boolean(editingKitchenItem)}
                value={kitchenItemForm.room_id}
                onChange={(e) => setKitchenItemForm({ ...kitchenItemForm, room_id: e.target.value })}
                className={inputCls}
              >
                <option value="">Shared Site Kitchen</option>
                {rooms
                  .filter((r) => !kitchenItemForm.location_id || String(r.location_id) === String(kitchenItemForm.location_id))
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.room_code}
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Item Name *</label>
              <input
                type="text"
                required
                value={kitchenItemForm.item_name}
                onChange={(e) => setKitchenItemForm({ ...kitchenItemForm, item_name: e.target.value })}
                placeholder="e.g. Basmati Rice, Mustard Oil, Steel Plates"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Category *</label>
              <select
                value={kitchenItemForm.category}
                onChange={(e) => setKitchenItemForm({ ...kitchenItemForm, category: e.target.value })}
                className={inputCls}
              >
                {KITCHEN_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Unit *</label>
              <select
                value={kitchenItemForm.unit}
                onChange={(e) => setKitchenItemForm({ ...kitchenItemForm, unit: e.target.value })}
                className={inputCls}
              >
                {KITCHEN_UNITS.map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Minimum Stock Alert Level *</label>
              <input
                type="number"
                min={0}
                step="0.01"
                required
                value={kitchenItemForm.min_stock_level}
                onChange={(e) => setKitchenItemForm({ ...kitchenItemForm, min_stock_level: e.target.value })}
                className={inputCls}
              />
            </div>
            {!editingKitchenItem && (
              <div>
                <label className={labelCls}>Opening Stock</label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={kitchenItemForm.opening_stock}
                  onChange={(e) => setKitchenItemForm({ ...kitchenItemForm, opening_stock: e.target.value })}
                  className={inputCls}
                />
              </div>
            )}
            <div>
              <label className={labelCls}>Default Unit Price (INR)</label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={kitchenItemForm.last_unit_price}
                onChange={(e) => setKitchenItemForm({ ...kitchenItemForm, last_unit_price: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Default Supplier</label>
              <input
                type="text"
                value={kitchenItemForm.default_supplier}
                onChange={(e) => setKitchenItemForm({ ...kitchenItemForm, default_supplier: e.target.value })}
                placeholder="Shop / Vendor name"
                className={inputCls}
              />
            </div>
            <div className="sm:col-span-2">
              <label className={labelCls}>Notes</label>
              <input
                type="text"
                value={kitchenItemForm.notes}
                onChange={(e) => setKitchenItemForm({ ...kitchenItemForm, notes: e.target.value })}
                className={inputCls}
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setKitchenItemModalOpen(false)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" disabled={kitchenItemSaving} className={primaryBtnCls}>
              {kitchenItemSaving ? 'Saving...' : editingKitchenItem ? 'Update Item' : 'Add Item'}
            </button>
          </div>
        </form>
      </Modal>

      {/* 11. Kitchen Stock Movement Modal */}
      <Modal
        open={Boolean(kitchenTxTarget)}
        title={`${kitchenTxTarget?.tx_type || ''} — ${kitchenTxTarget?.item.item_name || ''}`}
        subtitle={
          kitchenTxTarget
            ? `Current Stock: ${kitchenTxTarget.item.current_stock} ${kitchenTxTarget.item.unit} · Site: ${kitchenTxTarget.item.location_name}`
            : ''
        }
        onClose={() => setKitchenTxTarget(null)}
        maxWidth="max-w-lg"
      >
        <form onSubmit={handleSaveKitchenTx} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>Date *</label>
              <input
                type="date"
                required
                value={kitchenTxForm.tx_date}
                onChange={(e) => setKitchenTxForm({ ...kitchenTxForm, tx_date: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>
                Quantity ({kitchenTxTarget?.item.unit}) *{' '}
                {kitchenTxTarget?.tx_type === 'Adjustment' ? '(+ or -)' : ''}
              </label>
              <input
                type="number"
                required
                step="0.01"
                min={kitchenTxTarget?.tx_type === 'Adjustment' ? undefined : 0.01}
                value={kitchenTxForm.quantity}
                onChange={(e) => {
                  const q = e.target.value;
                  const up = Number(kitchenTxForm.unit_price || 0);
                  const autoTotal =
                    kitchenTxTarget?.tx_type === 'Purchase' && q && up > 0
                      ? String(Math.round(Number(q) * up * 100) / 100)
                      : kitchenTxForm.total_cost;
                  setKitchenTxForm({ ...kitchenTxForm, quantity: q, total_cost: autoTotal });
                }}
                className={inputCls}
              />
            </div>
          </div>

          {kitchenTxTarget?.tx_type === 'Purchase' && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Unit Price (INR)</label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={kitchenTxForm.unit_price}
                    onChange={(e) => {
                      const up = e.target.value;
                      const q = Number(kitchenTxForm.quantity || 0);
                      setKitchenTxForm({
                        ...kitchenTxForm,
                        unit_price: up,
                        total_cost: q > 0 && Number(up) > 0 ? String(Math.round(q * Number(up) * 100) / 100) : kitchenTxForm.total_cost,
                      });
                    }}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Total Cost (INR)</label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={kitchenTxForm.total_cost}
                    onChange={(e) => setKitchenTxForm({ ...kitchenTxForm, total_cost: e.target.value })}
                    className={inputCls}
                  />
                </div>
              </div>
              <div>
                <label className={labelCls}>Supplier Name</label>
                <input
                  type="text"
                  value={kitchenTxForm.supplier}
                  onChange={(e) => setKitchenTxForm({ ...kitchenTxForm, supplier: e.target.value })}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Upload Purchase Bill (PDF or Image)</label>
                <FileInputWithRemove
                  file={kitchenTxFile}
                  onChange={setKitchenTxFile}
                  accept=".pdf,.jpg,.jpeg,.png,.webp"
                />
              </div>
            </>
          )}

          <div>
            <label className={labelCls}>Remarks</label>
            <input
              type="text"
              value={kitchenTxForm.remarks}
              onChange={(e) => setKitchenTxForm({ ...kitchenTxForm, remarks: e.target.value })}
              placeholder="Reason / meal batch / physical stock check note"
              className={inputCls}
            />
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setKitchenTxTarget(null)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" disabled={kitchenTxSaving} className={primaryBtnCls}>
              {kitchenTxSaving ? 'Saving...' : `Record ${kitchenTxTarget?.tx_type}`}
            </button>
          </div>
        </form>
      </Modal>

      {/* 12. Kitchen Stock History Modal */}
      <Modal
        open={kitchenHistoryOpen}
        title={kitchenHistoryTitle}
        onClose={() => setKitchenHistoryOpen(false)}
        maxWidth="max-w-5xl"
      >
        {kitchenTxLoading ? (
          <div className="py-8 text-center text-sm text-slate-500">Loading stock movement history...</div>
        ) : kitchenTransactions.length === 0 ? (
          <div className="py-8 text-center text-sm text-slate-500">No kitchen stock transactions recorded yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-500 uppercase">
                  <th className="py-2.5 px-3">Date</th>
                  <th className="py-2.5 px-3">Type</th>
                  <th className="py-2.5 px-3">Item &amp; Site</th>
                  <th className="py-2.5 px-3 text-right">Qty</th>
                  <th className="py-2.5 px-3 text-right">Stock Change</th>
                  <th className="py-2.5 px-3 text-right">Total Cost</th>
                  <th className="py-2.5 px-3">Supplier &amp; Bill</th>
                  <th className="py-2.5 px-3">By User</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {kitchenTransactions.map((tx) => (
                  <tr key={tx.id}>
                    <td className="py-2.5 px-3 font-mono text-slate-600 whitespace-nowrap">{tx.tx_date}</td>
                    <td className="py-2.5 px-3 font-semibold text-slate-800">{tx.tx_type}</td>
                    <td className="py-2.5 px-3">
                      <div className="font-semibold text-slate-900">{tx.item_name}</div>
                      <div className="text-[11px] text-slate-500">{tx.location_name}</div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-semibold">
                      {tx.quantity} {tx.unit}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono text-slate-600">
                      {tx.stock_before} → {tx.stock_after}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-semibold text-slate-900">
                      {tx.total_cost > 0 ? formatINR(tx.total_cost) : '—'}
                    </td>
                    <td className="py-2.5 px-3">
                      <div>{tx.supplier || '—'}</div>
                      {tx.bill_file_id && (
                        <button
                          type="button"
                          onClick={() => void handleFileAccess(tx.bill_file_id!, tx.bill_file_name || 'bill', 'view')}
                          className="text-[#0B4EA2] hover:underline text-[11px] font-medium"
                        >
                          View Bill
                        </button>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-slate-600">
                      <div>{tx.created_by_name}</div>
                      {tx.remarks && <div className="text-[11px] text-slate-400">{tx.remarks}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Modal>

      {/* 13. Add LPG Cylinder Register Modal */}
      <Modal
        open={cylModalOpen}
        title="Add LPG Gas Cylinder Register"
        subtitle="Full, In-Use, Empty, and Refill Pending cylinders are strictly tracked separately."
        onClose={() => setCylModalOpen(false)}
        maxWidth="max-w-2xl"
      >
        <form onSubmit={handleSaveCylinder} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Site / Location *</label>
              <select
                required
                value={cylForm.location_id}
                onChange={(e) => setCylForm({ ...cylForm, location_id: e.target.value, room_id: '' })}
                className={inputCls}
              >
                <option value="">Select Site</option>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Kitchen / Room (Optional)</label>
              <select
                value={cylForm.room_id}
                onChange={(e) => setCylForm({ ...cylForm, room_id: e.target.value })}
                className={inputCls}
              >
                <option value="">Shared Site Kitchen</option>
                {rooms
                  .filter((r) => !cylForm.location_id || String(r.location_id) === String(cylForm.location_id))
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.room_code}
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Cylinder Type *</label>
              <select
                value={cylForm.cylinder_type}
                onChange={(e) => setCylForm({ ...cylForm, cylinder_type: e.target.value })}
                className={inputCls}
              >
                {CYLINDER_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Cylinder Number / Consumer ID</label>
              <input
                type="text"
                value={cylForm.cylinder_number}
                onChange={(e) => setCylForm({ ...cylForm, cylinder_number: e.target.value })}
                placeholder="Optional cylinder / consumer ref"
                className={inputCls}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 p-3 bg-slate-50 border border-slate-200 rounded-md">
            <div>
              <label className={labelCls}>Full (Ready)</label>
              <input
                type="number"
                min={0}
                value={cylForm.full_count}
                onChange={(e) => setCylForm({ ...cylForm, full_count: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>In-Use</label>
              <input
                type="number"
                min={0}
                value={cylForm.in_use_count}
                onChange={(e) => setCylForm({ ...cylForm, in_use_count: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Empty</label>
              <input
                type="number"
                min={0}
                value={cylForm.empty_count}
                onChange={(e) => setCylForm({ ...cylForm, empty_count: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Refill Pending</label>
              <input
                type="number"
                min={0}
                value={cylForm.refill_pending_count}
                onChange={(e) => setCylForm({ ...cylForm, refill_pending_count: e.target.value })}
                className={inputCls}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Low Full Cylinder Alert Level</label>
              <input
                type="number"
                min={0}
                value={cylForm.min_full_alert}
                onChange={(e) => setCylForm({ ...cylForm, min_full_alert: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Purchase / Refill Date</label>
              <input
                type="date"
                value={cylForm.last_refill_date}
                onChange={(e) => setCylForm({ ...cylForm, last_refill_date: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Cost per Cylinder (INR)</label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={cylForm.last_cost}
                onChange={(e) => setCylForm({ ...cylForm, last_cost: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Gas Agency / Supplier</label>
              <input
                type="text"
                value={cylForm.supplier}
                onChange={(e) => setCylForm({ ...cylForm, supplier: e.target.value })}
                placeholder="e.g. Indane Gas Agency"
                className={inputCls}
              />
            </div>
            <div className="sm:col-span-2">
              <label className={labelCls}>Upload Receipt (PDF or Image)</label>
              <FileInputWithRemove
                file={cylReceiptFile}
                onChange={setCylReceiptFile}
                accept=".pdf,.jpg,.jpeg,.png,.webp"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setCylModalOpen(false)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" disabled={cylSaving} className={primaryBtnCls}>
              {cylSaving ? 'Saving...' : 'Create LPG Register'}
            </button>
          </div>
        </form>
      </Modal>

      {/* 14. LPG Action Modal */}
      <Modal
        open={Boolean(cylActionTarget)}
        title={`${cylActionForm.action_type} — ${cylActionTarget?.cylinder.cylinder_type || ''}`}
        subtitle={
          cylActionTarget
            ? `Current: Full ${cylActionTarget.cylinder.full_count} | In-Use ${cylActionTarget.cylinder.in_use_count} | Empty ${cylActionTarget.cylinder.empty_count} | Refill Pending ${cylActionTarget.cylinder.refill_pending_count}`
            : ''
        }
        onClose={() => setCylActionTarget(null)}
        maxWidth="max-w-lg"
      >
        <form onSubmit={handleSaveCylAction} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>Action *</label>
              <select
                value={cylActionForm.action_type}
                onChange={(e) => setCylActionForm({ ...cylActionForm, action_type: e.target.value })}
                className={inputCls}
              >
                <option value="Issue to Kitchen (In-Use)">Issue to Kitchen (In-Use)</option>
                <option value="Mark Empty (Consumed)">Mark Empty (Consumed)</option>
                <option value="Send Empty for Refill">Send Empty for Refill</option>
                <option value="Refill Received">Refill Received</option>
                <option value="New Full Purchase">New Full Purchase</option>
                {perms.is_admin && <option value="Return/Adjustment">Return/Adjustment (Admin)</option>}
              </select>
            </div>
            <div>
              <label className={labelCls}>Date *</label>
              <input
                type="date"
                required
                value={cylActionForm.action_date}
                onChange={(e) => setCylActionForm({ ...cylActionForm, action_date: e.target.value })}
                className={inputCls}
              />
            </div>
          </div>

          {cylActionForm.action_type === 'Return/Adjustment' ? (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 p-3 bg-slate-50 border border-slate-200 rounded-md">
              <div>
                <label className={labelCls}>Full</label>
                <input
                  type="number"
                  min={0}
                  value={cylActionForm.full_count}
                  onChange={(e) => setCylActionForm({ ...cylActionForm, full_count: e.target.value })}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>In-Use</label>
                <input
                  type="number"
                  min={0}
                  value={cylActionForm.in_use_count}
                  onChange={(e) => setCylActionForm({ ...cylActionForm, in_use_count: e.target.value })}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Empty</label>
                <input
                  type="number"
                  min={0}
                  value={cylActionForm.empty_count}
                  onChange={(e) => setCylActionForm({ ...cylActionForm, empty_count: e.target.value })}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Pending</label>
                <input
                  type="number"
                  min={0}
                  value={cylActionForm.refill_pending_count}
                  onChange={(e) => setCylActionForm({ ...cylActionForm, refill_pending_count: e.target.value })}
                  className={inputCls}
                />
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Quantity (Cylinders) *</label>
                <input
                  type="number"
                  required
                  min={1}
                  max={500}
                  value={cylActionForm.quantity}
                  onChange={(e) => setCylActionForm({ ...cylActionForm, quantity: e.target.value })}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Cylinder No / Ref</label>
                <input
                  type="text"
                  value={cylActionForm.cylinder_number}
                  onChange={(e) => setCylActionForm({ ...cylActionForm, cylinder_number: e.target.value })}
                  className={inputCls}
                />
              </div>
            </div>
          )}

          {(cylActionForm.action_type === 'New Full Purchase' || cylActionForm.action_type === 'Refill Received') && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Cost per Cylinder (INR)</label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={cylActionForm.unit_cost}
                    onChange={(e) => setCylActionForm({ ...cylActionForm, unit_cost: e.target.value })}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Total Cost (Auto if blank)</label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={cylActionForm.total_cost}
                    onChange={(e) => setCylActionForm({ ...cylActionForm, total_cost: e.target.value })}
                    className={inputCls}
                  />
                </div>
              </div>
              <div>
                <label className={labelCls}>Gas Agency / Supplier</label>
                <input
                  type="text"
                  value={cylActionForm.supplier}
                  onChange={(e) => setCylActionForm({ ...cylActionForm, supplier: e.target.value })}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Upload Receipt (PDF or Image)</label>
                <FileInputWithRemove
                  file={cylActionFile}
                  onChange={setCylActionFile}
                  accept=".pdf,.jpg,.jpeg,.png,.webp"
                />
              </div>
            </>
          )}

          <div>
            <label className={labelCls}>Remarks</label>
            <input
              type="text"
              value={cylActionForm.remarks}
              onChange={(e) => setCylActionForm({ ...cylActionForm, remarks: e.target.value })}
              className={inputCls}
            />
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setCylActionTarget(null)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" disabled={cylActionSaving} className={primaryBtnCls}>
              {cylActionSaving ? 'Updating...' : 'Confirm Action'}
            </button>
          </div>
        </form>
      </Modal>

      {/* 15. LPG Logs Modal */}
      <Modal
        open={cylLogsOpen}
        title={cylLogsTitle}
        onClose={() => setCylLogsOpen(false)}
        maxWidth="max-w-5xl"
      >
        {cylLogsLoading ? (
          <div className="py-8 text-center text-sm text-slate-500">Loading LPG cylinder logs...</div>
        ) : cylLogs.length === 0 ? (
          <div className="py-8 text-center text-sm text-slate-500">No LPG refill or usage logs recorded yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-500 uppercase">
                  <th className="py-2.5 px-3">Date</th>
                  <th className="py-2.5 px-3">Action</th>
                  <th className="py-2.5 px-3">Type &amp; Site</th>
                  <th className="py-2.5 px-3 text-right">Qty</th>
                  <th className="py-2.5 px-3 text-right">Cost</th>
                  <th className="py-2.5 px-3">Balance After (F / U / E / P)</th>
                  <th className="py-2.5 px-3">Receipt</th>
                  <th className="py-2.5 px-3">Recorded By</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {cylLogs.map((lg) => (
                  <tr key={lg.id}>
                    <td className="py-2.5 px-3 font-mono text-slate-600 whitespace-nowrap">{lg.action_date}</td>
                    <td className="py-2.5 px-3 font-semibold text-slate-900">{lg.action_type}</td>
                    <td className="py-2.5 px-3">
                      <div className="font-medium text-slate-800">{lg.cylinder_type}</div>
                      <div className="text-[11px] text-slate-500">{lg.location_name}</div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-semibold">{lg.quantity}</td>
                    <td className="py-2.5 px-3 text-right font-mono">
                      {lg.total_cost > 0 ? formatINR(lg.total_cost) : '—'}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-slate-700 whitespace-nowrap">
                      {lg.full_after} / {lg.in_use_after} / {lg.empty_after} / {lg.refill_pending_after}
                    </td>
                    <td className="py-2.5 px-3">
                      {lg.receipt_file_id ? (
                        <button
                          type="button"
                          onClick={() => void handleFileAccess(lg.receipt_file_id!, lg.receipt_file_name || 'lpg-receipt', 'view')}
                          className="text-[#0B4EA2] hover:underline font-medium"
                        >
                          View
                        </button>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-slate-600">
                      <div>{lg.created_by_name}</div>
                      {lg.remarks && <div className="text-[11px] text-slate-400">{lg.remarks}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Modal>

      {/* Archive Confirmations */}
      <ConfirmDeleteModal
        open={Boolean(deleteRoomTarget)}
        title="Archive Accommodation Room"
        itemLabel={deleteRoomTarget ? `${deleteRoomTarget.room_code} (${deleteRoomTarget.location_name})` : ''}
        busy={deletingBusy}
        onCancel={() => setDeleteRoomTarget(null)}
        onConfirm={() => void handleArchiveRoom()}
      />
      <ConfirmDeleteModal
        open={Boolean(deleteRentTarget)}
        title="Archive Rent Record"
        itemLabel={
          deleteRentTarget
            ? `${deleteRentTarget.room_code} — ${formatMonthYear(deleteRentTarget.rent_month, deleteRentTarget.rent_year)}`
            : ''
        }
        busy={deletingBusy}
        onCancel={() => setDeleteRentTarget(null)}
        onConfirm={() => void handleArchiveRent()}
      />
      <ConfirmDeleteModal
        open={Boolean(deleteKitchenTarget)}
        title="Archive Kitchen Item"
        itemLabel={deleteKitchenTarget ? `${deleteKitchenTarget.item_name} (${deleteKitchenTarget.location_name})` : ''}
        busy={deletingBusy}
        onCancel={() => setDeleteKitchenTarget(null)}
        onConfirm={() => void handleArchiveKitchenItem()}
      />
      <ConfirmDeleteModal
        open={Boolean(deleteCylTarget)}
        title="Archive LPG Cylinder Register"
        itemLabel={deleteCylTarget ? `${deleteCylTarget.cylinder_type} (${deleteCylTarget.location_name})` : ''}
        busy={deletingBusy}
        onCancel={() => setDeleteCylTarget(null)}
        onConfirm={() => void handleArchiveCylinder()}
      />
    </div>
  );
}
