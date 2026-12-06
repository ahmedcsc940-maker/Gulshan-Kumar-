import React, { useEffect, useMemo, useState } from 'react';
import {
  Briefcase,
  CheckCircle2,
  MapPin,
  Plus,
  Save,
  Search,
  Shield,
  Trash2,
  UserCheck,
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
  active_location_assignments: number;
  active_work_order_assignments: number;
}

interface LocationOption {
  id: number;
  name: string;
  address: string;
  work_type: string;
  is_active: number;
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

interface LocationAssignmentRow {
  id: number;
  location_id: number;
  user_id: number;
  designation: 'Staff' | 'HR' | 'Supervisor';
  responsibilities: string;
  start_date: string;
  end_date: string;
  is_active: number;
  location_name: string;
  work_type: string;
  user_name: string;
  user_email: string;
  user_sub_role: string;
  user_is_active: number;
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
    subtitle: 'Dashboard, Locations, and Work Order access',
    items: [
      { key: 'dashboard_view', label: 'View Dashboard' },
      { key: 'locations_view', label: 'View Assigned Locations' },
      { key: 'locations_manage', label: 'Manage Locations' },
      { key: 'work_orders_view', label: 'View Assigned Work Orders' },
      { key: 'work_orders_manage', label: 'Edit Work Orders / Site Progress' },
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
};

export function PermissionsAssignmentsModule({ user }: { user: AuthUser }) {
  const [tab, setTab] = useState<'permissions' | 'locations' | 'work-orders'>('permissions');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const [users, setUsers] = useState<ManagedUserRow[]>([]);
  const [locations, setLocations] = useState<LocationOption[]>([]);
  const [contracts, setContracts] = useState<ContractOption[]>([]);
  const [locAssignments, setLocAssignments] = useState<LocationAssignmentRow[]>([]);
  const [woAssignments, setWoAssignments] = useState<WorkOrderAssignmentRow[]>([]);

  // Permissions Editor State
  const [userSearch, setUserSearch] = useState('');
  const [designationFilter, setDesignationFilter] = useState<'ALL' | 'Staff' | 'HR' | 'Supervisor'>('ALL');
  const [selectedUserId, setSelectedUserId] = useState<number | null>(null);
  const [draftPerms, setDraftPerms] = useState<GranularPermissions>(ALL_FALSE);
  const [draftFullBank, setDraftFullBank] = useState(false);
  const [savingPerms, setSavingPerms] = useState(false);

  // Location Assignment Modal
  const [locModalOpen, setLocModalOpen] = useState(false);
  const [locFilterId, setLocFilterId] = useState('');
  const [locForm, setLocForm] = useState({
    location_id: '',
    user_id: '',
    designation: 'Staff' as 'Staff' | 'HR' | 'Supervisor',
    responsibilities: '',
    start_date: new Date().toISOString().slice(0, 10),
    end_date: '',
    is_active: true,
  });
  const [savingLoc, setSavingLoc] = useState(false);

  // Work Order Assignment Modal
  const [woModalOpen, setWoModalOpen] = useState(false);
  const [woFilterContractId, setWoFilterContractId] = useState('');
  const [woForm, setWoForm] = useState({
    contract_id: '',
    user_id: '',
    designation: 'Staff' as 'Staff' | 'HR' | 'Supervisor',
    responsibilities: '',
    start_date: new Date().toISOString().slice(0, 10),
    end_date: '',
    is_active: true,
  });
  const [savingWo, setSavingWo] = useState(false);

  const loadOverview = async () => {
    setLoading(true);
    setError('');
    try {
      const data = await apiFetch<{
        users: ManagedUserRow[];
        locations: LocationOption[];
        contracts: ContractOption[];
        location_assignments: LocationAssignmentRow[];
        work_order_assignments: WorkOrderAssignmentRow[];
      }>('/api/admin/permissions/overview');
      setUsers(data.users || []);
      setLocations(data.locations || []);
      setContracts(data.contracts || []);
      setLocAssignments(data.location_assignments || []);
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
    if (key === 'workers_delete') return; // Strictly Admin only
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
    // Full Staff preset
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
      setSuccess(`Saved custom permissions for ${selectedUser.full_name}. Enforced immediately on all API requests.`);
      await loadOverview();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save user permissions');
    } finally {
      setSavingPerms(false);
    }
  };

  const handleSaveLocationAssignment = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingLoc(true);
    setError('');
    setSuccess('');
    try {
      await apiFetch('/api/admin/location-assignments', {
        method: 'POST',
        body: {
          location_id: Number(locForm.location_id),
          user_id: Number(locForm.user_id),
          designation: locForm.designation,
          responsibilities: locForm.responsibilities,
          start_date: locForm.start_date,
          end_date: locForm.end_date,
          is_active: locForm.is_active ? 1 : 0,
        },
      });
      setLocModalOpen(false);
      setSuccess('Location assignment saved successfully.');
      await loadOverview();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save location assignment');
    } finally {
      setSavingLoc(false);
    }
  };

  const handleToggleLocAssignment = async (row: LocationAssignmentRow) => {
    setError('');
    try {
      await apiFetch(`/api/admin/location-assignments/${row.id}`, {
        method: 'PUT',
        body: { is_active: row.is_active ? 0 : 1 },
      });
      await loadOverview();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update status');
    }
  };

  const handleRemoveLocAssignment = async (row: LocationAssignmentRow) => {
    setError('');
    setSuccess('');
    try {
      await apiFetch(`/api/admin/location-assignments/${row.id}`, { method: 'DELETE' });
      setSuccess(`Removed ${row.user_name} from ${row.location_name}. User account and historical records remain intact.`);
      await loadOverview();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to remove assignment');
    }
  };

  const handleSaveWoAssignment = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingWo(true);
    setError('');
    setSuccess('');
    try {
      await apiFetch('/api/admin/work-order-assignments', {
        method: 'POST',
        body: {
          contract_id: Number(woForm.contract_id),
          user_id: Number(woForm.user_id),
          designation: woForm.designation,
          responsibilities: woForm.responsibilities,
          start_date: woForm.start_date,
          end_date: woForm.end_date,
          is_active: woForm.is_active ? 1 : 0,
        },
      });
      setWoModalOpen(false);
      setSuccess('Work order assignment saved successfully.');
      await loadOverview();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save work order assignment');
    } finally {
      setSavingWo(false);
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
      setError(err instanceof Error ? err.message : 'Failed to update status');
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

  const visibleLocAssignments = locFilterId
    ? locAssignments.filter((r) => String(r.location_id) === locFilterId)
    : locAssignments;

  const visibleWoAssignments = woFilterContractId
    ? woAssignments.filter((r) => String(r.contract_id) === woFilterContractId)
    : woAssignments;

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Permissions & Assignments"
        subtitle="Admin-only granular access control and unlimited Location-wise & Work Order-wise assignment for Staff, HR, and Supervisors."
        actions={
          <div className="flex flex-wrap gap-2">
            {tab === 'locations' && (
              <button
                type="button"
                onClick={() => {
                  setLocForm({
                    location_id: locations[0] ? String(locations[0].id) : '',
                    user_id: users[0] ? String(users[0].id) : '',
                    designation: users[0]?.designation || 'Staff',
                    responsibilities: '',
                    start_date: new Date().toISOString().slice(0, 10),
                    end_date: '',
                    is_active: true,
                  });
                  setLocModalOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#0F2A4A] hover:bg-[#163A66] text-white text-xs font-medium rounded-md"
              >
                <Plus className="w-4 h-4" /> Assign to Location
              </button>
            )}
            {tab === 'work-orders' && (
              <button
                type="button"
                onClick={() => {
                  setWoForm({
                    contract_id: contracts[0] ? String(contracts[0].id) : '',
                    user_id: users[0] ? String(users[0].id) : '',
                    designation: users[0]?.designation || 'Staff',
                    responsibilities: '',
                    start_date: new Date().toISOString().slice(0, 10),
                    end_date: '',
                    is_active: true,
                  });
                  setWoModalOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#0F2A4A] hover:bg-[#163A66] text-white text-xs font-medium rounded-md"
              >
                <Plus className="w-4 h-4" /> Assign to Work Order
              </button>
            )}
          </div>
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
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">Location Assignments</p>
            <p className="text-xl font-bold text-slate-900 mt-1">{locAssignments.filter((a) => a.is_active === 1).length}</p>
            <p className="text-[11px] text-slate-500 mt-0.5">Across {locations.length} site(s) — no limit</p>
          </div>
          <MapPin className="w-7 h-7 text-emerald-600/80" />
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4 flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">Work Order Assignments</p>
            <p className="text-xl font-bold text-slate-900 mt-1">{woAssignments.filter((a) => a.is_active === 1).length}</p>
            <p className="text-[11px] text-slate-500 mt-0.5">Strictest-scope enforced across {contracts.length} WO(s)</p>
          </div>
          <Briefcase className="w-7 h-7 text-amber-600/80" />
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2">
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
        <button
          type="button"
          onClick={() => setTab('locations')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md transition-colors ${
            tab === 'locations'
              ? 'bg-[#0F2A4A] text-white'
              : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
          }`}
        >
          <MapPin className="w-4 h-4" /> Location Assignments ({locAssignments.length})
        </button>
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
      </div>

      {loading ? (
        <div className="p-8 text-center text-sm text-slate-500">Loading permissions and assignments...</div>
      ) : tab === 'permissions' ? (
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
                        <span>Sites: {u.active_location_assignments}</span>
                        <span>·</span>
                        <span>WOs: {u.active_work_order_assignments}</span>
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

                {/* Special Full Bank Details opt-in for non-supervisors */}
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

                {/* Permission Groups */}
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
      ) : tab === 'locations' ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-slate-200 rounded-lg p-3.5">
            <div className="flex items-center gap-2">
              <label className="text-xs font-semibold text-slate-700">Filter by Location:</label>
              <select
                value={locFilterId}
                onChange={(e) => setLocFilterId(e.target.value)}
                className="text-xs border border-slate-300 rounded-md px-2.5 py-1.5"
              >
                <option value="">All Locations ({locations.length})</option>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>{l.name}</option>
                ))}
              </select>
            </div>
            <p className="text-xs text-slate-500">
              Unlimited Staff, HR, and Supervisors can be assigned per location. Removing an assignment preserves all historical records.
            </p>
          </div>

          {visibleLocAssignments.length === 0 ? (
            <EmptyState
              title="No location assignments yet"
              description="Click 'Assign to Location' to assign any Staff, HR, or Supervisor to one or more locations."
            />
          ) : (
            <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase text-[11px]">
                    <th className="py-3 px-4">Location</th>
                    <th className="py-3 px-4">User & ID</th>
                    <th className="py-3 px-4">Designation</th>
                    <th className="py-3 px-4">Responsibilities</th>
                    <th className="py-3 px-4">Start / End Date</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {visibleLocAssignments.map((row) => (
                    <tr key={row.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4 font-semibold text-slate-900">
                        {row.location_name}
                        <span className="block text-[11px] font-normal text-slate-500">{row.work_type}</span>
                      </td>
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
                        {row.start_date || '—'} {row.end_date ? `→ ${row.end_date}` : '→ Ongoing'}
                      </td>
                      <td className="py-3 px-4">
                        <StatusText status={row.is_active ? 'Active' : 'Inactive'} />
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                        <button
                          type="button"
                          onClick={() => handleToggleLocAssignment(row)}
                          className="text-xs font-medium text-[#0F2A4A] hover:underline"
                        >
                          {row.is_active ? 'Deactivate' : 'Activate'}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemoveLocAssignment(row)}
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
        <div className="space-y-4">
          <div className="bg-amber-50/70 border border-amber-200 rounded-lg p-3.5 text-xs text-amber-900 flex items-start gap-2.5">
            <UserCheck className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
            <div>
              <span className="font-semibold">Strictest-Scope Enforcement:</span> If a Staff, HR, or Supervisor is assigned to a Location and also assigned to specific Work Orders in that Location, the server automatically restricts them to ONLY their assigned Work Orders. Removing an assignment never deletes user accounts or historical records.
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-slate-200 rounded-lg p-3.5">
            <div className="flex items-center gap-2">
              <label className="text-xs font-semibold text-slate-700">Filter by Work Order:</label>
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
            <p className="text-xs text-slate-500">Assign unlimited Staff, HR, and Supervisors per Work Order.</p>
          </div>

          {visibleWoAssignments.length === 0 ? (
            <EmptyState
              title="No work order assignments yet"
              description="Click 'Assign to Work Order' to restrict or assign Staff, HR, or Supervisors to specific Work Orders."
            />
          ) : (
            <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase text-[11px]">
                    <th className="py-3 px-4">Work Order & Client</th>
                    <th className="py-3 px-4">Location</th>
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
      )}

      {/* Location Assignment Modal */}
      <Modal
        open={locModalOpen}
        onClose={() => setLocModalOpen(false)}
        title="Assign Staff / HR / Supervisor to Location"
      >
        <form onSubmit={handleSaveLocationAssignment} className="space-y-3.5">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Location *</label>
            <select
              required
              value={locForm.location_id}
              onChange={(e) => setLocForm({ ...locForm, location_id: e.target.value })}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
            >
              <option value="">Select Location</option>
              {locations.map((l) => (
                <option key={l.id} value={l.id}>{l.name} ({l.work_type})</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Team Member (Staff / HR / Supervisor) *</label>
            <select
              required
              value={locForm.user_id}
              onChange={(e) => {
                const uid = Number(e.target.value);
                const u = users.find((x) => x.id === uid);
                setLocForm({
                  ...locForm,
                  user_id: e.target.value,
                  designation: u?.designation || locForm.designation,
                });
              }}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
            >
              <option value="">Select User</option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.full_name} (ID #{u.id} · {u.designation})
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Designation *</label>
              <select
                value={locForm.designation}
                onChange={(e) => setLocForm({ ...locForm, designation: e.target.value as 'Staff' | 'HR' | 'Supervisor' })}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              >
                <option value="Staff">Staff</option>
                <option value="HR">HR</option>
                <option value="Supervisor">Supervisor</option>
              </select>
            </div>
            <div className="flex items-end">
              <label className="flex items-center gap-2 text-xs text-slate-700 pb-2">
                <input
                  type="checkbox"
                  checked={locForm.is_active}
                  onChange={(e) => setLocForm({ ...locForm, is_active: e.target.checked })}
                  className="rounded border-slate-300"
                />
                Assignment Active
              </label>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Start Date</label>
              <input
                type="date"
                value={locForm.start_date}
                onChange={(e) => setLocForm({ ...locForm, start_date: e.target.value })}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">End Date (Optional)</label>
              <input
                type="date"
                value={locForm.end_date}
                onChange={(e) => setLocForm({ ...locForm, end_date: e.target.value })}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Assigned Responsibilities</label>
            <textarea
              rows={2}
              value={locForm.responsibilities}
              onChange={(e) => setLocForm({ ...locForm, responsibilities: e.target.value })}
              placeholder="e.g., Site supervision, attendance tracking, daily expense entry"
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setLocModalOpen(false)}
              className="px-3.5 py-2 text-xs font-medium border border-slate-300 rounded-md text-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingLoc}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#0F2A4A] hover:bg-[#163A66] text-white rounded-md disabled:opacity-60"
            >
              <CheckCircle2 className="w-4 h-4" />
              {savingLoc ? 'Saving...' : 'Save Location Assignment'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Work Order Assignment Modal */}
      <Modal
        open={woModalOpen}
        onClose={() => setWoModalOpen(false)}
        title="Assign Staff / HR / Supervisor to Work Order"
      >
        <form onSubmit={handleSaveWoAssignment} className="space-y-3.5">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Work Order *</label>
            <select
              required
              value={woForm.contract_id}
              onChange={(e) => setWoForm({ ...woForm, contract_id: e.target.value })}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
            >
              <option value="">Select Work Order</option>
              {contracts.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.work_order_number} — {c.client_name} ({c.location_name})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Team Member (Staff / HR / Supervisor) *</label>
            <select
              required
              value={woForm.user_id}
              onChange={(e) => {
                const uid = Number(e.target.value);
                const u = users.find((x) => x.id === uid);
                setWoForm({
                  ...woForm,
                  user_id: e.target.value,
                  designation: u?.designation || woForm.designation,
                });
              }}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
            >
              <option value="">Select User</option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.full_name} (ID #{u.id} · {u.designation})
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Designation *</label>
              <select
                value={woForm.designation}
                onChange={(e) => setWoForm({ ...woForm, designation: e.target.value as 'Staff' | 'HR' | 'Supervisor' })}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              >
                <option value="Staff">Staff</option>
                <option value="HR">HR</option>
                <option value="Supervisor">Supervisor</option>
              </select>
            </div>
            <div className="flex items-end">
              <label className="flex items-center gap-2 text-xs text-slate-700 pb-2">
                <input
                  type="checkbox"
                  checked={woForm.is_active}
                  onChange={(e) => setWoForm({ ...woForm, is_active: e.target.checked })}
                  className="rounded border-slate-300"
                />
                Assignment Active
              </label>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Start Date</label>
              <input
                type="date"
                value={woForm.start_date}
                onChange={(e) => setWoForm({ ...woForm, start_date: e.target.value })}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">End Date (Optional)</label>
              <input
                type="date"
                value={woForm.end_date}
                onChange={(e) => setWoForm({ ...woForm, end_date: e.target.value })}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Responsibilities & Notes</label>
            <textarea
              rows={2}
              value={woForm.responsibilities}
              onChange={(e) => setWoForm({ ...woForm, responsibilities: e.target.value })}
              placeholder="e.g., Work order execution, daily debit/credit logging, worker attendance"
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setWoModalOpen(false)}
              className="px-3.5 py-2 text-xs font-medium border border-slate-300 rounded-md text-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingWo}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#0F2A4A] hover:bg-[#163A66] text-white rounded-md disabled:opacity-60"
            >
              <CheckCircle2 className="w-4 h-4" />
              {savingWo ? 'Saving...' : 'Save Work Order Assignment'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
