import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  CalendarCheck,
  HardHat,
  KeyRound,
  MapPin,
  Package,
  Paintbrush,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  Users,
} from 'lucide-react';
import { apiFetch, type AuthUser, type SupervisorPermissions } from '../lib/api';
import {
  EmptyState,
  InlineAlert,
  Modal,
  SectionHeader,
  StatCell,
  StatusText,
  inputCls,
  labelCls,
  primaryBtnCls,
  secondaryBtnCls,
} from './ui';

interface SupervisorRecord {
  id: number;
  supervisor_code: string;
  full_name: string;
  mobile: string;
  email: string;
  designation: string;
  location_id: number | null;
  primary_location_name?: string;
  assigned_location_ids: number[];
  assigned_locations: Array<{ id: number; name: string }>;
  joining_date: string;
  employment_status: 'Active' | 'Inactive' | 'On Leave' | 'Terminated';
  user_id: number | null;
  login_email?: string | null;
  login_is_active?: number | null;
  permissions: SupervisorPermissions;
  remarks: string;
}

const DEFAULT_PERMS: SupervisorPermissions = {
  can_submit_attendance: true,
  can_view_workers: true,
  can_view_materials: true,
  can_record_material_issue: false,
  can_submit_work_progress: true,
  can_upload_site_docs: false,
};

const PERMISSION_ITEMS: Array<{ key: keyof SupervisorPermissions; label: string; desc: string }> = [
  {
    key: 'can_submit_attendance',
    label: 'Mark & Submit Attendance',
    desc: 'Mark daily worker attendance for assigned sites and submit for Admin approval',
  },
  {
    key: 'can_view_workers',
    label: 'View Assigned Site Workers',
    desc: 'View worker roster at assigned locations (excludes sensitive bank/payroll data)',
  },
  {
    key: 'can_view_materials',
    label: 'View Material Stock Overview',
    desc: 'View site-level material inventory, available quantities, and low-stock alerts',
  },
  {
    key: 'can_record_material_issue',
    label: 'Record Material Issue / Return',
    desc: 'Record daily material issues and returns on assigned sites',
  },
  {
    key: 'can_submit_work_progress',
    label: 'Submit Work Progress (Painting / Scaffolding)',
    desc: 'Log daily painting & scaffolding work progress on assigned sites',
  },
  {
    key: 'can_upload_site_docs',
    label: 'Upload Site / Worker Documents',
    desc: 'Upload site progress photos, measurement sheets, or worker documents',
  },
];

/**
 * Admin Supervisor Management Module (Part 3)
 */
export function SupervisorManagementModule() {
  const [supervisors, setSupervisors] = useState<SupervisorRecord[]>([]);
  const [locations, setLocations] = useState<Array<{ id: number; name: string }>>([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<SupervisorRecord | null>(null);
  const [busy, setBusy] = useState(false);

  // Form state
  const [fullName, setFullName] = useState('');
  const [mobile, setMobile] = useState('');
  const [email, setEmail] = useState('');
  const [joiningDate, setJoiningDate] = useState(new Date().toISOString().slice(0, 10));
  const [employmentStatus, setEmploymentStatus] = useState<'Active' | 'Inactive' | 'On Leave' | 'Terminated'>('Active');
  const [assignedIds, setAssignedIds] = useState<number[]>([]);
  const [createLogin, setCreateLogin] = useState(false);
  const [loginActive, setLoginActive] = useState(true);
  const [password, setPassword] = useState('');
  const [permissions, setPermissions] = useState<SupervisorPermissions>({ ...DEFAULT_PERMS });
  const [remarks, setRemarks] = useState('');

  const [deleteTarget, setDeleteTarget] = useState<SupervisorRecord | null>(null);

  async function loadData() {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set('search', search.trim());
      if (statusFilter) qs.set('status', statusFilter);
      const [supRes, locRes] = await Promise.all([
        apiFetch<{ supervisors: SupervisorRecord[] }>(`/api/supervisors?${qs.toString()}`),
        apiFetch<{ locations: Array<{ id: number; name: string }> }>('/api/locations'),
      ]);
      setSupervisors(supRes.supervisors || []);
      setLocations(locRes.locations || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load Supervisors');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadData();
  }, [statusFilter]);

  function openCreate() {
    setEditing(null);
    setFullName('');
    setMobile('');
    setEmail('');
    setJoiningDate(new Date().toISOString().slice(0, 10));
    setEmploymentStatus('Active');
    setAssignedIds(locations[0] ? [locations[0].id] : []);
    setCreateLogin(false);
    setLoginActive(true);
    setPassword('');
    setPermissions({ ...DEFAULT_PERMS });
    setRemarks('');
    setModalOpen(true);
  }

  function openEdit(sup: SupervisorRecord) {
    setEditing(sup);
    setFullName(sup.full_name);
    setMobile(sup.mobile);
    setEmail(sup.email || sup.login_email || '');
    setJoiningDate(sup.joining_date || new Date().toISOString().slice(0, 10));
    setEmploymentStatus(sup.employment_status);
    setAssignedIds(sup.assigned_location_ids || []);
    setCreateLogin(false);
    setLoginActive(sup.login_is_active === 1);
    setPassword('');
    setPermissions({ ...DEFAULT_PERMS, ...(sup.permissions || {}) });
    setRemarks(sup.remarks || '');
    setModalOpen(true);
  }

  function toggleLocation(locId: number) {
    setAssignedIds((prev) => (prev.includes(locId) ? prev.filter((id) => id !== locId) : [...prev, locId]));
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (assignedIds.length === 0) {
      setError('Select at least one assigned site/location.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const payload = {
        full_name: fullName.trim(),
        mobile: mobile.trim(),
        email: email.trim(),
        joining_date: joiningDate,
        employment_status: employmentStatus,
        location_id: assignedIds[0],
        assigned_location_ids: assignedIds,
        permissions,
        remarks: remarks.trim(),
        ...(createLogin ? { create_login: true, password } : {}),
        ...(editing?.user_id ? { login_is_active: loginActive, ...(password ? { password } : {}) } : {}),
      };
      if (editing) {
        await apiFetch(`/api/supervisors/${editing.id}`, { method: 'PATCH', body: payload });
        setSuccess(`Updated Supervisor ${fullName.trim()} and permissions.`);
      } else {
        await apiFetch('/api/supervisors', { method: 'POST', body: payload });
        setSuccess(`Created Supervisor ${fullName.trim()}.`);
      }
      setModalOpen(false);
      await loadData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save Supervisor');
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    setBusy(true);
    setError('');
    try {
      await apiFetch(`/api/supervisors/${deleteTarget.id}`, {
        method: 'DELETE',
        body: { reason: 'Removed by Admin from Supervisor Management' },
      });
      setDeleteTarget(null);
      setSuccess('Supervisor deactivated and archived safely.');
      await loadData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not remove Supervisor');
    } finally {
      setBusy(false);
    }
  }

  const activeCount = supervisors.filter((s) => s.employment_status === 'Active').length;
  const withLoginCount = supervisors.filter((s) => Boolean(s.user_id) && s.login_is_active === 1).length;

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Supervisor Management & Permissions"
        subtitle="Manage Site Supervisors separately from Admin/Staff roles, assign one or more sites, enable optional login accounts, and control module permissions."
        actions={
          <>
            <button type="button" onClick={openCreate} className={primaryBtnCls}>
              <Plus className="w-4 h-4" />
              Add Supervisor
            </button>
            <button type="button" onClick={() => void loadData()} className={secondaryBtnCls}>
              <RefreshCw className="w-4 h-4" />
              Refresh
            </button>
          </>
        }
      />

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatCell label="Total Supervisors" value={supervisors.length} subtext="Designation: Supervisor" />
        <StatCell label="Active Supervisors" value={activeCount} tone="positive" />
        <StatCell
          label="Active Login Access"
          value={withLoginCount}
          subtext="Scoped strictly to assigned sites & enabled permissions"
        />
      </div>

      {/* Filters */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="relative sm:col-span-2">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void loadData();
            }}
            placeholder="Search by Supervisor ID, name, mobile, email, or site..."
            className={`${inputCls} pl-9`}
          />
        </div>
        <div className="flex gap-2">
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className={inputCls}>
            <option value="">All Statuses</option>
            <option value="Active">Active</option>
            <option value="On Leave">On Leave</option>
            <option value="Inactive">Inactive</option>
            <option value="Terminated">Terminated</option>
          </select>
          <button type="button" onClick={() => void loadData()} className={primaryBtnCls}>
            Search
          </button>
        </div>
      </div>

      {loading ? (
        <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-sm text-slate-500">
          Loading Supervisors...
        </div>
      ) : supervisors.length === 0 ? (
        <EmptyState
          title="No Supervisors added yet"
          description="Create Supervisor profiles with site assignments, optional login access, and granular permissions."
          actionLabel="Add Supervisor"
          onAction={openCreate}
        />
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
              <tr>
                <th className="text-left px-4 py-2.5 font-semibold">Supervisor ID</th>
                <th className="text-left px-4 py-2.5 font-semibold">Name &amp; Contact</th>
                <th className="text-left px-4 py-2.5 font-semibold">Assigned Sites</th>
                <th className="text-left px-4 py-2.5 font-semibold">Login Access</th>
                <th className="text-left px-4 py-2.5 font-semibold">Enabled Permissions</th>
                <th className="text-left px-4 py-2.5 font-semibold">Status</th>
                <th className="text-right px-4 py-2.5 font-semibold">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {supervisors.map((sup) => {
                const enabledCount = PERMISSION_ITEMS.filter((p) => sup.permissions?.[p.key]).length;
                return (
                  <tr key={sup.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5 font-mono text-xs font-semibold text-slate-900 whitespace-nowrap">
                      {sup.supervisor_code}
                      <div className="text-[11px] font-sans font-normal text-slate-500">
                        Joined {sup.joining_date || '—'}
                      </div>
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="font-medium text-slate-900">{sup.full_name}</div>
                      <div className="text-xs text-slate-500">
                        {sup.mobile}
                        {sup.email ? ` · ${sup.email}` : ''}
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-700">
                      {sup.assigned_locations.map((l) => l.name).join(', ') || 'Unassigned'}
                    </td>
                    <td className="px-4 py-2.5 text-xs whitespace-nowrap">
                      {sup.user_id ? (
                        <div>
                          <span className={sup.login_is_active ? 'text-emerald-700 font-medium' : 'text-red-700 font-medium'}>
                            {sup.login_is_active ? 'Enabled (Staff Portal)' : 'Deactivated'}
                          </span>
                          <div className="text-[11px] text-slate-400">{sup.login_email}</div>
                        </div>
                      ) : (
                        <span className="text-slate-400">Profile Only (No Login)</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-600">
                      <span className="font-mono font-semibold text-[#0B4EA2]">{enabledCount}/6</span> modules
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      <StatusText status={sup.employment_status} />
                    </td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => openEdit(sup)}
                          className="text-xs font-medium text-[#0B4EA2] hover:underline inline-flex items-center gap-1"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          Edit / Permissions
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(sup)}
                          className="text-xs text-red-700 hover:text-red-900 inline-flex items-center gap-1"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Create / Edit Supervisor Modal */}
      <Modal
        open={modalOpen}
        title={editing ? `Edit Supervisor — ${editing.supervisor_code}` : 'Add Supervisor Profile'}
        subtitle="Supervisors never automatically receive Admin banking, company-wide financials, user/role editing, or payroll deletion rights."
        onClose={() => setModalOpen(false)}
        maxWidth="max-w-2xl"
      >
        <form onSubmit={handleSave} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>Full Name *</label>
              <input type="text" required value={fullName} onChange={(e) => setFullName(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Mobile Number *</label>
              <input
                type="text"
                required
                value={mobile}
                onChange={(e) => setMobile(e.target.value)}
                placeholder="10-digit mobile"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Email Address {createLogin ? '*' : '(Optional)'}</label>
              <input
                type="email"
                required={createLogin}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Joining Date</label>
              <input type="date" value={joiningDate} onChange={(e) => setJoiningDate(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Designation</label>
              <input type="text" value="Supervisor" disabled className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Employment Status</label>
              <select
                value={employmentStatus}
                onChange={(e) => setEmploymentStatus(e.target.value as SupervisorRecord['employment_status'])}
                className={inputCls}
              >
                <option value="Active">Active</option>
                <option value="On Leave">On Leave</option>
                <option value="Inactive">Inactive</option>
                <option value="Terminated">Terminated</option>
              </select>
            </div>
          </div>

          <div>
            <label className={labelCls}>Assigned Site / Locations * (Select one or more)</label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 p-3 border border-slate-200 rounded-md max-h-36 overflow-y-auto bg-slate-50/50">
              {locations.map((loc) => (
                <label key={loc.id} className="flex items-center gap-2 text-xs text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={assignedIds.includes(loc.id)}
                    onChange={() => toggleLocation(loc.id)}
                  />
                  <span>{loc.name}</span>
                </label>
              ))}
            </div>
          </div>

          {/* Granular Permissions Matrix */}
          <div>
            <label className={labelCls}>Configurable Supervisor Permissions</label>
            <div className="space-y-2 p-3 border border-slate-200 rounded-md bg-white">
              {PERMISSION_ITEMS.map((item) => (
                <label key={item.key} className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={Boolean(permissions[item.key])}
                    onChange={(e) => setPermissions((p) => ({ ...p, [item.key]: e.target.checked }))}
                  />
                  <div>
                    <div className="text-xs font-semibold text-slate-900">{item.label}</div>
                    <div className="text-[11px] text-slate-500">{item.desc}</div>
                  </div>
                </label>
              ))}
            </div>
          </div>

          {/* Optional Login Account */}
          <div className="p-3.5 border border-slate-200 rounded-md bg-slate-50 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
                <KeyRound className="w-4 h-4 text-[#0B4EA2]" />
                Supervisor Portal Login Access
              </div>
              {editing?.user_id ? (
                <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700">
                  <input
                    type="checkbox"
                    checked={loginActive}
                    onChange={(e) => setLoginActive(e.target.checked)}
                  />
                  Login Active
                </label>
              ) : (
                <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700">
                  <input
                    type="checkbox"
                    checked={createLogin}
                    onChange={(e) => setCreateLogin(e.target.checked)}
                  />
                  Create Login Account
                </label>
              )}
            </div>
            {(createLogin || editing?.user_id) && (
              <div>
                <label className={labelCls}>
                  {editing?.user_id ? 'Reset Password (Optional, min 8 chars)' : 'Initial Login Password * (min 8 chars)'}
                </label>
                <input
                  type="password"
                  required={createLogin && !editing?.user_id}
                  minLength={createLogin && !editing?.user_id ? 8 : undefined}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Minimum 8 characters"
                  className={inputCls}
                />
              </div>
            )}
          </div>

          <div>
            <label className={labelCls}>Remarks</label>
            <input type="text" value={remarks} onChange={(e) => setRemarks(e.target.value)} className={inputCls} />
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setModalOpen(false)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" disabled={busy} className={primaryBtnCls}>
              <ShieldCheck className="w-4 h-4" />
              {busy ? 'Saving...' : editing ? 'Save Supervisor' : 'Create Supervisor'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Delete Confirmation Modal */}
      <Modal
        open={Boolean(deleteTarget)}
        title="Deactivate & Archive Supervisor"
        onClose={() => setDeleteTarget(null)}
        maxWidth="max-w-md"
      >
        {deleteTarget && (
          <div className="space-y-4">
            <p className="text-sm text-slate-700">
              Archive Supervisor <span className="font-semibold">{deleteTarget.full_name}</span> ({deleteTarget.supervisor_code})? Their linked login will be deactivated immediately while preserving all historical attendance and site records.
            </p>
            <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
              <button type="button" onClick={() => setDeleteTarget(null)} className={secondaryBtnCls}>
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleDelete()}
                className="px-4 py-2 text-sm font-medium text-white bg-red-600 hover:bg-red-700 rounded-md"
              >
                {busy ? 'Archiving...' : 'Confirm Archive'}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

/**
 * Dedicated Supervisor Dashboard View (shown when a Supervisor with login access signs in)
 */
export function SupervisorDashboardModule({
  user,
  onNavigate,
}: {
  user: AuthUser;
  onNavigate: (moduleId: string) => void;
}) {
  const [data, setData] = useState<{
    profile: { supervisor_code: string; full_name: string; designation: string; joining_date: string } | null;
    permissions: SupervisorPermissions;
    assigned_locations: Array<{ id: number; name: string; work_type: string }>;
    summary: {
      total_workers: number;
      today_present: number;
      today_marked: number;
      pending_attendance_drafts: number;
      material_items_count: number;
      low_stock_count: number;
      work_progress_entries: number;
    };
    workers: Array<{
      id: number;
      staff_code: string;
      name: string;
      designation: string;
      location_name: string;
      mobile: string;
    }>;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  async function loadDashboard() {
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch<typeof data>('/api/supervisor/dashboard');
      setData(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load Supervisor Dashboard');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadDashboard();
  }, []);

  if (loading) {
    return <div className="py-12 text-center text-sm text-slate-500">Loading Supervisor workspace...</div>;
  }
  if (error || !data) {
    return <InlineAlert type="error" message={error || 'Unable to load Supervisor Dashboard'} />;
  }

  const perms = data.permissions;

  return (
    <div className="space-y-6">
      <SectionHeader
        title={`Supervisor Workspace — ${data.profile?.full_name || user.full_name}`}
        subtitle={`${data.profile?.supervisor_code ? `${data.profile.supervisor_code} · ` : ''}Assigned Sites: ${
          data.assigned_locations.map((l) => l.name).join(', ') || 'None assigned yet'
        }`}
        actions={
          <button type="button" onClick={() => void loadDashboard()} className={secondaryBtnCls}>
            <RefreshCw className="w-4 h-4" />
            Refresh
          </button>
        }
      />

      {/* Quick Action Cards (Strictly scoped to enabled permissions) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCell
          label="Assigned Sites"
          value={data.assigned_locations.length}
          subtext={data.assigned_locations.map((l) => l.name).slice(0, 2).join(', ') || 'Contact Admin'}
        />
        {perms.can_view_workers && (
          <StatCell label="Site Workers" value={data.summary.total_workers} subtext="Workers at your assigned sites" />
        )}
        {perms.can_submit_attendance && (
          <StatCell
            label="Today Attendance"
            value={`${data.summary.today_present} / ${data.summary.today_marked}`}
            subtext={`Pending drafts/rejected: ${data.summary.pending_attendance_drafts}`}
            tone={data.summary.pending_attendance_drafts > 0 ? 'warning' : 'positive'}
          />
        )}
        {perms.can_view_materials && (
          <StatCell
            label="Material Stock Items"
            value={data.summary.material_items_count}
            subtext={`Low / Out of stock alerts: ${data.summary.low_stock_count}`}
            tone={data.summary.low_stock_count > 0 ? 'warning' : 'default'}
          />
        )}
      </div>

      {/* Permitted Shortcuts */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {perms.can_submit_attendance && (
          <button
            type="button"
            onClick={() => onNavigate('attendance')}
            className="text-left bg-white border border-slate-200 hover:border-[#0B4EA2] rounded-lg p-4 flex items-center justify-between gap-3 transition-colors"
          >
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-md bg-blue-50 text-[#0B4EA2] flex items-center justify-center">
                <CalendarCheck className="w-5 h-5" />
              </div>
              <div>
                <div className="text-sm font-semibold text-slate-900">Attendance Register</div>
                <div className="text-xs text-slate-500">Mark daily attendance &amp; submit for approval</div>
              </div>
            </div>
            <ArrowRight className="w-4 h-4 text-slate-400" />
          </button>
        )}

        {perms.can_view_materials && (
          <button
            type="button"
            onClick={() => onNavigate('materials')}
            className="text-left bg-white border border-slate-200 hover:border-[#0B4EA2] rounded-lg p-4 flex items-center justify-between gap-3 transition-colors"
          >
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-md bg-amber-50 text-amber-700 flex items-center justify-center">
                <Package className="w-5 h-5" />
              </div>
              <div>
                <div className="text-sm font-semibold text-slate-900">Material Stock</div>
                <div className="text-xs text-slate-500">
                  {perms.can_record_material_issue ? 'View stock & record issues/returns' : 'View assigned site stock levels'}
                </div>
              </div>
            </div>
            <ArrowRight className="w-4 h-4 text-slate-400" />
          </button>
        )}

        {perms.can_submit_work_progress && (
          <button
            type="button"
            onClick={() => onNavigate('painting')}
            className="text-left bg-white border border-slate-200 hover:border-[#0B4EA2] rounded-lg p-4 flex items-center justify-between gap-3 transition-colors"
          >
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-md bg-emerald-50 text-emerald-700 flex items-center justify-center">
                <Paintbrush className="w-5 h-5" />
              </div>
              <div>
                <div className="text-sm font-semibold text-slate-900">Site Work Progress</div>
                <div className="text-xs text-slate-500">Log painting &amp; scaffolding daily work</div>
              </div>
            </div>
            <ArrowRight className="w-4 h-4 text-slate-400" />
          </button>
        )}
      </div>

      {/* Assigned Site Workers Table (if permitted) */}
      {perms.can_view_workers && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
            <div className="text-sm font-semibold text-slate-900 flex items-center gap-2">
              <Users className="w-4 h-4 text-[#0B4EA2]" />
              Assigned Site Workforce ({data.workers.length})
            </div>
            <span className="text-xs text-slate-500 inline-flex items-center gap-1">
              <MapPin className="w-3.5 h-3.5" /> Scoped to assigned sites only
            </span>
          </div>
          {data.workers.length === 0 ? (
            <div className="p-6 text-center text-sm text-slate-500">No workers assigned to your sites yet.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                  <tr>
                    <th className="text-left px-4 py-2 font-semibold">Worker ID</th>
                    <th className="text-left px-4 py-2 font-semibold">Name</th>
                    <th className="text-left px-4 py-2 font-semibold">Designation</th>
                    <th className="text-left px-4 py-2 font-semibold">Site</th>
                    <th className="text-left px-4 py-2 font-semibold">Mobile</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.workers.map((w) => (
                    <tr key={w.id}>
                      <td className="px-4 py-2 font-mono text-xs font-semibold text-slate-900">{w.staff_code}</td>
                      <td className="px-4 py-2 font-medium text-slate-900 flex items-center gap-1.5">
                        <HardHat className="w-3.5 h-3.5 text-slate-400" />
                        {w.name}
                      </td>
                      <td className="px-4 py-2 text-xs text-slate-600">{w.designation || 'Worker'}</td>
                      <td className="px-4 py-2 text-xs text-slate-600">{w.location_name}</td>
                      <td className="px-4 py-2 text-xs font-mono text-slate-600">{w.mobile || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
