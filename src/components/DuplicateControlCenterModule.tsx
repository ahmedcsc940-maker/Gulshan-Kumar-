import { useEffect, useMemo, useState } from 'react';
import {
  GitMerge,
  Loader2,
  RefreshCw,
  Search,
  SkipForward,
  SlidersHorizontal,
  Tag,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { EmptyState, InlineAlert, inputCls, secondaryBtnCls, SectionHeader } from './ui';

type DuplicateMarkStatus = 'Pending' | 'Merged' | 'Ignored' | 'Allowed' | 'Skipped';
type DuplicatePolicyMode = 'strict' | 'optional_allow';

interface DuplicatePolicyConfig {
  mode: DuplicatePolicyMode;
  allow_non_admin_optional: boolean;
}

interface DuplicateGroupRecord {
  id: number;
  label: string;
  details: string;
  created_at: string;
}

interface DuplicateGroup {
  group_key: string;
  entity_type: string;
  table_name: string;
  display_name: string;
  normalized_value: string;
  can_merge: boolean;
  mark_status: DuplicateMarkStatus;
  mark_notes: string;
  marked_by_name: string;
  marked_at: string | null;
  records: DuplicateGroupRecord[];
}

interface RecentMarkRow {
  id: number;
  entity_type: string;
  table_name: string;
  record_id: number | null;
  matched_record_id: number | null;
  field_label: string;
  display_value: string;
  mark_status: DuplicateMarkStatus;
  notes: string;
  marked_by_name: string;
  marked_at: string;
}

interface ScanSummary {
  total_groups: number;
  pending_count: number;
  allowed_count: number;
  ignored_count: number;
  skipped_count: number;
  merged_history_count: number;
}

function MarkBadge({ status }: { status: DuplicateMarkStatus }) {
  const styles: Record<DuplicateMarkStatus, string> = {
    Pending: 'bg-amber-50 text-amber-800 border-amber-200',
    Merged: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    Ignored: 'bg-slate-100 text-slate-700 border-slate-300',
    Allowed: 'bg-blue-50 text-[#0B4EA2] border-blue-200',
    Skipped: 'bg-purple-50 text-purple-700 border-purple-200',
  };
  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold rounded border ${styles[status]}`}>
      <Tag className="w-3 h-3" />
      {status}
    </span>
  );
}

export function DuplicateControlCenterModule() {
  const [loading, setLoading] = useState(true);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const [policy, setPolicy] = useState<DuplicatePolicyConfig>({
    mode: 'strict',
    allow_non_admin_optional: false,
  });
  const [summary, setSummary] = useState<ScanSummary>({
    total_groups: 0,
    pending_count: 0,
    allowed_count: 0,
    ignored_count: 0,
    skipped_count: 0,
    merged_history_count: 0,
  });
  const [groups, setGroups] = useState<DuplicateGroup[]>([]);
  const [recentMarks, setRecentMarks] = useState<RecentMarkRow[]>([]);

  const [primaryByGroup, setPrimaryByGroup] = useState<Record<string, number>>({});
  const [statusFilter, setStatusFilter] = useState<'all' | DuplicateMarkStatus>('all');
  const [entityFilter, setEntityFilter] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [activeTab, setActiveTab] = useState<'scanner' | 'history'>('scanner');

  async function loadAll() {
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        policy: DuplicatePolicyConfig;
        summary: ScanSummary;
        groups: DuplicateGroup[];
        recent_marks: RecentMarkRow[];
      }>('/api/duplicates/scan-all');

      setPolicy(res.policy || { mode: 'strict', allow_non_admin_optional: false });
      setSummary(
        res.summary || {
          total_groups: 0,
          pending_count: 0,
          allowed_count: 0,
          ignored_count: 0,
          skipped_count: 0,
          merged_history_count: 0,
        }
      );
      setGroups(res.groups || []);
      setRecentMarks(res.recent_marks || []);
      setPrimaryByGroup((prev) => {
        const next: Record<string, number> = { ...prev };
        for (const g of res.groups || []) {
          if (!next[g.group_key] && g.records.length > 0) {
            next[g.group_key] = g.records[0].id;
          }
        }
        return next;
      });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to scan website duplicates');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  async function handleSavePolicy(nextPolicy: DuplicatePolicyConfig) {
    setSavingPolicy(true);
    setError('');
    setSuccess('');
    try {
      const res = await apiFetch<{ ok: boolean; policy: DuplicatePolicyConfig }>('/api/duplicates/policy', {
        method: 'PUT',
        body: nextPolicy,
      });
      setPolicy(res.policy);
      setSuccess(
        res.policy.mode === 'optional_allow'
          ? 'Optional Duplicate Entry System enabled — duplicate warnings allow Merge, Skip, Ignore, or Allow with automatic audit marking.'
          : 'Strict Duplicate Protection enabled — duplicates are blocked automatically unless explicitly merged or approved by Admin.'
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update duplicate policy');
    } finally {
      setSavingPolicy(false);
    }
  }

  async function handleMarkGroup(
    group: DuplicateGroup,
    markStatus: 'Ignored' | 'Allowed' | 'Skipped' | 'Pending'
  ) {
    setBusyKey(`${group.group_key}:${markStatus}`);
    setError('');
    setSuccess('');
    try {
      const primaryId = primaryByGroup[group.group_key] || group.records[0]?.id || null;
      await apiFetch('/api/duplicates/mark', {
        method: 'POST',
        body: {
          entity_type: group.entity_type,
          table_name: group.table_name,
          record_id: primaryId,
          matched_record_id: group.records.find((r) => r.id !== primaryId)?.id || null,
          display_value: group.display_name,
          normalized_value: group.normalized_value,
          mark_status: markStatus,
          notes: `Marked ${markStatus} from Whole-Web Duplicate Control Center`,
        },
      });
      setSuccess(`Marked "${group.display_name}" (${group.entity_type}) as ${markStatus}.`);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to mark duplicate group');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleMergeDuplicate(group: DuplicateGroup, duplicateId: number) {
    const primaryId = primaryByGroup[group.group_key] || group.records[0]?.id;
    if (!primaryId || primaryId === duplicateId) {
      setError('Select a different primary record to keep before merging.');
      return;
    }

    setBusyKey(`${group.group_key}:merge:${duplicateId}`);
    setError('');
    setSuccess('');
    try {
      await apiFetch('/api/duplicates/merge-entity', {
        method: 'POST',
        body: {
          table_name: group.table_name,
          primary_id: primaryId,
          duplicate_id: duplicateId,
          notes: `Merged duplicate #${duplicateId} into primary #${primaryId}`,
        },
      });
      setSuccess(
        `Merged ${group.entity_type} #${duplicateId} into primary #${primaryId} ("${group.display_name}") and marked as Merged.`
      );
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to merge duplicate record');
    } finally {
      setBusyKey(null);
    }
  }

  const entityTypes = useMemo(() => {
    const set = new Set(groups.map((g) => g.entity_type));
    return Array.from(set).sort();
  }, [groups]);

  const filteredGroups = useMemo(() => {
    const q = search.trim().toLowerCase();
    return groups.filter((g) => {
      if (statusFilter !== 'all' && g.mark_status !== statusFilter) return false;
      if (entityFilter !== 'all' && g.entity_type !== entityFilter) return false;
      if (q) {
        const hay = `${g.display_name} ${g.entity_type} ${g.records.map((r) => `${r.id} ${r.label} ${r.details}`).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [groups, statusFilter, entityFilter, search]);

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Whole-Web Duplicate Control & Optional Policy"
        subtitle="Scan duplicates across all GK CMS modules, merge or skip duplicates safely, mark entries as Merged / Ignored / Allowed, and control the Optional Duplicate Entry System."
        actions={
          <button
            type="button"
            onClick={loadAll}
            disabled={loading}
            className={secondaryBtnCls}
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            Rescan Whole Website
          </button>
        }
      />

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      {/* Optional Duplicate Entry System Policy Card */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-lg bg-blue-50 border border-blue-200 flex items-center justify-center shrink-0 mt-0.5">
              <SlidersHorizontal className="w-4 h-4 text-[#0B4EA2]" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Optional Duplicate Entry System
              </h3>
              <p className="text-xs text-slate-600 mt-0.5">
                Choose whether duplicates across the web are strictly Admin-only or optionally permitted with warning and permanent Duplicate Mark tracking.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={savingPolicy}
              onClick={() => handleSavePolicy({ mode: 'strict', allow_non_admin_optional: false })}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md border transition-colors ${
                policy.mode === 'strict'
                  ? 'bg-[#0B4EA2] text-white border-[#0B4EA2]'
                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
              }`}
            >
              Strict (Admin Only)
            </button>
            <button
              type="button"
              disabled={savingPolicy}
              onClick={() =>
                handleSavePolicy({
                  mode: 'optional_allow',
                  allow_non_admin_optional: policy.allow_non_admin_optional,
                })
              }
              className={`px-3 py-1.5 text-xs font-semibold rounded-md border transition-colors ${
                policy.mode === 'optional_allow'
                  ? 'bg-amber-600 text-white border-amber-600'
                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
              }`}
            >
              Optional Duplicate System
            </button>
          </div>
        </div>

        {policy.mode === 'optional_allow' && (
          <div className="pt-3 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-amber-50/70 border border-amber-200 rounded-lg px-4 py-3">
            <div className="text-xs text-amber-950">
              <span className="font-semibold">Manager Optional Permission:</span> Allow authorized Managers/HR to see the Duplicate Decision dialog (Skip / Ignore / Allow) instead of a hard block. Direct merges remain Admin-only.
            </div>
            <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800 shrink-0 cursor-pointer">
              <input
                type="checkbox"
                disabled={savingPolicy}
                checked={policy.allow_non_admin_optional}
                onChange={(e) =>
                  handleSavePolicy({
                    mode: 'optional_allow',
                    allow_non_admin_optional: e.target.checked,
                  })
                }
                className="h-4 w-4 rounded border-slate-300 text-[#0B4EA2]"
              />
              Allow Managers (with Audit Mark)
            </label>
          </div>
        )}
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <div className="text-xs text-slate-500">Duplicate Groups</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">
            {summary.total_groups}
          </div>
        </div>
        <div className="bg-white border border-amber-200 rounded-lg p-3.5">
          <div className="text-xs text-amber-800">Pending Review</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-amber-700 mt-1">
            {summary.pending_count}
          </div>
        </div>
        <div className="bg-white border border-blue-200 rounded-lg p-3.5">
          <div className="text-xs text-[#0B4EA2]">Marked Allowed</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-[#0B4EA2] mt-1">
            {summary.allowed_count}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <div className="text-xs text-slate-600">Marked Ignored</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-slate-700 mt-1">
            {summary.ignored_count}
          </div>
        </div>
        <div className="bg-white border border-emerald-200 rounded-lg p-3.5">
          <div className="text-xs text-emerald-700">Merged History</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-emerald-700 mt-1">
            {summary.merged_history_count}
          </div>
        </div>
      </div>

      {/* Tabs + Filters */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md w-fit">
          <button
            type="button"
            onClick={() => setActiveTab('scanner')}
            className={`px-3 py-1.5 text-xs font-medium rounded ${
              activeTab === 'scanner' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Active Duplicate Groups ({groups.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('history')}
            className={`px-3 py-1.5 text-xs font-medium rounded ${
              activeTab === 'history' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Duplicate Marks &amp; Merge History ({recentMarks.length})
          </button>
        </div>

        {activeTab === 'scanner' && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search duplicate name..."
                className={`${inputCls} pl-8 w-52`}
              />
            </div>
            <select
              value={entityFilter}
              onChange={(e) => setEntityFilter(e.target.value)}
              className={`${inputCls} w-44`}
            >
              <option value="all">All Modules</option>
              {entityTypes.map((et) => (
                <option key={et} value={et}>
                  {et}
                </option>
              ))}
            </select>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | DuplicateMarkStatus)}
              className={`${inputCls} w-36`}
            >
              <option value="all">All Marks</option>
              <option value="Pending">Pending</option>
              <option value="Allowed">Allowed</option>
              <option value="Ignored">Ignored</option>
              <option value="Skipped">Skipped</option>
            </select>
          </div>
        )}
      </div>

      {loading ? (
        <div className="p-8 text-center text-sm text-slate-500 bg-white border border-slate-200 rounded-lg">
          Scanning all website modules for duplicate entries...
        </div>
      ) : activeTab === 'scanner' ? (
        filteredGroups.length === 0 ? (
          <EmptyState
            title="No duplicate entries found"
            description="Your GK CMS records are clean across all scanned modules, or no duplicates match the selected filter."
          />
        ) : (
          <div className="space-y-3">
            {filteredGroups.map((group) => {
              const primaryId = primaryByGroup[group.group_key] || group.records[0]?.id;
              return (
                <div
                  key={group.group_key}
                  className="bg-white border border-slate-200 rounded-lg overflow-hidden"
                >
                  <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="px-2 py-0.5 text-[11px] font-semibold bg-white border border-slate-300 text-slate-700 rounded">
                        {group.entity_type}
                      </span>
                      <span className="text-sm font-bold text-slate-900">{group.display_name}</span>
                      <span className="text-xs text-slate-500">({group.records.length} matching records)</span>
                      <MarkBadge status={group.mark_status} />
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={Boolean(busyKey)}
                        onClick={() => handleMarkGroup(group, 'Ignored')}
                        className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded"
                      >
                        Mark Ignored
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(busyKey)}
                        onClick={() => handleMarkGroup(group, 'Allowed')}
                        className="px-2.5 py-1 text-xs font-medium text-[#0B4EA2] bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded"
                      >
                        Mark Allowed
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(busyKey)}
                        onClick={() => handleMarkGroup(group, 'Skipped')}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-purple-700 bg-purple-50 border border-purple-200 hover:bg-purple-100 rounded"
                      >
                        <SkipForward className="w-3 h-3" />
                        Skip
                      </button>
                    </div>
                  </div>

                  <div className="divide-y divide-slate-100">
                    {group.records.map((rec) => {
                      const isPrimary = rec.id === primaryId;
                      const mergingThis = busyKey === `${group.group_key}:merge:${rec.id}`;
                      return (
                        <div
                          key={rec.id}
                          className={`px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs ${
                            isPrimary ? 'bg-blue-50/40' : ''
                          }`}
                        >
                          <label className="flex items-start gap-2.5 cursor-pointer min-w-0">
                            <input
                              type="radio"
                              name={`primary-${group.group_key}`}
                              checked={isPrimary}
                              onChange={() =>
                                setPrimaryByGroup((prev) => ({ ...prev, [group.group_key]: rec.id }))
                              }
                              className="mt-0.5 text-[#0B4EA2]"
                            />
                            <div className="min-w-0">
                              <div className="font-semibold text-slate-900">
                                {rec.label}{' '}
                                <span className="font-mono text-slate-500">#{rec.id}</span>
                                {isPrimary && (
                                  <span className="ml-2 text-[10px] font-semibold uppercase tracking-wide text-[#0B4EA2]">
                                    Primary (Keep)
                                  </span>
                                )}
                              </div>
                              <div className="text-slate-500 mt-0.5">
                                {rec.details || 'No extra details'}
                                {rec.created_at ? ` · Created ${rec.created_at.slice(0, 10)}` : ''}
                              </div>
                            </div>
                          </label>

                          {!isPrimary && group.can_merge && (
                            <button
                              type="button"
                              disabled={Boolean(busyKey)}
                              onClick={() => handleMergeDuplicate(group, rec.id)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-[#0B4EA2] hover:bg-[#083B7D] rounded disabled:opacity-50"
                            >
                              {mergingThis ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <GitMerge className="w-3.5 h-3.5" />
                              )}
                              Merge into #{primaryId}
                            </button>
                          )}
                          {!isPrimary && !group.can_merge && (
                            <span className="text-[11px] text-slate-400">
                              Protected record — use Mark Ignored / Allowed
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )
      ) : recentMarks.length === 0 ? (
        <EmptyState
          title="No duplicate marks logged yet"
          description="Whenever a duplicate is merged, skipped, ignored, or allowed anywhere in GK CMS, it is recorded here with full audit details."
        />
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-3 px-4">Module</th>
                <th className="py-3 px-4">Entry Value</th>
                <th className="py-3 px-4">Mark Status</th>
                <th className="py-3 px-4">Notes</th>
                <th className="py-3 px-4">Marked By &amp; Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {recentMarks.map((m) => (
                <tr key={m.id} className="hover:bg-slate-50/70">
                  <td className="py-3 px-4 font-medium text-slate-800">{m.entity_type}</td>
                  <td className="py-3 px-4">
                    <div className="font-semibold text-slate-900">{m.display_value}</div>
                    <div className="text-[11px] text-slate-500">
                      {m.field_label}
                      {m.record_id ? ` · #${m.record_id}` : ''}
                    </div>
                  </td>
                  <td className="py-3 px-4">
                    <MarkBadge status={m.mark_status} />
                  </td>
                  <td className="py-3 px-4 text-slate-600 max-w-xs">{m.notes || '—'}</td>
                  <td className="py-3 px-4 text-slate-600 whitespace-nowrap">
                    <div className="font-medium text-slate-800">{m.marked_by_name}</div>
                    <div className="font-mono text-[11px] text-slate-500">
                      {m.marked_at ? m.marked_at.replace('T', ' ').slice(0, 16) : ''}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
