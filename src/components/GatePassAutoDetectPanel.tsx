import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  CalendarClock,
  CheckCircle2,
  Eye,
  FileCheck2,
  Loader2,
  RefreshCw,
  ScanText,
  Upload,
  UserCheck,
} from 'lucide-react';
import { apiFetch, downloadPrivateFile } from '../lib/api';
import { formatBytes, TODAY_ISO } from '../lib/exportUtils';
import { EmptyState, InlineAlert, inputCls, primaryBtnCls, secondaryBtnCls } from './ui';

interface ExistingWorkerOpt {
  worker_id: number;
  staff_code: string;
  name: string;
  father_name: string;
  mobile: string;
  location_name: string;
  work_order_number: string;
  current_gate_pass_number: string;
  current_gate_pass_expiry: string;
}

interface ScannedGatePassItem {
  stage_token: string;
  filename: string;
  size_bytes: number;
  mime_type: string;
  extracted: {
    worker_name: string;
    father_name: string;
    gate_pass_number: string;
    gate_pass_company: string;
    issue_date: string;
    renewal_date: string;
    mobile: string;
    aadhaar_last4: string;
    confidence: 'high' | 'medium' | 'low';
    extraction_source: 'gemini_vision' | 'pdf_text_parser';
  };
  match_status: 'exact' | 'fuzzy' | 'unmatched';
  matched_worker: ExistingWorkerOpt | null;
  candidate_matches: Array<ExistingWorkerOpt & { match_score: number; match_reason: string }>;
  warning?: string;
}

interface EditableScanRow extends ScannedGatePassItem {
  selected: boolean;
  selected_worker_id: string;
  edit_pass_number: string;
  edit_pass_company: string;
  edit_issue_date: string;
  edit_renewal_date: string;
}

interface RenewalRow {
  worker_id: number;
  staff_code: string;
  worker_name: string;
  mobile: string;
  location_name: string;
  work_order_number: string;
  gate_pass_number: string;
  gate_pass_company: string;
  renewal_date: string;
  days_remaining: number | null;
  urgency: 'expired' | 'due_7_days' | 'due_30_days' | 'active' | 'missing';
  latest_file_id: string | null;
}

interface RenewalSummary {
  total_tracked: number;
  expired: number;
  due_7_days: number;
  due_30_days: number;
  active: number;
}

export function GatePassAutoDetectPanel({
  onApplied,
}: {
  onApplied?: () => void;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [scanning, setScanning] = useState(false);
  const [applying, setApplying] = useState(false);
  const [loadingRenewals, setLoadingRenewals] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const [existingWorkers, setExistingWorkers] = useState<ExistingWorkerOpt[]>([]);
  const [scanRows, setScanRows] = useState<EditableScanRow[]>([]);
  const [renewals, setRenewals] = useState<RenewalRow[]>([]);
  const [summary, setSummary] = useState<RenewalSummary>({
    total_tracked: 0,
    expired: 0,
    due_7_days: 0,
    due_30_days: 0,
    active: 0,
  });
  const [urgencyFilter, setUrgencyFilter] = useState<'all' | 'expired' | 'due_7_days' | 'due_30_days' | 'active'>('all');

  async function loadRenewals() {
    setLoadingRenewals(true);
    try {
      const res = await apiFetch<{ ok: boolean; summary: RenewalSummary; renewals: RenewalRow[] }>(
        '/api/gate-pass-auto/renewals'
      );
      setRenewals(res.renewals || []);
      setSummary(
        res.summary || { total_tracked: 0, expired: 0, due_7_days: 0, due_30_days: 0, active: 0 }
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load Gate Pass renewal schedule');
    } finally {
      setLoadingRenewals(false);
    }
  }

  useEffect(() => {
    loadRenewals();
  }, []);

  async function handleFilesSelected(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    setError('');
    setSuccess('');
    setScanning(true);

    try {
      const fd = new FormData();
      const filesArr = Array.from(fileList).slice(0, 20);
      for (const f of filesArr) {
        fd.append('files', f);
      }

      const res = await apiFetch<{
        ok: boolean;
        scanned_count: number;
        exact_matches: number;
        fuzzy_matches: number;
        unmatched_count: number;
        items: ScannedGatePassItem[];
        existing_workers: ExistingWorkerOpt[];
      }>('/api/gate-pass-auto/scan', {
        method: 'POST',
        body: fd,
        isFormData: true,
        timeoutMs: 90000,
      });

      setExistingWorkers(res.existing_workers || []);
      const editable: EditableScanRow[] = (res.items || []).map((item) => ({
        ...item,
        selected: Boolean(item.matched_worker),
        selected_worker_id: item.matched_worker ? String(item.matched_worker.worker_id) : '',
        edit_pass_number: item.extracted.gate_pass_number || '',
        edit_pass_company: item.extracted.gate_pass_company || '',
        edit_issue_date: item.extracted.issue_date || TODAY_ISO(),
        edit_renewal_date: item.extracted.renewal_date || '',
      }));
      setScanRows(editable);
      setSuccess(
        `Scanned ${res.scanned_count} Gate Pass file(s): ${res.exact_matches} exact manpower match(es), ${res.fuzzy_matches} close match(es), ${res.unmatched_count} unmatched.`
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to scan uploaded Gate Pass file(s)');
    } finally {
      setScanning(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  function updateRow(index: number, patch: Partial<EditableScanRow>) {
    setScanRows((prev) => prev.map((row, idx) => (idx === index ? { ...row, ...patch } : row)));
  }

  async function handleApplySelected() {
    const selectedItems = scanRows.filter((r) => r.selected && r.selected_worker_id);
    if (selectedItems.length === 0) {
      setError('Please select at least one row with a matched Manpower worker before saving.');
      return;
    }

    setError('');
    setSuccess('');
    setApplying(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        applied_count: number;
        failed_count: number;
        applied: Array<{ worker_name: string; renewal_date: string }>;
        failed: Array<{ filename: string; reason: string }>;
      }>('/api/gate-pass-auto/apply', {
        method: 'POST',
        body: {
          items: selectedItems.map((r) => ({
            stage_token: r.stage_token,
            filename: r.filename,
            worker_id: Number(r.selected_worker_id),
            gate_pass_number: r.edit_pass_number.trim(),
            gate_pass_company: r.edit_pass_company.trim(),
            issue_date: r.edit_issue_date,
            renewal_date: r.edit_renewal_date,
          })),
        },
      });

      const appliedTokens = new Set(
        selectedItems
          .filter((r) => !res.failed.some((f) => f.filename === r.filename))
          .map((r) => r.stage_token)
      );
      setScanRows((prev) => prev.filter((r) => !appliedTokens.has(r.stage_token)));

      const failNote =
        res.failed_count > 0
          ? ` (${res.failed_count} failed: ${res.failed.map((f) => `${f.filename}: ${f.reason}`).join('; ')})`
          : '';
      setSuccess(
        `Saved ${res.applied_count} Gate Pass document(s), auto-updated Manpower renewal dates, and refreshed renewal notifications.${failNote}`
      );
      await loadRenewals();
      onApplied?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save Gate Pass records');
    } finally {
      setApplying(false);
    }
  }

  const filteredRenewals =
    urgencyFilter === 'all' ? renewals : renewals.filter((r) => r.urgency === urgencyFilter);

  const selectedReadyCount = scanRows.filter((r) => r.selected && r.selected_worker_id).length;

  return (
    <div className="space-y-5">
      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      {/* Upload & Auto-Detect Card */}
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <ScanText className="w-5 h-5 text-[#0B4EA2]" />
              <h3 className="text-base font-semibold text-slate-900">
                Upload Gate Pass — Auto-Detect Manpower &amp; Renewal Date
              </h3>
            </div>
            <p className="text-xs text-slate-600 max-w-2xl">
              Upload one or multiple Gate Pass PDFs or photos (JPG/PNG). The system automatically reads the worker name,
              Gate Pass number, and expiry/renewal date, matches existing Manpower workers, sets their renewal dates,
              and triggers automatic renewal notifications.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp"
              onChange={(e) => handleFilesSelected(e.target.files)}
              className="hidden"
            />
            <button
              type="button"
              disabled={scanning}
              onClick={() => fileInputRef.current?.click()}
              className={primaryBtnCls}
            >
              {scanning ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
              {scanning ? 'Detecting Gate Pass...' : 'Upload Gate Pass (PDF / Image)'}
            </button>
          </div>
        </div>

        {/* Scanned Preview & Approval Table */}
        {scanRows.length > 0 && (
          <div className="mt-5 pt-5 border-t border-slate-200 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="text-sm font-semibold text-slate-800">
                Detected Gate Pass Preview ({scanRows.length} file{scanRows.length === 1 ? '' : 's'})
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setScanRows((prev) =>
                      prev.map((r) => ({ ...r, selected: Boolean(r.selected_worker_id) }))
                    )
                  }
                  className={secondaryBtnCls}
                >
                  Select Matched
                </button>
                <button
                  type="button"
                  onClick={() => setScanRows([])}
                  className={secondaryBtnCls}
                >
                  Clear Preview
                </button>
                <button
                  type="button"
                  disabled={applying || selectedReadyCount === 0}
                  onClick={handleApplySelected}
                  className={primaryBtnCls}
                >
                  {applying ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileCheck2 className="w-4 h-4" />}
                  {applying
                    ? 'Saving & Setting Renewals...'
                    : `Save & Auto-Set Renewal (${selectedReadyCount})`}
                </button>
              </div>
            </div>

            <div className="border border-slate-200 rounded-lg overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-600">
                    <th className="py-2.5 px-3 w-10">Use</th>
                    <th className="py-2.5 px-3">Uploaded File &amp; Detected Name</th>
                    <th className="py-2.5 px-3">Matched Existing Manpower</th>
                    <th className="py-2.5 px-3">Gate Pass No.</th>
                    <th className="py-2.5 px-3">Renewal / Expiry Date</th>
                    <th className="py-2.5 px-3">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {scanRows.map((row, idx) => {
                    const matchBadge =
                      row.match_status === 'exact'
                        ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
                        : row.match_status === 'fuzzy'
                        ? 'text-amber-700 bg-amber-50 border-amber-200'
                        : 'text-red-700 bg-red-50 border-red-200';
                    return (
                      <tr key={row.stage_token} className="align-top hover:bg-slate-50/70">
                        <td className="py-3 px-3">
                          <input
                            type="checkbox"
                            checked={row.selected}
                            disabled={!row.selected_worker_id}
                            onChange={(e) => updateRow(idx, { selected: e.target.checked })}
                            className="mt-1 h-4 w-4 rounded border-slate-300 text-[#0B4EA2]"
                          />
                        </td>
                        <td className="py-3 px-3 min-w-[190px]">
                          <div className="font-medium text-slate-900 truncate max-w-[220px]" title={row.filename}>
                            {row.filename}
                          </div>
                          <div className="text-[11px] text-slate-500">{formatBytes(row.size_bytes)}</div>
                          <div className="mt-1 text-slate-700">
                            Detected:{' '}
                            <span className="font-semibold text-slate-900">
                              {row.extracted.worker_name || 'Not detected'}
                            </span>
                          </div>
                          {row.warning && (
                            <div className="mt-1 text-[11px] text-amber-700">{row.warning}</div>
                          )}
                        </td>
                        <td className="py-3 px-3 min-w-[220px]">
                          <select
                            value={row.selected_worker_id}
                            onChange={(e) => {
                              const nextId = e.target.value;
                              updateRow(idx, {
                                selected_worker_id: nextId,
                                selected: Boolean(nextId),
                              });
                            }}
                            className={inputCls}
                          >
                            <option value="">-- Select Existing Worker --</option>
                            {existingWorkers.map((w) => (
                              <option key={w.worker_id} value={w.worker_id}>
                                {w.name} {w.staff_code ? `(${w.staff_code})` : ''} {w.location_name ? `· ${w.location_name}` : ''}
                              </option>
                            ))}
                          </select>
                          {row.matched_worker?.current_gate_pass_expiry && (
                            <div className="text-[11px] text-slate-500 mt-1">
                              Current expiry: <span className="font-mono">{row.matched_worker.current_gate_pass_expiry}</span>
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-3 min-w-[140px]">
                          <input
                            type="text"
                            value={row.edit_pass_number}
                            onChange={(e) => updateRow(idx, { edit_pass_number: e.target.value })}
                            placeholder="Pass No."
                            className={inputCls}
                          />
                          <input
                            type="text"
                            value={row.edit_pass_company}
                            onChange={(e) => updateRow(idx, { edit_pass_company: e.target.value })}
                            placeholder="Plant / Issuing Co."
                            className={`${inputCls} mt-1.5`}
                          />
                        </td>
                        <td className="py-3 px-3 min-w-[155px]">
                          <label className="block text-[10px] font-medium text-slate-500 mb-0.5">
                            Renewal / Valid Upto
                          </label>
                          <input
                            type="date"
                            value={row.edit_renewal_date}
                            onChange={(e) => updateRow(idx, { edit_renewal_date: e.target.value })}
                            className={inputCls}
                          />
                          {!row.edit_renewal_date && (
                            <div className="text-[11px] text-amber-700 mt-1">Set renewal date for alerts</div>
                          )}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-medium ${matchBadge}`}>
                            <UserCheck className="w-3 h-3" />
                            {row.match_status === 'exact'
                              ? 'Exact Match'
                              : row.match_status === 'fuzzy'
                              ? 'Close Match'
                              : 'Unmatched'}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Live Gate Pass Renewal Notifications & Tracker */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Bell className="w-4 h-4 text-[#0B4EA2]" />
            <h3 className="text-sm font-semibold text-slate-900">
              Gate Pass Renewal Notifications &amp; Expiry Schedule
            </h3>
          </div>
          <button
            type="button"
            onClick={loadRenewals}
            disabled={loadingRenewals}
            className={secondaryBtnCls}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingRenewals ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        {/* Summary KPI Strip */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <button
            type="button"
            onClick={() => setUrgencyFilter(urgencyFilter === 'expired' ? 'all' : 'expired')}
            className={`text-left p-3.5 rounded-lg border transition-colors ${
              urgencyFilter === 'expired'
                ? 'bg-red-50 border-red-400'
                : 'bg-white border-slate-200 hover:border-red-200'
            }`}
          >
            <div className="flex items-center justify-between text-xs font-medium text-red-700">
              <span>Expired Passes</span>
              <AlertTriangle className="w-4 h-4" />
            </div>
            <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-red-700">
              {summary.expired}
            </div>
          </button>
          <button
            type="button"
            onClick={() => setUrgencyFilter(urgencyFilter === 'due_7_days' ? 'all' : 'due_7_days')}
            className={`text-left p-3.5 rounded-lg border transition-colors ${
              urgencyFilter === 'due_7_days'
                ? 'bg-amber-50 border-amber-400'
                : 'bg-white border-slate-200 hover:border-amber-200'
            }`}
          >
            <div className="flex items-center justify-between text-xs font-medium text-amber-700">
              <span>Due Within 7 Days</span>
              <CalendarClock className="w-4 h-4" />
            </div>
            <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-amber-700">
              {summary.due_7_days}
            </div>
          </button>
          <button
            type="button"
            onClick={() => setUrgencyFilter(urgencyFilter === 'due_30_days' ? 'all' : 'due_30_days')}
            className={`text-left p-3.5 rounded-lg border transition-colors ${
              urgencyFilter === 'due_30_days'
                ? 'bg-blue-50 border-blue-400'
                : 'bg-white border-slate-200 hover:border-blue-200'
            }`}
          >
            <div className="flex items-center justify-between text-xs font-medium text-[#0B4EA2]">
              <span>Due Within 30 Days</span>
              <Bell className="w-4 h-4" />
            </div>
            <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-[#0B4EA2]">
              {summary.due_30_days}
            </div>
          </button>
          <button
            type="button"
            onClick={() => setUrgencyFilter(urgencyFilter === 'active' ? 'all' : 'active')}
            className={`text-left p-3.5 rounded-lg border transition-colors ${
              urgencyFilter === 'active'
                ? 'bg-emerald-50 border-emerald-400'
                : 'bg-white border-slate-200 hover:border-emerald-200'
            }`}
          >
            <div className="flex items-center justify-between text-xs font-medium text-emerald-700">
              <span>Active (&gt; 30 Days)</span>
              <CheckCircle2 className="w-4 h-4" />
            </div>
            <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-emerald-700">
              {summary.active}
            </div>
          </button>
        </div>

        {loadingRenewals ? (
          <div className="p-6 text-center text-sm text-slate-500 bg-white border border-slate-200 rounded-lg">
            Loading Gate Pass renewal tracker...
          </div>
        ) : filteredRenewals.length === 0 ? (
          <EmptyState
            title={
              urgencyFilter === 'all'
                ? 'No Gate Pass renewal dates tracked yet'
                : 'No workers in this renewal bucket'
            }
            description="Upload Gate Pass PDFs or images above to automatically detect workers, set renewal dates, and activate expiry alerts."
          />
        ) : (
          <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Worker &amp; Site</th>
                  <th className="py-3 px-4">Gate Pass No.</th>
                  <th className="py-3 px-4">Renewal / Expiry Date</th>
                  <th className="py-3 px-4">Notification Status</th>
                  <th className="py-3 px-4 text-right">Pass File</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filteredRenewals.map((r) => {
                  const statusLabel =
                    r.days_remaining === null
                      ? 'Date Not Set'
                      : r.days_remaining < 0
                      ? `Expired ${Math.abs(r.days_remaining)} day${Math.abs(r.days_remaining) === 1 ? '' : 's'} ago`
                      : r.days_remaining === 0
                      ? 'Expires Today — Renew Now'
                      : r.days_remaining <= 7
                      ? `Urgent: Renew in ${r.days_remaining} day${r.days_remaining === 1 ? '' : 's'}`
                      : r.days_remaining <= 30
                      ? `Due in ${r.days_remaining} days`
                      : `Valid (${r.days_remaining} days left)`;

                  const badgeCls =
                    r.urgency === 'expired'
                      ? 'text-red-700 bg-red-50 border-red-200'
                      : r.urgency === 'due_7_days'
                      ? 'text-amber-800 bg-amber-50 border-amber-200'
                      : r.urgency === 'due_30_days'
                      ? 'text-[#0B4EA2] bg-blue-50 border-blue-200'
                      : 'text-emerald-700 bg-emerald-50 border-emerald-200';

                  return (
                    <tr key={r.worker_id} className="hover:bg-slate-50/80">
                      <td className="py-3 px-4">
                        <div className="font-medium text-slate-900">
                          {r.worker_name}{' '}
                          {r.staff_code && <span className="font-mono text-xs text-slate-500">({r.staff_code})</span>}
                        </div>
                        <div className="text-xs text-slate-500">
                          {[r.location_name, r.work_order_number].filter(Boolean).join(' · ') || '—'}
                        </div>
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-700">
                        <div>{r.gate_pass_number || '—'}</div>
                        {r.gate_pass_company && (
                          <div className="font-sans text-[11px] text-slate-500">{r.gate_pass_company}</div>
                        )}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-800">
                        {r.renewal_date || '—'}
                      </td>
                      <td className="py-3 px-4">
                        <span className={`inline-flex items-center px-2 py-0.5 text-xs font-medium rounded border ${badgeCls}`}>
                          {statusLabel}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right">
                        {r.latest_file_id ? (
                          <button
                            type="button"
                            onClick={() =>
                              downloadPrivateFile(
                                r.latest_file_id!,
                                `${r.worker_name}-gate-pass`,
                                'view'
                              )
                            }
                            className="inline-flex items-center gap-1 text-xs font-medium text-[#0B4EA2] hover:underline"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            View Pass
                          </button>
                        ) : (
                          <span className="text-xs text-slate-400">No scan</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
