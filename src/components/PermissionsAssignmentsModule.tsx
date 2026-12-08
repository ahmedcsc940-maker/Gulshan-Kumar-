import React, { useEffect, useMemo, useState } from 'react';
import {
  Briefcase,
  Layers,
  Save,
  Search,
  Shield,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
} from 'lucide-react';
import { apiFetch, type AuthUser, type GranularPermissions } from '../lib/api';
import { EmptyState, InlineAlert, Modal, SectionHeader, StatusText } from './ui';

interface ManagedUserRow {
  id: number;
  full_name: string;
  email: string;
  mobile: string;
  role: string;
  sub_role: string;
  designation: 'Staff' | 'HR' | 'Supervisor';
  is_active: number;
  can_view_full_bank_details: number;
  use_custom_permissions: number;
  granular_permissions: GranularPermissions;
  active_work_order_assignments: number;
}

interface ContractOption {
  id: number;
  location_id: number;
  work_order_number: string;
  client_name: string;
  description: string;
  start_date: string;
  end_date: string;
  status: string;
  location_name: string;
}

interface WorkOrderAssignmentRow {
  id: number;
  contract_id: number;
  location_id: number;
  user_id: number;
  designation: 'Staff' | 'HR' | 'Supervisor';
  responsibilities: string;
  start_date: string;
  end_date: string;
  is_active: number;
  work_order_number: string;
  work_order_description: string;
  client_name: string;
  work_start_date: string;
  work_end_date: string;
  contract_status: string;
  location_name: string;
  user_name: string;
  user_email: string;
  user_sub_role: string;
  user_is_active: number;
}

interface PermissionGroup {
  title: string;
  subtitle: string;
  items: Array<{ key: keyof GranularPermissions; label: string; adminLocked?: boolean }>;
}

const PERMISSION_GROUPS: PermissionGroup[] = [
  {
    title: 'Core Workspace & Scope',
    subtitle: 'Dashboard and assigned Work Order visibility',
    items: [
      { key: 'dashboard_view', label: 'View Dashboard' },
      { key: 'work_orders_view', label: 'View Assigned Work Orders' },
      { key: 'work_orders_manage', label: 'Edit Assigned Work Orders / Progress' },
      { key: 'locations_view', label: 'View Sites (via Assigned Work Orders)' },
      { key: 'locations_manage', label: 'Manage Sites (Admin Controlled)' },
    ],
  },
  {
    title: 'Manpower & Attendance',
    subtitle: 'Worker records and attendance approvals',
    items: [
      { key: 'workers_view', label: 'View Assigned Workers' },
      { key: 'workers_add', label: 'Add Workers' },
      { key: 'workers_edit', label: 'Edit Workers' },
      { key: 'workers_delete', label: 'Remove Manpower (Admin Only)', adminLocked: true },
      { key: 'attendance_view', label: 'View Attendance' },
      { key: 'attendance_manage', label: 'Mark & Submit Attendance' },
      { key: 'attendance_approve', label: 'Approve / Reject Attendance' },
    ],
  },
  {
    title: 'Payroll & Wages',
    subtitle: 'Monthly payroll processing & labour payments',
    items: [
      { key: 'payroll_view', label: 'View Payroll & Wages' },
      { key: 'payroll_manage', label: 'Generate / Edit Payroll' },
      { key: 'payroll_approve', label: 'Approve Payroll' },
    ],
  },
  {
    title: 'Daily Expenses (Debit)',
    subtitle: 'Recording, editing, and approving site expenses',
    items: [
      { key: 'expenses_view', label: 'View Daily Expenses' },
      { key: 'expenses_add', label: 'Add Daily Expenses' },
      { key: 'expenses_edit', label: 'Edit Pending Expenses' },
      { key: 'expenses_delete', label: 'Delete Pending Expenses' },
      { key: 'expenses_approve', label: 'Approve / Reject Expenses' },
    ],
  },
  {
    title: 'Daily Credits (Money Received)',
    subtitle: 'Recording and verifying incoming receipts',
    items: [
      { key: 'credits_view', label: 'View Daily Credits' },
      { key: 'credits_add', label: 'Add Daily Credits' },
      { key: 'credits_edit', label: 'Edit Pending Credits' },
      { key: 'credits_delete', label: 'Delete Pending Credits' },
      { key: 'credits_approve', label: 'Verify / Approve Credits' },
    ],
  },
  {
    title: 'Materials, Documents & Folders',
    subtitle: 'Inventory control and document repositories',
    items: [
      { key: 'materials_view', label: 'View Material Stock' },
      { key: 'materials_manage', label: 'Manage Material Stock' },
      { key: 'documents_view', label: 'View & Download Documents' },
      { key: 'documents_upload', label: 'Upload Documents' },
      { key: 'documents_delete', label: 'Delete Permitted Documents' },
      { key: 'folders_manage', label: 'Create / Manage Folders' },
    ],
  },
  {
    title: 'Banking, RA Bills & Reports',
    subtitle: 'Financial statements, billing, and exports',
    items: [
      { key: 'bank_view', label: 'View Bank Transactions' },
      { key: 'bank_manage', label: 'Upload / Reconcile Bank' },
      { key: 'ra_bills_view', label: 'View RA Bills & Receipts' },
      { key: 'ra_bills_manage', label: 'Manage RA Bills' },
      { key: 'reports_view', label: 'View Reports & Summaries' },
      { key: 'reports_export', label: 'Export / Print Reports' },
      { key: 'can_self_approve', label: 'Allow Self-Approval (Opt-In)' },
    ],
  },
  {
    title: 'Accommodation, Rent & Kitchen',
    subtitle: 'Worker rooms, room rent register, kitchen stock, and LPG cylinders',
    items: [
      { key: 'accommodation_view', label: 'View Assigned Rooms, Rent & Kitchen' },
      { key: 'accommodation_manage', label: 'Manage Rooms & Transfer Workers' },
      { key: 'rent_manage', label: 'Manage Room Rent & Upload Receipts' },
      { key: 'kitchen_manage', label: 'Manage Kitchen Stock & Purchases' },
      { key: 'cylinder_manage', label: 'Manage LPG Cylinders & Refills' },
    ],
  },
];

const ALL_FALSE: GranularPermissions = {
  dashboard_view: false,
  locations_view: false,
  locations_manage: false,
  work_orders_view: false,
  work_orders_manage: false,
  workers_view: false,
  workers_add: false,
  workers_edit: false,
  workers_delete: false,
  attendance_view: false,
  attendance_manage: false,
  attendance_approve: false,
  payroll_view: false,
  payroll_manage: false,
  payroll_approve: false,
  expenses_view: false,
  expenses_add: false,
  expenses_edit: false,
  expenses_delete: false,
  expenses_approve: false,
  credits_view: false,
  credits_add: false,
  credits_edit: false,
  credits_delete: false,
  credits_approve: false,
  materials_view: false,
  materials_manage: false,
  documents_view: false,
  documents_upload: false,
  documents_delete: false,
  folders_manage: false,
  bank_view: false,
  bank_manage: false,
  ra_bills_view: false,
  ra_bills_manage: false,
  reports_view: false,
  reports_export: false,
  can_self_approve: false,
  accommodation_view: false,
  accommodation_manage: false,
  rent_manage: false,
  kitchen_manage: false,
  cylinder_manage: false,
};

export function PermissionsAssignmentsModule({ user }: { user: AuthUser }) {
  const [tab, setTab] = useState<'work-orders' | 'permissions'>('work-orders');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const [users, setUsers] = useState<ManagedUserRow[]>([]);
  const [contracts, setContracts] = useState<ContractOption[]>([]);
  const [woAssignments, setWoAssignments] = useState<WorkOrderAssignmentRow[]>([]);

  // Permissions Editor State
  const [userSearch, setUserSearch] = useState('');
  const [designationFilter, setDesignationFilter] = useState<'ALL' | 'Staff' | 'HR' | 'Supervisor'>('ALL');
  const [selectedUserId, setSelectedUserId] = useState<number | null>(null);
  const [draftPerms, setDraftPerms] = useState<GranularPermissions>(ALL_FALSE);
  const [draftFullBank, setDraftFullBank] = useState(false);
  const [savingPerms, setSavingPerms] = useState(false);

  // Work Order Assignments Table Filters
  const [woFilterContractId, setWoFilterContractId] = useState('');
  const [woFilterUserId, setWoFilterUserId] = useState('');
  const [woFilterDesignation, setWoFilterDesignation] = useState<'ALL' | 'Staff' | 'HR' | 'Supervisor'>('ALL');

  // Modal 1: 1 Work Order -> Unlimited Staff, HR & Supervisors
  const [byWoOpen, setByWoOpen] = useState(false);
  const [byWoContractId, setByWoContractId] = useState('');
  const [byWoUserIds, setByWoUserIds] = useState<number[]>([]);
  const [byWoUserSearch, setByWoUserSearch] = useState('');
  const [byWoRoleFilter, setByWoRoleFilter] = useState<'ALL' | 'Staff' | 'HR' | 'Supervisor'>('ALL');
  const [byWoResponsibilities, setByWoResponsibilities] = useState('');
  const [byWoStartDate, setByWoStartDate] = useState(new Date().toISOString().slice(0, 10));
  const [byWoEndDate, setByWoEndDate] = useState('');
  const [savingByWo, setSavingByWo] = useState(false);

  // Modal 2: 1 Member (Staff / HR / Supervisor) -> Unlimited Work Orders
  const [byUserOpen, setByUserOpen] = useState(false);
  const [byUserId, setByUserId] = useState('');
  const [byUserContractIds, setByUserContractIds] = useState<number[]>([]);
  const [byUserWoSearch, setByUserWoSearch] = useState('');
  const [byUserResponsibilities, setByUserResponsibilities] = useState('');
  const [byUserStartDate, setByUserStartDate] = useState(new Date().toISOString().slice(0, 10));
  const [byUserEndDate, setByUserEndDate] = useState('');
  const [savingByUser, setSavingByUser] = useState(false);

  const loadOverview = async () => {
    setLoading(true);
    setError('');
    try {
      const data = await apiFetch<{
        users: ManagedUserRow[];
        contracts: ContractOption[];
        work_order_assignments: WorkOrderAssignmentRow[];
      }>('/api/admin/permissions/overview');
      setUsers(data.users || []);
      setContracts(data.contracts || []);
      setWoAssignments(data.work_order_assignments || []);
      if (data.users.length > 0 && !selectedUserId) {
        const first = data.users[0];
        setSelectedUserId(first.id);
        setDraftPerms({ ...first.granular_permissions });
        setDraftFullBank(Number(first.can_view_full_bank_details || 0) === 1);
      } else if (selectedUserId) {
        const matched = data.users.find((u) => u.id === selectedUserId);
        if (matched) {
          setDraftPerms({ ...matched.granular_permissions });
          setDraftFullBank(Number(matched.can_view_full_bank_details || 0) === 1);
        }
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load permissions and assignments');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadOverview();
  }, []);

  const activeUsers = useMemo(() => users.filter((u) => u.is_active === 1), [users]);

  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    return users.filter((u) => {
      if (designationFilter !== 'ALL' && u.designation !== designationFilter) return false;
      if (!q) return true;
      return (
        u.full_name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        (u.sub_role || '').toLowerCase().includes(q) ||
        String(u.id) === q
      );
    });
  }, [users, userSearch, designationFilter]);

  const selectedUser = useMemo(
    () => users.find((u) => u.id === selectedUserId) || null,
    [users, selectedUserId]
  );

  const handleSelectUser = (u: ManagedUserRow) => {
    setSelectedUserId(u.id);
    setDraftPerms({ ...u.granular_permissions });
    setDraftFullBank(Number(u.can_view_full_bank_details || 0) === 1);
    setSuccess('');
    setError('');
  };

  const togglePerm = (key: keyof GranularPermissions) => {
    if (key === 'workers_delete') return;
    setDraftPerms((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const applyPreset = (preset: 'staff' | 'hr' | 'supervisor' | 'readonly' | 'clear') => {
    if (preset === 'clear') {
      setDraftPerms({ ...ALL_FALSE, dashboard_view: true });
      return;
    }
    if (preset === 'readonly') {
      setDraftPerms({
        ...ALL_FALSE,
        dashboard_view: true,
        locations_view: true,
        work_orders_view: true,
        workers_view: true,
        attendance_view: true,
        expenses_view: true,
        credits_view: true,
        materials_view: true,
        documents_view: true,
        reports_view: true,
      });
      return;
    }
    if (preset === 'supervisor') {
      setDraftPerms({
        ...ALL_FALSE,
        dashboard_view: true,
        locations_view: true,
        work_orders_view: true,
        work_orders_manage: true,
        workers_view: true,
        attendance_view: true,
        attendance_manage: true,
        expenses_view: true,
        expenses_add: true,
        materials_view: true,
        materials_manage: true,
        documents_view: true,
        documents_upload: true,
      });
      return;
    }
    if (preset === 'hr') {
      setDraftPerms({
        ...ALL_FALSE,
        dashboard_view: true,
        locations_view: true,
        work_orders_view: true,
        workers_view: true,
        workers_add: true,
        workers_edit: true,
        attendance_view: true,
        attendance_manage: true,
        payroll_view: true,
        payroll_manage: true,
        documents_view: true,
        documents_upload: true,
        reports_view: true,
        reports_export: true,
      });
      return;
    }
    setDraftPerms({
      ...ALL_FALSE,
      dashboard_view: true,
      locations_view: true,
      work_orders_view: true,
      work_orders_manage: true,
      workers_view: true,
      workers_add: true,
      workers_edit: true,
      attendance_view: true,
      attendance_manage: true,
      payroll_view: true,
      payroll_manage: true,
      expenses_view: true,
      expenses_add: true,
      expenses_edit: true,
      credits_view: true,
      credits_add: true,
      materials_view: true,
      materials_manage: true,
      documents_view: true,
      documents_upload: true,
      ra_bills_view: true,
      reports_view: true,
      reports_export: true,
    });
  };

  const handleSavePermissions = async () => {
    if (!selectedUser) return;
    setSavingPerms(true);
    setError('');
    setSuccess('');
    try {
      await apiFetch(`/api/admin/permissions/users/${selectedUser.id}`, {
        method: 'PUT',
        body: {
          permissions: draftPerms,
          use_custom_permissions: true,
          can_view_full_bank_details: draftFullBank,
        },
      });
      setSuccess(`Saved custom permissions for ${selectedUser.full_name}. Enforced immediately across all assigned Work Orders.`);
      await loadOverview();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save user permissions');
    } finally {
      setSavingPerms(false);
    }
  };

  const openByWorkOrderModal = (presetContractId?: number) => {
    const cid = presetContractId ? String(presetContractId) : contracts[0] ? String(contracts[0].id) : '';
    setByWoContractId(cid);
    const currentIds = cid
      ? woAssignments.filter((a) => String(a.contract_id) === cid && a.is_active === 1).map((a) => a.user_id)
      : [];
    setByWoUserIds(Array.from(new Set(currentIds)));
    setByWoUserSearch('');
    setByWoRoleFilter('ALL');
    setByWoResponsibilities('');
    setByWoStartDate(new Date().toISOString().slice(0, 10));
    setByWoEndDate('');
    setByWoOpen(true);
  };

  const handleByWoContractChange = (cid: string) => {
    setByWoContractId(cid);
    const currentIds = cid
      ? woAssignments.filter((a) => String(a.contract_id) === cid && a.is_active === 1).map((a) => a.user_id)
      : [];
    setByWoUserIds(Array.from(new Set(currentIds)));
  };

  const openByUserModal = (presetUserId?: number) => {
    const uid = presetUserId ? String(presetUserId) : activeUsers[0] ? String(activeUsers[0].id) : '';
    setByUserId(uid);
    const currentCids = uid
      ? woAssignments.filter((a) => String(a.user_id) === uid && a.is_active === 1).map((a) => a.contract_id)
      : [];
    setByUserContractIds(Array.from(new Set(currentCids)));
    setByUserWoSearch('');
    setByUserResponsibilities('');
    setByUserStartDate(new Date().toISOString().slice(0, 10));
    setByUserEndDate('');
    setByUserOpen(true);
  };

  const handleByUserChange = (uid: string) => {
    setByUserId(uid);
    const currentCids = uid
      ? woAssignments.filter((a) => String(a.user_id) === uid && a.is_active === 1).map((a) => a.contract_id)
      : [];
    setByUserContractIds(Array.from(new Set(currentCids)));
  };

  const handleSaveByWorkOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!byWoContractId) return;
    setSavingByWo(true);
    setError('');
    setSuccess('');
    try {
      const res = await apiFetch<{ ok: boolean; assigned_count: number }>('/api/admin/work-order-assignments/bulk', {
        method: 'POST',
        body: {
          mode: 'by_work_order',
          contract_id: Number(byWoContractId),
          user_ids: byWoUserIds,
          responsibilities: byWoResponsibilities,
          start_date: byWoStartDate,
          end_date: byWoEndDate,
          replace_existing: true,
        },
      });
      setByWoOpen(false);
      setSuccess(`Updated Work Order team: ${res.assigned_count} member(s) actively assigned.`);
      await loadOverview();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save work order team assignments');
    } finally {
      setSavingByWo(false);
    }
  };

  const handleSaveByUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!byUserId) return;
    setSavingByUser(true);
    setError('');
    setSuccess('');
    try {
      const res = await apiFetch<{ ok: boolean; assigned_count: number }>('/api/admin/work-order-assignments/bulk', {
        method: 'POST',
        body: {
          mode: 'by_user',
          user_id: Number(byUserId),
          contract_ids: byUserContractIds,
          responsibilities: byUserResponsibilities,
          start_date: byUserStartDate,
          end_date: byUserEndDate,
          replace_existing: true,
        },
      });
      setByUserOpen(false);
      setSuccess(`Updated member assignments: ${res.assigned_count} Work Order(s) actively assigned.`);
      await loadOverview();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save member work order assignments');
    } finally {
      setSavingByUser(false);
    }
  };

  const handleToggleWoAssignment = async (row: WorkOrderAssignmentRow) => {
    setError('');
    try {
      await apiFetch(`/api/admin/work-order-assignments/${row.id}`, {
        method: 'PUT',
        body: { is_active: row.is_active ? 0 : 1 },
      });
      await loadOverview();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update assignment status');
    }
  };

  const handleRemoveWoAssignment = async (row: WorkOrderAssignmentRow) => {
    setError('');
    setSuccess('');
    try {
      await apiFetch(`/api/admin/work-order-assignments/${row.id}`, { method: 'DELETE' });
      setSuccess(`Removed ${row.user_name} from Work Order ${row.work_order_number}. Historical records remain preserved.`);
      await loadOverview();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to remove work order assignment');
    }
  };

  if (user.role !== 'admin') {
    return (
      <InlineAlert
        type="error"
        message="Access restricted to Administrator only. Staff, HR, and Supervisors cannot view or modify permission settings."
      />
    );
  }

  const visibleWoAssignments = woAssignments.filter((r) => {
    if (woFilterContractId && String(r.contract_id) !== woFilterContractId) return false;
    if (woFilterUserId && String(r.user_id) !== woFilterUserId) return false;
    if (woFilterDesignation !== 'ALL' && r.designation !== woFilterDesignation) return false;
    return true;
  });

  const filteredModalUsers = activeUsers.filter((u) => {
    if (byWoRoleFilter !== 'ALL' && u.designation !== byWoRoleFilter) return false;
    const q = byWoUserSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      u.full_name.toLowerCase().includes(q) ||
      u.email.toLowerCase().includes(q) ||
      u.designation.toLowerCase().includes(q) ||
      (u.sub_role || '').toLowerCase().includes(q)
    );
  });

  const filteredModalContracts = contracts.filter((c) => {
    const q = byUserWoSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      c.work_order_number.toLowerCase().includes(q) ||
      c.client_name.toLowerCase().includes(q) ||
      c.location_name.toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Work Order Assignments & Permissions"
        subtitle="Work Order–wise access only (not location-wise). Assign unlimited Staff, HR, and Supervisors to any Work Order — and assign multiple Work Orders to any member."
        actions={
          tab === 'work-orders' ? (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => openByWorkOrderModal(woFilterContractId ? Number(woFilterContractId) : undefined)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#0F2A4A] hover:bg-[#163A66] text-white text-xs font-medium rounded-md"
              >
                <UserPlus className="w-4 h-4" /> Assign Team to Work Order
              </button>
              <button
                type="button"
                onClick={() => openByUserModal(woFilterUserId ? Number(woFilterUserId) : undefined)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-medium rounded-md"
              >
                <Layers className="w-4 h-4" /> Assign Work Orders to Member
              </button>
            </div>
          ) : undefined
        }
      />

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      {/* Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="bg-white border border-slate-200 rounded-lg p-4 flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">Managed Team (Unlimited)</p>
            <p className="text-xl font-bold text-slate-900 mt-1">{users.length}</p>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Staff: {users.filter((u) => u.designation === 'Staff').length} · HR: {users.filter((u) => u.designation === 'HR').length} · Supervisors: {users.filter((u) => u.designation === 'Supervisor').length}
            </p>
          </div>
          <Users className="w-7 h-7 text-[#0F2A4A]/70" />
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4 flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">Active Work Order Assignments</p>
            <p className="text-xl font-bold text-slate-900 mt-1">{woAssignments.filter((a) => a.is_active === 1).length}</p>
            <p className="text-[11px] text-slate-500 mt-0.5">Unlimited members per WO · Many WOs per member</p>
          </div>
          <UserCheck className="w-7 h-7 text-emerald-600/80" />
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4 flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">Active Work Orders</p>
            <p className="text-xl font-bold text-slate-900 mt-1">{contracts.length}</p>
            <p className="text-[11px] text-slate-500 mt-0.5">Strict Work Order–only access enforced</p>
          </div>
          <Briefcase className="w-7 h-7 text-amber-600/80" />
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2">
        <button
          type="button"
          onClick={() => setTab('work-orders')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md transition-colors ${
            tab === 'work-orders'
              ? 'bg-[#0F2A4A] text-white'
              : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
          }`}
        >
          <Briefcase className="w-4 h-4" /> Work Order Assignments ({woAssignments.length})
        </button>
        <button
          type="button"
          onClick={() => setTab('permissions')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md transition-colors ${
            tab === 'permissions'
              ? 'bg-[#0F2A4A] text-white'
              : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
          }`}
        >
          <Shield className="w-4 h-4" /> User Permissions Matrix
        </button>
      </div>

      {loading ? (
        <div className="p-8 text-center text-sm text-slate-500">Loading work order assignments and permissions...</div>
      ) : tab === 'work-orders' ? (
        <div className="space-y-4">
          <div className="bg-blue-50/70 border border-blue-200 rounded-lg p-3.5 text-xs text-blue-950 flex items-start gap-2.5">
            <Briefcase className="w-4 h-4 shrink-0 mt-0.5 text-[#0F2A4A]" />
            <div>
              <span className="font-semibold">Work Order–Only Assignment Policy:</span> Staff, HR, and Supervisors are assigned strictly by <span className="font-semibold">Work Order</span> (never by entire location). You can assign unlimited team members to a single Work Order and assign multiple Work Orders to any Staff, HR, or Supervisor. Removing an assignment never deletes user accounts or past records.
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 bg-white border border-slate-200 rounded-lg p-3.5">
            <div className="flex items-center gap-2">
              <label className="text-xs font-semibold text-slate-700">Work Order:</label>
              <select
                value={woFilterContractId}
                onChange={(e) => setWoFilterContractId(e.target.value)}
                className="text-xs border border-slate-300 rounded-md px-2.5 py-1.5"
              >
                <option value="">All Work Orders ({contracts.length})</option>
                {contracts.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.work_order_number} — {c.client_name} ({c.location_name})
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center gap-2">
              <label className="text-xs font-semibold text-slate-700">Team Member:</label>
              <select
                value={woFilterUserId}
                onChange={(e) => setWoFilterUserId(e.target.value)}
                className="text-xs border border-slate-300 rounded-md px-2.5 py-1.5"
              >
                <option value="">All Members ({users.length})</option>
                {users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.full_name} ({u.designation})
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center gap-1.5">
              {(['ALL', 'Staff', 'HR', 'Supervisor'] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setWoFilterDesignation(d)}
                  className={`px-2.5 py-1 text-[11px] font-medium rounded border ${
                    woFilterDesignation === d
                      ? 'bg-[#0F2A4A] text-white border-[#0F2A4A]'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {d === 'ALL' ? 'All Roles' : d}
                </button>
              ))}
            </div>
          </div>

          {visibleWoAssignments.length === 0 ? (
            <EmptyState
              title="No work order assignments found"
              description="Click 'Assign Team to Work Order' to assign unlimited Staff, HR, and Supervisors to a Work Order, or 'Assign Work Orders to Member' to assign multiple Work Orders to any member."
            />
          ) : (
            <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase text-[11px]">
                    <th className="py-3 px-4">Work Order & Client</th>
                    <th className="py-3 px-4">Project Site</th>
                    <th className="py-3 px-4">Assigned Member</th>
                    <th className="py-3 px-4">Designation</th>
                    <th className="py-3 px-4">Responsibilities</th>
                    <th className="py-3 px-4">Duration</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {visibleWoAssignments.map((row) => (
                    <tr key={row.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4">
                        <span className="font-semibold text-slate-900">{row.work_order_number}</span>
                        <span className="block text-[11px] text-slate-600">{row.client_name}</span>
                        {row.work_order_description && (
                          <span className="block text-[10px] text-slate-400 truncate max-w-[220px]">
                            {row.work_order_description}
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-slate-700">{row.location_name}</td>
                      <td className="py-3 px-4">
                        <span className="font-medium text-slate-900">{row.user_name}</span>
                        <span className="block text-[11px] text-slate-500">ID #{row.user_id} · {row.user_email}</span>
                      </td>
                      <td className="py-3 px-4">
                        <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-800 font-semibold text-[11px]">
                          {row.designation}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-slate-600 max-w-xs">{row.responsibilities || '—'}</td>
                      <td className="py-3 px-4 font-mono text-[11px] text-slate-600 whitespace-nowrap">
                        {row.start_date || row.work_start_date || '—'} → {row.end_date || row.work_end_date || 'Ongoing'}
                      </td>
                      <td className="py-3 px-4">
                        <StatusText status={row.is_active ? 'Active' : 'Inactive'} />
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                        <button
                          type="button"
                          onClick={() => handleToggleWoAssignment(row)}
                          className="text-xs font-medium text-[#0F2A4A] hover:underline"
                        >
                          {row.is_active ? 'Deactivate' : 'Activate'}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemoveWoAssignment(row)}
                          className="inline-flex items-center gap-1 text-xs font-medium text-red-600 hover:underline"
                        >
                          <Trash2 className="w-3.5 h-3.5" /> Remove
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Left: User picker */}
          <div className="lg:col-span-4 bg-white border border-slate-200 rounded-lg p-4 space-y-3">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
                placeholder="Search Staff, HR, or Supervisor..."
                className="w-full pl-9 pr-3 py-2 text-xs border border-slate-300 rounded-md focus:ring-1 focus:ring-[#0F2A4A] focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap gap-1.5">
              {(['ALL', 'Staff', 'HR', 'Supervisor'] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setDesignationFilter(d)}
                  className={`px-2.5 py-1 text-[11px] font-medium rounded border ${
                    designationFilter === d
                      ? 'bg-[#0F2A4A] text-white border-[#0F2A4A]'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {d === 'ALL' ? 'All Roles' : d}
                </button>
              ))}
            </div>

            <div className="divide-y divide-slate-100 max-h-[520px] overflow-y-auto border border-slate-200 rounded-md">
              {filteredUsers.length === 0 ? (
                <div className="p-4 text-xs text-slate-500 text-center">No matching Staff, HR, or Supervisor accounts.</div>
              ) : (
                filteredUsers.map((u) => {
                  const isSelected = u.id === selectedUserId;
                  return (
                    <button
                      key={u.id}
                      type="button"
                      onClick={() => handleSelectUser(u)}
                      className={`w-full text-left px-3 py-2.5 transition-colors ${
                        isSelected ? 'bg-[#0F2A4A]/5 border-l-4 border-l-[#0F2A4A]' : 'hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-900 truncate">{u.full_name}</span>
                        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">
                          {u.designation}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 truncate mt-0.5">
                        ID #{u.id} · {u.email}
                      </p>
                      <div className="flex items-center gap-2 mt-1 text-[10px] text-slate-500">
                        <span>Work Orders: {u.active_work_order_assignments}</span>
                        {u.use_custom_permissions === 1 && (
                          <span className="ml-auto text-emerald-700 font-semibold">Custom</span>
                        )}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Right: Granular Permission Matrix */}
          <div className="lg:col-span-8 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            {!selectedUser ? (
              <EmptyState
                title="Select a Staff, HR, or Supervisor account"
                description="Choose a user from the left panel to configure exact View, Add, Edit, Delete, Approve, and Export permissions."
              />
            ) : (
              <>
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 pb-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-bold text-slate-900">{selectedUser.full_name}</h3>
                      <StatusText status={selectedUser.is_active ? 'Active' : 'Inactive'} />
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5">
                      User ID #{selectedUser.id} · {selectedUser.designation} ({selectedUser.sub_role || 'Staff'}) · {selectedUser.email}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => openByUserModal(selectedUser.id)}
                      className="inline-flex items-center justify-center gap-1.5 px-3 py-2 bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-semibold rounded-md"
                    >
                      <Layers className="w-3.5 h-3.5" /> Assign Work Orders ({selectedUser.active_work_order_assignments})
                    </button>
                    <button
                      type="button"
                      disabled={savingPerms}
                      onClick={handleSavePermissions}
                      className="inline-flex items-center justify-center gap-1.5 px-4 py-2 bg-[#0F2A4A] hover:bg-[#163A66] disabled:opacity-60 text-white text-xs font-semibold rounded-md"
                    >
                      <Save className="w-4 h-4" />
                      {savingPerms ? 'Saving Permissions...' : 'Save Permissions'}
                    </button>
                  </div>
                </div>

                {/* Quick Presets */}
                <div className="flex flex-wrap items-center gap-2 bg-slate-50 border border-slate-200 rounded-md p-2.5">
                  <span className="text-[11px] font-semibold text-slate-600 mr-1">Quick Presets:</span>
                  <button type="button" onClick={() => applyPreset('staff')} className="px-2.5 py-1 text-[11px] font-medium bg-white border border-slate-300 rounded hover:bg-slate-100">
                    Full Staff
                  </button>
                  <button type="button" onClick={() => applyPreset('hr')} className="px-2.5 py-1 text-[11px] font-medium bg-white border border-slate-300 rounded hover:bg-slate-100">
                    HR Preset
                  </button>
                  <button type="button" onClick={() => applyPreset('supervisor')} className="px-2.5 py-1 text-[11px] font-medium bg-white border border-slate-300 rounded hover:bg-slate-100">
                    Supervisor Preset
                  </button>
                  <button type="button" onClick={() => applyPreset('readonly')} className="px-2.5 py-1 text-[11px] font-medium bg-white border border-slate-300 rounded hover:bg-slate-100">
                    View Only
                  </button>
                  <button type="button" onClick={() => applyPreset('clear')} className="px-2.5 py-1 text-[11px] font-medium bg-white border border-red-200 text-red-700 rounded hover:bg-red-50">
                    Minimal (Dashboard Only)
                  </button>
                </div>

                {selectedUser.designation !== 'Supervisor' && (
                  <label className="flex items-start gap-2.5 p-3 bg-amber-50/70 border border-amber-200 rounded-md cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draftFullBank}
                      onChange={(e) => setDraftFullBank(e.target.checked)}
                      className="mt-0.5 rounded border-slate-300 text-[#0F2A4A]"
                    />
                    <span className="text-xs text-slate-800">
                      <span className="font-semibold">Authorize Full Worker Bank Account Access</span> — allows viewing unmasked worker bank account numbers for payroll disbursements.
                    </span>
                  </label>
                )}

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {PERMISSION_GROUPS.map((group) => (
                    <div key={group.title} className="border border-slate-200 rounded-md p-3.5 space-y-2.5">
                      <div>
                        <h4 className="text-xs font-bold text-slate-900">{group.title}</h4>
                        <p className="text-[11px] text-slate-500">{group.subtitle}</p>
                      </div>
                      <div className="space-y-1.5">
                        {group.items.map((item) => {
                          const checked = Boolean(draftPerms[item.key]);
                          return (
                            <label
                              key={item.key}
                              className={`flex items-center gap-2 text-xs ${
                                item.adminLocked ? 'text-slate-400 cursor-not-allowed' : 'text-slate-700 cursor-pointer'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={item.adminLocked ? false : checked}
                                disabled={item.adminLocked}
                                onChange={() => togglePerm(item.key)}
                                className="rounded border-slate-300 text-[#0F2A4A]"
                              />
                              <span>{item.label}</span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Modal 1: 1 Work Order -> Unlimited Staff, HR & Supervisors */}
      <Modal
        open={byWoOpen}
        onClose={() => setByWoOpen(false)}
        title="Assign Unlimited Team Members to Work Order"
      >
        <form onSubmit={handleSaveByWorkOrder} className="space-y-3.5">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Select Work Order *</label>
            <select
              required
              value={byWoContractId}
              onChange={(e) => handleByWoContractChange(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
            >
              <option value="">Choose Work Order</option>
              {contracts.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.work_order_number} — {c.client_name} ({c.location_name})
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-semibold text-slate-700">
                Select Staff, HR & Supervisors ({byWoUserIds.length} selected — Unlimited)
              </label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setByWoUserIds(Array.from(new Set([...byWoUserIds, ...filteredModalUsers.map((u) => u.id)])))}
                  className="text-[11px] font-semibold text-[#0F2A4A] hover:underline"
                >
                  Select Shown
                </button>
                <span className="text-slate-300">|</span>
                <button
                  type="button"
                  onClick={() => setByWoUserIds([])}
                  className="text-[11px] font-medium text-red-600 hover:underline"
                >
                  Clear All
                </button>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              <div className="relative flex-1 min-w-[180px]">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={byWoUserSearch}
                  onChange={(e) => setByWoUserSearch(e.target.value)}
                  placeholder="Search Staff, HR, Supervisor..."
                  className="w-full pl-8 pr-2.5 py-1.5 text-xs border border-slate-300 rounded-md"
                />
              </div>
              <div className="flex gap-1">
                {(['ALL', 'Staff', 'HR', 'Supervisor'] as const).map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setByWoRoleFilter(r)}
                    className={`px-2 py-1 text-[11px] rounded border ${
                      byWoRoleFilter === r
                        ? 'bg-[#0F2A4A] text-white border-[#0F2A4A]'
                        : 'bg-slate-50 text-slate-700 border-slate-200'
                    }`}
                  >
                    {r === 'ALL' ? 'All' : r}
                  </button>
                ))}
              </div>
            </div>

            <div className="max-h-52 overflow-y-auto border border-slate-200 rounded-md divide-y divide-slate-100">
              {filteredModalUsers.length === 0 ? (
                <p className="p-3 text-xs text-slate-500 text-center">No active Staff, HR, or Supervisor accounts found.</p>
              ) : (
                filteredModalUsers.map((u) => {
                  const checked = byWoUserIds.includes(u.id);
                  return (
                    <label
                      key={u.id}
                      className={`flex items-center justify-between gap-2 px-3 py-2 text-xs cursor-pointer ${
                        checked ? 'bg-blue-50/60' : 'hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setByWoUserIds((prev) =>
                              e.target.checked ? [...prev, u.id] : prev.filter((id) => id !== u.id)
                            )
                          }
                          className="rounded border-slate-300 text-[#0F2A4A]"
                        />
                        <div className="min-w-0">
                          <span className="font-medium text-slate-900 block truncate">{u.full_name}</span>
                          <span className="text-[11px] text-slate-500 block truncate">
                            ID #{u.id} · {u.email}
                          </span>
                        </div>
                      </div>
                      <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-semibold text-[10px] shrink-0">
                        {u.designation}
                      </span>
                    </label>
                  );
                })
              )}
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Responsibilities (Optional)</label>
            <input
              type="text"
              value={byWoResponsibilities}
              onChange={(e) => setByWoResponsibilities(e.target.value)}
              placeholder="e.g., Site supervision, attendance, daily expense & material tracking"
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Start Date</label>
              <input
                type="date"
                value={byWoStartDate}
                onChange={(e) => setByWoStartDate(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">End Date (Optional)</label>
              <input
                type="date"
                value={byWoEndDate}
                onChange={(e) => setByWoEndDate(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={() => setByWoOpen(false)}
              className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingByWo || !byWoContractId}
              className="px-4 py-2 text-xs font-semibold text-white bg-[#0F2A4A] hover:bg-[#163A66] disabled:opacity-60 rounded-md"
            >
              {savingByWo ? 'Saving...' : `Save Work Order Team (${byWoUserIds.length})`}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal 2: 1 Member -> Unlimited Work Orders */}
      <Modal
        open={byUserOpen}
        onClose={() => setByUserOpen(false)}
        title="Assign Multiple Work Orders to Team Member"
      >
        <form onSubmit={handleSaveByUser} className="space-y-3.5">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Select Staff / HR / Supervisor *</label>
            <select
              required
              value={byUserId}
              onChange={(e) => handleByUserChange(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
            >
              <option value="">Choose Member</option>
              {activeUsers.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.full_name} (ID #{u.id} · {u.designation} — {u.sub_role || 'Staff'})
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-semibold text-slate-700">
                Select Work Orders ({byUserContractIds.length} selected — Unlimited)
              </label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setByUserContractIds(Array.from(new Set([...byUserContractIds, ...filteredModalContracts.map((c) => c.id)])))
                  }
                  className="text-[11px] font-semibold text-[#0F2A4A] hover:underline"
                >
                  Select Shown
                </button>
                <span className="text-slate-300">|</span>
                <button
                  type="button"
                  onClick={() => setByUserContractIds([])}
                  className="text-[11px] font-medium text-red-600 hover:underline"
                >
                  Clear All
                </button>
              </div>
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={byUserWoSearch}
                onChange={(e) => setByUserWoSearch(e.target.value)}
                placeholder="Search by Work Order #, Client, or Project Site..."
                className="w-full pl-8 pr-2.5 py-1.5 text-xs border border-slate-300 rounded-md"
              />
            </div>

            <div className="max-h-52 overflow-y-auto border border-slate-200 rounded-md divide-y divide-slate-100">
              {filteredModalContracts.length === 0 ? (
                <p className="p-3 text-xs text-slate-500 text-center">No active Work Orders found. Create a Work Order first in Contracts &amp; Work Orders.</p>
              ) : (
                filteredModalContracts.map((c) => {
                  const checked = byUserContractIds.includes(c.id);
                  return (
                    <label
                      key={c.id}
                      className={`flex items-center justify-between gap-2 px-3 py-2 text-xs cursor-pointer ${
                        checked ? 'bg-blue-50/60' : 'hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setByUserContractIds((prev) =>
                              e.target.checked ? [...prev, c.id] : prev.filter((id) => id !== c.id)
                            )
                          }
                          className="rounded border-slate-300 text-[#0F2A4A]"
                        />
                        <div className="min-w-0">
                          <span className="font-semibold text-slate-900 block truncate">
                            {c.work_order_number} — {c.client_name}
                          </span>
                          <span className="text-[11px] text-slate-500 block truncate">Site: {c.location_name}</span>
                        </div>
                      </div>
                      <StatusText status={c.status} />
                    </label>
                  );
                })
              )}
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Responsibilities (Optional)</label>
            <input
              type="text"
              value={byUserResponsibilities}
              onChange={(e) => setByUserResponsibilities(e.target.value)}
              placeholder="e.g., HR payroll, attendance review, expense entries"
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Start Date</label>
              <input
                type="date"
                value={byUserStartDate}
                onChange={(e) => setByUserStartDate(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">End Date (Optional)</label>
              <input
                type="date"
                value={byUserEndDate}
                onChange={(e) => setByUserEndDate(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={() => setByUserOpen(false)}
              className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingByUser || !byUserId}
              className="px-4 py-2 text-xs font-semibold text-white bg-[#0F2A4A] hover:bg-[#163A66] disabled:opacity-60 rounded-md"
            >
              {savingByUser ? 'Saving...' : `Save Assigned Work Orders (${byUserContractIds.length})`}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
