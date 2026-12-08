import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  MapPin,
  Clock,
  ShieldCheck,
  Users,
  Settings2,
  Calendar,
  CalendarDays,
  CalendarRange,
  Building2,
  CalendarOff,
  Wallet,
  BarChart3,
  Play,
  Plus,
  Pencil,
  Trash2,
  CheckCircle2,
  RefreshCw,
  Fingerprint,
  Eye,
  Upload,
  Search,
  ChevronDown,
  ChevronRight,
  SlidersHorizontal,
  Database,
  TrendingUp,
  CheckSquare,
  Square,
  ExternalLink,
  AlertTriangle,
  Link2,
} from 'lucide-react';
import { apiFetch, downloadPrivateFile, type AuthUser } from '../lib/api';
import {
  AdminManualPunchModal,
  type AdminPunchTarget,
  type ManualPunchBadgeItem,
} from './AdminManualPunchModal';
import {
  CURRENT_MONTH_ISO,
  TODAY_ISO,
  exportStructuredReport,
  formatINR,
  formatINRPlain,
  type ExportFormat,
} from '../lib/exportUtils';
import {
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

// ============================================================================
// Shared Types
// ============================================================================

interface ShiftItem {
  id: number;
  shift_code: string;
  shift_name: string;
  start_time: string;
  end_time: string;
  break_minutes: number;
  is_overnight: number;
  grace_minutes: number;
  early_exit_grace_minutes: number;
  half_day_hours: number;
  full_day_hours: number;
  overtime_after_hours: number;
  is_default: number;
  is_active: number;
  assigned_workers?: number;
}

interface PolicyItem {
  id: number;
  policy_code: string;
  policy_name: string;
  late_grace_minutes: number;
  early_out_grace_minutes: number;
  max_lates_for_half_day: number;
  missing_punch_rule: 'half_day' | 'present_review' | 'absent_review';
  weekly_off_day: string;
  overtime_enabled: number;
  min_overtime_minutes: number;
  auto_post_status: 'Draft' | 'Submitted';
  require_selfie_gps: number;
  is_default: number;
  is_active: number;
  assigned_workers?: number;
}

interface EmployeeConfigRow {
  worker_id: number;
  staff_code: string;
  worker_name: string;
  mobile: string;
  designation: string;
  work_type: string;
  daily_wage: number;
  joining_date: string;
  is_active: number;
  location_id: number | null;
  contract_id: number | null;
  location_name: string | null;
  work_order_number: string;
  device_emp_code: string | null;
  original_machine_name?: string;
  shift_id: number | null;
  policy_id: number | null;
  weekly_off_day: string | null;
  selfie_punch_enabled: number;
  biometric_enabled: number;
  overtime_allowed: number;
  auto_attendance_enabled: number;
  geofence_note: string;
  effective_shift_name: string;
  effective_policy_name: string;
}

interface SelfiePunchRow {
  id: number;
  worker_id: number;
  worker_name: string;
  staff_code: string;
  location_name: string | null;
  work_order_number: string;
  punch_type: 'IN' | 'OUT';
  punch_timestamp: string;
  punch_date: string;
  punch_time: string;
  selfie_file_id: string | null;
  latitude: number | null;
  longitude: number | null;
  accuracy_meters: number | null;
  location_address: string;
  remarks: string;
  punched_by_name: string | null;
}

interface EligibleWorker {
  id: number;
  name: string;
  staff_code: string;
  location_name: string | null;
  work_order_number: string;
  shift_name: string;
}

interface AutoAttendanceResultRow {
  worker_id: number;
  worker_name: string;
  attendance_date: string;
  shift_name: string;
  source: string;
  first_in: string;
  last_out: string;
  total_punches: number;
  working_hours: number;
  overtime_hours: number;
  late_minutes: number;
  status: string;
  approval_status: string;
  skipped_approved: boolean;
}

interface LocationOpt {
  id: number;
  name: string;
}

interface ContractOpt {
  id: number;
  work_order_number: string;
  location_id: number;
}

interface BiometricStatusSummary {
  config: {
    device_model: string;
    device_number: string;
    device_location: string;
    device_serial: string;
    local_ip: string;
    local_port: number;
    connection_status: string;
    credentials_complete: boolean;
    auto_sync_enabled: number;
    sync_interval_minutes: number;
    last_sync_at: string | null;
    last_error: string;
  };
  stats: {
    mapped_employees: number;
    total_raw_punches: number;
    unmapped_emp_codes: number;
    biometric_attendance_rows: number;
  };
}

const WEEK_DAYS = ['None', 'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function daysAgoIso(days: number): string {
  const dt = new Date();
  dt.setDate(dt.getDate() - days);
  return dt.toISOString().slice(0, 10);
}

// ============================================================================
// 1. STANDALONE & EMBEDDABLE SELFIE PUNCH MODULE (Admin, Manager, Staff)
// ============================================================================

export function SelfiePunchModule({
  user,
  embedded = false,
}: {
  user: AuthUser;
  embedded?: boolean;
}) {
  const [punches, setPunches] = useState<SelfiePunchRow[]>([]);
  const [eligibleWorkers, setEligibleWorkers] = useState<EligibleWorker[]>([]);
  const [selectedWorkerId, setSelectedWorkerId] = useState<string>('');
  const [filterDate, setFilterDate] = useState<string>(TODAY_ISO());
  const [locationAddress, setLocationAddress] = useState('');
  const [remarks, setRemarks] = useState('');

  // Camera & photo states
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [capturedBlob, setCapturedBlob] = useState<Blob | null>(null);
  const [capturedPreviewUrl, setCapturedPreviewUrl] = useState<string>('');

  // GPS states
  const [gpsLat, setGpsLat] = useState<number | null>(null);
  const [gpsLng, setGpsLng] = useState<number | null>(null);
  const [gpsAcc, setGpsAcc] = useState<number | null>(null);
  const [gpsStatus, setGpsStatus] = useState<string>('Not captured yet');

  // Request states
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState<'IN' | 'OUT' | null>(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [lastAutoResult, setLastAutoResult] = useState<AutoAttendanceResultRow | null>(null);

  async function loadSelfieData(dateVal = filterDate) {
    setLoading(true);
    try {
      const qs = dateVal ? `?date=${encodeURIComponent(dateVal)}` : '';
      const res = await apiFetch<{ punches: SelfiePunchRow[]; eligible_workers: EligibleWorker[] }>(
        `/api/attendance-suite/selfie-punches${qs}`
      );
      setPunches(res.punches || []);
      setEligibleWorkers(res.eligible_workers || []);
      if (user.role === 'staff' && user.worker_id) {
        setSelectedWorkerId(String(user.worker_id));
      } else if (!selectedWorkerId && (res.eligible_workers || []).length > 0) {
        setSelectedWorkerId(String(res.eligible_workers[0].id));
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load Selfie Punch records');
    } finally {
      setLoading(false);
    }
  }

  function stopCamera() {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
  }

  function captureGps() {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGpsStatus('GPS not supported on this device');
      return;
    }
    setGpsStatus('Detecting GPS location...');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGpsLat(Number(pos.coords.latitude.toFixed(6)));
        setGpsLng(Number(pos.coords.longitude.toFixed(6)));
        setGpsAcc(Math.round(pos.coords.accuracy));
        setGpsStatus(`Captured (±${Math.round(pos.coords.accuracy)}m)`);
      },
      (err) => {
        setGpsStatus(err.message || 'Location permission denied');
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 }
    );
  }

  useEffect(() => {
    void loadSelfieData(filterDate);
    captureGps();
    return () => {
      stopCamera();
    };
  }, []);

  useEffect(() => {
    return () => {
      if (capturedPreviewUrl) URL.revokeObjectURL(capturedPreviewUrl);
    };
  }, [capturedPreviewUrl]);

  async function startCamera() {
    setError('');
    if (!navigator.mediaDevices?.getUserMedia) {
      setError('Live camera preview is unavailable in this browser. Use the "Upload / Take Photo" button below instead.');
      return;
    }
    try {
      stopCamera();
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
      streamRef.current = stream;
      setCameraActive(true);
      setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play().catch(() => {});
        }
      }, 60);
    } catch {
      setError('Camera permission was blocked. You can still select or take a selfie photo using the photo upload button.');
    }
  }

  function snapSelfie() {
    if (!videoRef.current) return;
    const video = videoRef.current;
    const canvas = document.createElement('canvas');
    const w = video.videoWidth || 640;
    const h = video.videoHeight || 480;
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, w, h);
    canvas.toBlob(
      (blob) => {
        if (!blob) return;
        if (capturedPreviewUrl) URL.revokeObjectURL(capturedPreviewUrl);
        setCapturedBlob(blob);
        setCapturedPreviewUrl(URL.createObjectURL(blob));
        stopCamera();
      },
      'image/jpeg',
      0.85
    );
  }

  function handleFileFallback(file: File | null) {
    if (!file) return;
    stopCamera();
    if (capturedPreviewUrl) URL.revokeObjectURL(capturedPreviewUrl);
    setCapturedBlob(file);
    setCapturedPreviewUrl(URL.createObjectURL(file));
  }

  async function handleSubmitPunch(punchType: 'IN' | 'OUT') {
    setError('');
    setSuccess('');
    const wid = user.role === 'staff' ? String(user.worker_id || '') : selectedWorkerId;
    if (!wid) {
      setError('Please select a worker first.');
      return;
    }

    setSubmitting(punchType);
    try {
      const fd = new FormData();
      fd.append('worker_id', wid);
      fd.append('punch_type', punchType);
      if (gpsLat !== null && gpsLng !== null) {
        fd.append('latitude', String(gpsLat));
        fd.append('longitude', String(gpsLng));
        if (gpsAcc !== null) fd.append('accuracy_meters', String(gpsAcc));
      }
      if (locationAddress.trim()) fd.append('location_address', locationAddress.trim());
      if (remarks.trim()) fd.append('remarks', remarks.trim());
      if (capturedBlob) {
        const filename = capturedBlob instanceof File ? capturedBlob.name : `selfie-${punchType.toLowerCase()}-${Date.now()}.jpg`;
        fd.append('photo', capturedBlob, filename);
      }

      const res = await apiFetch<{
        ok: boolean;
        worker_name: string;
        punch_type: 'IN' | 'OUT';
        punch_timestamp: string;
        auto_attendance: AutoAttendanceResultRow | null;
      }>('/api/attendance-suite/selfie-punches', {
        method: 'POST',
        body: fd,
        isFormData: true,
        allowOfflineQueue: false,
      });

      setLastAutoResult(res.auto_attendance);
      setSuccess(
        `Selfie Punch ${res.punch_type} recorded for ${res.worker_name} at ${res.punch_timestamp}. Attendance has been auto-calculated using their assigned Shift & Policy.`
      );
      setRemarks('');
      setCapturedBlob(null);
      if (capturedPreviewUrl) {
        URL.revokeObjectURL(capturedPreviewUrl);
        setCapturedPreviewUrl('');
      }
      await loadSelfieData(filterDate);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to submit Selfie Punch');
    } finally {
      setSubmitting(null);
    }
  }

  const activeWorker = eligibleWorkers.find((w) => String(w.id) === selectedWorkerId);

  return (
    <div className="space-y-6">
      {!embedded && (
        <SectionHeader
          title="Selfie Punch — Auto Attendance"
          subtitle="Record live selfie check-in / check-out with GPS location. Attendance automatically calculates per the worker’s Shift & Policy."
        />
      )}

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      {lastAutoResult && (
        <div className="bg-emerald-50/70 border border-emerald-200 rounded-lg p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-emerald-900">
              <CheckCircle2 className="w-4 h-4 text-emerald-700" />
              Auto-Calculated Attendance Updated ({lastAutoResult.attendance_date})
            </div>
            <StatusText status={lastAutoResult.status} />
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
            <div>
              <div className="text-slate-500">Shift Applied</div>
              <div className="font-medium text-slate-900">{lastAutoResult.shift_name}</div>
            </div>
            <div>
              <div className="text-slate-500">First In / Last Out</div>
              <div className="font-mono font-medium text-slate-900">
                {lastAutoResult.first_in || '—'} / {lastAutoResult.last_out || '—'}
              </div>
            </div>
            <div>
              <div className="text-slate-500">Total Punches</div>
              <div className="font-mono font-medium text-slate-900">{lastAutoResult.total_punches}</div>
            </div>
            <div>
              <div className="text-slate-500">Working / OT Hrs</div>
              <div className="font-mono font-medium text-slate-900">
                {lastAutoResult.working_hours}h / {lastAutoResult.overtime_hours}h
              </div>
            </div>
            <div>
              <div className="text-slate-500">Late Minutes</div>
              <div className="font-mono font-medium text-slate-900">{lastAutoResult.late_minutes} min</div>
            </div>
            <div>
              <div className="text-slate-500">Register State</div>
              <div className="font-medium text-slate-900">
                {lastAutoResult.skipped_approved ? 'Approved (Protected)' : lastAutoResult.approval_status}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Main Selfie Punch Panel */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Camera & Photo Capture */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
              <Camera className="w-4 h-4 text-[#0B4EA2]" />
              Live Selfie Capture
            </h3>
            {cameraActive ? (
              <button type="button" onClick={stopCamera} className="text-xs font-medium text-red-700 hover:underline">
                Stop Camera
              </button>
            ) : (
              <button type="button" onClick={startCamera} className="text-xs font-medium text-[#0B4EA2] hover:underline">
                Open Live Camera
              </button>
            )}
          </div>

          <div className="aspect-[4/3] bg-slate-950 rounded-lg overflow-hidden relative flex items-center justify-center border border-slate-200">
            {cameraActive ? (
              <video ref={videoRef} autoPlay playsInline muted className="w-full h-full object-cover" />
            ) : capturedPreviewUrl ? (
              <img src={capturedPreviewUrl} alt="Captured selfie preview" className="w-full h-full object-cover" />
            ) : (
              <div className="text-center px-6 text-slate-400 space-y-2">
                <Camera className="w-10 h-10 mx-auto text-slate-500" />
                <div className="text-xs">Click &ldquo;Open Live Camera&rdquo; or use &ldquo;Take / Upload Photo&rdquo; below</div>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {cameraActive ? (
              <button type="button" onClick={snapSelfie} className={`${primaryBtnCls} flex-1`}>
                <Camera className="w-4 h-4" />
                Capture Selfie
              </button>
            ) : (
              <button type="button" onClick={startCamera} className={`${secondaryBtnCls} flex-1`}>
                <Camera className="w-4 h-4" />
                {capturedPreviewUrl ? 'Retake Camera Selfie' : 'Start Camera'}
              </button>
            )}

            <label className={`${secondaryBtnCls} cursor-pointer flex-1`}>
              <Upload className="w-4 h-4" />
              <span>Take / Upload Photo</span>
              <input
                type="file"
                accept="image/*"
                capture="user"
                className="hidden"
                onChange={(e) => handleFileFallback(e.target.files?.[0] || null)}
              />
            </label>
          </div>

          {capturedPreviewUrl && (
            <div className="flex items-center justify-between text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded px-3 py-2">
              <span className="font-medium">Selfie photo ready to attach</span>
              <button
                type="button"
                onClick={() => {
                  URL.revokeObjectURL(capturedPreviewUrl);
                  setCapturedPreviewUrl('');
                  setCapturedBlob(null);
                }}
                className="text-red-700 hover:underline font-medium"
              >
                Clear
              </button>
            </div>
          )}
        </div>

        {/* Worker Selection, GPS & IN/OUT Controls */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <h3 className="text-sm font-semibold text-slate-900">Punch Details &amp; Auto-Attendance</h3>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="sm:col-span-2">
              <label className={labelCls}>Employee / Worker</label>
              {user.role === 'staff' ? (
                <div className="px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-md font-medium text-slate-900">
                  {activeWorker
                    ? `${activeWorker.name} (${activeWorker.staff_code}) · ${activeWorker.shift_name}`
                    : user.full_name}
                </div>
              ) : (
                <select
                  value={selectedWorkerId}
                  onChange={(e) => setSelectedWorkerId(e.target.value)}
                  className={inputCls}
                >
                  <option value="">-- Select Employee --</option>
                  {eligibleWorkers.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name} ({w.staff_code}) — {w.location_name || 'Site'}
                      {w.work_order_number ? ` · WO: ${w.work_order_number}` : ''} · {w.shift_name}
                    </option>
                  ))}
                </select>
              )}
              {eligibleWorkers.length === 0 && !loading && (
                <p className="mt-1 text-xs text-amber-700">
                  No active employees with Selfie Punch enabled in your scope.
                </p>
              )}
            </div>

            <div>
              <label className={labelCls}>GPS Coordinates</label>
              <div className="flex items-center gap-2">
                <div className="flex-1 px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-md text-slate-700 truncate">
                  {gpsLat !== null && gpsLng !== null ? `${gpsLat}, ${gpsLng}` : gpsStatus}
                </div>
                <button
                  type="button"
                  onClick={captureGps}
                  className={secondaryBtnCls}
                  title="Refresh GPS"
                >
                  <MapPin className="w-4 h-4 text-[#0B4EA2]" />
                  GPS
                </button>
              </div>
              {gpsLat !== null && <p className="mt-1 text-[11px] text-emerald-700">{gpsStatus}</p>}
            </div>

            <div>
              <label className={labelCls}>Site / Landmark Note (Optional)</label>
              <input
                type="text"
                value={locationAddress}
                onChange={(e) => setLocationAddress(e.target.value)}
                placeholder="e.g. IOCL Gate No. 2 / Tank Farm"
                className={inputCls}
              />
            </div>

            <div className="sm:col-span-2">
              <label className={labelCls}>Remarks (Optional)</label>
              <input
                type="text"
                value={remarks}
                onChange={(e) => setRemarks(e.target.value)}
                placeholder="e.g. Morning duty start / Night shift handover"
                className={inputCls}
              />
            </div>
          </div>

          <div className="pt-2 grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              disabled={submitting !== null || !selectedWorkerId}
              onClick={() => handleSubmitPunch('IN')}
              className="flex items-center justify-center gap-2 px-5 py-3.5 text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg transition-colors disabled:opacity-50"
            >
              <Clock className="w-5 h-5" />
              {submitting === 'IN' ? 'Recording Punch IN...' : 'Punch IN (Duty Start)'}
            </button>
            <button
              type="button"
              disabled={submitting !== null || !selectedWorkerId}
              onClick={() => handleSubmitPunch('OUT')}
              className="flex items-center justify-center gap-2 px-5 py-3.5 text-sm font-semibold text-white bg-[#0B4EA2] hover:bg-[#083B7D] rounded-lg transition-colors disabled:opacity-50"
            >
              <Clock className="w-5 h-5" />
              {submitting === 'OUT' ? 'Recording Punch OUT...' : 'Punch OUT (Duty End)'}
            </button>
          </div>

          <p className="text-xs text-slate-500 leading-relaxed">
            Every Punch IN / OUT is timestamped in IST, linked to the worker’s assigned Shift Master &amp; Policy Master, and automatically reflected in the Attendance Register without overwriting Approved entries.
          </p>
        </div>
      </div>

      {/* Punch Log Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Selfie Punch Log</h3>
            <p className="text-xs text-slate-500">Verified check-ins and check-outs recorded with photo &amp; GPS</p>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="date"
              value={filterDate}
              onChange={(e) => {
                setFilterDate(e.target.value);
                void loadSelfieData(e.target.value);
              }}
              className="px-3 py-1.5 text-xs border border-slate-300 rounded-md"
            />
            <button
              type="button"
              onClick={() => void loadSelfieData(filterDate)}
              className={secondaryBtnCls}
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh
            </button>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-xs font-semibold text-slate-600 border-b border-slate-200">
              <tr>
                <th className="px-4 py-2.5">Employee</th>
                <th className="px-4 py-2.5">Type</th>
                <th className="px-4 py-2.5">Timestamp (IST)</th>
                <th className="px-4 py-2.5">Site / WO</th>
                <th className="px-4 py-2.5">GPS Location</th>
                <th className="px-4 py-2.5">Photo</th>
                <th className="px-4 py-2.5">Remarks</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-xs text-slate-500">
                    Loading selfie punches...
                  </td>
                </tr>
              ) : punches.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-xs text-slate-500">
                    No selfie punches recorded for {filterDate || 'selected date'}.
                  </td>
                </tr>
              ) : (
                punches.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5">
                      <div className="font-medium text-slate-900">{p.worker_name}</div>
                      <div className="text-xs font-mono text-slate-500">{p.staff_code}</div>
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 text-xs font-semibold rounded ${
                          p.punch_type === 'IN'
                            ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                            : 'bg-blue-50 text-[#0B4EA2] border border-blue-200'
                        }`}
                      >
                        {p.punch_type}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs text-slate-800 whitespace-nowrap">
                      {p.punch_timestamp}
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-600">
                      <div>{p.location_name || '—'}</div>
                      {p.work_order_number && <div className="font-mono text-slate-500">{p.work_order_number}</div>}
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-600">
                      {p.latitude !== null && p.longitude !== null ? (
                        <div className="font-mono text-[11px]">
                          {p.latitude}, {p.longitude}
                          {p.location_address && <div className="font-sans text-slate-500">{p.location_address}</div>}
                        </div>
                      ) : (
                        <span>{p.location_address || '—'}</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5">
                      {p.selfie_file_id ? (
                        <button
                          type="button"
                          onClick={() =>
                            void downloadPrivateFile(
                              p.selfie_file_id!,
                              `selfie-${p.staff_code}-${p.punch_date}.jpg`,
                              'view'
                            ).catch((e) => setError(e instanceof Error ? e.message : 'Unable to view photo'))
                          }
                          className="inline-flex items-center gap-1 text-xs font-medium text-[#0B4EA2] hover:underline"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          View Photo
                        </button>
                      ) : (
                        <span className="text-xs text-slate-400">No photo</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-600 max-w-[200px] truncate">
                      {p.remarks || '—'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// 2. ADMIN ATTENDANCE MASTER, SELFIE PUNCH & 7 REPORTS SUITE
//    Mirrors exact eTimeOffice Menu: Master, Data, Leave Approval, Report
// ============================================================================

type SuiteSection =
  | 'shift-master'
  | 'policy-master'
  | 'employee-master'
  | 'employee-config'
  | 'selfie-punch'
  | 'auto-attendance'
  | 'report-daily'
  | 'report-monthly'
  | 'report-periodic'
  | 'report-location'
  | 'report-leave'
  | 'report-salary'
  | 'report-yearly';

export function AttendanceSuiteModule({
  user,
  onNavigate,
}: {
  user: AuthUser;
  onNavigate?: (moduleId: string) => void;
}) {
  const [section, setSection] = useState<SuiteSection>('shift-master');
  const [openGroups, setOpenGroups] = useState({ master: true, data: true, report: true });
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // Shared reference filters
  const [locations, setLocations] = useState<LocationOpt[]>([]);
  const [contracts, setContracts] = useState<ContractOpt[]>([]);

  // Master data states
  const [shifts, setShifts] = useState<ShiftItem[]>([]);
  const [policies, setPolicies] = useState<PolicyItem[]>([]);
  const [employees, setEmployees] = useState<EmployeeConfigRow[]>([]);
  const [masterLoading, setMasterLoading] = useState(false);

  // Shift modal
  const [shiftModalOpen, setShiftModalOpen] = useState(false);
  const [editingShift, setEditingShift] = useState<ShiftItem | null>(null);
  const [shiftForm, setShiftForm] = useState({
    shift_code: '',
    shift_name: '',
    start_time: '09:00',
    end_time: '18:00',
    break_minutes: '30',
    is_overnight: false,
    grace_minutes: '15',
    early_exit_grace_minutes: '15',
    half_day_hours: '4',
    full_day_hours: '7.5',
    overtime_after_hours: '8',
    is_default: false,
  });

  // Policy modal
  const [policyModalOpen, setPolicyModalOpen] = useState(false);
  const [editingPolicy, setEditingPolicy] = useState<PolicyItem | null>(null);
  const [policyForm, setPolicyForm] = useState({
    policy_code: '',
    policy_name: '',
    late_grace_minutes: '15',
    early_out_grace_minutes: '15',
    max_lates_for_half_day: '3',
    missing_punch_rule: 'half_day' as 'half_day' | 'present_review' | 'absent_review',
    weekly_off_day: 'Sunday',
    overtime_enabled: true,
    min_overtime_minutes: '30',
    auto_post_status: 'Draft' as 'Draft' | 'Submitted',
    require_selfie_gps: false,
    is_default: false,
  });

  // Employee Master & Config states
  const [empSearch, setEmpSearch] = useState('');
  const [empLocFilter, setEmpLocFilter] = useState('');
  const [selectedEmpIds, setSelectedEmpIds] = useState<number[]>([]);
  const [bulkShiftId, setBulkShiftId] = useState('');
  const [bulkPolicyId, setBulkPolicyId] = useState('');
  const [bulkWeeklyOff, setBulkWeeklyOff] = useState('');
  const [bulkSelfie, setBulkSelfie] = useState<'unchanged' | 'yes' | 'no'>('unchanged');
  const [bulkOt, setBulkOt] = useState<'unchanged' | 'yes' | 'no'>('unchanged');
  const [bulkSaving, setBulkSaving] = useState(false);

  const [cfgModalEmp, setCfgModalEmp] = useState<EmployeeConfigRow | null>(null);
  const [cfgForm, setCfgForm] = useState({
    shift_id: '',
    policy_id: '',
    weekly_off_day: '',
    selfie_punch_enabled: true,
    biometric_enabled: true,
    overtime_allowed: true,
    auto_attendance_enabled: true,
    geofence_note: '',
    device_emp_code: '',
  });

  // Auto-Attendance Engine & Team Office ZK902 Machine Status states
  const [autoFromDate, setAutoFromDate] = useState(daysAgoIso(6));
  const [autoToDate, setAutoToDate] = useState(TODAY_ISO());
  const [autoIncludeWO, setAutoIncludeWO] = useState(true);
  const [autoRunning, setAutoRunning] = useState(false);
  const [bioStatus, setBioStatus] = useState<BiometricStatusSummary | null>(null);
  const [bioSyncing, setBioSyncing] = useState(false);
  const [autoSummary, setAutoSummary] = useState<{
    processed_workers: number;
    calculated_days: number;
    posted_attendance: number;
    weekly_off_marked: number;
    skipped_approved: number;
    results: AutoAttendanceResultRow[];
  } | null>(null);

  // Report Filter & Data states
  const [repDate, setRepDate] = useState(TODAY_ISO());
  const [repDailyView, setRepDailyView] = useState<'combined' | 'machine' | 'app'>('combined');
  const [repWorkerSearch, setRepWorkerSearch] = useState('');
  const [repSourceFilter, setRepSourceFilter] = useState('all');
  const [repStatusFilter, setRepStatusFilter] = useState('all');
  const [repIssueFilter, setRepIssueFilter] = useState('all');
  const [repSelectedRowKeys, setRepSelectedRowKeys] = useState<string[]>([]);
  const [repBulkContractId, setRepBulkContractId] = useState('');
  const [repBulkLocationId, setRepBulkLocationId] = useState('');
  const [repAssignSaving, setRepAssignSaving] = useState(false);

  // Admin Worker Rename modal state
  const [renameModalWorker, setRenameModalWorker] = useState<{
    worker_id: number;
    worker_name: string;
    staff_code: string;
    device_emp_code?: string;
    original_machine_name?: string;
  } | null>(null);
  const [renameNewName, setRenameNewName] = useState('');

  // Admin Manual Punch (Missing Punch) modal state
  const [adminPunchOpen, setAdminPunchOpen] = useState(false);
  const [adminPunchTarget, setAdminPunchTarget] = useState<AdminPunchTarget | null>(null);
  const [renameRemarks, setRenameRemarks] = useState('');
  const [renameSaving, setRenameSaving] = useState(false);

  const [repMonth, setRepMonth] = useState(CURRENT_MONTH_ISO());
  const [repFromDate, setRepFromDate] = useState(daysAgoIso(14));
  const [repToDate, setRepToDate] = useState(TODAY_ISO());
  const [repYear, setRepYear] = useState(new Date().toISOString().slice(0, 4));
  const [repLocId, setRepLocId] = useState('');
  const [repContractId, setRepContractId] = useState('');
  const [repLeaveStatus, setRepLeaveStatus] = useState('');
  const [reportLoading, setReportLoading] = useState(false);
  const [reportData, setReportData] = useState<Record<string, unknown> | null>(null);

  useEffect(() => {
    void apiFetch<{ locations?: LocationOpt[] }>('/api/locations')
      .then((res) => setLocations(res.locations || (Array.isArray(res) ? (res as unknown as LocationOpt[]) : [])))
      .catch(() => {});
    void apiFetch<{ contracts?: ContractOpt[] }>('/api/contracts')
      .then((res) => setContracts(res.contracts || (Array.isArray(res) ? (res as unknown as ContractOpt[]) : [])))
      .catch(() => {});
  }, []);

  async function loadMasterData() {
    setMasterLoading(true);
    try {
      const [sRes, pRes, eRes] = await Promise.all([
        apiFetch<{ shifts: ShiftItem[] }>('/api/attendance-suite/shifts'),
        apiFetch<{ policies: PolicyItem[] }>('/api/attendance-suite/policies'),
        apiFetch<{ employees: EmployeeConfigRow[] }>('/api/attendance-suite/employee-configs'),
      ]);
      setShifts(sRes.shifts || []);
      setPolicies(pRes.policies || []);
      setEmployees(eRes.employees || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load Attendance Master data');
    } finally {
      setMasterLoading(false);
    }
  }

  async function loadActiveReport(
    targetSection: SuiteSection = section,
    overrideDailyView?: 'combined' | 'machine' | 'app'
  ) {
    if (!targetSection.startsWith('report-')) return;
    setReportLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (repLocId) params.set('location_id', repLocId);
      if (repContractId) params.set('contract_id', repContractId);

      let url = '';
      if (targetSection === 'report-daily') {
        const activeView = overrideDailyView ?? repDailyView;
        params.set('date', repDate);
        params.set('view', activeView);
        if (repWorkerSearch.trim()) params.set('worker', repWorkerSearch.trim());
        if (repSourceFilter && repSourceFilter !== 'all') params.set('source', repSourceFilter);
        if (repStatusFilter && repStatusFilter !== 'all') params.set('status', repStatusFilter);
        if (repIssueFilter && repIssueFilter !== 'all') params.set('issue', repIssueFilter);
        url = `/api/attendance-suite/reports/daily?${params.toString()}`;
      } else if (targetSection === 'report-monthly') {
        params.set('month', repMonth);
        url = `/api/attendance-suite/reports/monthly?${params.toString()}`;
      } else if (targetSection === 'report-periodic') {
        params.set('from_date', repFromDate);
        params.set('to_date', repToDate);
        url = `/api/attendance-suite/reports/periodic?${params.toString()}`;
      } else if (targetSection === 'report-location') {
        params.set('from_date', repFromDate);
        params.set('to_date', repToDate);
        url = `/api/attendance-suite/reports/location?${params.toString()}`;
      } else if (targetSection === 'report-leave') {
        const lp = new URLSearchParams();
        if (repFromDate) lp.set('from_date', repFromDate);
        if (repToDate) lp.set('to_date', repToDate);
        if (repLeaveStatus) lp.set('status', repLeaveStatus);
        url = `/api/attendance-suite/reports/leave?${lp.toString()}`;
      } else if (targetSection === 'report-salary') {
        params.set('month', repMonth);
        url = `/api/attendance-suite/reports/salary?${params.toString()}`;
      } else if (targetSection === 'report-yearly') {
        const yp = new URLSearchParams();
        yp.set('year', repYear);
        if (repLocId) yp.set('location_id', repLocId);
        url = `/api/attendance-suite/reports/yearly?${yp.toString()}`;
      }

      if (url) {
        const res = await apiFetch<Record<string, unknown>>(url);
        setReportData(res);
        setRepSelectedRowKeys([]);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load report');
    } finally {
      setReportLoading(false);
    }
  }

  function openRenameWorkerModal(target: {
    worker_id: number;
    worker_name: string;
    staff_code: string;
    device_emp_code?: string;
    original_machine_name?: string;
  }) {
    setRenameModalWorker(target);
    setRenameNewName(target.worker_name);
    setRenameRemarks('');
  }

  async function handleSaveWorkerRename(e: React.FormEvent) {
    e.preventDefault();
    if (!renameModalWorker) return;
    const clean = renameNewName.trim();
    if (clean.length < 2) {
      setError('Worker name must be at least 2 characters.');
      return;
    }
    setRenameSaving(true);
    setError('');
    setSuccess('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        unchanged?: boolean;
        worker: { id: number; name: string; old_name: string };
      }>(`/api/workers/${renameModalWorker.worker_id}/rename`, {
        method: 'PATCH',
        body: { name: clean, remarks: renameRemarks.trim() },
      });
      setSuccess(
        res.unchanged
          ? `Worker name is already "${res.worker.name}".`
          : `Renamed worker from "${res.worker.old_name}" to "${res.worker.name}". Worker ID, login account, bank details, wages, attendance history, and original machine name remain preserved.`
      );
      setRenameModalWorker(null);
      if (section === 'employee-master' || section === 'employee-config') {
        await loadMasterData();
      } else if (section.startsWith('report-')) {
        await loadActiveReport(section);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to rename worker');
    } finally {
      setRenameSaving(false);
    }
  }

  async function handleInlineDailyMachineAssign(
    row: Record<string, unknown>,
    nextContractId: number | null,
    nextLocationId: number | null
  ) {
    const deviceEmpCode = String(row.device_emp_code || '').trim();
    if (!deviceEmpCode) return;
    setRepAssignSaving(true);
    setError('');
    setSuccess('');
    try {
      await apiFetch('/api/biometric-assignments/assign', {
        method: 'POST',
        body: {
          mode: 'single',
          contract_id: nextContractId,
          location_id: nextLocationId,
          remarks: `Assigned from Combined Daily Report (${repDate})`,
          items: [
            {
              device_emp_code: deviceEmpCode,
              worker_id: row.worker_id ? Number(row.worker_id) : null,
              attendance_date: repDate,
            },
          ],
        },
      });
      setSuccess(`Saved Work Order / Location assignment for ${String(row.worker_name)} (${repDate}). Original punch timestamps unchanged.`);
      await loadActiveReport('report-daily');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to assign Work Order / Location');
    } finally {
      setRepAssignSaving(false);
    }
  }

  async function handleBulkDailyMachineAssign() {
    if (repSelectedRowKeys.length === 0) return;
    if (!repBulkContractId && !repBulkLocationId) {
      setError('Select a Work Order or Location to apply to selected machine records.');
      return;
    }
    const rows = (reportData?.rows as Array<Record<string, unknown>>) || [];
    const selectedMachineRows = rows.filter(
      (r) => r.record_origin === 'machine' && repSelectedRowKeys.includes(String(r.row_key))
    );
    if (selectedMachineRows.length === 0) return;

    setRepAssignSaving(true);
    setError('');
    setSuccess('');
    try {
      await apiFetch('/api/biometric-assignments/assign', {
        method: 'POST',
        body: {
          mode: 'bulk',
          contract_id: repBulkContractId ? Number(repBulkContractId) : null,
          location_id: repBulkLocationId ? Number(repBulkLocationId) : null,
          remarks: `Bulk assigned from Combined Daily Report (${repDate})`,
          items: selectedMachineRows.map((r) => ({
            device_emp_code: String(r.device_emp_code || ''),
            worker_id: r.worker_id ? Number(r.worker_id) : null,
            attendance_date: repDate,
          })),
        },
      });
      setSuccess(`Assigned ${selectedMachineRows.length} machine record(s) for ${repDate} without altering original punches.`);
      setRepSelectedRowKeys([]);
      await loadActiveReport('report-daily');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Bulk assignment failed');
    } finally {
      setRepAssignSaving(false);
    }
  }

  async function loadBiometricStatus() {
    try {
      const res = await apiFetch<BiometricStatusSummary>('/api/biometric/config');
      setBioStatus(res);
    } catch {
      // Non-fatal if biometric config cannot be loaded
    }
  }

  useEffect(() => {
    if (['shift-master', 'policy-master', 'employee-master', 'employee-config'].includes(section)) {
      void loadMasterData();
    } else if (section === 'auto-attendance') {
      void loadBiometricStatus();
    } else if (section.startsWith('report-')) {
      setReportData(null);
      void loadActiveReport(section);
    }
  }, [section]);

  // ---------- Shift CRUD ----------
  function openNewShift() {
    setEditingShift(null);
    setShiftForm({
      shift_code: '',
      shift_name: '',
      start_time: '09:00',
      end_time: '18:00',
      break_minutes: '30',
      is_overnight: false,
      grace_minutes: '15',
      early_exit_grace_minutes: '15',
      half_day_hours: '4',
      full_day_hours: '7.5',
      overtime_after_hours: '8',
      is_default: false,
    });
    setShiftModalOpen(true);
  }

  function openEditShift(s: ShiftItem) {
    setEditingShift(s);
    setShiftForm({
      shift_code: s.shift_code,
      shift_name: s.shift_name,
      start_time: s.start_time,
      end_time: s.end_time,
      break_minutes: String(s.break_minutes),
      is_overnight: s.is_overnight === 1,
      grace_minutes: String(s.grace_minutes),
      early_exit_grace_minutes: String(s.early_exit_grace_minutes),
      half_day_hours: String(s.half_day_hours),
      full_day_hours: String(s.full_day_hours),
      overtime_after_hours: String(s.overtime_after_hours),
      is_default: s.is_default === 1,
    });
    setShiftModalOpen(true);
  }

  async function saveShift(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSuccess('');
    try {
      const payload = {
        ...shiftForm,
        break_minutes: Number(shiftForm.break_minutes),
        grace_minutes: Number(shiftForm.grace_minutes),
        early_exit_grace_minutes: Number(shiftForm.early_exit_grace_minutes),
        half_day_hours: Number(shiftForm.half_day_hours),
        full_day_hours: Number(shiftForm.full_day_hours),
        overtime_after_hours: Number(shiftForm.overtime_after_hours),
      };
      if (editingShift) {
        await apiFetch(`/api/attendance-suite/shifts/${editingShift.id}`, { method: 'PUT', body: payload });
        setSuccess(`Shift "${shiftForm.shift_name}" updated.`);
      } else {
        await apiFetch('/api/attendance-suite/shifts', { method: 'POST', body: payload });
        setSuccess(`Shift "${shiftForm.shift_name}" created.`);
      }
      setShiftModalOpen(false);
      await loadMasterData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save shift');
    }
  }

  async function deleteShift(s: ShiftItem) {
    setError('');
    setSuccess('');
    try {
      await apiFetch(`/api/attendance-suite/shifts/${s.id}`, { method: 'DELETE' });
      setSuccess(`Deleted shift "${s.shift_name}".`);
      await loadMasterData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to delete shift');
    }
  }

  // ---------- Policy CRUD ----------
  function openNewPolicy() {
    setEditingPolicy(null);
    setPolicyForm({
      policy_code: '',
      policy_name: '',
      late_grace_minutes: '15',
      early_out_grace_minutes: '15',
      max_lates_for_half_day: '3',
      missing_punch_rule: 'half_day',
      weekly_off_day: 'Sunday',
      overtime_enabled: true,
      min_overtime_minutes: '30',
      auto_post_status: 'Draft',
      require_selfie_gps: false,
      is_default: false,
    });
    setPolicyModalOpen(true);
  }

  function openEditPolicy(p: PolicyItem) {
    setEditingPolicy(p);
    setPolicyForm({
      policy_code: p.policy_code,
      policy_name: p.policy_name,
      late_grace_minutes: String(p.late_grace_minutes),
      early_out_grace_minutes: String(p.early_out_grace_minutes),
      max_lates_for_half_day: String(p.max_lates_for_half_day),
      missing_punch_rule: p.missing_punch_rule,
      weekly_off_day: p.weekly_off_day,
      overtime_enabled: p.overtime_enabled === 1,
      min_overtime_minutes: String(p.min_overtime_minutes),
      auto_post_status: p.auto_post_status,
      require_selfie_gps: p.require_selfie_gps === 1,
      is_default: p.is_default === 1,
    });
    setPolicyModalOpen(true);
  }

  async function savePolicy(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSuccess('');
    try {
      const payload = {
        ...policyForm,
        late_grace_minutes: Number(policyForm.late_grace_minutes),
        early_out_grace_minutes: Number(policyForm.early_out_grace_minutes),
        max_lates_for_half_day: Number(policyForm.max_lates_for_half_day),
        min_overtime_minutes: Number(policyForm.min_overtime_minutes),
      };
      if (editingPolicy) {
        await apiFetch(`/api/attendance-suite/policies/${editingPolicy.id}`, { method: 'PUT', body: payload });
        setSuccess(`Policy "${policyForm.policy_name}" updated.`);
      } else {
        await apiFetch('/api/attendance-suite/policies', { method: 'POST', body: payload });
        setSuccess(`Policy "${policyForm.policy_name}" created.`);
      }
      setPolicyModalOpen(false);
      await loadMasterData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save policy');
    }
  }

  async function deletePolicy(p: PolicyItem) {
    setError('');
    setSuccess('');
    try {
      await apiFetch(`/api/attendance-suite/policies/${p.id}`, { method: 'DELETE' });
      setSuccess(`Deleted policy "${p.policy_name}".`);
      await loadMasterData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to delete policy');
    }
  }

  // ---------- Employee Config ----------
  function openEmployeeConfig(emp: EmployeeConfigRow) {
    setCfgModalEmp(emp);
    setCfgForm({
      shift_id: emp.shift_id ? String(emp.shift_id) : '',
      policy_id: emp.policy_id ? String(emp.policy_id) : '',
      weekly_off_day: emp.weekly_off_day || '',
      selfie_punch_enabled: emp.selfie_punch_enabled === 1,
      biometric_enabled: emp.biometric_enabled === 1,
      overtime_allowed: emp.overtime_allowed === 1,
      auto_attendance_enabled: emp.auto_attendance_enabled === 1,
      geofence_note: emp.geofence_note || '',
      device_emp_code: emp.device_emp_code || '',
    });
  }

  async function saveEmployeeConfig(e: React.FormEvent) {
    e.preventDefault();
    if (!cfgModalEmp) return;
    setError('');
    setSuccess('');
    try {
      await apiFetch(`/api/attendance-suite/employee-configs/${cfgModalEmp.worker_id}`, {
        method: 'PUT',
        body: {
          shift_id: cfgForm.shift_id ? Number(cfgForm.shift_id) : null,
          policy_id: cfgForm.policy_id ? Number(cfgForm.policy_id) : null,
          weekly_off_day: cfgForm.weekly_off_day,
          selfie_punch_enabled: cfgForm.selfie_punch_enabled,
          biometric_enabled: cfgForm.biometric_enabled,
          overtime_allowed: cfgForm.overtime_allowed,
          auto_attendance_enabled: cfgForm.auto_attendance_enabled,
          geofence_note: cfgForm.geofence_note,
          device_emp_code: cfgForm.device_emp_code,
        },
      });
      setSuccess(`Saved attendance configuration for ${cfgModalEmp.worker_name}.`);
      setCfgModalEmp(null);
      await loadMasterData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save employee configuration');
    }
  }

  async function applyBulkConfig() {
    if (selectedEmpIds.length === 0) {
      setError('Select at least one employee checkbox first.');
      return;
    }
    setBulkSaving(true);
    setError('');
    setSuccess('');
    try {
      const body: Record<string, unknown> = { worker_ids: selectedEmpIds };
      if (bulkShiftId) body.shift_id = Number(bulkShiftId);
      if (bulkPolicyId) body.policy_id = Number(bulkPolicyId);
      if (bulkWeeklyOff !== '') body.weekly_off_day = bulkWeeklyOff;
      if (bulkSelfie !== 'unchanged') body.selfie_punch_enabled = bulkSelfie === 'yes';
      if (bulkOt !== 'unchanged') body.overtime_allowed = bulkOt === 'yes';

      const res = await apiFetch<{ updated_count: number }>('/api/attendance-suite/employee-configs/bulk', {
        method: 'POST',
        body,
      });
      setSuccess(`Updated attendance configuration for ${res.updated_count} employee(s).`);
      setSelectedEmpIds([]);
      await loadMasterData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Bulk configuration failed');
    } finally {
      setBulkSaving(false);
    }
  }

  // ---------- Auto-Attendance Engine & Team Office Machine Sync ----------
  async function handleSyncTeamOfficeMachine() {
    setBioSyncing(true);
    setError('');
    setSuccess('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        inserted_punches: number;
        duplicate_punches: number;
        calculated_days: number;
        posted_attendance: number;
        skipped_approved: number;
      }>('/api/biometric/sync', {
        method: 'POST',
        body: {
          from_date: autoFromDate,
          to_date: autoToDate,
          post_to_attendance: true,
        },
      });
      await loadBiometricStatus();
      setSuccess(
        `Team Office ZK902 sync complete: ${res.inserted_punches} new punch(es) fetched (${res.duplicate_punches} duplicates skipped), ${res.posted_attendance} attendance row(s) auto-posted using Shift & Policy Master (${res.skipped_approved} Approved row(s) preserved).`
      );
    } catch (err: unknown) {
      await loadBiometricStatus();
      setError(
        err instanceof Error
          ? err.message
          : 'Could not sync from Team Office Cloud API. Verify Corporate ID, API Username & API Password in ZK902 Biometric Sync or upload the Excel/CSV export.'
      );
    } finally {
      setBioSyncing(false);
    }
  }

  async function handleRunAutoAttendance() {
    setAutoRunning(true);
    setError('');
    setSuccess('');
    try {
      const res = await apiFetch<{
        processed_workers: number;
        calculated_days: number;
        posted_attendance: number;
        weekly_off_marked: number;
        skipped_approved: number;
        results: AutoAttendanceResultRow[];
      }>('/api/attendance-suite/auto-calculate', {
        method: 'POST',
        body: {
          from_date: autoFromDate,
          to_date: autoToDate,
          include_weekly_off: autoIncludeWO,
        },
      });
      setAutoSummary(res);
      setSuccess(
        `Auto-Attendance complete: ${res.posted_attendance} attendance row(s) posted, ${res.weekly_off_marked} Weekly Off day(s) marked, and ${res.skipped_approved} already-Approved row(s) safely preserved.`
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Auto-Attendance calculation failed');
    } finally {
      setAutoRunning(false);
    }
  }

  // ---------- Report Exporters ----------
  async function exportCurrentReport(format: ExportFormat) {
    if (!reportData) return;

    if (section === 'report-daily') {
      const rows = (reportData.rows as Array<Record<string, unknown>>) || [];
      const activeView = String(reportData.view || repDailyView);
      const totals = (reportData.totals as Record<string, number>) || {};
      await exportStructuredReport({
        format,
        filenameBase: `daily-attendance-${activeView}-${repDate}`,
        title: `Daily Attendance Report — ${activeView.toUpperCase()} (${repDate})`,
        subtitle: `Unique Workers: ${totals.total_workers ?? rows.length} · Rows: ${rows.length} · Discrepancies: Missing=${totals.missing_punch_count ?? 0}, Unmatched=${totals.unmatched_count ?? 0}, Conflicts=${totals.conflict_count ?? 0}`,
        columns: [
          'Date',
          'Source',
          'Staff Code',
          'GK CMS Worker Name',
          'Team Office ID',
          'Original Machine Name',
          'Location',
          'Work Order',
          'Punch In',
          'Punch Out',
          'Punches',
          'Working Hrs',
          'OT (h)',
          'Status',
          'Discrepancies',
        ],
        rows: rows.map((r) => {
          const flags: string[] = [];
          if (r.is_missing_punch) flags.push('Missing Punch');
          if (r.is_unmatched_worker) flags.push('Unmatched Worker');
          if (r.is_conflicting_attendance) flags.push('Conflict');
          if (r.is_duplicate_record) flags.push('Duplicate');
          return [
            String(r.date || repDate),
            String(r.source_label || r.attendance_source || ''),
            String(r.staff_code || '—'),
            String(r.worker_name || ''),
            String(r.device_emp_code || '—'),
            String(r.original_machine_name || '—'),
            String(r.location_name || 'Unassigned'),
            String(r.work_order_number || 'Unassigned'),
            String(r.first_in || '—'),
            String(r.last_out || '—'),
            Number(r.total_punches || 0),
            r.working_hours === null || r.working_hours === undefined ? '— (Incomplete)' : Number(r.working_hours),
            Number(r.overtime_hours || 0),
            String(r.status || ''),
            flags.join('; ') || 'OK',
          ];
        }),
      });
    } else if (section === 'report-monthly' || section === 'report-periodic') {
      const rows = (reportData.rows as Array<Record<string, unknown>>) || [];
      const isMonthly = section === 'report-monthly';
      await exportStructuredReport({
        format,
        filenameBase: isMonthly ? `monthly-attendance-${repMonth}` : `periodic-attendance-${repFromDate}-to-${repToDate}`,
        title: isMonthly ? `Monthly Attendance Report (${repMonth})` : `Periodic Attendance Report (${repFromDate} to ${repToDate})`,
        columns: ['Staff Code', 'Worker Name', 'Location', 'Work Order', 'Shift', 'Present', 'Half-Day', 'Absent', 'Leave', 'WO/Hol', 'Late Days', 'Worked Days', 'Work Hrs', 'OT Hrs', 'Earned Wages (INR)'],
        rows: rows.map((r) => [
          String(r.staff_code || ''),
          String(r.worker_name || ''),
          String(r.location_name || ''),
          String(r.work_order_number || ''),
          String(r.shift_name || ''),
          Number(r.present_days || 0),
          Number(r.half_days || 0),
          Number(r.absent_days || 0),
          Number(r.leave_days || 0),
          Number(r.weekly_off_days || 0),
          Number(r.late_days || 0),
          Number(r.worked_days || 0),
          Number(r.total_working_hours || 0),
          Number(r.total_overtime_hours || 0),
          Number(r.earned_wages || 0),
        ]),
      });
    } else if (section === 'report-location') {
      const rows = (reportData.rows as Array<Record<string, unknown>>) || [];
      await exportStructuredReport({
        format,
        filenameBase: `location-attendance-report-${repFromDate}-to-${repToDate}`,
        title: `Location & Work Order Attendance Report (${repFromDate} to ${repToDate})`,
        columns: ['Location', 'Work Order', 'Active Workers', 'Present', 'Half-Day', 'Absent', 'Leave', 'Man-Days', 'OT Hrs', 'Earned Wages (INR)'],
        rows: rows.map((r) => [
          String(r.location_name || ''),
          String(r.work_order_number || ''),
          Number(r.active_workers || 0),
          Number(r.present_days || 0),
          Number(r.half_days || 0),
          Number(r.absent_days || 0),
          Number(r.leave_days || 0),
          Number(r.total_man_days || 0),
          Number(r.total_overtime_hours || 0),
          Number(r.earned_wages || 0),
        ]),
      });
    } else if (section === 'report-leave') {
      const rows = (reportData.rows as Array<Record<string, unknown>>) || [];
      await exportStructuredReport({
        format,
        filenameBase: `leave-report-${repFromDate || 'all'}-to-${repToDate || 'all'}`,
        title: 'Staff & Worker Leave Report',
        subtitle: `Filter: ${repLeaveStatus || 'All Statuses'}`,
        columns: ['Staff Code', 'Worker Name', 'Location', 'Work Order', 'Leave Type', 'From Date', 'To Date', 'Days', 'Status', 'Reviewed By', 'Reason'],
        rows: rows.map((r) => [
          String(r.staff_code || ''),
          String(r.worker_name || ''),
          String(r.location_name || ''),
          String(r.work_order_number || ''),
          String(r.leave_type || ''),
          String(r.start_date || ''),
          String(r.end_date || ''),
          Number(r.total_days || 0),
          String(r.status || ''),
          String(r.reviewed_by_name || '—'),
          String(r.reason || ''),
        ]),
      });
    } else if (section === 'report-salary') {
      const rows = (reportData.rows as Array<Record<string, unknown>>) || [];
      await exportStructuredReport({
        format,
        filenameBase: `salary-report-${repMonth}`,
        title: `Monthly Salary & Attendance Register (${repMonth})`,
        columns: ['Staff Code', 'Worker Name', 'Location', 'Work Order', 'Daily Wage', 'Worked Days', 'Basic Earned', 'OT Hrs', 'OT Wages', 'Gross Payable', 'Deductions', 'Net Payable'],
        rows: rows.map((r) => [
          String(r.staff_code || ''),
          String(r.worker_name || ''),
          String(r.location_name || ''),
          String(r.work_order_number || ''),
          format === 'pdf' ? formatINRPlain(Number(r.daily_wage || 0)) : Number(r.daily_wage || 0),
          Number(r.worked_days || 0),
          format === 'pdf' ? formatINRPlain(Number(r.basic_earned || 0)) : Number(r.basic_earned || 0),
          Number(r.overtime_hours || 0),
          format === 'pdf' ? formatINRPlain(Number(r.ot_wages || 0)) : Number(r.ot_wages || 0),
          format === 'pdf' ? formatINRPlain(Number(r.gross_payable || 0)) : Number(r.gross_payable || 0),
          format === 'pdf' ? formatINRPlain(Number(r.deductions || 0)) : Number(r.deductions || 0),
          format === 'pdf' ? formatINRPlain(Number(r.net_payable || 0)) : Number(r.net_payable || 0),
        ]),
      });
    } else if (section === 'report-yearly') {
      const workerTotals = (reportData.worker_totals as Array<Record<string, unknown>>) || [];
      await exportStructuredReport({
        format,
        filenameBase: `yearly-attendance-report-${repYear}`,
        title: `Yearly Attendance Summary (${repYear})`,
        columns: ['Staff Code', 'Worker Name', 'Location', 'Work Order', 'Present', 'Half-Day', 'Absent', 'Leave', 'Total Worked Days', 'OT Hrs', 'Earned Wages (INR)'],
        rows: workerTotals.map((r) => [
          String(r.staff_code || ''),
          String(r.worker_name || ''),
          String(r.location_name || ''),
          String(r.work_order_number || ''),
          Number(r.present_days || 0),
          Number(r.half_days || 0),
          Number(r.absent_days || 0),
          Number(r.leave_days || 0),
          Number(r.total_worked_days || 0),
          Number(r.total_overtime_hours || 0),
          Number(r.earned_wages || 0),
        ]),
      });
    }
  }

  const filteredEmployees = employees.filter((emp) => {
    const q = empSearch.trim().toLowerCase();
    if (empLocFilter && String(emp.location_id || '') !== empLocFilter) return false;
    if (!q) return true;
    return (
      emp.worker_name.toLowerCase().includes(q) ||
      emp.staff_code.toLowerCase().includes(q) ||
      (emp.device_emp_code || '').toLowerCase().includes(q) ||
      (emp.work_order_number || '').toLowerCase().includes(q) ||
      (emp.location_name || '').toLowerCase().includes(q)
    );
  });

  function toggleEmpSelect(workerId: number) {
    setSelectedEmpIds((prev) => (prev.includes(workerId) ? prev.filter((id) => id !== workerId) : [...prev, workerId]));
  }

  function toggleAllFiltered() {
    const allIds = filteredEmployees.map((e) => e.worker_id);
    const allSelected = allIds.length > 0 && allIds.every((id) => selectedEmpIds.includes(id));
    if (allSelected) {
      setSelectedEmpIds((prev) => prev.filter((id) => !allIds.includes(id)));
    } else {
      setSelectedEmpIds(Array.from(new Set([...selectedEmpIds, ...allIds])));
    }
  }

  const navBtnCls = (active: boolean) =>
    `w-full flex items-center gap-2.5 px-3 py-2 text-xs rounded-md transition-colors text-left ${
      active
        ? 'bg-[#0B4EA2] text-white font-semibold shadow-xs'
        : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900 font-medium'
    }`;

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Attendance Master, Selfie Punch & Reports"
        subtitle="eTimeOffice-style Shift Master, Policy Master, Employee Configuration, Selfie Punch, Auto-Attendance Engine & 7 Exportable Reports."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {onNavigate && (
              <>
                <button type="button" onClick={() => onNavigate('biometric-attendance')} className={secondaryBtnCls}>
                  <Fingerprint className="w-4 h-4 text-[#0B4EA2]" />
                  ZK902 Biometric Sync
                </button>
                <button type="button" onClick={() => onNavigate('attendance')} className={secondaryBtnCls}>
                  <Calendar className="w-4 h-4" />
                  Attendance Register
                </button>
                <button type="button" onClick={() => onNavigate('attendance-approval')} className={primaryBtnCls}>
                  <ShieldCheck className="w-4 h-4" />
                  Attendance Approval
                </button>
              </>
            )}
          </div>
        }
      />

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left eTimeOffice-Style Grouped Menu */}
        <aside className="lg:col-span-3 bg-white border border-slate-200 rounded-lg p-3 space-y-3 lg:sticky lg:top-20">
          {/* Group 1: Master */}
          <div>
            <button
              type="button"
              onClick={() => setOpenGroups((g) => ({ ...g, master: !g.master }))}
              className="w-full flex items-center justify-between px-2 py-1.5 text-xs font-bold text-[#0B4EA2] hover:bg-slate-50 rounded"
            >
              <span className="flex items-center gap-2">
                <SlidersHorizontal className="w-4 h-4" />
                Master
              </span>
              {openGroups.master ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            </button>
            {openGroups.master && (
              <div className="mt-1 pl-2 space-y-0.5">
                <button type="button" onClick={() => setSection('shift-master')} className={navBtnCls(section === 'shift-master')}>
                  <Clock className="w-3.5 h-3.5 shrink-0" />
                  Shift Master
                </button>
                <button type="button" onClick={() => setSection('policy-master')} className={navBtnCls(section === 'policy-master')}>
                  <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                  Policy Master
                </button>
                <button type="button" onClick={() => setSection('employee-master')} className={navBtnCls(section === 'employee-master')}>
                  <Users className="w-3.5 h-3.5 shrink-0" />
                  Employee Master
                </button>
                <button type="button" onClick={() => setSection('employee-config')} className={navBtnCls(section === 'employee-config')}>
                  <Settings2 className="w-3.5 h-3.5 shrink-0" />
                  Employee Configuration
                </button>
              </div>
            )}
          </div>

          <div className="border-t border-slate-100" />

          {/* Group 2: Data */}
          <div>
            <button
              type="button"
              onClick={() => setOpenGroups((g) => ({ ...g, data: !g.data }))}
              className="w-full flex items-center justify-between px-2 py-1.5 text-xs font-bold text-[#0B4EA2] hover:bg-slate-50 rounded"
            >
              <span className="flex items-center gap-2">
                <Database className="w-4 h-4" />
                Data
              </span>
              {openGroups.data ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            </button>
            {openGroups.data && (
              <div className="mt-1 pl-2 space-y-0.5">
                <button type="button" onClick={() => setSection('selfie-punch')} className={navBtnCls(section === 'selfie-punch')}>
                  <Camera className="w-3.5 h-3.5 shrink-0" />
                  Selfie Punch
                </button>
                <button type="button" onClick={() => setSection('auto-attendance')} className={navBtnCls(section === 'auto-attendance')}>
                  <Play className="w-3.5 h-3.5 shrink-0" />
                  Auto-Attendance Run
                </button>
              </div>
            )}
          </div>

          <div className="border-t border-slate-100" />

          {/* Group 3: Leave Approval */}
          <div>
            <button
              type="button"
              onClick={() => onNavigate?.('leave-management')}
              className="w-full flex items-center justify-between px-2 py-2 text-xs font-bold text-slate-800 hover:bg-slate-100 rounded-md transition-colors"
            >
              <span className="flex items-center gap-2">
                <CalendarOff className="w-4 h-4 text-[#0B4EA2]" />
                Leave Approval
              </span>
              <ExternalLink className="w-3.5 h-3.5 text-slate-400" />
            </button>
          </div>

          <div className="border-t border-slate-100" />

          {/* Group 4: Report */}
          <div>
            <button
              type="button"
              onClick={() => setOpenGroups((g) => ({ ...g, report: !g.report }))}
              className="w-full flex items-center justify-between px-2 py-1.5 text-xs font-bold text-[#0B4EA2] hover:bg-slate-50 rounded"
            >
              <span className="flex items-center gap-2">
                <TrendingUp className="w-4 h-4" />
                Report
              </span>
              {openGroups.report ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            </button>
            {openGroups.report && (
              <div className="mt-1 pl-2 space-y-0.5">
                <button type="button" onClick={() => setSection('report-daily')} className={navBtnCls(section === 'report-daily')}>
                  <Calendar className="w-3.5 h-3.5 shrink-0" />
                  Daily Report
                </button>
                <button type="button" onClick={() => setSection('report-monthly')} className={navBtnCls(section === 'report-monthly')}>
                  <CalendarDays className="w-3.5 h-3.5 shrink-0" />
                  Monthly Report
                </button>
                <button type="button" onClick={() => setSection('report-periodic')} className={navBtnCls(section === 'report-periodic')}>
                  <CalendarRange className="w-3.5 h-3.5 shrink-0" />
                  Periodic Report
                </button>
                <button type="button" onClick={() => setSection('report-location')} className={navBtnCls(section === 'report-location')}>
                  <Building2 className="w-3.5 h-3.5 shrink-0" />
                  Location Report
                </button>
                <button type="button" onClick={() => setSection('report-leave')} className={navBtnCls(section === 'report-leave')}>
                  <CalendarOff className="w-3.5 h-3.5 shrink-0" />
                  Leave Report
                </button>
                <button type="button" onClick={() => setSection('report-salary')} className={navBtnCls(section === 'report-salary')}>
                  <Wallet className="w-3.5 h-3.5 shrink-0" />
                  Salary Report
                </button>
                <button type="button" onClick={() => setSection('report-yearly')} className={navBtnCls(section === 'report-yearly')}>
                  <BarChart3 className="w-3.5 h-3.5 shrink-0" />
                  Yearly Report
                </button>
              </div>
            )}
          </div>
        </aside>

        {/* Right Content Workspace */}
        <div className="lg:col-span-9 min-w-0 space-y-5">
          {/* ================= SHIFT MASTER ================= */}
          {section === 'shift-master' && (
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">Shift Master</h2>
                  <p className="text-xs text-slate-500">
                    Define Day, Morning, Evening, and Overnight shifts. Auto-attendance uses each worker’s assigned shift timing &amp; OT threshold.
                  </p>
                </div>
                <button type="button" onClick={openNewShift} className={primaryBtnCls}>
                  <Plus className="w-4 h-4" />
                  Add Shift
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 text-xs font-semibold text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="px-4 py-2.5">Code</th>
                      <th className="px-4 py-2.5">Shift Name</th>
                      <th className="px-4 py-2.5">Timings</th>
                      <th className="px-4 py-2.5">Grace</th>
                      <th className="px-4 py-2.5">Half / Full / OT</th>
                      <th className="px-4 py-2.5">Assigned</th>
                      <th className="px-4 py-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {masterLoading ? (
                      <tr>
                        <td colSpan={7} className="px-4 py-8 text-center text-xs text-slate-500">Loading shifts...</td>
                      </tr>
                    ) : (
                      shifts.map((s) => (
                        <tr key={s.id} className="hover:bg-slate-50/70">
                          <td className="px-4 py-3 font-mono text-xs font-semibold text-[#0B4EA2]">
                            {s.shift_code}
                            {s.is_default === 1 && (
                              <span className="ml-1.5 text-[10px] font-sans px-1.5 py-0.5 rounded bg-blue-50 text-[#0B4EA2] border border-blue-200">
                                Default
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3 font-medium text-slate-900">
                            {s.shift_name}
                            {s.is_overnight === 1 && (
                              <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">
                                Overnight
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3 font-mono text-xs text-slate-800 whitespace-nowrap">
                            {s.start_time} – {s.end_time}
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-600 font-mono">{s.grace_minutes}m</td>
                          <td className="px-4 py-3 text-xs text-slate-700 font-mono whitespace-nowrap">
                            {s.half_day_hours}h / {s.full_day_hours}h / &gt;{s.overtime_after_hours}h
                          </td>
                          <td className="px-4 py-3 text-xs font-mono text-slate-700">{s.assigned_workers ?? 0}</td>
                          <td className="px-4 py-3 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => openEditShift(s)}
                                className="inline-flex items-center gap-1 text-xs font-medium text-[#0B4EA2] hover:underline"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                                Edit
                              </button>
                              <button
                                type="button"
                                onClick={() => void deleteShift(s)}
                                className={dangerBtnCls}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ================= POLICY MASTER ================= */}
          {section === 'policy-master' && (
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">Policy Master</h2>
                  <p className="text-xs text-slate-500">
                    Control late grace, missing punch behavior, weekly off day, overtime eligibility, Selfie GPS requirement, and auto-post state.
                  </p>
                </div>
                <button type="button" onClick={openNewPolicy} className={primaryBtnCls}>
                  <Plus className="w-4 h-4" />
                  Add Policy
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 text-xs font-semibold text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="px-4 py-2.5">Code</th>
                      <th className="px-4 py-2.5">Policy Name</th>
                      <th className="px-4 py-2.5">Grace / Weekly Off</th>
                      <th className="px-4 py-2.5">Missing Punch</th>
                      <th className="px-4 py-2.5">OT &amp; GPS</th>
                      <th className="px-4 py-2.5">Auto-Post</th>
                      <th className="px-4 py-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {masterLoading ? (
                      <tr>
                        <td colSpan={7} className="px-4 py-8 text-center text-xs text-slate-500">Loading policies...</td>
                      </tr>
                    ) : (
                      policies.map((p) => (
                        <tr key={p.id} className="hover:bg-slate-50/70">
                          <td className="px-4 py-3 font-mono text-xs font-semibold text-[#0B4EA2]">
                            {p.policy_code}
                            {p.is_default === 1 && (
                              <span className="ml-1.5 text-[10px] font-sans px-1.5 py-0.5 rounded bg-blue-50 text-[#0B4EA2] border border-blue-200">
                                Default
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3 font-medium text-slate-900">
                            {p.policy_name}
                            <div className="text-[11px] text-slate-500">{p.assigned_workers ?? 0} worker(s) explicitly assigned</div>
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-700">
                            <div>Late Grace: <span className="font-mono">{p.late_grace_minutes}m</span></div>
                            <div className="text-slate-500">Weekly Off: {p.weekly_off_day}</div>
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-700">
                            {p.missing_punch_rule === 'present_review'
                              ? 'Present (Review)'
                              : p.missing_punch_rule === 'absent_review'
                              ? 'Absent (Review)'
                              : 'Half-Day'}
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-700">
                            <div>OT: {p.overtime_enabled ? `Yes (≥${p.min_overtime_minutes}m)` : 'Disabled'}</div>
                            <div className="text-slate-500">Selfie GPS: {p.require_selfie_gps ? 'Mandatory' : 'Optional'}</div>
                          </td>
                          <td className="px-4 py-3">
                            <StatusText status={p.auto_post_status} />
                          </td>
                          <td className="px-4 py-3 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => openEditPolicy(p)}
                                className="inline-flex items-center gap-1 text-xs font-medium text-[#0B4EA2] hover:underline"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                                Edit
                              </button>
                              <button
                                type="button"
                                onClick={() => void deletePolicy(p)}
                                className={dangerBtnCls}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ================= EMPLOYEE MASTER ================= */}
          {section === 'employee-master' && (
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">Employee Master ({filteredEmployees.length})</h2>
                  <p className="text-xs text-slate-500">
                    All existing GK CMS workers with their eTimeOffice Empcode, Site, Work Order, Shift, and Policy (zero duplicates).
                  </p>
                </div>
                {onNavigate && (
                  <button type="button" onClick={() => onNavigate('manpower')} className={secondaryBtnCls}>
                    <Users className="w-4 h-4" />
                    Open Manpower Directory
                  </button>
                )}
              </div>

              <div className="px-5 py-3 bg-slate-50/70 border-b border-slate-200 flex flex-wrap items-center gap-3">
                <div className="relative flex-1 min-w-[220px]">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                  <input
                    type="text"
                    value={empSearch}
                    onChange={(e) => setEmpSearch(e.target.value)}
                    placeholder="Search worker name, staff code, Empcode, Work Order..."
                    className={`${inputCls} pl-9`}
                  />
                </div>
                <select value={empLocFilter} onChange={(e) => setEmpLocFilter(e.target.value)} className={`${inputCls} w-auto min-w-[180px]`}>
                  <option value="">All Locations</option>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>{l.name}</option>
                  ))}
                </select>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 text-xs font-semibold text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="px-4 py-2.5">GK CMS Worker</th>
                      <th className="px-4 py-2.5">Team Office ID &amp; Raw Name</th>
                      <th className="px-4 py-2.5">Site &amp; Work Order</th>
                      <th className="px-4 py-2.5">Effective Shift</th>
                      <th className="px-4 py-2.5">Effective Policy</th>
                      <th className="px-4 py-2.5">Daily Wage</th>
                      <th className="px-4 py-2.5">Status</th>
                      <th className="px-4 py-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredEmployees.map((emp) => (
                      <tr key={emp.worker_id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-2.5">
                          <div className="font-medium text-slate-900">{emp.worker_name}</div>
                          <div className="text-xs font-mono text-slate-500">
                            {emp.staff_code} {emp.designation ? `· ${emp.designation}` : ''}
                          </div>
                        </td>
                        <td className="px-4 py-2.5 text-xs text-slate-800">
                          {emp.device_emp_code ? (
                            <div className="space-y-0.5">
                              <span className="font-mono px-2 py-0.5 rounded bg-blue-50 text-[#0B4EA2] border border-blue-200 inline-block">
                                {emp.device_emp_code}
                              </span>
                              {emp.original_machine_name && (
                                <div className="text-[11px] text-slate-500">
                                  Machine: <span className="text-slate-700">{emp.original_machine_name}</span>
                                </div>
                              )}
                            </div>
                          ) : (
                            <span className="text-slate-400">Unmapped</span>
                          )}
                        </td>
                        <td className="px-4 py-2.5 text-xs text-slate-700">
                          <div>{emp.location_name || '—'}</div>
                          {emp.work_order_number && <div className="font-mono text-slate-500">{emp.work_order_number}</div>}
                        </td>
                        <td className="px-4 py-2.5 text-xs text-slate-700">{emp.effective_shift_name}</td>
                        <td className="px-4 py-2.5 text-xs text-slate-700">{emp.effective_policy_name}</td>
                        <td className="px-4 py-2.5 font-mono text-xs text-slate-800">{formatINR(emp.daily_wage)}</td>
                        <td className="px-4 py-2.5">
                          <StatusText status={emp.is_active ? 'Active' : 'Inactive'} />
                        </td>
                        <td className="px-4 py-2.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-2.5">
                            <button
                              type="button"
                              onClick={() =>
                                openRenameWorkerModal({
                                  worker_id: emp.worker_id,
                                  worker_name: emp.worker_name,
                                  staff_code: emp.staff_code,
                                  device_emp_code: emp.device_emp_code || '',
                                  original_machine_name: emp.original_machine_name || '',
                                })
                              }
                              className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-[#0B4EA2]"
                            >
                              <Pencil className="w-3 h-3" />
                              Rename
                            </button>
                            <button
                              type="button"
                              onClick={() => openEmployeeConfig(emp)}
                              className="text-xs font-medium text-[#0B4EA2] hover:underline"
                            >
                              Configure
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ================= EMPLOYEE CONFIGURATION (SINGLE + BULK) ================= */}
          {section === 'employee-config' && (
            <div className="space-y-4">
              {/* Bulk Assign Toolbar */}
              <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900">Bulk Employee Configuration</h2>
                    <p className="text-xs text-slate-500">
                      Tick employees below and assign Shift, Policy, Weekly Off, Selfie Punch, or OT in one click.
                    </p>
                  </div>
                  <span className="text-xs font-semibold text-[#0B4EA2]">
                    {selectedEmpIds.length} employee(s) selected
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
                  <div>
                    <label className={labelCls}>Assign Shift</label>
                    <select value={bulkShiftId} onChange={(e) => setBulkShiftId(e.target.value)} className={inputCls}>
                      <option value="">(Keep current)</option>
                      {shifts.map((s) => (
                        <option key={s.id} value={s.id}>{s.shift_code} — {s.start_time}–{s.end_time}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className={labelCls}>Assign Policy</label>
                    <select value={bulkPolicyId} onChange={(e) => setBulkPolicyId(e.target.value)} className={inputCls}>
                      <option value="">(Keep current)</option>
                      {policies.map((p) => (
                        <option key={p.id} value={p.id}>{p.policy_code} — {p.policy_name}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className={labelCls}>Weekly Off</label>
                    <select value={bulkWeeklyOff} onChange={(e) => setBulkWeeklyOff(e.target.value)} className={inputCls}>
                      <option value="">(Use Policy)</option>
                      {WEEK_DAYS.map((d) => (
                        <option key={d} value={d}>{d}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className={labelCls}>Selfie Punch</label>
                    <select value={bulkSelfie} onChange={(e) => setBulkSelfie(e.target.value as 'unchanged' | 'yes' | 'no')} className={inputCls}>
                      <option value="unchanged">(Keep)</option>
                      <option value="yes">Enable</option>
                      <option value="no">Disable</option>
                    </select>
                  </div>
                  <div>
                    <label className={labelCls}>Overtime</label>
                    <select value={bulkOt} onChange={(e) => setBulkOt(e.target.value as 'unchanged' | 'yes' | 'no')} className={inputCls}>
                      <option value="unchanged">(Keep)</option>
                      <option value="yes">Allow</option>
                      <option value="no">Disallow</option>
                    </select>
                  </div>
                  <div>
                    <button
                      type="button"
                      disabled={bulkSaving || selectedEmpIds.length === 0}
                      onClick={applyBulkConfig}
                      className={`${primaryBtnCls} w-full`}
                    >
                      {bulkSaving ? 'Applying...' : 'Apply to Selected'}
                    </button>
                  </div>
                </div>
              </div>

              {/* Employee Configuration Table */}
              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-5 py-3 bg-slate-50/70 border-b border-slate-200 flex flex-wrap items-center gap-3">
                  <div className="relative flex-1 min-w-[220px]">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                    <input
                      type="text"
                      value={empSearch}
                      onChange={(e) => setEmpSearch(e.target.value)}
                      placeholder="Filter employees by name, code, WO..."
                      className={`${inputCls} pl-9`}
                    />
                  </div>
                  <select value={empLocFilter} onChange={(e) => setEmpLocFilter(e.target.value)} className={`${inputCls} w-auto min-w-[180px]`}>
                    <option value="">All Locations</option>
                    {locations.map((l) => (
                      <option key={l.id} value={l.id}>{l.name}</option>
                    ))}
                  </select>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-sm text-left">
                    <thead className="bg-slate-50 text-xs font-semibold text-slate-600 border-b border-slate-200">
                      <tr>
                        <th className="px-3 py-2.5 w-10">
                          <button type="button" onClick={toggleAllFiltered} className="text-slate-600 hover:text-[#0B4EA2]" aria-label="Select all">
                            {filteredEmployees.length > 0 && filteredEmployees.every((e) => selectedEmpIds.includes(e.worker_id)) ? (
                              <CheckSquare className="w-4 h-4 text-[#0B4EA2]" />
                            ) : (
                              <Square className="w-4 h-4" />
                            )}
                          </button>
                        </th>
                        <th className="px-4 py-2.5">Employee</th>
                        <th className="px-4 py-2.5">Shift</th>
                        <th className="px-4 py-2.5">Policy</th>
                        <th className="px-4 py-2.5">Modes Enabled</th>
                        <th className="px-4 py-2.5">Weekly Off</th>
                        <th className="px-4 py-2.5 text-right">Edit</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredEmployees.map((emp) => {
                        const checked = selectedEmpIds.includes(emp.worker_id);
                        return (
                          <tr key={emp.worker_id} className={checked ? 'bg-blue-50/40' : 'hover:bg-slate-50/70'}>
                            <td className="px-3 py-2.5">
                              <button type="button" onClick={() => toggleEmpSelect(emp.worker_id)} className="text-slate-600 hover:text-[#0B4EA2]">
                                {checked ? <CheckSquare className="w-4 h-4 text-[#0B4EA2]" /> : <Square className="w-4 h-4" />}
                              </button>
                            </td>
                            <td className="px-4 py-2.5">
                              <div className="font-medium text-slate-900">{emp.worker_name}</div>
                              <div className="text-xs font-mono text-slate-500">
                                {emp.staff_code} {emp.device_emp_code ? `· Bio: ${emp.device_emp_code}` : ''}
                              </div>
                            </td>
                            <td className="px-4 py-2.5 text-xs text-slate-800">{emp.effective_shift_name}</td>
                            <td className="px-4 py-2.5 text-xs text-slate-800">{emp.effective_policy_name}</td>
                            <td className="px-4 py-2.5 text-xs text-slate-600">
                              {[
                                emp.biometric_enabled ? 'Biometric' : null,
                                emp.selfie_punch_enabled ? 'Selfie' : null,
                                emp.overtime_allowed ? 'OT' : null,
                                emp.auto_attendance_enabled ? 'Auto' : null,
                              ]
                                .filter(Boolean)
                                .join(' · ') || 'Manual Only'}
                            </td>
                            <td className="px-4 py-2.5 text-xs text-slate-700">{emp.weekly_off_day || 'Policy Default'}</td>
                            <td className="px-4 py-2.5 text-right">
                              <button
                                type="button"
                                onClick={() => openEmployeeConfig(emp)}
                                className="inline-flex items-center gap-1 text-xs font-medium text-[#0B4EA2] hover:underline"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                                Edit
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* ================= DATA -> SELFIE PUNCH ================= */}
          {section === 'selfie-punch' && <SelfiePunchModule user={user} embedded />}

          {/* ================= DATA -> AUTO-ATTENDANCE ENGINE ================= */}
          {section === 'auto-attendance' && (
            <div className="space-y-5">
              {/* Team Office (eTimeOffice) ZK902 Punching Machine Feed Card */}
              <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Fingerprint className="w-4 h-4 text-[#0B4EA2]" />
                      <h2 className="text-base font-semibold text-slate-900">
                        Team Office (eTimeOffice) Punching Machine Feed
                      </h2>
                      <span
                        className={`text-[11px] font-semibold px-2 py-0.5 rounded border ${
                          bioStatus?.config.connection_status === 'connected'
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                            : bioStatus?.config.connection_status === 'error'
                            ? 'bg-red-50 text-red-700 border-red-200'
                            : 'bg-amber-50 text-amber-800 border-amber-200'
                        }`}
                      >
                        {bioStatus?.config.connection_status === 'connected'
                          ? 'Cloud API Connected'
                          : bioStatus?.config.connection_status === 'error'
                          ? 'Sync Error'
                          : bioStatus?.config.credentials_complete
                          ? 'Credentials Saved (Ready)'
                          : 'API Credentials Needed'}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500">
                      Device: <span className="font-mono text-slate-700">{bioStatus?.config.device_model || 'ZK902'} #{bioStatus?.config.device_number || '1'}</span>
                      {' · '}SN: <span className="font-mono text-slate-700">{bioStatus?.config.device_serial || 'A250903816'}</span>
                      {' · '}Local Ref: <span className="font-mono text-slate-700">{bioStatus?.config.local_ip || '192.168.001.224'}:{bioStatus?.config.local_port || 5005}</span>
                      {bioStatus?.config.auto_sync_enabled
                        ? ` · Auto-Sync: Every ${bioStatus.config.sync_interval_minutes} min`
                        : ' · Auto-Sync: Manual'}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={bioSyncing}
                      onClick={() => void handleSyncTeamOfficeMachine()}
                      className={primaryBtnCls}
                    >
                      <RefreshCw className={`w-4 h-4 ${bioSyncing ? 'animate-spin' : ''}`} />
                      {bioSyncing ? 'Syncing Machine...' : 'Sync Team Office Machine'}
                    </button>
                    {onNavigate && (
                      <button
                        type="button"
                        onClick={() => onNavigate('biometric-attendance')}
                        className={secondaryBtnCls}
                      >
                        <Settings2 className="w-4 h-4" />
                        API Setup / Excel Import
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                  <StatCell
                    label="Last Machine Sync"
                    value={bioStatus?.config.last_sync_at ? bioStatus.config.last_sync_at.slice(0, 16).replace('T', ' ') : 'Not synced yet'}
                  />
                  <StatCell
                    label="Machine Punches Stored"
                    value={bioStatus?.stats.total_raw_punches ?? 0}
                  />
                  <StatCell
                    label="Mapped Employees"
                    value={bioStatus?.stats.mapped_employees ?? 0}
                    tone="positive"
                  />
                  <StatCell
                    label="Unmapped Empcodes"
                    value={bioStatus?.stats.unmapped_emp_codes ?? 0}
                    tone={(bioStatus?.stats.unmapped_emp_codes ?? 0) > 0 ? 'warning' : 'default'}
                  />
                </div>

                {bioStatus && !bioStatus.config.credentials_complete && (
                  <div className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-md px-3.5 py-2.5 leading-relaxed">
                    <strong>One-Time Setup Required for Live Automatic Sync:</strong> Cloud-hosted GK CMS cannot connect directly to your local machine IP ({bioStatus.config.local_ip}:{bioStatus.config.local_port}). Open <strong>API Setup / Excel Import</strong> to enter your eTimeOffice <strong>Corporate ID</strong>, <strong>API Username</strong>, and <strong>API Password</strong> (so punches from ZK902 SN {bioStatus.config.device_serial} pull automatically via eTimeOffice Cloud API), or upload the Team Office Excel/CSV attendance export directly. Every synced or imported punch automatically uses each employee’s Shift Master, Policy Master, and Employee Configuration and populates all 7 reports.
                  </div>
                )}
              </div>

              <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">Run Automatic Attendance Calculation</h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Combines Team Office ZK902 Biometric Punches + Selfie Punches for every active employee using their own Shift Master, Policy Master, Overnight pairing, Overtime threshold, and Weekly Off rule. Already Approved attendance rows are never overwritten.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
                  <div>
                    <label className={labelCls}>From Date</label>
                    <input type="date" value={autoFromDate} onChange={(e) => setAutoFromDate(e.target.value)} className={inputCls} />
                  </div>
                  <div>
                    <label className={labelCls}>To Date</label>
                    <input type="date" value={autoToDate} onChange={(e) => setAutoToDate(e.target.value)} className={inputCls} />
                  </div>
                  <div>
                    <button
                      type="button"
                      disabled={autoRunning}
                      onClick={handleRunAutoAttendance}
                      className={`${primaryBtnCls} w-full`}
                    >
                      <Play className="w-4 h-4" />
                      {autoRunning ? 'Calculating...' : 'Run Auto-Attendance Now'}
                    </button>
                  </div>
                </div>

                <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoIncludeWO}
                    onChange={(e) => setAutoIncludeWO(e.target.checked)}
                    className="rounded border-slate-300 text-[#0B4EA2]"
                  />
                  Automatically mark Weekly Off days (e.g., Sunday) where no punch or existing attendance exists
                </label>
              </div>

              {autoSummary && (
                <>
                  <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
                    <StatCell label="Workers Processed" value={autoSummary.processed_workers} />
                    <StatCell label="Punch Days Calculated" value={autoSummary.calculated_days} />
                    <StatCell label="Posted to Register" value={autoSummary.posted_attendance} tone="positive" />
                    <StatCell label="Weekly Off Marked" value={autoSummary.weekly_off_marked} />
                    <StatCell label="Approved Protected" value={autoSummary.skipped_approved} tone="warning" />
                  </div>

                  <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                    <div className="px-5 py-3 border-b border-slate-200 flex items-center justify-between">
                      <h3 className="text-sm font-semibold text-slate-900">
                        Auto-Calculated Attendance Output ({autoSummary.results.length})
                      </h3>
                      {onNavigate && (
                        <button type="button" onClick={() => onNavigate('attendance-approval')} className="text-xs font-medium text-[#0B4EA2] hover:underline">
                          Go to Admin Approval →
                        </button>
                      )}
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm text-left">
                        <thead className="bg-slate-50 text-xs font-semibold text-slate-600 border-b border-slate-200">
                          <tr>
                            <th className="px-4 py-2.5">Date</th>
                            <th className="px-4 py-2.5">Worker</th>
                            <th className="px-4 py-2.5">Shift</th>
                            <th className="px-4 py-2.5">Source</th>
                            <th className="px-4 py-2.5">In / Out</th>
                            <th className="px-4 py-2.5">Hrs / OT</th>
                            <th className="px-4 py-2.5">Late</th>
                            <th className="px-4 py-2.5">Status</th>
                            <th className="px-4 py-2.5">Approval</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {autoSummary.results.length === 0 ? (
                            <tr>
                              <td colSpan={9} className="px-4 py-8 text-center text-xs text-slate-500">
                                No biometric or selfie punches found in {autoFromDate} to {autoToDate}.
                              </td>
                            </tr>
                          ) : (
                            autoSummary.results.map((r, i) => (
                              <tr key={`${r.worker_id}-${r.attendance_date}-${i}`} className="hover:bg-slate-50/70">
                                <td className="px-4 py-2 font-mono text-xs">{r.attendance_date}</td>
                                <td className="px-4 py-2 font-medium text-slate-900">{r.worker_name}</td>
                                <td className="px-4 py-2 text-xs text-slate-600">{r.shift_name}</td>
                                <td className="px-4 py-2 text-xs text-slate-700">{r.source}</td>
                                <td className="px-4 py-2 font-mono text-xs whitespace-nowrap">
                                  {r.first_in || '—'} / {r.last_out || '—'} ({r.total_punches}p)
                                </td>
                                <td className="px-4 py-2 font-mono text-xs">
                                  {r.working_hours}h {r.overtime_hours > 0 ? `+ ${r.overtime_hours}h OT` : ''}
                                </td>
                                <td className="px-4 py-2 font-mono text-xs text-amber-700">
                                  {r.late_minutes > 0 ? `${r.late_minutes}m` : '—'}
                                </td>
                                <td className="px-4 py-2"><StatusText status={r.status} /></td>
                                <td className="px-4 py-2 text-xs">
                                  {r.skipped_approved ? (
                                    <span className="text-emerald-700 font-semibold">Approved (Locked)</span>
                                  ) : (
                                    <StatusText status={r.approval_status} />
                                  )}
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {/* ================= REPORTS (ALL 7 REPORTS) ================= */}
          {section.startsWith('report-') && (
            <div className="space-y-5">
              {/* Report Filter Bar */}
              <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-semibold text-slate-900">
                      {section === 'report-daily' && 'Daily Attendance Report'}
                      {section === 'report-monthly' && 'Monthly Attendance Report'}
                      {section === 'report-periodic' && 'Periodic Attendance Report'}
                      {section === 'report-location' && 'Location & Work Order Attendance Report'}
                      {section === 'report-leave' && 'Leave Report'}
                      {section === 'report-salary' && 'Salary & Attendance Wage Report'}
                      {section === 'report-yearly' && 'Yearly Attendance Report'}
                    </h2>
                    <p className="text-xs text-slate-500">
                      Live data directly from Team Office ZK902 Biometric Punches, Selfie Punches, Attendance Register, Leave Requests, and Wage Ledger.
                    </p>
                  </div>
                  <ReportExportMenu
                    onExport={exportCurrentReport}
                    disabled={!reportData || reportLoading}
                    variant="brand"
                    label="Export PDF / Excel / CSV"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
                  {section === 'report-daily' && (
                    <div>
                      <label className={labelCls}>Date</label>
                      <input type="date" value={repDate} onChange={(e) => setRepDate(e.target.value)} className={inputCls} />
                    </div>
                  )}

                  {(section === 'report-monthly' || section === 'report-salary') && (
                    <div>
                      <label className={labelCls}>Month</label>
                      <input type="month" value={repMonth} onChange={(e) => setRepMonth(e.target.value)} className={inputCls} />
                    </div>
                  )}

                  {(section === 'report-periodic' || section === 'report-location' || section === 'report-leave') && (
                    <>
                      <div>
                        <label className={labelCls}>From Date</label>
                        <input type="date" value={repFromDate} onChange={(e) => setRepFromDate(e.target.value)} className={inputCls} />
                      </div>
                      <div>
                        <label className={labelCls}>To Date</label>
                        <input type="date" value={repToDate} onChange={(e) => setRepToDate(e.target.value)} className={inputCls} />
                      </div>
                    </>
                  )}

                  {section === 'report-yearly' && (
                    <div>
                      <label className={labelCls}>Year</label>
                      <input
                        type="number"
                        min={2020}
                        max={2035}
                        value={repYear}
                        onChange={(e) => setRepYear(e.target.value)}
                        className={inputCls}
                      />
                    </div>
                  )}

                  {section === 'report-leave' && (
                    <div>
                      <label className={labelCls}>Leave Status</label>
                      <select value={repLeaveStatus} onChange={(e) => setRepLeaveStatus(e.target.value)} className={inputCls}>
                        <option value="">All Statuses</option>
                        <option value="Pending">Pending</option>
                        <option value="Approved">Approved</option>
                        <option value="Rejected">Rejected</option>
                        <option value="Cancelled">Cancelled</option>
                      </select>
                    </div>
                  )}

                  {!['report-location', 'report-leave'].includes(section) && (
                    <div>
                      <label className={labelCls}>Location</label>
                      <select value={repLocId} onChange={(e) => setRepLocId(e.target.value)} className={inputCls}>
                        <option value="">All Locations</option>
                        {locations.map((l) => (
                          <option key={l.id} value={l.id}>{l.name}</option>
                        ))}
                      </select>
                    </div>
                  )}

                  {['report-daily', 'report-monthly', 'report-periodic', 'report-salary'].includes(section) && (
                    <div>
                      <label className={labelCls}>Work Order</label>
                      <select value={repContractId} onChange={(e) => setRepContractId(e.target.value)} className={inputCls}>
                        <option value="">All Work Orders</option>
                        {contracts.map((c) => (
                          <option key={c.id} value={c.id}>{c.work_order_number}</option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div>
                    <button type="button" onClick={() => void loadActiveReport(section)} className={`${primaryBtnCls} w-full`}>
                      <RefreshCw className={`w-4 h-4 ${reportLoading ? 'animate-spin' : ''}`} />
                      Load Report
                    </button>
                  </div>
                </div>
              </div>

              {/* 1. COMBINED DAILY REPORT VIEW (Machine Data + Current App Data + Combined Report) */}
              {section === 'report-daily' && reportData && (() => {
                const totals = (reportData.totals as Record<string, number>) || {};
                const rows = (reportData.rows as Array<Record<string, unknown>>) || [];
                const srvStatus = (reportData.machine_server_status as {
                  configured?: boolean;
                  last_sync_at?: string;
                  last_sync_status?: string;
                  last_sync_message?: string;
                  unavailable?: boolean;
                  imported_punches_for_date?: number;
                }) || {};
                const selectableMachineKeys = rows
                  .filter((r) => r.record_origin === 'machine')
                  .map((r) => String(r.row_key));
                const allSelected =
                  selectableMachineKeys.length > 0 &&
                  selectableMachineKeys.every((k) => repSelectedRowKeys.includes(k));

                return (
                  <div className="space-y-4">
                    {/* Non-Destructive Team Office Server Status Alert */}
                    {srvStatus.unavailable && (
                      <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-300 text-xs text-amber-950 flex items-start gap-2.5">
                        <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                        <div>
                          <div className="font-semibold">
                            Team Office Server Temporarily Unavailable — Previously Imported Data Preserved
                          </div>
                          <div className="text-amber-900 mt-0.5">
                            Last sync error: {srvStatus.last_sync_message || 'Unable to reach eTimeOffice API'}. All previously imported machine records ({srvStatus.imported_punches_for_date ?? 0} punches for {repDate}) and Current App attendance records remain intact.
                          </div>
                        </div>
                      </div>
                    )}

                    {/* View Switcher Tabs + Extended Daily Filters */}
                    <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-1">
                          {(
                            [
                              { id: 'combined', label: `Combined Report (${totals.combined_count ?? rows.length})` },
                              { id: 'machine', label: `Machine Data (${totals.machine_count ?? 0})` },
                              { id: 'app', label: `Current App Data (${totals.app_count ?? 0})` },
                            ] as const
                          ).map((tabOpt) => (
                            <button
                              key={tabOpt.id}
                              type="button"
                              onClick={() => {
                                setRepDailyView(tabOpt.id);
                                void loadActiveReport('report-daily', tabOpt.id);
                              }}
                              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
                                repDailyView === tabOpt.id
                                  ? 'bg-[#0B4EA2] text-white shadow-xs'
                                  : 'text-slate-600 hover:text-slate-900'
                              }`}
                            >
                              {tabOpt.label}
                            </button>
                          ))}
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setAdminPunchTarget({ attendance_date: repDate });
                              setAdminPunchOpen(true);
                            }}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-[#0B4EA2] text-white hover:bg-[#083B7D] transition-colors"
                          >
                            <Clock className="w-3.5 h-3.5" />
                            Admin Manual Punch
                          </button>
                          {onNavigate && (
                            <button
                              type="button"
                              onClick={() => onNavigate('biometric')}
                              className="inline-flex items-center gap-1.5 text-xs font-medium text-[#0B4EA2] hover:underline"
                            >
                              <Link2 className="w-3.5 h-3.5" />
                              Open Worker Mapping &amp; Audit
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
                        <div>
                          <label className={labelCls}>Worker / Machine Name / ID</label>
                          <input
                            type="text"
                            value={repWorkerSearch}
                            onChange={(e) => setRepWorkerSearch(e.target.value)}
                            placeholder="Search name, raw machine name, Empcode..."
                            className={inputCls}
                          />
                        </div>
                        <div>
                          <label className={labelCls}>Source</label>
                          <select value={repSourceFilter} onChange={(e) => setRepSourceFilter(e.target.value)} className={inputCls}>
                            <option value="all">All Sources</option>
                            <option value="machine">Team Office Machine</option>
                            <option value="app_manual">Current App (Manual)</option>
                            <option value="app_selfie">Current App (Selfie)</option>
                            <option value="app_biometric">Current App (Biometric Sync)</option>
                            <option value="not_marked">Not Marked</option>
                          </select>
                        </div>
                        <div>
                          <label className={labelCls}>Attendance Status</label>
                          <select value={repStatusFilter} onChange={(e) => setRepStatusFilter(e.target.value)} className={inputCls}>
                            <option value="all">All Statuses</option>
                            <option value="Present">Present</option>
                            <option value="Half-Day">Half-Day</option>
                            <option value="Absent">Absent</option>
                            <option value="Leave">Leave</option>
                            <option value="Weekly Off">Weekly Off</option>
                            <option value="Not Marked">Not Marked</option>
                          </select>
                        </div>
                        <div>
                          <label className={labelCls}>Discrepancies / Flags</label>
                          <select value={repIssueFilter} onChange={(e) => setRepIssueFilter(e.target.value)} className={inputCls}>
                            <option value="all">All Records</option>
                            <option value="any_issue">Any Discrepancy</option>
                            <option value="missing_punch">Missing Punch</option>
                            <option value="unmatched">Unmatched Worker</option>
                            <option value="conflict">Conflicting Attendance</option>
                            <option value="duplicate">Duplicate Record</option>
                            <option value="unassigned">Unassigned Work Order</option>
                          </select>
                        </div>
                      </div>
                    </div>

                    {/* Deduplicated Summary Stats */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3">
                      <StatCell label="Unique Workers" value={Number(totals.total_workers || 0)} />
                      <StatCell label="Present" value={Number(totals.present || 0)} tone="positive" />
                      <StatCell
                        label="Half-Day / Late"
                        value={`${Number(totals.half_day || 0)} / ${Number(totals.late_count || 0)}`}
                        tone="warning"
                      />
                      <StatCell
                        label="Absent / Leave"
                        value={`${Number(totals.absent || 0)} / ${Number(totals.leave || 0)}`}
                        tone="danger"
                      />
                      <StatCell
                        label="Missing / Unmatched"
                        value={`${Number(totals.missing_punch_count || 0)} / ${Number(totals.unmatched_count || 0)}`}
                        tone={Number(totals.missing_punch_count || 0) + Number(totals.unmatched_count || 0) > 0 ? 'warning' : 'default'}
                      />
                      <StatCell
                        label="Conflicts / Dups"
                        value={`${Number(totals.conflict_count || 0)} / ${Number(totals.duplicate_count || 0)}`}
                        tone={Number(totals.conflict_count || 0) + Number(totals.duplicate_count || 0) > 0 ? 'danger' : 'default'}
                      />
                    </div>

                    {/* Bulk Work Order & Location Assignment Bar for Selected Machine Records */}
                    {repSelectedRowKeys.length > 0 && (
                      <div className="bg-blue-50 border border-blue-200 rounded-lg p-3.5 flex flex-wrap items-end gap-3">
                        <div className="text-xs font-semibold text-[#0B4EA2] mr-auto">
                          {repSelectedRowKeys.length} Team Office machine record(s) selected for {repDate}
                        </div>
                        <div className="min-w-[180px]">
                          <label className="block text-[11px] font-semibold text-slate-700 mb-1">Assign Work Order</label>
                          <select
                            value={repBulkContractId}
                            onChange={(e) => setRepBulkContractId(e.target.value)}
                            className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded"
                          >
                            <option value="">— Select Work Order —</option>
                            {contracts.map((c) => (
                              <option key={c.id} value={c.id}>{c.work_order_number}</option>
                            ))}
                          </select>
                        </div>
                        <div className="min-w-[160px]">
                          <label className="block text-[11px] font-semibold text-slate-700 mb-1">Assign Location</label>
                          <select
                            value={repBulkLocationId}
                            onChange={(e) => setRepBulkLocationId(e.target.value)}
                            className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded"
                          >
                            <option value="">— Use WO / Select Site —</option>
                            {locations.map((l) => (
                              <option key={l.id} value={l.id}>{l.name}</option>
                            ))}
                          </select>
                        </div>
                        <button
                          type="button"
                          disabled={repAssignSaving}
                          onClick={() => void handleBulkDailyMachineAssign()}
                          className="px-3.5 py-1.5 text-xs font-semibold text-white bg-[#0B4EA2] hover:bg-[#093E82] rounded disabled:opacity-50"
                        >
                          {repAssignSaving ? 'Assigning...' : 'Apply Bulk Assignment'}
                        </button>
                      </div>
                    )}

                    {/* Combined Daily Report Table */}
                    <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                      <div className="overflow-x-auto">
                        <table className="w-full text-sm text-left">
                          <thead className="bg-slate-50 text-xs font-semibold text-slate-600 border-b border-slate-200">
                            <tr>
                              <th className="px-3 py-2.5 w-8">
                                {selectableMachineKeys.length > 0 && (
                                  <input
                                    type="checkbox"
                                    checked={allSelected}
                                    onChange={(e) =>
                                      setRepSelectedRowKeys(e.target.checked ? selectableMachineKeys : [])
                                    }
                                    aria-label="Select all machine rows"
                                  />
                                )}
                              </th>
                              <th className="px-3 py-2.5">Worker &amp; Original Machine Name</th>
                              <th className="px-3 py-2.5">Work Order &amp; Location</th>
                              <th className="px-3 py-2.5">Punch In / Out</th>
                              <th className="px-3 py-2.5">Working Hrs</th>
                              <th className="px-3 py-2.5">Status</th>
                              <th className="px-3 py-2.5">Source</th>
                              <th className="px-3 py-2.5">Flags / Actions</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {rows.length === 0 ? (
                              <tr>
                                <td colSpan={8} className="px-4 py-8 text-center text-xs text-slate-500">
                                  No attendance records matched the selected date and filters.
                                </td>
                              </tr>
                            ) : (
                              rows.map((r) => {
                                const rowKey = String(r.row_key || `${r.record_origin}-${r.worker_id}-${r.device_emp_code}`);
                                const isMachine = r.record_origin === 'machine';
                                const isSelected = repSelectedRowKeys.includes(rowKey);
                                const reasons = (r.discrepancy_reasons as string[]) || [];
                                const workHrs = r.working_hours as number | null | undefined;
                                return (
                                  <tr
                                    key={rowKey}
                                    className={
                                      r.is_conflicting_attendance
                                        ? 'bg-red-50/40 hover:bg-red-50/70'
                                        : r.is_unmatched_worker || r.is_missing_punch
                                          ? 'bg-amber-50/35 hover:bg-amber-50/60'
                                          : 'hover:bg-slate-50/70'
                                    }
                                  >
                                    <td className="px-3 py-2.5 align-top">
                                      {isMachine ? (
                                        <input
                                          type="checkbox"
                                          checked={isSelected}
                                          onChange={(e) =>
                                            setRepSelectedRowKeys((prev) =>
                                              e.target.checked ? [...prev, rowKey] : prev.filter((k) => k !== rowKey)
                                            )
                                          }
                                        />
                                      ) : null}
                                    </td>
                                    <td className="px-3 py-2.5 align-top">
                                      <div className="font-medium text-slate-900">{String(r.worker_name || '—')}</div>
                                      <div className="text-[11px] font-mono text-slate-500">
                                        {r.staff_code ? String(r.staff_code) : r.worker_id ? `Worker #${r.worker_id}` : 'Unmatched ID'}
                                        {Boolean(r.device_emp_code) && ` · Emp: ${String(r.device_emp_code)}`}
                                      </div>
                                      {Boolean(r.original_machine_name) && (
                                        <div className="text-[11px] text-slate-500 mt-0.5">
                                          Machine Name: <span className="text-slate-700 font-medium">{String(r.original_machine_name)}</span>
                                        </div>
                                      )}
                                    </td>
                                    <td className="px-3 py-2.5 align-top text-xs">
                                      {isMachine ? (
                                        <div className="space-y-1 min-w-[180px]">
                                          <select
                                            disabled={repAssignSaving}
                                            value={r.contract_id ? String(r.contract_id) : ''}
                                            onChange={(e) => {
                                              const cid = e.target.value ? Number(e.target.value) : null;
                                              void handleInlineDailyMachineAssign(
                                                r,
                                                cid,
                                                r.location_id ? Number(r.location_id) : null
                                              );
                                            }}
                                            className="w-full px-2 py-1 text-[11px] bg-white border border-slate-300 rounded"
                                            title="Assign Work Order for this date"
                                          >
                                            <option value="">— Unassigned WO —</option>
                                            {contracts.map((c) => (
                                              <option key={c.id} value={c.id}>{c.work_order_number}</option>
                                            ))}
                                          </select>
                                          <select
                                            disabled={repAssignSaving}
                                            value={r.location_id ? String(r.location_id) : ''}
                                            onChange={(e) => {
                                              const lid = e.target.value ? Number(e.target.value) : null;
                                              void handleInlineDailyMachineAssign(
                                                r,
                                                r.contract_id ? Number(r.contract_id) : null,
                                                lid
                                              );
                                            }}
                                            className="w-full px-2 py-1 text-[11px] bg-white border border-slate-300 rounded"
                                            title="Assign Location for this date"
                                          >
                                            <option value="">— Unassigned Site —</option>
                                            {locations.map((l) => (
                                              <option key={l.id} value={l.id}>{l.name}</option>
                                            ))}
                                          </select>
                                        </div>
                                      ) : (
                                        <div className="text-slate-600">
                                          <div>{String(r.location_name || '—')}</div>
                                          {Boolean(r.work_order_number) && (
                                            <div className="font-mono text-slate-500">{String(r.work_order_number)}</div>
                                          )}
                                        </div>
                                      )}
                                    </td>
                                    <td className="px-3 py-2.5 align-top font-mono text-xs whitespace-nowrap">
                                      <div>
                                        {String(r.first_in || '—')} / {String(r.last_out || '—')}
                                      </div>
                                      <div className="text-[10px] text-slate-400 font-sans">
                                        {Number(r.total_punches || 0)} punch{Number(r.total_punches || 0) === 1 ? '' : 'es'}
                                        {Number(r.late_minutes || 0) > 0 ? ` · Late ${Number(r.late_minutes)}m` : ''}
                                      </div>
                                    </td>
                                    <td className="px-3 py-2.5 align-top font-mono text-xs whitespace-nowrap">
                                      {workHrs === null || workHrs === undefined ? (
                                        <span className="text-amber-700 font-sans text-[11px]">— (Incomplete)</span>
                                      ) : (
                                        <>
                                          {workHrs}h
                                          {Number(r.overtime_hours || 0) > 0 ? ` + ${Number(r.overtime_hours)}h OT` : ''}
                                        </>
                                      )}
                                    </td>
                                    <td className="px-3 py-2.5 align-top">
                                      <StatusText status={String(r.status)} />
                                    </td>
                                    <td className="px-3 py-2.5 align-top text-xs whitespace-nowrap">
                                      <span
                                        className={`inline-block px-2 py-0.5 rounded text-[11px] font-medium ${
                                          isMachine
                                            ? 'bg-blue-50 text-[#0B4EA2] border border-blue-200'
                                            : 'bg-slate-100 text-slate-700 border border-slate-200'
                                        }`}
                                      >
                                        {String(r.source_label || r.attendance_source)}
                                      </span>
                                    </td>
                                    <td className="px-3 py-2.5 align-top text-xs space-y-1">
                                      <div className="flex flex-wrap gap-1">
                                        {Boolean(r.is_missing_punch) && (
                                          <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-amber-100 text-amber-900 rounded">
                                            Missing Punch
                                          </span>
                                        )}
                                        {Boolean(r.has_admin_manual_punch) && (
                                          <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-blue-100 text-[#0B4EA2] rounded">
                                            Admin Punch
                                          </span>
                                        )}
                                        {Boolean(r.is_unmatched_worker) && (
                                          <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-orange-100 text-orange-900 rounded">
                                            Unmatched
                                          </span>
                                        )}
                                        {Boolean(r.is_conflicting_attendance) && (
                                          <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-red-100 text-red-800 rounded">
                                            Conflict
                                          </span>
                                        )}
                                        {Boolean(r.is_duplicate_record) && (
                                          <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-purple-100 text-purple-900 rounded">
                                            Duplicate
                                          </span>
                                        )}
                                      </div>
                                      {reasons.length > 0 && (
                                        <div className="text-[10px] text-slate-600 max-w-[220px] leading-snug">
                                          {reasons[0]}
                                        </div>
                                      )}
                                      <div className="flex flex-wrap items-center gap-2 pt-0.5">
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setAdminPunchTarget({
                                              worker_id: r.worker_id ? Number(r.worker_id) : null,
                                              device_emp_code: String(r.device_emp_code || ''),
                                              worker_name: String(r.worker_name || r.device_emp_code || ''),
                                              staff_code: String(r.staff_code || ''),
                                              attendance_date: String(r.date || repDate),
                                              first_in: String(r.first_in || ''),
                                              last_out: String(r.last_out || ''),
                                              total_punches: Number(r.total_punches || 0),
                                              contract_id: r.contract_id ? Number(r.contract_id) : null,
                                              work_order_number: String(r.work_order_number || ''),
                                              existing_approval_status: String(r.approval_status || ''),
                                              manual_punches: (r.admin_manual_punches as ManualPunchBadgeItem[] | undefined) || [],
                                            });
                                            setAdminPunchOpen(true);
                                          }}
                                          className={`inline-flex items-center gap-1 text-[11px] font-semibold hover:underline ${
                                            r.is_missing_punch
                                              ? 'px-2 py-0.5 rounded bg-amber-600 text-white hover:bg-amber-700 hover:no-underline'
                                              : 'text-[#0B4EA2]'
                                          }`}
                                          title="Admin manually punch missing In/Out time"
                                        >
                                          <Clock className="w-3 h-3" />
                                          {r.is_missing_punch
                                            ? 'Add Missing Punch'
                                            : r.has_admin_manual_punch
                                              ? 'Edit / Undo Punch'
                                              : 'Admin Punch'}
                                        </button>
                                        {Boolean(r.worker_id) ? (
                                          <button
                                            type="button"
                                            onClick={() =>
                                              openRenameWorkerModal({
                                                worker_id: Number(r.worker_id),
                                                worker_name: String(r.worker_name || ''),
                                                staff_code: String(r.staff_code || ''),
                                                device_emp_code: String(r.device_emp_code || ''),
                                                original_machine_name: String(r.original_machine_name || ''),
                                              })
                                            }
                                            className="inline-flex items-center gap-1 text-[11px] font-medium text-[#0B4EA2] hover:underline"
                                          >
                                            <Pencil className="w-3 h-3" />
                                            Rename
                                          </button>
                                        ) : onNavigate ? (
                                          <button
                                            type="button"
                                            onClick={() => onNavigate('biometric')}
                                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-800 hover:underline"
                                          >
                                            <Link2 className="w-3 h-3" />
                                            Map Worker
                                          </button>
                                        ) : null}
                                      </div>
                                    </td>
                                  </tr>
                                );
                              })
                            )}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>
                );
              })()}

              {/* 2 & 3. MONTHLY & PERIODIC REPORT VIEW */}
              {(section === 'report-monthly' || section === 'report-periodic') && reportData && (
                <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm text-left">
                      <thead className="bg-slate-50 text-xs font-semibold text-slate-600 border-b border-slate-200">
                        <tr>
                          <th className="px-4 py-2.5">Worker</th>
                          <th className="px-4 py-2.5">Site / WO</th>
                          <th className="px-4 py-2.5 text-right">Present</th>
                          <th className="px-4 py-2.5 text-right">Half</th>
                          <th className="px-4 py-2.5 text-right">Absent</th>
                          <th className="px-4 py-2.5 text-right">Leave</th>
                          <th className="px-4 py-2.5 text-right">WO</th>
                          <th className="px-4 py-2.5 text-right">Late</th>
                          <th className="px-4 py-2.5 text-right">Worked Days</th>
                          <th className="px-4 py-2.5 text-right">OT Hrs</th>
                          <th className="px-4 py-2.5 text-right">Earned Wages</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {((reportData.rows as Array<Record<string, unknown>>) || []).map((r) => (
                          <tr key={String(r.worker_id)} className="hover:bg-slate-50/70">
                            <td className="px-4 py-2.5">
                              <div className="font-medium text-slate-900">{String(r.worker_name)}</div>
                              <div className="text-xs font-mono text-slate-500">{String(r.staff_code)}</div>
                            </td>
                            <td className="px-4 py-2.5 text-xs text-slate-600">
                              <div>{String(r.location_name || '—')}</div>
                              {Boolean(r.work_order_number) && <div className="font-mono">{String(r.work_order_number)}</div>}
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono text-xs text-emerald-700 font-semibold">{Number(r.present_days || 0)}</td>
                            <td className="px-4 py-2.5 text-right font-mono text-xs text-amber-700">{Number(r.half_days || 0)}</td>
                            <td className="px-4 py-2.5 text-right font-mono text-xs text-red-700">{Number(r.absent_days || 0)}</td>
                            <td className="px-4 py-2.5 text-right font-mono text-xs">{Number(r.leave_days || 0)}</td>
                            <td className="px-4 py-2.5 text-right font-mono text-xs">{Number(r.weekly_off_days || 0)}</td>
                            <td className="px-4 py-2.5 text-right font-mono text-xs">{Number(r.late_days || 0)}</td>
                            <td className="px-4 py-2.5 text-right font-mono text-xs font-semibold text-slate-900">{Number(r.worked_days || 0)}</td>
                            <td className="px-4 py-2.5 text-right font-mono text-xs">{Number(r.total_overtime_hours || 0)}</td>
                            <td className="px-4 py-2.5 text-right font-mono text-xs font-semibold text-[#0B4EA2]">{formatINR(Number(r.earned_wages || 0))}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* 4. LOCATION REPORT VIEW */}
              {section === 'report-location' && reportData && (
                <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm text-left">
                      <thead className="bg-slate-50 text-xs font-semibold text-slate-600 border-b border-slate-200">
                        <tr>
                          <th className="px-4 py-2.5">Location</th>
                          <th className="px-4 py-2.5">Work Order</th>
                          <th className="px-4 py-2.5 text-right">Active Staff</th>
                          <th className="px-4 py-2.5 text-right">Present</th>
                          <th className="px-4 py-2.5 text-right">Half-Day</th>
                          <th className="px-4 py-2.5 text-right">Absent</th>
                          <th className="px-4 py-2.5 text-right">Leave</th>
                          <th className="px-4 py-2.5 text-right">Man-Days</th>
                          <th className="px-4 py-2.5 text-right">OT Hrs</th>
                          <th className="px-4 py-2.5 text-right">Earned Wages</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {((reportData.rows as Array<Record<string, unknown>>) || []).map((r, i) => (
                          <tr key={`${String(r.location_id)}-${i}`} className="hover:bg-slate-50/70">
                            <td className="px-4 py-2.5 font-medium text-slate-900">{String(r.location_name)}</td>
                            <td className="px-4 py-2.5 font-mono text-xs text-slate-700">{String(r.work_order_number)}</td>
                            <td className="px-4 py-2.5 text-right font-mono text-xs">{Number(r.active_workers || 0)}</td>
                            <td className="px-4 py-2.5 text-right font-mono text-xs text-emerald-700">{Number(r.present_days || 0)}</td>
                            <td className="px-4 py-2.5 text-right font-mono text-xs text-amber-700">{Number(r.half_days || 0)}</td>
                            <td className="px-4 py-2.5 text-right font-mono text-xs text-red-700">{Number(r.absent_days || 0)}</td>
                            <td className="px-4 py-2.5 text-right font-mono text-xs">{Number(r.leave_days || 0)}</td>
                            <td className="px-4 py-2.5 text-right font-mono text-xs font-semibold text-slate-900">{Number(r.total_man_days || 0)}</td>
                            <td className="px-4 py-2.5 text-right font-mono text-xs">{Number(r.total_overtime_hours || 0)}</td>
                            <td className="px-4 py-2.5 text-right font-mono text-xs font-semibold text-[#0B4EA2]">{formatINR(Number(r.earned_wages || 0))}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* 5. LEAVE REPORT VIEW */}
              {section === 'report-leave' && reportData && (
                <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm text-left">
                      <thead className="bg-slate-50 text-xs font-semibold text-slate-600 border-b border-slate-200">
                        <tr>
                          <th className="px-4 py-2.5">Employee</th>
                          <th className="px-4 py-2.5">Site / WO</th>
                          <th className="px-4 py-2.5">Leave Type</th>
                          <th className="px-4 py-2.5">Period</th>
                          <th className="px-4 py-2.5 text-right">Days</th>
                          <th className="px-4 py-2.5">Status</th>
                          <th className="px-4 py-2.5">Reviewed By</th>
                          <th className="px-4 py-2.5">Reason</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {((reportData.rows as Array<Record<string, unknown>>) || []).length === 0 ? (
                          <tr>
                            <td colSpan={8} className="px-4 py-8 text-center text-xs text-slate-500">
                              No leave requests found for the selected filter.
                            </td>
                          </tr>
                        ) : (
                          ((reportData.rows as Array<Record<string, unknown>>) || []).map((r) => (
                            <tr key={String(r.id)} className="hover:bg-slate-50/70">
                              <td className="px-4 py-2.5">
                                <div className="font-medium text-slate-900">{String(r.worker_name)}</div>
                                <div className="text-xs font-mono text-slate-500">{String(r.staff_code)}</div>
                              </td>
                              <td className="px-4 py-2.5 text-xs text-slate-600">
                                <div>{String(r.location_name || '—')}</div>
                                {Boolean(r.work_order_number) && <div className="font-mono">{String(r.work_order_number)}</div>}
                              </td>
                              <td className="px-4 py-2.5 text-xs font-medium text-slate-800">{String(r.leave_type)}</td>
                              <td className="px-4 py-2.5 font-mono text-xs whitespace-nowrap">
                                {String(r.start_date)} → {String(r.end_date)}
                              </td>
                              <td className="px-4 py-2.5 text-right font-mono text-xs font-semibold">{Number(r.total_days || 0)}</td>
                              <td className="px-4 py-2.5"><StatusText status={String(r.status)} /></td>
                              <td className="px-4 py-2.5 text-xs text-slate-600">{String(r.reviewed_by_name || '—')}</td>
                              <td className="px-4 py-2.5 text-xs text-slate-600 max-w-[200px] truncate">{String(r.reason || '—')}</td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* 6. SALARY REPORT VIEW */}
              {section === 'report-salary' && reportData && (
                <>
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                    <StatCell label="Total Worked Days" value={Number((reportData.totals as Record<string, number>)?.total_worked_days || 0)} />
                    <StatCell label="Basic + OT Wages" value={formatINR(Number((reportData.totals as Record<string, number>)?.total_basic || 0) + Number((reportData.totals as Record<string, number>)?.total_ot_wages || 0))} />
                    <StatCell label="Approved Deductions" value={formatINR(Number((reportData.totals as Record<string, number>)?.total_deductions || 0))} tone="warning" />
                    <StatCell label="Net Payable" value={formatINR(Number((reportData.totals as Record<string, number>)?.total_net_payable || 0))} tone="positive" />
                  </div>
                  <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm text-left">
                        <thead className="bg-slate-50 text-xs font-semibold text-slate-600 border-b border-slate-200">
                          <tr>
                            <th className="px-4 py-2.5">Worker</th>
                            <th className="px-4 py-2.5">Site / WO</th>
                            <th className="px-4 py-2.5 text-right">Daily Rate</th>
                            <th className="px-4 py-2.5 text-right">Worked Days</th>
                            <th className="px-4 py-2.5 text-right">Basic Earned</th>
                            <th className="px-4 py-2.5 text-right">OT Hrs / Wages</th>
                            <th className="px-4 py-2.5 text-right">Deductions</th>
                            <th className="px-4 py-2.5 text-right">Net Payable</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {((reportData.rows as Array<Record<string, unknown>>) || []).map((r) => (
                            <tr key={String(r.worker_id)} className="hover:bg-slate-50/70">
                              <td className="px-4 py-2.5">
                                <div className="font-medium text-slate-900">{String(r.worker_name)}</div>
                                <div className="text-xs font-mono text-slate-500">{String(r.staff_code)}</div>
                              </td>
                              <td className="px-4 py-2.5 text-xs text-slate-600">
                                <div>{String(r.location_name || '—')}</div>
                                {Boolean(r.work_order_number) && <div className="font-mono">{String(r.work_order_number)}</div>}
                              </td>
                              <td className="px-4 py-2.5 text-right font-mono text-xs">{formatINR(Number(r.daily_wage || 0))}</td>
                              <td className="px-4 py-2.5 text-right font-mono text-xs font-semibold">{Number(r.worked_days || 0)}</td>
                              <td className="px-4 py-2.5 text-right font-mono text-xs">{formatINR(Number(r.basic_earned || 0))}</td>
                              <td className="px-4 py-2.5 text-right font-mono text-xs">
                                {Number(r.overtime_hours || 0)}h · {formatINR(Number(r.ot_wages || 0))}
                              </td>
                              <td className="px-4 py-2.5 text-right font-mono text-xs text-red-700">{formatINR(Number(r.deductions || 0))}</td>
                              <td className="px-4 py-2.5 text-right font-mono text-xs font-bold text-emerald-700">{formatINR(Number(r.net_payable || 0))}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>
              )}

              {/* 7. YEARLY REPORT VIEW */}
              {section === 'report-yearly' && reportData && (
                <div className="space-y-5">
                  <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                    <div className="px-5 py-3 border-b border-slate-200">
                      <h3 className="text-sm font-semibold text-slate-900">Month-by-Month Summary ({String(reportData.year)})</h3>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm text-left">
                        <thead className="bg-slate-50 text-xs font-semibold text-slate-600 border-b border-slate-200">
                          <tr>
                            <th className="px-4 py-2.5">Month</th>
                            <th className="px-4 py-2.5 text-right">Workers</th>
                            <th className="px-4 py-2.5 text-right">Present</th>
                            <th className="px-4 py-2.5 text-right">Half-Day</th>
                            <th className="px-4 py-2.5 text-right">Absent</th>
                            <th className="px-4 py-2.5 text-right">Leave</th>
                            <th className="px-4 py-2.5 text-right">Man-Days</th>
                            <th className="px-4 py-2.5 text-right">OT Hrs</th>
                            <th className="px-4 py-2.5 text-right">Earned Wages</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {((reportData.monthly_totals as Array<Record<string, unknown>>) || []).length === 0 ? (
                            <tr>
                              <td colSpan={9} className="px-4 py-6 text-center text-xs text-slate-500">
                                No attendance recorded for {String(reportData.year)}.
                              </td>
                            </tr>
                          ) : (
                            ((reportData.monthly_totals as Array<Record<string, unknown>>) || []).map((m) => (
                              <tr key={String(m.month)} className="hover:bg-slate-50/70">
                                <td className="px-4 py-2.5 font-mono text-xs font-semibold text-[#0B4EA2]">{String(m.month)}</td>
                                <td className="px-4 py-2.5 text-right font-mono text-xs">{Number(m.active_workers || 0)}</td>
                                <td className="px-4 py-2.5 text-right font-mono text-xs text-emerald-700">{Number(m.present_days || 0)}</td>
                                <td className="px-4 py-2.5 text-right font-mono text-xs text-amber-700">{Number(m.half_days || 0)}</td>
                                <td className="px-4 py-2.5 text-right font-mono text-xs text-red-700">{Number(m.absent_days || 0)}</td>
                                <td className="px-4 py-2.5 text-right font-mono text-xs">{Number(m.leave_days || 0)}</td>
                                <td className="px-4 py-2.5 text-right font-mono text-xs font-semibold">{Number(m.total_man_days || 0)}</td>
                                <td className="px-4 py-2.5 text-right font-mono text-xs">{Number(m.total_overtime_hours || 0)}</td>
                                <td className="px-4 py-2.5 text-right font-mono text-xs font-semibold text-slate-900">{formatINR(Number(m.earned_wages || 0))}</td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                    <div className="px-5 py-3 border-b border-slate-200">
                      <h3 className="text-sm font-semibold text-slate-900">Employee Annual Summary ({String(reportData.year)})</h3>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm text-left">
                        <thead className="bg-slate-50 text-xs font-semibold text-slate-600 border-b border-slate-200">
                          <tr>
                            <th className="px-4 py-2.5">Worker</th>
                            <th className="px-4 py-2.5">Site / WO</th>
                            <th className="px-4 py-2.5 text-right">Present</th>
                            <th className="px-4 py-2.5 text-right">Half</th>
                            <th className="px-4 py-2.5 text-right">Absent</th>
                            <th className="px-4 py-2.5 text-right">Leave</th>
                            <th className="px-4 py-2.5 text-right">Worked Days</th>
                            <th className="px-4 py-2.5 text-right">OT Hrs</th>
                            <th className="px-4 py-2.5 text-right">Earned Wages</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {((reportData.worker_totals as Array<Record<string, unknown>>) || []).map((w) => (
                            <tr key={String(w.worker_id)} className="hover:bg-slate-50/70">
                              <td className="px-4 py-2.5">
                                <div className="font-medium text-slate-900">{String(w.worker_name)}</div>
                                <div className="text-xs font-mono text-slate-500">{String(w.staff_code)}</div>
                              </td>
                              <td className="px-4 py-2.5 text-xs text-slate-600">
                                <div>{String(w.location_name || '—')}</div>
                                {Boolean(w.work_order_number) && <div className="font-mono">{String(w.work_order_number)}</div>}
                              </td>
                              <td className="px-4 py-2.5 text-right font-mono text-xs text-emerald-700">{Number(w.present_days || 0)}</td>
                              <td className="px-4 py-2.5 text-right font-mono text-xs text-amber-700">{Number(w.half_days || 0)}</td>
                              <td className="px-4 py-2.5 text-right font-mono text-xs text-red-700">{Number(w.absent_days || 0)}</td>
                              <td className="px-4 py-2.5 text-right font-mono text-xs">{Number(w.leave_days || 0)}</td>
                              <td className="px-4 py-2.5 text-right font-mono text-xs font-semibold">{Number(w.total_worked_days || 0)}</td>
                              <td className="px-4 py-2.5 text-right font-mono text-xs">{Number(w.total_overtime_hours || 0)}</td>
                              <td className="px-4 py-2.5 text-right font-mono text-xs font-semibold text-[#0B4EA2]">{formatINR(Number(w.earned_wages || 0))}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* ================= SHIFT MASTER MODAL ================= */}
      <Modal
        open={shiftModalOpen}
        title={editingShift ? `Edit Shift — ${editingShift.shift_code}` : 'Create Shift Master'}
        subtitle="Configure shift timings, grace minutes, overnight detection, and working hour thresholds."
        onClose={() => setShiftModalOpen(false)}
      >
        <form onSubmit={saveShift} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Shift Code *</label>
              <input
                type="text"
                required
                value={shiftForm.shift_code}
                onChange={(e) => setShiftForm((f) => ({ ...f, shift_code: e.target.value.toUpperCase() }))}
                placeholder="e.g. GEN, MORN, NIGHT"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Shift Name *</label>
              <input
                type="text"
                required
                value={shiftForm.shift_name}
                onChange={(e) => setShiftForm((f) => ({ ...f, shift_name: e.target.value }))}
                placeholder="e.g. General Shift (09:00 - 18:00)"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Start Time (HH:MM)</label>
              <input
                type="time"
                required
                value={shiftForm.start_time}
                onChange={(e) => setShiftForm((f) => ({ ...f, start_time: e.target.value }))}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>End Time (HH:MM)</label>
              <input
                type="time"
                required
                value={shiftForm.end_time}
                onChange={(e) => setShiftForm((f) => ({ ...f, end_time: e.target.value }))}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Late Grace (Minutes)</label>
              <input type="number" min={0} max={180} value={shiftForm.grace_minutes} onChange={(e) => setShiftForm((f) => ({ ...f, grace_minutes: e.target.value }))} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Break Duration (Minutes)</label>
              <input type="number" min={0} max={240} value={shiftForm.break_minutes} onChange={(e) => setShiftForm((f) => ({ ...f, break_minutes: e.target.value }))} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Min Hours for Half-Day</label>
              <input type="number" step="0.5" min={0.5} max={12} value={shiftForm.half_day_hours} onChange={(e) => setShiftForm((f) => ({ ...f, half_day_hours: e.target.value }))} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Min Hours for Full Present</label>
              <input type="number" step="0.5" min={1} max={20} value={shiftForm.full_day_hours} onChange={(e) => setShiftForm((f) => ({ ...f, full_day_hours: e.target.value }))} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Overtime After (Hours)</label>
              <input type="number" step="0.5" min={1} max={24} value={shiftForm.overtime_after_hours} onChange={(e) => setShiftForm((f) => ({ ...f, overtime_after_hours: e.target.value }))} className={inputCls} />
            </div>
            <div className="flex flex-col justify-center gap-2 pt-4">
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input type="checkbox" checked={shiftForm.is_overnight} onChange={(e) => setShiftForm((f) => ({ ...f, is_overnight: e.target.checked }))} />
                Overnight Shift (crosses midnight)
              </label>
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input type="checkbox" checked={shiftForm.is_default} onChange={(e) => setShiftForm((f) => ({ ...f, is_default: e.target.checked }))} />
                Set as Default Shift for unassigned workers
              </label>
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setShiftModalOpen(false)} className={secondaryBtnCls}>Cancel</button>
            <button type="submit" className={primaryBtnCls}>{editingShift ? 'Update Shift' : 'Create Shift'}</button>
          </div>
        </form>
      </Modal>

      {/* ================= POLICY MASTER MODAL ================= */}
      <Modal
        open={policyModalOpen}
        title={editingPolicy ? `Edit Policy — ${editingPolicy.policy_code}` : 'Create Policy Master'}
        subtitle="Define attendance discipline, missing punch rules, weekly off, and auto-post status."
        onClose={() => setPolicyModalOpen(false)}
      >
        <form onSubmit={savePolicy} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Policy Code *</label>
              <input
                type="text"
                required
                value={policyForm.policy_code}
                onChange={(e) => setPolicyForm((f) => ({ ...f, policy_code: e.target.value.toUpperCase() }))}
                placeholder="e.g. STD, STRICT"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Policy Name *</label>
              <input
                type="text"
                required
                value={policyForm.policy_name}
                onChange={(e) => setPolicyForm((f) => ({ ...f, policy_name: e.target.value }))}
                placeholder="e.g. Standard IOCL Site Policy"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Late Grace (Minutes)</label>
              <input type="number" min={0} max={180} value={policyForm.late_grace_minutes} onChange={(e) => setPolicyForm((f) => ({ ...f, late_grace_minutes: e.target.value }))} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Early Exit Grace (Minutes)</label>
              <input type="number" min={0} max={180} value={policyForm.early_out_grace_minutes} onChange={(e) => setPolicyForm((f) => ({ ...f, early_out_grace_minutes: e.target.value }))} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Missing Punch Rule</label>
              <select
                value={policyForm.missing_punch_rule}
                onChange={(e) => setPolicyForm((f) => ({ ...f, missing_punch_rule: e.target.value as 'half_day' | 'present_review' | 'absent_review' }))}
                className={inputCls}
              >
                <option value="half_day">Mark Half-Day</option>
                <option value="present_review">Mark Present (Pending Admin Review)</option>
                <option value="absent_review">Mark Absent (Pending Admin Review)</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>Weekly Off Day</label>
              <select value={policyForm.weekly_off_day} onChange={(e) => setPolicyForm((f) => ({ ...f, weekly_off_day: e.target.value }))} className={inputCls}>
                {WEEK_DAYS.map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Min OT Minutes Required</label>
              <input type="number" min={0} max={480} value={policyForm.min_overtime_minutes} onChange={(e) => setPolicyForm((f) => ({ ...f, min_overtime_minutes: e.target.value }))} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Auto-Post Attendance Status</label>
              <select
                value={policyForm.auto_post_status}
                onChange={(e) => setPolicyForm((f) => ({ ...f, auto_post_status: e.target.value as 'Draft' | 'Submitted' }))}
                className={inputCls}
              >
                <option value="Draft">Draft (Review before Approval)</option>
                <option value="Submitted">Submitted (Direct to Admin Approval Queue)</option>
              </select>
            </div>
            <div className="sm:col-span-2 flex flex-wrap gap-4 pt-1">
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input type="checkbox" checked={policyForm.overtime_enabled} onChange={(e) => setPolicyForm((f) => ({ ...f, overtime_enabled: e.target.checked }))} />
                Overtime Enabled
              </label>
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input type="checkbox" checked={policyForm.require_selfie_gps} onChange={(e) => setPolicyForm((f) => ({ ...f, require_selfie_gps: e.target.checked }))} />
                Require GPS Location on Selfie Punch
              </label>
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input type="checkbox" checked={policyForm.is_default} onChange={(e) => setPolicyForm((f) => ({ ...f, is_default: e.target.checked }))} />
                Default Policy
              </label>
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setPolicyModalOpen(false)} className={secondaryBtnCls}>Cancel</button>
            <button type="submit" className={primaryBtnCls}>{editingPolicy ? 'Update Policy' : 'Create Policy'}</button>
          </div>
        </form>
      </Modal>

      {/* ================= EMPLOYEE CONFIGURATION MODAL ================= */}
      <Modal
        open={Boolean(cfgModalEmp)}
        title={cfgModalEmp ? `Configure Attendance — ${cfgModalEmp.worker_name}` : 'Configure Employee'}
        subtitle={cfgModalEmp ? `${cfgModalEmp.staff_code} · ${cfgModalEmp.location_name || 'Site'}` : ''}
        onClose={() => setCfgModalEmp(null)}
      >
        <form onSubmit={saveEmployeeConfig} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Assigned Shift</label>
              <select value={cfgForm.shift_id} onChange={(e) => setCfgForm((f) => ({ ...f, shift_id: e.target.value }))} className={inputCls}>
                <option value="">Use Default Shift</option>
                {shifts.map((s) => (
                  <option key={s.id} value={s.id}>{s.shift_name} ({s.start_time}–{s.end_time})</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Assigned Policy</label>
              <select value={cfgForm.policy_id} onChange={(e) => setCfgForm((f) => ({ ...f, policy_id: e.target.value }))} className={inputCls}>
                <option value="">Use Default Policy</option>
                {policies.map((p) => (
                  <option key={p.id} value={p.id}>{p.policy_name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Weekly Off Override</label>
              <select value={cfgForm.weekly_off_day} onChange={(e) => setCfgForm((f) => ({ ...f, weekly_off_day: e.target.value }))} className={inputCls}>
                <option value="">Follow Policy Default</option>
                {WEEK_DAYS.map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>eTimeOffice Device Empcode</label>
              <input
                type="text"
                value={cfgForm.device_emp_code}
                onChange={(e) => setCfgForm((f) => ({ ...f, device_emp_code: e.target.value }))}
                placeholder="e.g. 0001"
                className={inputCls}
              />
            </div>
            <div className="sm:col-span-2">
              <label className={labelCls}>Site / Geofence Note (Optional)</label>
              <input
                type="text"
                value={cfgForm.geofence_note}
                onChange={(e) => setCfgForm((f) => ({ ...f, geofence_note: e.target.value }))}
                placeholder="e.g. Allowed within IOCL Terminal Premises"
                className={inputCls}
              />
            </div>
            <div className="sm:col-span-2 grid grid-cols-2 gap-2.5 pt-1">
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input type="checkbox" checked={cfgForm.biometric_enabled} onChange={(e) => setCfgForm((f) => ({ ...f, biometric_enabled: e.target.checked }))} />
                ZK902 Biometric Enabled
              </label>
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input type="checkbox" checked={cfgForm.selfie_punch_enabled} onChange={(e) => setCfgForm((f) => ({ ...f, selfie_punch_enabled: e.target.checked }))} />
                Selfie Punch Enabled
              </label>
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input type="checkbox" checked={cfgForm.overtime_allowed} onChange={(e) => setCfgForm((f) => ({ ...f, overtime_allowed: e.target.checked }))} />
                Overtime Allowed
              </label>
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input type="checkbox" checked={cfgForm.auto_attendance_enabled} onChange={(e) => setCfgForm((f) => ({ ...f, auto_attendance_enabled: e.target.checked }))} />
                Auto-Attendance Enabled
              </label>
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setCfgModalEmp(null)} className={secondaryBtnCls}>Cancel</button>
            <button type="submit" className={primaryBtnCls}>Save Configuration</button>
          </div>
        </form>
      </Modal>

      {/* Admin Worker Rename Modal */}
      <Modal
        open={Boolean(renameModalWorker)}
        onClose={() => !renameSaving && setRenameModalWorker(null)}
        title="Edit GK CMS Worker Name"
        maxWidth="max-w-md"
      >
        {renameModalWorker && (
          <form onSubmit={handleSaveWorkerRename} className="space-y-4">
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs space-y-1">
              <div>
                <span className="text-slate-500">Worker ID / Staff Code:</span>{' '}
                <span className="font-mono font-semibold text-slate-900">
                  {renameModalWorker.staff_code || `#${renameModalWorker.worker_id}`}
                </span>
              </div>
              {Boolean(renameModalWorker.device_emp_code || renameModalWorker.original_machine_name) && (
                <div>
                  <span className="text-slate-500">Original Team Office Name (preserved for audit):</span>{' '}
                  <span className="font-semibold text-slate-900">
                    {renameModalWorker.original_machine_name || '—'}
                    {renameModalWorker.device_emp_code ? ` (${renameModalWorker.device_emp_code})` : ''}
                  </span>
                </div>
              )}
            </div>
            <div>
              <label className={labelCls}>Updated GK CMS Worker Name *</label>
              <input
                type="text"
                value={renameNewName}
                onChange={(e) => setRenameNewName(e.target.value)}
                maxLength={120}
                required
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Audit Remarks (Optional)</label>
              <input
                type="text"
                value={renameRemarks}
                onChange={(e) => setRenameRemarks(e.target.value)}
                placeholder="e.g. Corrected name spelling per Aadhaar / gate pass"
                maxLength={240}
                className={inputCls}
              />
            </div>
            <p className="text-[11px] text-slate-500">
              Existing Worker ID, login account, attendance history, bank details, wage records, and original machine punching records are preserved unchanged.
            </p>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                disabled={renameSaving}
                onClick={() => setRenameModalWorker(null)}
                className={secondaryBtnCls}
              >
                Cancel
              </button>
              <button type="submit" disabled={renameSaving} className={primaryBtnCls}>
                {renameSaving ? 'Saving...' : 'Save Worker Name'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      <AdminManualPunchModal
        open={adminPunchOpen}
        target={adminPunchTarget}
        onClose={() => setAdminPunchOpen(false)}
        onSaved={(msg) => {
          setSuccess(msg);
          void loadActiveReport('report-daily', repDailyView);
        }}
      />
    </div>
  );
}
