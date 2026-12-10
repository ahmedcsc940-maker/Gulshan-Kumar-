import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CalendarDays,
  ChevronDown,
  ChevronUp,
  Clock,
  Fingerprint,
  RefreshCw,
  Search,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { apiFetch, type AuthUser } from '../lib/api';
import { exportStructuredReport, type ExportFormat } from '../lib/exportUtils';
import { InlineAlert, ReportExportMenu, StatCell, inputCls, labelCls } from './ui';

interface PunchEventDetail {
  event_id: string;
  punch_date: string;
  punch_time: string;
  punch_direction: string;
  punch_source: 'Machine' | 'Imported File' | 'Manual Entry';
  source_detail: string;
  device_serial: string;
  remarks: string;
}

interface RegisterRow {
  person_key: string;
  worker_id: number | null;
  person_code: string;
  person_name: string;
  person_type: 'Worker' | 'Staff';
  work_type: string;
  mobile: string | null;
  location_id: number | null;
  location_name: string;
  contract_id: number | null;
  work_order_number: string;
  work_order_title: string;
  shift_id: number | null;
  shift_name: string;
  punch_in_date: string | null;
  punch_in_time: string | null;
  punch_out_date: string | null;
  punch_out_time: string | null;
  punch_count: number;
  is_late: boolean | null;
  late_minutes: number | null;
  attendance_status: string;
  attendance_approval_status: string | null;
  punch_source: 'Machine' | 'Imported File' | 'Manual Entry';
  all_sources: Array<'Machine' | 'Imported File' | 'Manual Entry'>;
  has_actual_punch: boolean;
  punch_events: PunchEventDetail[];
}

interface TodayPunchingResponse {
  ok: boolean;
  timezone: string;
  today_ist_iso: string;
  today_ist_display: string;
  selected_date: string;
  selected_date_display: string;
  is_today: boolean;
  generated_at_ist: string;
  can_view_mobile: boolean;
  sync_status: 'synced' | 'not_synced' | 'disconnected';
  sync_message: string;
  device_status: {
    device_model: string;
    device_serial: string;
    connection_status: string;
    last_sync_at_ist: string | null;
    last_error: string;
  };
  summary: {
    unique_workers_punched: number;
    unique_staff_punched: number;
    total_unique_persons_punched: number;
    total_punch_events: number;
    present_count: number | null;
    absent_count: number | null;
    absent_note: string;
    late_count: number | null;
    first_punch_in_time: string | null;
    last_punch_out_time: string | null;
    last_data_sync_time: string | null;
  };
  register: RegisterRow[];
  filters: {
    locations: Array<{ id: number; name: string }>;
    contracts: Array<{ id: number; location_id: number; work_order_number: string; title: string }>;
    shifts: Array<{ id: number; shift_code: string; shift_name: string; start_time: string; end_time: string }>;
  };
}

function getClientIstIsoDate(): string {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date());
    const get = (t: string) => parts.find((p) => p.type === t)?.value || '00';
    return `${get('year')}-${get('month')}-${get('day')}`;
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function formatIsoToDDMMYYYY(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : iso;
}

function sourceBadgeCls(src: string): string {
  if (src === 'Machine') return 'bg-emerald-50 text-emerald-800 border-emerald-200';
  if (src === 'Imported File') return 'bg-blue-50 text-[#0B4EA2] border-blue-200';
  return 'bg-amber-50 text-amber-800 border-amber-200';
}

function approvalBadgeCls(status: string): string {
  if (status === 'Approved') return 'bg-emerald-50 text-emerald-700 border-emerald-200';
  if (status === 'Submitted') return 'bg-blue-50 text-[#0B4EA2] border-blue-200';
  if (status === 'Rejected') return 'bg-red-50 text-red-700 border-red-200';
  return 'bg-slate-100 text-slate-600 border-slate-200';
}

export function TodayPunchingDashboard({
  user,
  onNavigate,
}: {
  user: AuthUser;
  onNavigate?: (moduleId: string) => void;
}) {
  const [todayIstIso, setTodayIstIso] = useState<string>(() => getClientIstIsoDate());
  const [selectedDate, setSelectedDate] = useState<string>(() => getClientIstIsoDate());
  const [locationId, setLocationId] = useState('');
  const [contractId, setContractId] = useState('');
  const [personType, setPersonType] = useState<'all' | 'Worker' | 'Staff'>('all');
  const [shiftId, setShiftId] = useState('');
  const [search, setSearch] = useState('');

  const [data, setData] = useState<TodayPunchingResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [lastRefreshedClient, setLastRefreshedClient] = useState<string>('');
  const [expandedKey, setExpandedKey] = useState<string | null>(null);

  const selectedDateRef = useRef(selectedDate);
  const todayIstRef = useRef(todayIstIso);
  selectedDateRef.current = selectedDate;
  todayIstRef.current = todayIstIso;

  const loadPunchingData = useCallback(
    async (silent = false) => {
      if (silent) setRefreshing(true);
      else setLoading(true);
      setError('');
      try {
        const params = new URLSearchParams();
        if (selectedDate) params.set('date', selectedDate);
        if (locationId) params.set('location_id', locationId);
        if (contractId) params.set('contract_id', contractId);
        if (personType !== 'all') params.set('person_type', personType);
        if (shiftId) params.set('shift_id', shiftId);
        if (search.trim()) params.set('search', search.trim());

        const res = await apiFetch<TodayPunchingResponse>(
          `/api/dashboard/today-punching?${params.toString()}`,
          { skipActiveWorkOrder: true }
        );
        setData(res);
        setTodayIstIso(res.today_ist_iso);
        setLastRefreshedClient(res.generated_at_ist);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load Today's Punching data.");
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [selectedDate, locationId, contractId, personType, shiftId, search]
  );

  useEffect(() => {
    void loadPunchingData(false);
  }, [loadPunchingData]);

  // Periodic auto-refresh (every 60s) + automatic IST midnight rollover detection
  useEffect(() => {
    const interval = window.setInterval(() => {
      const currentIst = getClientIstIsoDate();
      if (currentIst !== todayIstRef.current) {
        const wasOnToday = selectedDateRef.current === todayIstRef.current;
        setTodayIstIso(currentIst);
        if (wasOnToday) {
          setSelectedDate(currentIst);
          return;
        }
      }
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      void loadPunchingData(true);
    }, 60_000);

    return () => window.clearInterval(interval);
  }, [loadPunchingData]);

  function handleExport(format: ExportFormat) {
    if (!data) return;
    const includeMobile = data.can_view_mobile;
    const columns = [
      'Worker/Staff ID',
      'Person Name',
      'Type',
      ...(includeMobile ? ['Mobile Number'] : []),
      'Work Order',
      'Location / Site',
      'Punch-In Date & Time',
      'Punch-Out Date & Time',
      'Total Punches',
      'Attendance Status',
      'Approval Status',
      'Punch Source',
    ];

    const rows = data.register.map((r) => [
      r.person_code,
      r.person_name,
      r.person_type,
      ...(includeMobile ? [r.mobile || '—'] : []),
      r.work_order_number,
      r.location_name,
      r.punch_in_time ? `${r.punch_in_date || data.selected_date_display} ${r.punch_in_time}` : '—',
      r.punch_out_time ? `${r.punch_out_date || data.selected_date_display} ${r.punch_out_time}` : '—',
      r.punch_count,
      r.attendance_status,
      r.attendance_approval_status || '—',
      r.punch_source,
    ]);

    exportStructuredReport({
      format,
      filenameBase: `GK_CMS_Todays_Punching_${data.selected_date}`,
      title: `Today's Punching Register — ${data.selected_date_display} (IST)`,
      subtitle: `Asia/Kolkata · Unique Persons: ${data.summary.total_unique_persons_punched} (Workers: ${data.summary.unique_workers_punched}, Staff: ${data.summary.unique_staff_punched}) · Events: ${data.summary.total_punch_events} · Sync: ${data.sync_message}`,
      columns,
      rows,
    });
  }

  const displayDate = data?.selected_date_display || formatIsoToDDMMYYYY(selectedDate);
  const summary = data?.summary;
  const register = data?.register || [];

  return (
    <section className="bg-white border border-slate-200 rounded-lg overflow-hidden shadow-xs">
      {/* Header */}
      <div className="px-5 py-4 bg-slate-50/90 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="inline-flex items-center gap-1.5 text-sm font-bold text-slate-900">
              <Fingerprint className="w-4 h-4 text-[#0B4EA2]" />
              Today&apos;s Punching Dashboard
            </span>
            <span className="inline-flex items-center gap-1 text-xs font-mono font-semibold px-2.5 py-0.5 rounded bg-[#0B4EA2]/10 text-[#0B4EA2] border border-[#0B4EA2]/20">
              <CalendarDays className="w-3.5 h-3.5" />
              {displayDate} (IST)
            </span>
            {data?.is_today && (
              <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                Today · Asia/Kolkata
              </span>
            )}
          </div>
          <div className="text-xs text-slate-500 flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>Counts each person once in totals while preserving every individual punch event.</span>
            {lastRefreshedClient && (
              <span className="inline-flex items-center gap-1 font-mono text-[11px] text-slate-600">
                <Clock className="w-3 h-3" />
                Last refreshed: {lastRefreshedClient}
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {selectedDate !== todayIstIso && (
            <button
              type="button"
              onClick={() => setSelectedDate(todayIstIso)}
              className="px-2.5 py-1.5 text-xs font-semibold text-[#0B4EA2] bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md"
            >
              Jump to Today ({formatIsoToDDMMYYYY(todayIstIso)})
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadPunchingData(true)}
            disabled={refreshing || loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 rounded-md"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <ReportExportMenu
            label="Export"
            reportLabel={`Today's Punching (${displayDate})`}
            onExport={handleExport}
          />
          {onNavigate && (user.role === 'admin' || user.role === 'manager') && (
            <button
              type="button"
              onClick={() => onNavigate('biometric-attendance')}
              className="px-3 py-1.5 text-xs font-semibold text-white bg-[#0B4EA2] hover:bg-[#093E82] rounded-md"
            >
              Biometric Machine &amp; Sync
            </button>
          )}
        </div>
      </div>

      <div className="p-5 space-y-4">
        {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}

        {/* Honest Machine / Data Sync Status Banner */}
        {data && data.sync_status !== 'synced' && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-950">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <div>
                <div className="font-bold">Punching data not synced</div>
                <div className="text-amber-900 mt-0.5">
                  {data.sync_message} Workers are <strong>not</strong> marked absent due to unsynced machine data.
                </div>
              </div>
            </div>
            {data.device_status.last_sync_at_ist && (
              <div className="text-[11px] font-mono text-amber-800 shrink-0">
                Last known sync: {data.device_status.last_sync_at_ist}
              </div>
            )}
          </div>
        )}

        {/* Summary Cards */}
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
          <StatCell
            label="Unique Workers Punched"
            value={summary ? summary.unique_workers_punched : '—'}
            subtext="Counted once per worker"
            tone="positive"
          />
          <StatCell
            label="Unique Staff Punched"
            value={summary ? summary.unique_staff_punched : '—'}
            subtext="Supervisors / Office / Staff"
          />
          <StatCell
            label="Total Unique Persons"
            value={summary ? summary.total_unique_persons_punched : '—'}
            subtext={
              summary
                ? `${summary.total_punch_events} total punch event(s)`
                : 'Deduplicated daily count'
            }
            tone="positive"
          />
          <StatCell
            label="Present / Late / Absent"
            value={
              summary
                ? `${summary.present_count ?? '—'} / ${summary.late_count ?? '—'} / ${
                    summary.absent_count ?? '—'
                  }`
                : '—'
            }
            subtext={summary?.absent_note || 'Shown only when data is reliable'}
            tone={summary && summary.late_count && summary.late_count > 0 ? 'warning' : 'default'}
          />
          <StatCell
            label="First In / Last Out"
            value={
              summary
                ? `${summary.first_punch_in_time ? summary.first_punch_in_time.slice(0, 5) : '—'} / ${
                    summary.last_punch_out_time ? summary.last_punch_out_time.slice(0, 5) : '—'
                  }`
                : '—'
            }
            subtext="Earliest & latest punch"
          />
          <StatCell
            label="Last Data Sync"
            value={
              data?.sync_status === 'synced'
                ? 'Synced'
                : data?.sync_status === 'disconnected'
                ? 'Disconnected'
                : 'Not Synced'
            }
            subtext={summary?.last_data_sync_time || 'No machine sync yet'}
            tone={data?.sync_status === 'synced' ? 'positive' : 'warning'}
          />
        </div>

        {/* Filter Bar */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 bg-slate-50 border border-slate-200 rounded-lg p-3">
          <div>
            <label className={labelCls}>Date (IST)</label>
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>Location / Site</label>
            <select
              value={locationId}
              onChange={(e) => {
                setLocationId(e.target.value);
                setContractId('');
              }}
              className={inputCls}
            >
              <option value="">All Permitted Sites</option>
              {(data?.filters.locations || []).map((loc) => (
                <option key={loc.id} value={loc.id}>
                  {loc.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelCls}>Work Order</label>
            <select
              value={contractId}
              onChange={(e) => setContractId(e.target.value)}
              className={inputCls}
            >
              <option value="">All Work Orders</option>
              {(data?.filters.contracts || [])
                .filter((c) => !locationId || String(c.location_id) === locationId)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.work_order_number}
                  </option>
                ))}
            </select>
          </div>
          <div>
            <label className={labelCls}>Person Type</label>
            <select
              value={personType}
              onChange={(e) => setPersonType(e.target.value as 'all' | 'Worker' | 'Staff')}
              className={inputCls}
            >
              <option value="all">All (Workers &amp; Staff)</option>
              <option value="Worker">Workers Only</option>
              <option value="Staff">Staff Only</option>
            </select>
          </div>
          <div>
            <label className={labelCls}>Shift</label>
            <select value={shiftId} onChange={(e) => setShiftId(e.target.value)} className={inputCls}>
              <option value="">All Shifts</option>
              {(data?.filters.shifts || []).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.shift_name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelCls}>Search</label>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="ID, name, WO, site..."
                className={`${inputCls} pl-8`}
              />
            </div>
          </div>
        </div>

        {/* Punching Register Table */}
        {loading ? (
          <div className="py-10 text-center text-xs text-slate-500">
            Loading punching records for {displayDate}...
          </div>
        ) : register.length === 0 ? (
          <div className="py-10 px-4 text-center border border-dashed border-slate-300 rounded-lg space-y-1.5">
            <Users className="w-6 h-6 text-slate-400 mx-auto" />
            <div className="text-sm font-semibold text-slate-800">
              {data?.sync_status === 'synced'
                ? `No punching records found for ${displayDate}`
                : 'Punching data not synced'}
            </div>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              {data?.sync_status === 'synced'
                ? 'Try clearing filters or selecting another date.'
                : 'Sync your biometric machine or import punch data to view real daily punch-in and punch-out times here.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto border border-slate-200 rounded-lg">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600 uppercase tracking-wider">
                  <th className="py-2.5 px-3">ID</th>
                  <th className="py-2.5 px-3">Person Name</th>
                  {data?.can_view_mobile && <th className="py-2.5 px-3">Mobile</th>}
                  <th className="py-2.5 px-3">Work Order</th>
                  <th className="py-2.5 px-3">Location / Site</th>
                  <th className="py-2.5 px-3">Punch-In</th>
                  <th className="py-2.5 px-3">Punch-Out</th>
                  <th className="py-2.5 px-3">Attendance Status</th>
                  <th className="py-2.5 px-3">Punch Source</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {register.map((row) => {
                  const isExpanded = expandedKey === row.person_key;
                  return (
                    <React.Fragment key={row.person_key}>
                      <tr className="hover:bg-slate-50/80">
                        <td className="py-2.5 px-3 font-mono font-semibold text-slate-700 whitespace-nowrap">
                          {row.person_code}
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                            <span>{row.person_name}</span>
                            <span
                              className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border ${
                                row.person_type === 'Staff'
                                  ? 'bg-indigo-50 text-indigo-800 border-indigo-200'
                                  : 'bg-slate-100 text-slate-700 border-slate-200'
                              }`}
                            >
                              {row.person_type}
                            </span>
                          </div>
                          {row.punch_count > 1 && (
                            <button
                              type="button"
                              onClick={() => setExpandedKey(isExpanded ? null : row.person_key)}
                              className="inline-flex items-center gap-0.5 text-[11px] text-[#0B4EA2] hover:underline mt-0.5 font-medium"
                            >
                              {isExpanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                              {row.punch_count} punch events (counted as 1 person)
                            </button>
                          )}
                        </td>
                        {data?.can_view_mobile && (
                          <td className="py-2.5 px-3 font-mono text-slate-600 whitespace-nowrap">
                            {row.mobile || '—'}
                          </td>
                        )}
                        <td className="py-2.5 px-3 font-mono text-slate-700 whitespace-nowrap">
                          {row.work_order_number}
                        </td>
                        <td className="py-2.5 px-3 text-slate-700">{row.location_name}</td>
                        <td className="py-2.5 px-3 font-mono text-emerald-800 whitespace-nowrap">
                          {row.punch_in_time
                            ? `${row.punch_in_date || displayDate} ${row.punch_in_time}`
                            : '—'}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-slate-700 whitespace-nowrap">
                          {row.punch_out_time
                            ? `${row.punch_out_date || displayDate} ${row.punch_out_time}`
                            : '—'}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <div className="flex flex-wrap items-center gap-1">
                            <span
                              className={`text-[11px] font-semibold px-2 py-0.5 rounded border ${
                                row.attendance_status === 'Present'
                                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                  : row.attendance_status === 'Late'
                                  ? 'bg-amber-50 text-amber-800 border-amber-200'
                                  : row.attendance_status === 'Absent'
                                  ? 'bg-red-50 text-red-700 border-red-200'
                                  : 'bg-slate-100 text-slate-700 border-slate-200'
                              }`}
                            >
                              {row.attendance_status}
                              {row.is_late && row.late_minutes ? ` (+${row.late_minutes}m)` : ''}
                            </span>
                            {row.attendance_approval_status && (
                              <span
                                title="Existing Attendance Approval Status"
                                className={`inline-flex items-center gap-0.5 text-[10px] font-medium px-1.5 py-0.5 rounded border ${approvalBadgeCls(
                                  row.attendance_approval_status
                                )}`}
                              >
                                <ShieldCheck className="w-2.5 h-2.5" />
                                {row.attendance_approval_status}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span
                            className={`inline-block text-[11px] font-semibold px-2 py-0.5 rounded border ${sourceBadgeCls(
                              row.punch_source
                            )}`}
                          >
                            {row.punch_source}
                          </span>
                        </td>
                      </tr>

                      {isExpanded && row.punch_events.length > 0 && (
                        <tr className="bg-slate-50/80">
                          <td colSpan={data?.can_view_mobile ? 9 : 8} className="px-4 py-2.5">
                            <div className="text-[11px] font-semibold text-slate-700 mb-1.5">
                              Individual Punch Events for {row.person_name} ({row.punch_events.length} punches):
                            </div>
                            <div className="flex flex-wrap gap-2">
                              {row.punch_events.map((ev, idx) => (
                                <div
                                  key={ev.event_id}
                                  className="px-2.5 py-1 rounded bg-white border border-slate-200 text-[11px] font-mono text-slate-700 flex items-center gap-1.5"
                                >
                                  <span className="font-bold text-[#0B4EA2]">#{idx + 1}</span>
                                  <span>{ev.punch_time || '—'}</span>
                                  <span className="text-slate-400">·</span>
                                  <span className="font-sans font-semibold">{ev.punch_direction || 'PUNCH'}</span>
                                  <span className="text-slate-400">·</span>
                                  <span className="font-sans text-slate-500">{ev.punch_source}</span>
                                </div>
                              ))}
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
