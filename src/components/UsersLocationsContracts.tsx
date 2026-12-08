import React, { useEffect, useState } from 'react';
import { Plus, Pencil, Trash2, Search, RotateCcw, History, FileCheck2 } from 'lucide-react';
import { apiFetch, computeClearFields, getRoleLabel, isHrUser, isSupervisorUser, type AuthUser, type LoginPortal, type UserRole } from '../lib/api';
import { formatINR, TODAY_ISO } from '../lib/exportUtils';
import { WorkerGatePassPanel } from './WorkerGatePassPanel';
import { notifyContractsUpdated, useActiveWorkOrder } from '../lib/workOrderContext';
import {
  ConfirmDeleteModal,
  dangerBtnCls,
  EmptyState,
  InlineAlert,
  inputCls,
  labelCls,
  Modal,
  primaryBtnCls,
  secondaryBtnCls,
  SectionHeader,
  StatusText,
} from './ui';

// ==================== ADMIN USER MANAGEMENT ====================

interface UserRow {
  id: number;
  full_name: string;
  email: string;
  mobile: string;
  role: UserRole;
  sub_role?: string;
  is_active: number;
  can_view_full_bank_details?: number;
  worker_id: number | null;
  worker_name: string | null;
  assigned_work_orders?: string | null;
  assigned_locations: string | null;
  created_at: string;
  updated_at?: string;
}

const SUB_ROLE_OPTIONS = [
  'Super Admin',
  'Site Admin / Site In-Charge',
  'Supervisor',
  'HR / Payroll Staff',
  'Accounts / Finance Staff',
  'Manager / Approver',
  'Worker / Employee',
];

function defaultSubRoleFor(role: UserRole): string {
  if (role === 'admin') return 'Super Admin';
  if (role === 'manager') return 'Site Admin / Site In-Charge';
  return 'Worker / Employee';
}

interface RecoveryLogRow {
  id: number;
  user_name: string;
  user_role: string;
  action: string;
  entity_id: string;
  details: string;
  created_at: string;
}

interface LocationOption {
  id: number;
  name: string;
  work_type: string;
}

interface ContractOption {
  id: number;
  work_order_number: string;
  client_name: string;
  location_name: string;
}

interface WorkerOption {
  id: number;
  name: string;
  mobile: string;
  location_name: string;
}

export function UsersModule() {
  const [users, setUsers] = useState<UserRow[]>([]);
  const [userWorkOrders, setUserWorkOrders] = useState<Array<{ contract_id: number; user_id: number }>>([]);
  const [recoveryLogs, setRecoveryLogs] = useState<RecoveryLogRow[]>([]);
  const [contracts, setContracts] = useState<ContractOption[]>([]);
  const [workers, setWorkers] = useState<WorkerOption[]>([]);
  const [viewTab, setViewTab] = useState<'active' | 'recovery' | 'logs'>('active');
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | LoginPortal>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<UserRow | null>(null);
  const [form, setForm] = useState({
    full_name: '',
    email: '',
    mobile: '',
    role: 'manager' as UserRole,
    sub_role: 'Site Admin / Site In-Charge',
    password: '',
    worker_id: '',
    work_order_ids: [] as number[],
    is_active: true,
    can_view_full_bank_details: false,
  });

  // Old / Deactivated account recovery modal state
  const [recoverTarget, setRecoverTarget] = useState<UserRow | null>(null);
  const [recovering, setRecovering] = useState(false);
  const [recoverForm, setRecoverForm] = useState({
    new_password: '',
    role: 'manager' as UserRole,
    worker_id: '',
    work_order_ids: [] as number[],
    reason: '',
  });

  async function loadAll() {
    setLoading(true);
    try {
      const [uRes, cRes, wRes] = await Promise.all([
        apiFetch<{
          users: UserRow[];
          userWorkOrders?: Array<{ contract_id: number; user_id: number }>;
          recoveryLogs?: RecoveryLogRow[];
        }>('/api/users'),
        apiFetch<{ contracts: ContractOption[] }>('/api/contracts'),
        apiFetch<{ workers: WorkerOption[] }>('/api/workers'),
      ]);
      setUsers(uRes.users || []);
      setUserWorkOrders(uRes.userWorkOrders || []);
      setRecoveryLogs(uRes.recoveryLogs || []);
      setContracts(cRes.contracts || []);
      setWorkers(wRes.workers || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load user accounts');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  function openCreate() {
    setEditing(null);
    setForm({
      full_name: '',
      email: '',
      mobile: '',
      role: 'manager',
      sub_role: 'Site Admin / Site In-Charge',
      password: '',
      worker_id: '',
      work_order_ids: [],
      is_active: true,
      can_view_full_bank_details: false,
    });
    setModalOpen(true);
  }

  function openEdit(u: UserRow) {
    setEditing(u);
    const assigned = userWorkOrders.filter((w) => w.user_id === u.id).map((w) => w.contract_id);
    setForm({
      full_name: u.full_name,
      email: u.email,
      mobile: u.mobile || '',
      role: u.role,
      sub_role: u.sub_role || defaultSubRoleFor(u.role),
      password: '',
      worker_id: u.worker_id ? String(u.worker_id) : '',
      work_order_ids: assigned,
      is_active: Boolean(u.is_active),
      can_view_full_bank_details: u.role === 'admin' ? true : Boolean(u.can_view_full_bank_details),
    });
    setModalOpen(true);
  }

  function openRecoverModal(u: UserRow) {
    const assigned = userWorkOrders.filter((w) => w.user_id === u.id).map((w) => w.contract_id);
    setRecoverTarget(u);
    setRecoverForm({
      new_password: '',
      role: u.role,
      worker_id: u.worker_id ? String(u.worker_id) : '',
      work_order_ids: assigned,
      reason: '',
    });
  }

  function toggleWorkOrder(contractId: number) {
    setForm((prev) => ({
      ...prev,
      work_order_ids: prev.work_order_ids.includes(contractId)
        ? prev.work_order_ids.filter((id) => id !== contractId)
        : [...prev.work_order_ids, contractId],
    }));
  }

  function toggleRecoverWorkOrder(contractId: number) {
    setRecoverForm((prev) => ({
      ...prev,
      work_order_ids: prev.work_order_ids.includes(contractId)
        ? prev.work_order_ids.filter((id) => id !== contractId)
        : [...prev.work_order_ids, contractId],
    }));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      if (editing) {
        const nextWorkerId = form.role === 'staff' && form.worker_id ? Number(form.worker_id) : null;
        const clear_fields = computeClearFields(
          editing as unknown as Record<string, unknown>,
          { mobile: form.mobile, sub_role: form.sub_role, worker_id: nextWorkerId },
          ['mobile', 'sub_role', 'worker_id']
        );
        await apiFetch(`/api/users/${editing.id}`, {
          method: 'PUT',
          body: {
            full_name: form.full_name,
            email: form.email,
            mobile: form.mobile,
            role: form.role,
            sub_role: form.sub_role,
            is_active: form.is_active,
            can_view_full_bank_details:
              form.role === 'admin'
                ? true
                : form.role === 'manager' && !/\bsupervisor\b/i.test(form.sub_role || '')
                ? form.can_view_full_bank_details
                : false,
            worker_id: nextWorkerId,
            work_order_ids: form.role === 'manager' ? form.work_order_ids : [],
            clear_fields,
            ...(form.password ? { new_password: form.password } : {}),
          },
        });
        setSuccess(`Updated ${getRoleLabel(form.role)} account for ${form.full_name}`);
      } else {
        await apiFetch('/api/users', {
          method: 'POST',
          body: {
            full_name: form.full_name,
            email: form.email,
            mobile: form.mobile,
            role: form.role,
            sub_role: form.sub_role,
            password: form.password,
            can_view_full_bank_details:
              form.role === 'admin'
                ? true
                : form.role === 'manager' && !/\bsupervisor\b/i.test(form.sub_role || '')
                ? form.can_view_full_bank_details
                : false,
            worker_id: form.role === 'staff' && form.worker_id ? Number(form.worker_id) : null,
            work_order_ids: form.role === 'manager' ? form.work_order_ids : [],
          },
        });
        setSuccess(`Created ${getRoleLabel(form.role)} account for ${form.full_name}`);
      }
      setModalOpen(false);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save user');
    }
  }

  async function handleRecoverSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!recoverTarget) return;
    if (recoverForm.new_password && recoverForm.new_password.length < 8) {
      setError('New password must be at least 8 characters long.');
      return;
    }
    setRecovering(true);
    setError('');
    try {
      await apiFetch(`/api/users/${recoverTarget.id}/recover`, {
        method: 'POST',
        body: {
          role: recoverForm.role,
          worker_id: recoverForm.role === 'staff' && recoverForm.worker_id ? Number(recoverForm.worker_id) : null,
          work_order_ids: recoverForm.role === 'manager' ? recoverForm.work_order_ids : [],
          reason: recoverForm.reason.trim() || undefined,
          ...(recoverForm.new_password ? { new_password: recoverForm.new_password } : {}),
        },
      });
      setSuccess(
        `Recovered old ${getRoleLabel(recoverForm.role)} account for ${recoverTarget.full_name}${
          recoverForm.new_password ? ' with a fresh password.' : '.'
        }`
      );
      setRecoverTarget(null);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to recover user account');
    } finally {
      setRecovering(false);
    }
  }

  async function toggleActive(u: UserRow) {
    setError('');
    try {
      await apiFetch(`/api/users/${u.id}`, {
        method: 'PUT',
        body: {
          full_name: u.full_name,
          email: u.email,
          mobile: u.mobile,
          role: u.role,
          is_active: !u.is_active,
          worker_id: u.worker_id,
        },
      });
      setSuccess(`${u.full_name} ${u.is_active ? 'deactivated and moved to Old Account Recovery' : 'reactivated'}`);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Action failed');
    }
  }

  const activeUsers = users.filter((u) => u.is_active === 1);
  const deactivatedUsers = users.filter((u) => u.is_active === 0);

  const matchSearchAndRole = (u: UserRow) => {
    if (roleFilter === 'hr') {
      if (!isHrUser(u)) return false;
    } else if (roleFilter === 'manager') {
      if (u.role !== 'manager' || isHrUser(u)) return false;
    } else if (roleFilter !== 'all' && u.role !== roleFilter) {
      return false;
    }
    if (search) {
      const q = search.toLowerCase();
      return (
        u.full_name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        (u.mobile || '').toLowerCase().includes(q)
      );
    }
    return true;
  };

  const filteredActive = activeUsers.filter(matchSearchAndRole);
  const filteredDeactivated = deactivatedUsers.filter(matchSearchAndRole);
  const filteredLogs = recoveryLogs.filter((l) => {
    if (!search) return true;
    const q = search.toLowerCase();
    return [l.user_name, getRoleLabel(l.user_role), l.action, l.details, l.entity_id, l.created_at]
      .join(' ')
      .toLowerCase()
      .includes(q);
  });

  return (
    <div className="space-y-5">
      <SectionHeader
        title="User Accounts & Old Account Recovery"
        subtitle="Create, edit, deactivate, and recover unlimited Admin, Staff, HR, Supervisor, and Worker accounts, and assign Work Orders."
        actions={
          <button type="button" onClick={openCreate} className={primaryBtnCls}>
            <Plus className="w-4 h-4" />
            Create User Account
          </button>
        }
      />

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      {/* Primary View Tabs */}
      <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-md w-fit">
        <button
          type="button"
          onClick={() => setViewTab('active')}
          className={`px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap transition-colors ${
            viewTab === 'active' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          Active Accounts ({activeUsers.length})
        </button>
        <button
          type="button"
          onClick={() => setViewTab('recovery')}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap transition-colors ${
            viewTab === 'recovery' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <RotateCcw className="w-3.5 h-3.5" />
          Recover Old / Deactivated Accounts ({deactivatedUsers.length})
        </button>
        <button
          type="button"
          onClick={() => setViewTab('logs')}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap transition-colors ${
            viewTab === 'logs' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <History className="w-3.5 h-3.5" />
          Recovery Logs ({recoveryLogs.length})
        </button>
      </div>

      {/* Filters Row */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        {viewTab !== 'logs' ? (
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-md w-fit">
            {(['all', 'admin', 'manager', 'hr', 'staff'] as const).map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRoleFilter(r)}
                className={`px-3 py-1.5 text-xs font-medium rounded transition-colors ${
                  roleFilter === r ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {r === 'all' ? 'All Roles' : getRoleLabel(r)}
              </button>
            ))}
          </div>
        ) : (
          <div className="text-xs text-slate-500">
            Complete audit trail of account deactivations, Admin recoveries, and self-service OTP password resets.
          </div>
        )}
        <div className="relative w-full sm:w-64">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={viewTab === 'logs' ? 'Search recovery logs...' : 'Search name, email, mobile...'}
            className={`${inputCls} pl-9`}
          />
        </div>
      </div>

      {loading ? (
        <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-sm text-slate-500">
          Loading accounts...
        </div>
      ) : viewTab === 'active' ? (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          {filteredActive.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">No active accounts match your filter.</div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Full Name</th>
                  <th className="py-3 px-4">Email &amp; Mobile</th>
                  <th className="py-3 px-4">Role Portal</th>
                  <th className="py-3 px-4">Assigned Work Orders / Worker Link</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filteredActive.map((u) => (
                  <tr key={u.id} className="hover:bg-slate-50/80">
                    <td className="py-3 px-4 font-medium text-slate-900">{u.full_name}</td>
                    <td className="py-3 px-4">
                      <div className="text-slate-800">{u.email}</div>
                      {u.mobile && <div className="text-xs text-slate-500 font-mono">{u.mobile}</div>}
                    </td>
                    <td className="py-3 px-4">
                      <div className="text-slate-800 font-medium">{getRoleLabel(u.role, u.sub_role)}</div>
                      {u.sub_role && <div className="text-xs text-[#0B4EA2]">{u.sub_role}</div>}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600">
                      {u.role === 'admin' && 'All Company Work Orders'}
                      {u.role === 'manager' && (u.assigned_work_orders || 'No work orders assigned yet')}
                      {u.role === 'staff' && (u.worker_name ? `Worker: ${u.worker_name}` : 'Unlinked worker profile')}
                    </td>
                    <td className="py-3 px-4">
                      <StatusText status="Active" />
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                      <button
                        type="button"
                        onClick={() => openEdit(u)}
                        className="text-xs font-medium text-[#0B4EA2] hover:underline"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleActive(u)}
                        className="text-xs font-medium text-red-700 hover:underline"
                      >
                        Deactivate
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ) : viewTab === 'recovery' ? (
        filteredDeactivated.length === 0 ? (
          <EmptyState
            title={
              deactivatedUsers.length === 0
                ? 'No old or deactivated accounts to recover'
                : 'No deactivated accounts match your filter'
            }
            description={
              deactivatedUsers.length === 0
                ? 'Whenever an Admin, Staff, or Worker account is deactivated, it is preserved safely here so you can restore access, reset passwords, and reassign sites or worker links at any time.'
                : 'Clear your role filter or search text to see all deactivated accounts.'
            }
          />
        ) : (
          <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Full Name</th>
                  <th className="py-3 px-4">Email &amp; Mobile</th>
                  <th className="py-3 px-4">Previous Role</th>
                  <th className="py-3 px-4">Assigned Work Orders / Worker Link</th>
                  <th className="py-3 px-4">Last Updated</th>
                  <th className="py-3 px-4 text-right">Recovery Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filteredDeactivated.map((u) => (
                  <tr key={u.id} className="hover:bg-slate-50/80">
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-900">{u.full_name}</div>
                      <StatusText status="Inactive" />
                    </td>
                    <td className="py-3 px-4">
                      <div className="text-slate-800">{u.email}</div>
                      {u.mobile && <div className="text-xs text-slate-500 font-mono">{u.mobile}</div>}
                    </td>
                    <td className="py-3 px-4 text-slate-700 font-medium">{getRoleLabel(u.role)}</td>
                    <td className="py-3 px-4 text-xs text-slate-600">
                      {u.role === 'admin' && 'All Company Work Orders'}
                      {u.role === 'manager' && (u.assigned_work_orders || 'No work orders assigned')}
                      {u.role === 'staff' && (u.worker_name ? `Worker: ${u.worker_name}` : 'Unlinked worker profile')}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-slate-500 whitespace-nowrap">
                      {(u.updated_at || u.created_at || '').slice(0, 16) || '—'}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                      <button
                        type="button"
                        onClick={() => openEdit(u)}
                        className="text-xs font-medium text-[#0B4EA2] hover:underline"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => openRecoverModal(u)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 rounded"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        Recover Account
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : filteredLogs.length === 0 ? (
        <EmptyState
          title="No account recovery or deactivation logs yet"
          description="Deactivations, Admin recoveries, and OTP password recoveries will be permanently audited here."
        />
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-3 px-4">Timestamp</th>
                <th className="py-3 px-4">Event</th>
                <th className="py-3 px-4">Performed By</th>
                <th className="py-3 px-4">Account ID</th>
                <th className="py-3 px-4">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {filteredLogs.map((l) => (
                <tr key={l.id} className="hover:bg-slate-50/80">
                  <td className="py-2.5 px-4 font-mono text-slate-500 whitespace-nowrap">{l.created_at}</td>
                  <td className="py-2.5 px-4 whitespace-nowrap">
                    <StatusText status={l.action === 'USER_DEACTIVATED' ? 'Rejected' : 'Verified'} />
                    <span className="ml-1.5 font-medium text-slate-700">
                      {l.action === 'USER_DEACTIVATED'
                        ? 'Deactivated'
                        : l.action === 'USER_ACCOUNT_RECOVERED'
                        ? 'OTP Password Recovery'
                        : 'Admin Account Recovery'}
                    </span>
                  </td>
                  <td className="py-2.5 px-4 font-medium text-slate-900 whitespace-nowrap">
                    {l.user_name}{' '}
                    <span className="text-slate-500 font-normal">({getRoleLabel(l.user_role)})</span>
                  </td>
                  <td className="py-2.5 px-4 font-mono text-slate-500">#{l.entity_id || '—'}</td>
                  <td className="py-2.5 px-4 text-slate-700">{l.details}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Create / Edit User Account Modal */}
      <Modal
        open={modalOpen}
        title={editing ? 'Edit User Account' : 'Create User Account'}
        subtitle="Passwords are salted and hashed with scrypt on the server."
        onClose={() => setModalOpen(false)}
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Full Name</label>
              <input
                type="text"
                required
                value={form.full_name}
                onChange={(e) => setForm({ ...form, full_name: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Login Portal</label>
              <select
                value={
                  form.role === 'manager' && /\bhr\b/i.test(form.sub_role || '')
                    ? 'hr'
                    : form.role
                }
                onChange={(e) => {
                  const val = e.target.value as LoginPortal;
                  if (val === 'hr') {
                    setForm({ ...form, role: 'manager', sub_role: 'HR / Payroll Staff' });
                  } else {
                    setForm({ ...form, role: val, sub_role: defaultSubRoleFor(val) });
                  }
                }}
                className={inputCls}
              >
                <option value="admin">Admin Control Login</option>
                <option value="manager">Staff Login</option>
                <option value="hr">HR Login</option>
                <option value="staff">Worker Login</option>
              </select>
            </div>
          </div>

          <div>
            <label className={labelCls}>Functional Role / Title</label>
            <select
              value={form.sub_role}
              onChange={(e) => setForm({ ...form, sub_role: e.target.value })}
              className={inputCls}
            >
              {SUB_ROLE_OPTIONS.map((sr) => (
                <option key={sr} value={sr}>
                  {sr}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Email Address</label>
              <input
                type="email"
                required
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Mobile Number</label>
              <input
                type="tel"
                value={form.mobile}
                onChange={(e) => setForm({ ...form, mobile: e.target.value })}
                className={inputCls}
              />
            </div>
          </div>

          <div>
            <label className={labelCls}>
              {editing ? 'Reset Password (leave blank to keep current)' : 'Password (min 8 characters)'}
            </label>
            <input
              type="password"
              required={!editing}
              minLength={editing ? undefined : 8}
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
              placeholder={editing ? 'Optional new password' : 'Minimum 8 characters'}
              className={inputCls}
            />
          </div>

          {form.role === 'manager' && !/\bsupervisor\b/i.test(form.sub_role || '') && (
            <div className="bg-amber-50/70 border border-amber-200 rounded-md p-3">
              <label className="flex items-start gap-2.5 text-xs text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.can_view_full_bank_details}
                  onChange={(e) =>
                    setForm({ ...form, can_view_full_bank_details: e.target.checked })
                  }
                  className="mt-0.5 rounded border-slate-300"
                />
                <span>
                  <span className="font-semibold text-slate-900 block">
                    Authorize Full Worker Bank Account Access (Payment Duties)
                  </span>
                  <span className="text-slate-600">
                    Allows this HR / Accounts / Manager user to view and copy full worker bank account numbers on assigned-site payment &amp; payroll screens. All views and copies are logged.
                  </span>
                </span>
              </label>
            </div>
          )}

          {form.role === 'manager' && (
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className={labelCls}>Assign Work Orders (Unlimited — Many Work Orders Allowed)</label>
                <span className="text-xs font-mono text-[#0B4EA2] font-semibold">{form.work_order_ids.length} selected</span>
              </div>
              {contracts.length === 0 ? (
                <p className="text-xs text-slate-500">Create Work Orders in Contracts &amp; Work Orders first to assign them to this Staff / HR / Supervisor.</p>
              ) : (
                <div className="grid grid-cols-1 gap-1.5 max-h-44 overflow-y-auto border border-slate-200 rounded-md p-3">
                  {contracts.map((c) => (
                    <label key={c.id} className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer py-0.5">
                      <input
                        type="checkbox"
                        checked={form.work_order_ids.includes(c.id)}
                        onChange={() => toggleWorkOrder(c.id)}
                        className="rounded border-slate-300"
                      />
                      <span className="font-mono font-semibold text-slate-900">{c.work_order_number}</span>
                      <span className="truncate text-slate-600">— {c.client_name} ({c.location_name})</span>
                    </label>
                  ))}
                </div>
              )}
            </div>
          )}

          {form.role === 'staff' && (
            <div>
              <label className={labelCls}>Link to Registered Worker Profile</label>
              <select
                value={form.worker_id}
                onChange={(e) => setForm({ ...form, worker_id: e.target.value })}
                className={inputCls}
              >
                <option value="">-- Select Worker Profile --</option>
                {workers.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name} ({w.mobile}) — {w.location_name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setModalOpen(false)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" className={primaryBtnCls}>
              {editing ? 'Save Changes' : 'Create Account'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Recover Old / Deactivated User Account Modal */}
      <Modal
        open={Boolean(recoverTarget)}
        title="Recover Old User Account"
        subtitle={
          recoverTarget
            ? `Restore login access for ${recoverTarget.full_name} (${recoverTarget.email})`
            : undefined
        }
        onClose={() => setRecoverTarget(null)}
      >
        <form onSubmit={handleRecoverSubmit} className="space-y-4">
          {recoverTarget && (
            <div className="bg-slate-50 border border-slate-200 rounded-md p-3 text-xs space-y-1 text-slate-600">
              <div>
                <span className="font-medium text-slate-800">Account:</span> {recoverTarget.full_name} (
                {recoverTarget.email})
              </div>
              <div>
                <span className="font-medium text-slate-800">Mobile:</span>{' '}
                <span className="font-mono">{recoverTarget.mobile || 'Not set'}</span> ·{' '}
                <span className="font-medium text-slate-800">Previous Role:</span> {getRoleLabel(recoverTarget.role)}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Restore Role Portal</label>
              <select
                value={recoverForm.role}
                onChange={(e) => setRecoverForm({ ...recoverForm, role: e.target.value as UserRole })}
                className={inputCls}
              >
                <option value="admin">Admin</option>
                <option value="manager">Staff</option>
                <option value="staff">Worker</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>New Password (Optional, min 8 chars)</label>
              <input
                type="password"
                minLength={recoverForm.new_password ? 8 : undefined}
                value={recoverForm.new_password}
                onChange={(e) => setRecoverForm({ ...recoverForm, new_password: e.target.value })}
                placeholder="Leave blank to keep old password"
                className={inputCls}
              />
            </div>
          </div>

          {recoverForm.role === 'manager' && (
            <div>
              <label className={labelCls}>Assigned Work Orders (Unlimited)</label>
              {contracts.length === 0 ? (
                <p className="text-xs text-slate-500">No active Work Orders created yet.</p>
              ) : (
                <div className="grid grid-cols-1 gap-1.5 max-h-40 overflow-y-auto border border-slate-200 rounded-md p-3">
                  {contracts.map((c) => (
                    <label key={c.id} className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer py-0.5">
                      <input
                        type="checkbox"
                        checked={recoverForm.work_order_ids.includes(c.id)}
                        onChange={() => toggleRecoverWorkOrder(c.id)}
                        className="rounded border-slate-300"
                      />
                      <span className="font-mono font-semibold text-slate-900">{c.work_order_number}</span>
                      <span className="truncate text-slate-600">— {c.client_name} ({c.location_name})</span>
                    </label>
                  ))}
                </div>
              )}
            </div>
          )}

          {recoverForm.role === 'staff' && (
            <div>
              <label className={labelCls}>Linked Worker Profile</label>
              <select
                value={recoverForm.worker_id}
                onChange={(e) => setRecoverForm({ ...recoverForm, worker_id: e.target.value })}
                className={inputCls}
              >
                <option value="">-- Select Worker Profile --</option>
                {workers.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name} ({w.mobile}) — {w.location_name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label className={labelCls}>Recovery Note / Reason (Optional)</label>
            <input
              type="text"
              value={recoverForm.reason}
              onChange={(e) => setRecoverForm({ ...recoverForm, reason: e.target.value })}
              placeholder="e.g. Returning employee rejoined site contract"
              className={inputCls}
            />
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setRecoverTarget(null)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" disabled={recovering} className={primaryBtnCls}>
              <RotateCcw className="w-4 h-4" />
              {recovering ? 'Recovering...' : 'Confirm Account Recovery'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

// ==================== LOCATION MANAGEMENT ====================

interface LocationRow {
  id: number;
  name: string;
  address: string;
  work_type: 'Painting' | 'Scaffolding' | 'Manpower' | 'Multiple';
  manager_id: number | null;
  manager_name: string | null;
  contract_count: number;
  worker_count: number;
  is_active: number;
  assigned_staff?: Array<{ id: number; full_name: string; email: string; sub_role?: string }>;
}

export function LocationsModule({ user }: { user: AuthUser }) {
  const isAdmin = user.role === 'admin';
  const [locations, setLocations] = useState<LocationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<LocationRow | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<LocationRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [form, setForm] = useState({
    name: '',
    address: '',
    work_type: 'Multiple' as LocationRow['work_type'],
  });

  async function loadLocations() {
    setLoading(true);
    try {
      const res = await apiFetch<{
        locations: LocationRow[];
      }>('/api/locations');
      setLocations(res.locations || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load locations');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadLocations();
  }, []);

  function openCreate() {
    setEditing(null);
    setForm({ name: '', address: '', work_type: 'Multiple' });
    setModalOpen(true);
  }

  function openEdit(l: LocationRow) {
    setEditing(l);
    setForm({
      name: l.name,
      address: l.address,
      work_type: l.work_type,
    });
    setModalOpen(true);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const payload = {
        name: form.name,
        address: form.address,
        work_type: form.work_type,
      };
      if (editing) {
        await apiFetch(`/api/locations/${editing.id}`, {
          method: 'PUT',
          body: payload,
        });
        setSuccess(`Updated location "${form.name}"`);
      } else {
        await apiFetch('/api/locations', {
          method: 'POST',
          body: payload,
        });
        setSuccess(`Created location "${form.name}"`);
      }
      setModalOpen(false);
      await loadLocations();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save location');
    }
  }

  async function confirmDeleteLocation(reason: string) {
    if (!deleteTarget) return;
    setDeleting(true);
    setError('');
    try {
      await apiFetch(`/api/locations/${deleteTarget.id}`, {
        method: 'DELETE',
        body: { reason },
      });
      setSuccess(`Archived location "${deleteTarget.name}" (recoverable from Admin Recovery Vault)`);
      setDeleteTarget(null);
      await loadLocations();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Archive failed');
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Location Management"
        subtitle={
          isAdmin
            ? 'Manage project sites and work classifications. Staff, HR, and Supervisors are assigned strictly Work Order–wise (not location-wise).'
            : 'Project sites linked to your assigned Work Orders.'
        }
        actions={
          isAdmin && (
            <button type="button" onClick={openCreate} className={primaryBtnCls}>
              <Plus className="w-4 h-4" />
              Add Location
            </button>
          )
        }
      />

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      {loading ? (
        <div className="p-8 text-center text-sm text-slate-500">Loading locations...</div>
      ) : locations.length === 0 ? (
        <EmptyState
          title="No project locations configured"
          description={
            isAdmin
              ? 'Add your first site location to start registering work orders, workers, attendance, and expenses.'
              : 'Ask your Administrator to assign Work Orders to your account.'
          }
          actionLabel={isAdmin ? 'Add First Location' : undefined}
          onAction={isAdmin ? openCreate : undefined}
        />
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-3 px-4">Location Name</th>
                <th className="py-3 px-4">Address</th>
                <th className="py-3 px-4">Work Type</th>
                <th className="py-3 px-4">Active Team (via Work Orders)</th>
                <th className="py-3 px-4 text-right">Work Orders</th>
                <th className="py-3 px-4 text-right">Active Workers</th>
                {isAdmin && <th className="py-3 px-4 text-right">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {locations.map((loc) => (
                <tr key={loc.id} className="hover:bg-slate-50/80">
                  <td className="py-3 px-4 font-medium text-slate-900">{loc.name}</td>
                  <td className="py-3 px-4 text-slate-600 max-w-xs">{loc.address}</td>
                  <td className="py-3 px-4 text-slate-700">{loc.work_type}</td>
                  <td className="py-3 px-4 text-slate-700">
                    {loc.assigned_staff && loc.assigned_staff.length > 0 ? (
                      <div>
                        <div className="text-slate-900">{loc.assigned_staff.map((s) => s.full_name).join(' · ')}</div>
                        <div className="text-xs font-mono tabular-nums text-slate-500 mt-0.5">
                          {loc.assigned_staff.length} active via Work Orders
                        </div>
                      </div>
                    ) : (
                      <span className="text-xs text-slate-400">Assign team inside Work Orders</span>
                    )}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums">{loc.contract_count}</td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums">{loc.worker_count}</td>
                  {isAdmin && (
                    <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                      <button
                        type="button"
                        onClick={() => openEdit(loc)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-[#0B4EA2] hover:underline"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(loc)}
                        className={dangerBtnCls}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Archive
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal
        open={modalOpen}
        title={editing ? 'Edit Location' : 'Add New Location'}
        onClose={() => setModalOpen(false)}
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className={labelCls}>Location Name</label>
            <input
              type="text"
              required
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="e.g. Jamnagar Refinery Unit 4"
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>Full Site Address</label>
            <textarea
              rows={2}
              required
              value={form.address}
              onChange={(e) => setForm({ ...form, address: e.target.value })}
              placeholder="Plot / Industrial Area, City, State"
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>Work Type</label>
            <select
              value={form.work_type}
              onChange={(e) => setForm({ ...form, work_type: e.target.value as LocationRow['work_type'] })}
              className={inputCls}
            >
              <option value="Painting">Painting</option>
              <option value="Scaffolding">Scaffolding</option>
              <option value="Manpower">Manpower</option>
              <option value="Multiple">Multiple</option>
            </select>
          </div>

          <p className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-md p-2.5">
            Note: Staff, HR, and Supervisors are assigned strictly <span className="font-semibold text-slate-700">Work Order–wise</span> in Contracts &amp; Work Orders or Permissions &amp; Assignments.
          </p>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setModalOpen(false)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" className={primaryBtnCls}>
              {editing ? 'Save Location' : 'Create Location'}
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmDeleteModal
        open={Boolean(deleteTarget)}
        title="Archive Project Location"
        itemLabel={deleteTarget?.name || ''}
        description="This location will be safely soft-deleted and hidden from active lists. All contracts, workers, expenses, and uploaded files remain intact and can be restored by Admin at any time."
        busy={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={confirmDeleteLocation}
      />
    </div>
  );
}

// ==================== CONTRACTS & WORK ORDERS ====================

interface ContractRow {
  id: number;
  location_id: number;
  location_name: string;
  work_order_number: string;
  client_name: string;
  contract_value: number;
  start_date: string;
  end_date: string;
  description: string;
  status: string;
  total_billed: number;
  total_received: number;
  assigned_team?: Array<{ id: number; full_name: string; email: string; designation: string; sub_role?: string }>;
}

export function ContractsModule({
  user,
  onNavigate,
}: {
  user: AuthUser;
  onNavigate?: (moduleId: string) => void;
}) {
  const { activeContractId, setActiveContractId } = useActiveWorkOrder();
  const isAdmin = user.role === 'admin';
  const canManageGatePass = user.role === 'admin' || (user.role === 'manager' && !isSupervisorUser(user));
  const [contracts, setContracts] = useState<ContractRow[]>([]);
  const [locations, setLocations] = useState<LocationOption[]>([]);
  const [managers, setManagers] = useState<Array<{ id: number; full_name: string; email: string; sub_role?: string }>>([]);
  const [filterLoc, setFilterLoc] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ContractRow | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ContractRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [teamSearch, setTeamSearch] = useState('');
  const [gatePassContract, setGatePassContract] = useState<ContractRow | null>(null);
  const [gatePassWorkers, setGatePassWorkers] = useState<
    Array<{ id: number; staff_code: string; name: string; contract_id: number | null; designation?: string }>
  >([]);
  const [gatePassWorkerId, setGatePassWorkerId] = useState<number | null>(null);
  const [gatePassWorkerSearch, setGatePassWorkerSearch] = useState('');
  const [loadingGatePassWorkers, setLoadingGatePassWorkers] = useState(false);
  const [form, setForm] = useState({
    location_id: '',
    work_order_number: '',
    client_name: '',
    contract_value: '',
    start_date: TODAY_ISO(),
    end_date: TODAY_ISO(),
    description: '',
    status: 'Active',
    assigned_user_ids: [] as number[],
  });

  async function loadAll() {
    setLoading(true);
    try {
      const [cRes, lRes] = await Promise.all([
        apiFetch<{
          contracts: ContractRow[];
          managers?: Array<{ id: number; full_name: string; email: string; sub_role?: string }>;
        }>(`/api/contracts${filterLoc ? `?location_id=${filterLoc}` : ''}`),
        apiFetch<{ locations: LocationOption[] }>('/api/locations'),
      ]);
      setContracts(cRes.contracts || []);
      setManagers(cRes.managers || []);
      setLocations(lRes.locations || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load contracts');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, [filterLoc]);

  function openCreate() {
    setEditing(null);
    setTeamSearch('');
    setForm({
      location_id: locations[0] ? String(locations[0].id) : '',
      work_order_number: '',
      client_name: '',
      contract_value: '',
      start_date: TODAY_ISO(),
      end_date: TODAY_ISO(),
      description: '',
      status: 'Active',
      assigned_user_ids: [],
    });
    setModalOpen(true);
  }

  function openEdit(c: ContractRow) {
    setEditing(c);
    setTeamSearch('');
    setForm({
      location_id: String(c.location_id),
      work_order_number: c.work_order_number,
      client_name: c.client_name,
      contract_value: String(c.contract_value),
      start_date: c.start_date,
      end_date: c.end_date,
      description: c.description || '',
      status: c.status,
      assigned_user_ids: (c.assigned_team || []).map((m) => m.id),
    });
    setModalOpen(true);
  }

  async function openGatePassForContract(c: ContractRow) {
    setGatePassContract(c);
    setGatePassWorkerSearch('');
    setLoadingGatePassWorkers(true);
    try {
      const res = await apiFetch<{
        workers: Array<{ id: number; staff_code: string; name: string; contract_id: number | null; designation?: string }>;
      }>('/api/workers');
      const list = (res.workers || []).slice().sort((a, b) => {
        const aMatch = a.contract_id === c.id ? 0 : 1;
        const bMatch = b.contract_id === c.id ? 0 : 1;
        if (aMatch !== bMatch) return aMatch - bMatch;
        return a.name.localeCompare(b.name);
      });
      setGatePassWorkers(list);
      const firstAssigned = list.find((w) => w.contract_id === c.id) || list[0] || null;
      setGatePassWorkerId(firstAssigned ? firstAssigned.id : null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load workers for Gate Pass');
      setGatePassWorkers([]);
      setGatePassWorkerId(null);
    } finally {
      setLoadingGatePassWorkers(false);
    }
  }

  function toggleTeamMember(userId: number) {
    setForm((prev) => ({
      ...prev,
      assigned_user_ids: prev.assigned_user_ids.includes(userId)
        ? prev.assigned_user_ids.filter((id) => id !== userId)
        : [...prev.assigned_user_ids, userId],
    }));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const clear_fields = editing
        ? computeClearFields(editing as unknown as Record<string, unknown>, form, ['description'])
        : [];
      const payload = {
        ...form,
        location_id: Number(form.location_id),
        contract_value: form.contract_value === '' && editing ? editing.contract_value : Number(form.contract_value) || 0,
        assigned_user_ids: isAdmin ? form.assigned_user_ids : undefined,
        clear_fields,
      };
      if (editing) {
        await apiFetch(`/api/contracts/${editing.id}`, { method: 'PUT', body: payload });
        setSuccess(`Updated work order ${form.work_order_number}`);
      } else {
        await apiFetch('/api/contracts', { method: 'POST', body: payload });
        setSuccess(`Created work order ${form.work_order_number}`);
      }
      setModalOpen(false);
      await loadAll();
      notifyContractsUpdated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save contract');
    }
  }

  async function confirmDeleteContract(reason: string) {
    if (!deleteTarget) return;
    setDeleting(true);
    setError('');
    try {
      await apiFetch(`/api/contracts/${deleteTarget.id}`, {
        method: 'DELETE',
        body: { reason },
      });
      setSuccess(`Archived contract ${deleteTarget.work_order_number} (recoverable from Admin Recovery Vault)`);
      setDeleteTarget(null);
      await loadAll();
      notifyContractsUpdated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Archive failed');
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Contracts & Work Orders"
        subtitle="Track unlimited work orders, assign unlimited Staff, HR & Supervisors per Work Order, and monitor RA billing realizations."
        actions={
          <div className="flex items-center gap-2">
            <select
              value={filterLoc}
              onChange={(e) => setFilterLoc(e.target.value)}
              className="px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
            >
              <option value="">All Locations</option>
              {locations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
            <button type="button" onClick={openCreate} className={primaryBtnCls}>
              <Plus className="w-4 h-4" />
              Add Work Order
            </button>
          </div>
        }
      />

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      {loading ? (
        <div className="p-8 text-center text-sm text-slate-500">Loading contracts...</div>
      ) : contracts.length === 0 ? (
        <EmptyState
          title="No contracts or work orders yet"
          description="Create a work order linked to a project location and assign unlimited Staff, HR, and Supervisors."
          actionLabel="Add First Work Order"
          onAction={openCreate}
        />
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-3 px-4">Work Order #</th>
                <th className="py-3 px-4">Client / Company</th>
                <th className="py-3 px-4">Location</th>
                <th className="py-3 px-4">Assigned Team (Unlimited)</th>
                <th className="py-3 px-4">Duration</th>
                {isAdmin && <th className="py-3 px-4 text-right">Contract Value</th>}
                {isAdmin && <th className="py-3 px-4 text-right">Received / Balance</th>}
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {contracts.map((c) => (
                <tr key={c.id} className="hover:bg-slate-50/80">
                  <td className="py-3 px-4 font-mono font-medium text-slate-900">{c.work_order_number}</td>
                  <td className="py-3 px-4">
                    <div className="font-medium text-slate-900">{c.client_name}</div>
                    {c.description && <div className="text-xs text-slate-500 line-clamp-1">{c.description}</div>}
                  </td>
                  <td className="py-3 px-4 text-slate-600">{c.location_name}</td>
                  <td className="py-3 px-4 text-xs text-slate-700 max-w-xs">
                    {c.assigned_team && c.assigned_team.length > 0 ? (
                      <div>
                        <div className="text-slate-900 font-medium">
                          {c.assigned_team.map((m) => `${m.full_name} (${m.designation})`).join(' · ')}
                        </div>
                        <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                          {c.assigned_team.length} member(s) assigned
                        </div>
                      </div>
                    ) : (
                      <span className="text-slate-400">Unassigned</span>
                    )}
                  </td>
                  <td className="py-3 px-4 font-mono text-xs text-slate-600 whitespace-nowrap">
                    {c.start_date} to {c.end_date}
                  </td>
                  {isAdmin && (
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-medium">
                      {formatINR(c.contract_value)}
                    </td>
                  )}
                  {isAdmin && (
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-xs">
                      <div className="text-emerald-700 font-medium">{formatINR(c.total_received)}</div>
                      <div className="text-slate-500">
                        Bal: {formatINR(Math.max(0, c.contract_value - c.total_received))}
                      </div>
                    </td>
                  )}
                  <td className="py-3 px-4">
                    <StatusText status={c.status} />
                  </td>
                  <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                    <button
                      type="button"
                      onClick={() => {
                        if (activeContractId === String(c.id)) {
                          setActiveContractId('');
                        } else {
                          setActiveContractId(String(c.id));
                          if (onNavigate) onNavigate('dashboard');
                        }
                      }}
                      className={`inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded ${
                        activeContractId === String(c.id)
                          ? 'bg-[#0B4EA2]/10 text-[#0B4EA2] border border-[#0B4EA2]/30 font-semibold'
                          : 'bg-[#0B4EA2] text-white hover:bg-[#083B7D]'
                      }`}
                      title="Open this Work Order workspace across all modules"
                    >
                      {activeContractId === String(c.id) ? 'Active WO' : 'Open WO'}
                    </button>
                    {canManageGatePass && (
                      <button
                        type="button"
                        onClick={() => void openGatePassForContract(c)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 hover:underline"
                        title="Generate or manage IOCL Gate Pass / Character Verification Forms for this Work Order"
                      >
                        <FileCheck2 className="w-3.5 h-3.5" />
                        Gate Pass
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => openEdit(c)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-[#0B4EA2] hover:underline"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      Edit
                    </button>
                    {isAdmin && (
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(c)}
                        className={dangerBtnCls}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Archive
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal
        open={modalOpen}
        title={editing ? 'Edit Contract / Work Order' : 'New Contract / Work Order'}
        onClose={() => setModalOpen(false)}
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Project Location</label>
              <select
                required
                value={form.location_id}
                onChange={(e) => setForm({ ...form, location_id: e.target.value })}
                className={inputCls}
              >
                <option value="">-- Select Location --</option>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Work Order Number</label>
              <input
                type="text"
                required
                value={form.work_order_number}
                onChange={(e) => setForm({ ...form, work_order_number: e.target.value })}
                placeholder="e.g. WO/2026/001"
                className={inputCls}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Client / Company Name</label>
              <input
                type="text"
                required
                value={form.client_name}
                onChange={(e) => setForm({ ...form, client_name: e.target.value })}
                placeholder="e.g. Reliance Industries Ltd."
                className={inputCls}
              />
            </div>
            {isAdmin && (
              <div>
                <label className={labelCls}>Contract Value (INR)</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={form.contract_value}
                  onChange={(e) => setForm({ ...form, contract_value: e.target.value })}
                  placeholder="0.00"
                  className={inputCls}
                />
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className={labelCls}>Start Date</label>
              <input
                type="date"
                required
                value={form.start_date}
                onChange={(e) => setForm({ ...form, start_date: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>End Date</label>
              <input
                type="date"
                required
                value={form.end_date}
                onChange={(e) => setForm({ ...form, end_date: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Status</label>
              <select
                value={form.status}
                onChange={(e) => setForm({ ...form, status: e.target.value })}
                className={inputCls}
              >
                <option value="Active">Active</option>
                <option value="Draft">Draft</option>
                <option value="On Hold">On Hold</option>
                <option value="Completed">Completed</option>
                <option value="Expired">Expired</option>
              </select>
            </div>
          </div>

          <div>
            <label className={labelCls}>Scope &amp; Description</label>
            <textarea
              rows={2}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              placeholder="Industrial epoxy painting, scaffolding erection, manpower supply..."
              className={inputCls}
            />
          </div>

          {isAdmin && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-slate-700">
                  Assign Staff, HR &amp; Supervisors (Unlimited)
                </label>
                <span className="text-xs font-mono font-semibold text-[#0B4EA2]">
                  {form.assigned_user_ids.length} selected
                </span>
              </div>
              {managers.length === 0 ? (
                <p className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-md p-2.5">
                  No active Staff, HR, or Supervisor accounts yet. You can create accounts in User Accounts and assign them anytime.
                </p>
              ) : (
                <div className="border border-slate-200 rounded-md overflow-hidden">
                  <div className="p-2 border-b border-slate-200 bg-slate-50 flex items-center gap-2">
                    <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <input
                      type="text"
                      value={teamSearch}
                      onChange={(e) => setTeamSearch(e.target.value)}
                      placeholder="Search Staff, HR, or Supervisor..."
                      className="w-full text-xs bg-transparent focus:outline-none text-slate-800"
                    />
                    {form.assigned_user_ids.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setForm((prev) => ({ ...prev, assigned_user_ids: [] }))}
                        className="text-xs text-red-700 hover:underline whitespace-nowrap shrink-0"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  <div className="divide-y divide-slate-100 max-h-40 overflow-y-auto">
                    {managers
                      .filter((m) => {
                        if (!teamSearch.trim()) return true;
                        const q = teamSearch.toLowerCase();
                        return (
                          m.full_name.toLowerCase().includes(q) ||
                          m.email.toLowerCase().includes(q) ||
                          (m.sub_role || '').toLowerCase().includes(q)
                        );
                      })
                      .map((m) => {
                        const checked = form.assigned_user_ids.includes(m.id);
                        return (
                          <label
                            key={m.id}
                            className={`flex items-center justify-between gap-2 px-3 py-2 text-xs cursor-pointer ${
                              checked ? 'bg-blue-50/60' : 'hover:bg-slate-50'
                            }`}
                          >
                            <span className="flex items-center gap-2 min-w-0">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleTeamMember(m.id)}
                                className="rounded border-slate-300 text-[#0B4EA2]"
                              />
                              <span className="truncate font-medium text-slate-900">{m.full_name}</span>
                              <span className="truncate text-slate-500">({m.sub_role || 'Staff'})</span>
                            </span>
                            {checked && <span className="text-[11px] font-semibold text-[#0B4EA2] shrink-0">Assigned</span>}
                          </label>
                        );
                      })}
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setModalOpen(false)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" className={primaryBtnCls}>
              {editing ? 'Update Contract' : 'Create Contract'}
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(gatePassContract)}
        title={
          gatePassContract
            ? `IOCL Gate Pass / Character Verification — WO ${gatePassContract.work_order_number}`
            : 'IOCL Gate Pass'
        }
        onClose={() => {
          setGatePassContract(null);
          setGatePassWorkerId(null);
        }}
        maxWidth="max-w-5xl"
      >
        {gatePassContract && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-3 bg-slate-50 border border-slate-200 rounded-lg">
              <div>
                <label className={labelCls}>Search Worker</label>
                <input
                  type="text"
                  value={gatePassWorkerSearch}
                  onChange={(e) => setGatePassWorkerSearch(e.target.value)}
                  placeholder="Filter by name or ID..."
                  className={inputCls}
                />
              </div>
              <div className="sm:col-span-2">
                <label className={labelCls}>
                  Select Worker for Work Order {gatePassContract.work_order_number}
                </label>
                {loadingGatePassWorkers ? (
                  <div className="py-2 text-xs text-slate-500">Loading workers...</div>
                ) : gatePassWorkers.length === 0 ? (
                  <div className="py-2 text-xs text-slate-500">No active workers found in GK CMS.</div>
                ) : (
                  <select
                    value={gatePassWorkerId ?? ''}
                    onChange={(e) => setGatePassWorkerId(e.target.value ? Number(e.target.value) : null)}
                    className={inputCls}
                  >
                    {gatePassWorkers
                      .filter((w) => {
                        if (!gatePassWorkerSearch.trim()) return true;
                        const q = gatePassWorkerSearch.toLowerCase();
                        return (
                          w.name.toLowerCase().includes(q) ||
                          (w.staff_code || '').toLowerCase().includes(q)
                        );
                      })
                      .map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name} ({w.staff_code || `W-${w.id}`})
                          {w.contract_id === gatePassContract.id ? ' — Assigned to this WO' : ''}
                        </option>
                      ))}
                  </select>
                )}
              </div>
            </div>

            {gatePassWorkerId ? (
              <WorkerGatePassPanel
                key={`${gatePassWorkerId}-${gatePassContract.id}`}
                workerId={gatePassWorkerId}
                user={user}
                initialContractId={gatePassContract.id}
              />
            ) : (
              <div className="p-6 text-center text-xs text-slate-500">
                Select a worker above to generate or edit their IOCL Guwahati Refinery Gate Pass form for this Work Order.
              </div>
            )}
          </div>
        )}
      </Modal>

      <ConfirmDeleteModal
        open={Boolean(deleteTarget)}
        title="Archive Contract / Work Order"
        itemLabel={deleteTarget ? `${deleteTarget.work_order_number} (${deleteTarget.client_name})` : ''}
        description="This work order will be safely soft-deleted without deleting linked RA bills, painting, scaffolding, or expense history. An Administrator can restore it at any time."
        busy={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={confirmDeleteContract}
      />
    </div>
  );
}
