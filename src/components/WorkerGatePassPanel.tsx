import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  CopyPlus,
  Download,
  Eye,
  FileCheck2,
  FilePlus2,
  FileText,
  History,
  Loader2,
  Printer,
  Save,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { apiFetch, downloadPrivateFile, getAuthToken, type AuthUser } from '../lib/api';
import {
  InlineAlert,
  inputCls,
  labelCls,
  primaryBtnCls,
  secondaryBtnCls,
} from './ui';

const selectCls = inputCls;
const btnPrimary = `${primaryBtnCls} !px-3 !py-1.5 !text-xs`;
const btnSecondary = `${secondaryBtnCls} !px-3 !py-1.5 !text-xs`;

function GatePassStatusBadge({ status }: { status: GatePassStatus }) {
  const cls =
    status === 'Approved'
      ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
      : status === 'Rejected'
      ? 'bg-red-100 text-red-800 border-red-200'
      : status === 'Submitted'
      ? 'bg-blue-100 text-blue-800 border-blue-200'
      : status === 'Ready for Review'
      ? 'bg-amber-100 text-amber-800 border-amber-200'
      : 'bg-slate-100 text-slate-700 border-slate-200';
  return (
    <span className={`inline-flex items-center px-2 py-0.5 text-[11px] font-semibold rounded border ${cls}`}>
      {status}
    </span>
  );
}

interface ResidenceHistoryEntry {
  from_date: string;
  to_date: string;
  address: string;
  police_station_district: string;
}

interface ReferencePerson {
  name: string;
  address: string;
  mobile: string;
}

interface GatePassFormData {
  refinery_unit: string;
  category_type: 'General' | 'TT Crew' | 'Security Guard';
  application_date: string;
  location_name: string;
  work_order_number: string;

  full_name: string;
  father_name: string;
  date_of_birth: string;
  age: string;
  blood_group: string;
  identification_mark: string;

  present_address: string;
  present_period_of_stay: string;
  past_address: string;
  village_town: string;
  post_office: string;
  police_station: string;
  district: string;
  pin_code: string;
  state: string;
  mobile_number: string;
  permanent_address: string;

  id_proof_type: string;
  other_govt_id_number: string;
  aadhaar_number: string;
  pan_number: string;
  place_of_birth: string;
  previous_contract_employment: string;

  residence_history: ResidenceHistoryEntry[];
  arrest_prosecution_flag: 'No' | 'Yes' | '';
  arrest_prosecution_details: string;
  references: [ReferencePerson, ReferencePerson];

  uan_number: string;
  previous_pf_number: string;
  bank_name: string;
  bank_branch: string;
  bank_account_number: string;
  bank_ifsc: string;
  previous_pass_reference: string;

  tt_driving_licence_no: string;
  tt_dl_validity: string;
  tt_issuing_authority: string;
  tt_vehicle_reg_no: string;

  sg_esm_status: '' | 'ESM' | 'Non-ESM';
  sg_service_book_ref: string;
  sg_rank_unit: string;

  declaration_place: string;
  declaration_date: string;

  contractor_name: string;
  contractor_father_name: string;
  contractor_mobile: string;
  contractor_address: string;
  contractor_pan: string;
  contractor_aadhaar: string;
  work_order_date: string;
  name_of_work: string;
  work_order_completion_date: string;
  contractor_pf_code: string;
  contractor_esi_code: string;
}

interface MissingFieldItem {
  key: string;
  label: string;
  section: string;
}

type GatePassStatus = 'Draft' | 'Ready for Review' | 'Submitted' | 'Approved' | 'Rejected';

interface SavedGatePassForm {
  id: number;
  worker_id: number;
  application_code: string;
  version_number: number;
  parent_form_id: number | null;
  location_id: number | null;
  location_name: string;
  contract_id: number | null;
  work_order_number: string;
  refinery_unit: string;
  category_type: 'General' | 'TT Crew' | 'Security Guard';
  status: GatePassStatus;
  status_remarks: string;
  photo_file_id: string | null;
  pdf_file_id: string | null;
  worker_document_id: number | null;
  pdf_generated_at: string | null;
  missing_fields: MissingFieldItem[];
  form_data: GatePassFormData;
  created_by_name: string;
  created_at: string;
  updated_by_name: string;
  updated_at: string;
  approved_by_name: string;
  approved_at: string | null;
}

interface GatePassAuditRow {
  id: number;
  form_id: number;
  version_number: number;
  action: string;
  old_status: string;
  new_status: string;
  details: string;
  changed_by_name: string;
  changed_at: string;
}

interface LocationOption {
  id: number;
  name: string;
}

interface ContractOption {
  id: number;
  location_id: number | null;
  work_order_number: string;
  client_name: string;
  description: string;
  start_date: string;
  end_date: string;
  status: string;
}

interface GatePassListResponse {
  worker: {
    id: number;
    staff_code: string;
    name: string;
    location_id: number | null;
    contract_id: number | null;
    photo_file_id: string | null;
    aadhaar_masked: string;
  };
  prefill: GatePassFormData;
  forms: SavedGatePassForm[];
  audit: GatePassAuditRow[];
  locations: LocationOption[];
  contracts: ContractOption[];
  can_approve: boolean;
  can_delete: boolean;
}

const BLOOD_GROUPS = ['', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];
const ID_PROOF_TYPES = [
  'Aadhaar Card',
  'Voter ID (EPIC)',
  'Driving Licence',
  'Passport',
  'PAN Card',
  'Other Govt. Approved ID',
];

function computeAgeClient(dob: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) return '';
  const birth = new Date(`${dob}T00:00:00Z`);
  if (Number.isNaN(birth.getTime())) return '';
  const now = new Date();
  let age = now.getUTCFullYear() - birth.getUTCFullYear();
  const m = now.getUTCMonth() - birth.getUTCMonth();
  if (m < 0 || (m === 0 && now.getUTCDate() < birth.getUTCDate())) age--;
  return age >= 14 && age <= 100 ? String(age) : '';
}

function fmtDate(iso: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    const [y, m, d] = iso.split('-');
    return `${d}-${m}-${y}`;
  }
  return iso || '';
}

function computeClientMissing(data: GatePassFormData, hasPhoto: boolean): MissingFieldItem[] {
  const missing: MissingFieldItem[] = [];
  const req = (val: string | undefined, key: string, label: string, section: string) => {
    if (!String(val || '').trim()) missing.push({ key, label, section });
  };
  req(data.full_name, 'full_name', 'Worker Full Name', 'Personal');
  req(data.father_name, 'father_name', "Father's / Husband's Name", 'Personal');
  req(data.date_of_birth, 'date_of_birth', 'Date of Birth', 'Personal');
  req(data.blood_group, 'blood_group', 'Blood Group', 'Personal');
  req(data.identification_mark, 'identification_mark', 'Identification Mark', 'Personal');
  req(data.present_address, 'present_address', 'Present Address', 'Address');
  req(data.present_period_of_stay, 'present_period_of_stay', 'Period of Stay', 'Address');
  req(data.police_station, 'police_station', 'Police Station', 'Address');
  req(data.district, 'district', 'District', 'Address');
  req(data.pin_code, 'pin_code', 'PIN Code', 'Address');
  req(data.state, 'state', 'State', 'Address');
  req(data.mobile_number, 'mobile_number', 'Mobile Number', 'Address');
  req(data.permanent_address, 'permanent_address', 'Permanent Address', 'Address');
  if (!data.aadhaar_number.trim() && !data.other_govt_id_number.trim()) {
    missing.push({ key: 'aadhaar_number', label: 'Aadhaar or Other Govt. ID', section: 'Identity' });
  }
  req(data.place_of_birth, 'place_of_birth', 'Place of Birth', 'Identity');
  req(data.arrest_prosecution_flag, 'arrest_prosecution_flag', 'Arrest/Prosecution Declaration', 'Verification');
  if (data.arrest_prosecution_flag === 'Yes') {
    req(data.arrest_prosecution_details, 'arrest_prosecution_details', 'Arrest/Prosecution Details', 'Verification');
  }
  req(data.references?.[0]?.name, 'ref_1_name', 'Reference 1 Name', 'References');
  req(data.references?.[0]?.mobile, 'ref_1_mobile', 'Reference 1 Mobile', 'References');
  req(data.references?.[1]?.name, 'ref_2_name', 'Reference 2 Name', 'References');
  req(data.references?.[1]?.mobile, 'ref_2_mobile', 'Reference 2 Mobile', 'References');
  if (data.category_type === 'TT Crew') {
    req(data.tt_driving_licence_no, 'tt_driving_licence_no', 'Driving Licence No.', 'TT Crew');
    req(data.tt_dl_validity, 'tt_dl_validity', 'DL Validity', 'TT Crew');
    req(data.tt_issuing_authority, 'tt_issuing_authority', 'DL Issuing Authority', 'TT Crew');
    req(data.tt_vehicle_reg_no, 'tt_vehicle_reg_no', 'Vehicle Registration No.', 'TT Crew');
  }
  if (data.category_type === 'Security Guard') {
    req(data.sg_esm_status, 'sg_esm_status', 'ESM / Non-ESM Status', 'Security Guard');
    if (data.sg_esm_status === 'ESM') {
      req(data.sg_service_book_ref, 'sg_service_book_ref', 'Service Book Ref.', 'Security Guard');
    }
  }
  req(data.contractor_name, 'contractor_name', 'Contractor Name', 'Contractor');
  req(data.contractor_mobile, 'contractor_mobile', 'Contractor Mobile', 'Contractor');
  req(data.contractor_address, 'contractor_address', 'Contractor Address', 'Contractor');
  req(data.work_order_number, 'work_order_number', 'Work Order No.', 'Contractor');
  req(data.name_of_work, 'name_of_work', 'Name of Work', 'Contractor');
  req(data.work_order_completion_date, 'work_order_completion_date', 'WO Completion Date', 'Contractor');
  if (!hasPhoto) {
    missing.push({ key: 'photo_file_id', label: 'Colour Passport Photograph', section: 'Photo' });
  }
  return missing;
}

export function WorkerGatePassPanel({
  workerId,
  user,
  onSaved,
}: {
  workerId: number;
  user: AuthUser;
  onSaved?: () => void;
}) {
  const isAdmin = user.role === 'admin';
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [generatingPdf, setGeneratingPdf] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [savingDefaults, setSavingDefaults] = useState(false);

  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const [subView, setSubView] = useState<'form' | 'preview' | 'history'>('form');
  const [workerMeta, setWorkerMeta] = useState<GatePassListResponse['worker'] | null>(null);
  const [prefillData, setPrefillData] = useState<GatePassFormData | null>(null);
  const [forms, setForms] = useState<SavedGatePassForm[]>([]);
  const [auditLogs, setAuditLogs] = useState<GatePassAuditRow[]>([]);
  const [locations, setLocations] = useState<LocationOption[]>([]);
  const [contracts, setContracts] = useState<ContractOption[]>([]);
  const [canApprove, setCanApprove] = useState(false);
  const [canDelete, setCanDelete] = useState(false);

  // Active editing state
  const [activeFormId, setActiveFormId] = useState<number | null>(null);
  const [activeCode, setActiveCode] = useState<string>('NEW DRAFT');
  const [activeVersion, setActiveVersion] = useState<number>(1);
  const [activeStatus, setActiveStatus] = useState<GatePassStatus>('Draft');
  const [selectedLocationId, setSelectedLocationId] = useState<string>('');
  const [selectedContractId, setSelectedContractId] = useState<string>('');
  const [photoFileId, setPhotoFileId] = useState<string | null>(null);
  const [pendingPhotoFile, setPendingPhotoFile] = useState<File | null>(null);
  const [photoPreviewUrl, setPhotoPreviewUrl] = useState<string>('');
  const [pdfFileId, setPdfFileId] = useState<string | null>(null);
  const [pdfPreviewUrl, setPdfPreviewUrl] = useState<string>('');
  const [form, setForm] = useState<GatePassFormData | null>(null);

  // Status / Delete prompt state
  const [statusModalForm, setStatusModalForm] = useState<SavedGatePassForm | null>(null);
  const [nextStatusChoice, setNextStatusChoice] = useState<GatePassStatus>('Ready for Review');
  const [statusRemarks, setStatusRemarks] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<SavedGatePassForm | null>(null);
  const [deleteReason, setDeleteReason] = useState('');

  const photoInputRef = useRef<HTMLInputElement | null>(null);

  const loadPhotoBlobUrl = useCallback(async (fileId: string | null) => {
    if (!fileId) {
      setPhotoPreviewUrl((prev) => {
        if (prev.startsWith('blob:')) URL.revokeObjectURL(prev);
        return '';
      });
      return;
    }
    try {
      const token = getAuthToken();
      const res = await fetch(`/api/files/${encodeURIComponent(fileId)}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) return;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      setPhotoPreviewUrl((prev) => {
        if (prev.startsWith('blob:')) URL.revokeObjectURL(prev);
        return url;
      });
    } catch {
      // ignore preview error
    }
  }, []);

  const loadPdfBlobUrl = useCallback(async (fileId: string | null) => {
    if (!fileId) {
      setPdfPreviewUrl((prev) => {
        if (prev.startsWith('blob:')) URL.revokeObjectURL(prev);
        return '';
      });
      return;
    }
    try {
      const token = getAuthToken();
      const res = await fetch(`/api/files/${encodeURIComponent(fileId)}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) return;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      setPdfPreviewUrl((prev) => {
        if (prev.startsWith('blob:')) URL.revokeObjectURL(prev);
        return url;
      });
    } catch {
      // ignore
    }
  }, []);

  const selectSavedForm = useCallback(
    (f: SavedGatePassForm) => {
      setActiveFormId(f.id);
      setActiveCode(f.application_code);
      setActiveVersion(f.version_number);
      setActiveStatus(f.status);
      setSelectedLocationId(f.location_id ? String(f.location_id) : '');
      setSelectedContractId(f.contract_id ? String(f.contract_id) : '');
      setPhotoFileId(f.photo_file_id);
      setPendingPhotoFile(null);
      setPdfFileId(f.pdf_file_id);
      setForm({
        ...f.form_data,
        residence_history: [0, 1, 2].map(
          (i) =>
            f.form_data.residence_history?.[i] || {
              from_date: '',
              to_date: '',
              address: '',
              police_station_district: '',
            }
        ),
        references: [
          f.form_data.references?.[0] || { name: '', address: '', mobile: '' },
          f.form_data.references?.[1] || { name: '', address: '', mobile: '' },
        ],
      });
      void loadPhotoBlobUrl(f.photo_file_id);
      void loadPdfBlobUrl(f.pdf_file_id);
    },
    [loadPdfBlobUrl, loadPhotoBlobUrl]
  );

  const startNewApplication = useCallback(
    (prefill: GatePassFormData, wMeta: GatePassListResponse['worker'], nextVer: number) => {
      setActiveFormId(null);
      setActiveCode(`GP-${wMeta.staff_code || `W${wMeta.id}`}-V${nextVer}`);
      setActiveVersion(nextVer);
      setActiveStatus('Draft');
      setSelectedLocationId(wMeta.location_id ? String(wMeta.location_id) : '');
      setSelectedContractId(wMeta.contract_id ? String(wMeta.contract_id) : '');
      setPhotoFileId(wMeta.photo_file_id || null);
      setPendingPhotoFile(null);
      setPdfFileId(null);
      setForm(JSON.parse(JSON.stringify(prefill)) as GatePassFormData);
      void loadPhotoBlobUrl(wMeta.photo_file_id || null);
      void loadPdfBlobUrl(null);
    },
    [loadPdfBlobUrl, loadPhotoBlobUrl]
  );

  const loadAll = useCallback(
    async (keepSelectedId?: number | null) => {
      setLoading(true);
      setError('');
      try {
        const res = await apiFetch<GatePassListResponse>(`/api/workers/${workerId}/gate-pass-forms`);
        setWorkerMeta(res.worker);
        setPrefillData(res.prefill);
        setForms(res.forms);
        setAuditLogs(res.audit);
        setLocations(res.locations);
        setContracts(res.contracts);
        setCanApprove(res.can_approve);
        setCanDelete(res.can_delete);

        const targetId = keepSelectedId !== undefined ? keepSelectedId : activeFormId;
        const matched = targetId ? res.forms.find((x) => x.id === targetId) : res.forms[0];
        if (matched) {
          selectSavedForm(matched);
        } else {
          const nextVer = res.forms.reduce((acc, item) => Math.max(acc, item.version_number), 0) + 1;
          startNewApplication(res.prefill, res.worker, nextVer);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load Gate Pass forms');
      } finally {
        setLoading(false);
      }
    },
    [workerId, activeFormId, selectSavedForm, startNewApplication]
  );

  useEffect(() => {
    void loadAll(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workerId]);

  useEffect(() => {
    return () => {
      if (photoPreviewUrl.startsWith('blob:')) URL.revokeObjectURL(photoPreviewUrl);
      if (pdfPreviewUrl.startsWith('blob:')) URL.revokeObjectURL(pdfPreviewUrl);
    };
  }, [photoPreviewUrl, pdfPreviewUrl]);

  const missingFields = useMemo(() => {
    if (!form) return [];
    return computeClientMissing(form, Boolean(photoFileId || pendingPhotoFile));
  }, [form, photoFileId, pendingPhotoFile]);

  const updateField = <K extends keyof GatePassFormData>(key: K, value: GatePassFormData[K]) => {
    setForm((prev) => {
      if (!prev) return prev;
      const next = { ...prev, [key]: value };
      if (key === 'date_of_birth' && typeof value === 'string') {
        const autoAge = computeAgeClient(value);
        if (autoAge) next.age = autoAge;
      }
      return next;
    });
  };

  const handleContractChange = (contractIdStr: string) => {
    setSelectedContractId(contractIdStr);
    const cid = Number(contractIdStr);
    const con = contracts.find((c) => c.id === cid);
    if (!con) return;
    if (con.location_id) {
      setSelectedLocationId(String(con.location_id));
      const loc = locations.find((l) => l.id === con.location_id);
      if (loc) updateField('location_name', loc.name);
    }
    setForm((prev) =>
      prev
        ? {
            ...prev,
            work_order_number: con.work_order_number || prev.work_order_number,
            work_order_date: con.start_date || prev.work_order_date,
            work_order_completion_date: con.end_date || prev.work_order_completion_date,
            name_of_work: con.description || prev.name_of_work,
          }
        : prev
    );
  };

  const handleLocationChange = (locIdStr: string) => {
    setSelectedLocationId(locIdStr);
    const loc = locations.find((l) => l.id === Number(locIdStr));
    if (loc) updateField('location_name', loc.name);
  };

  async function saveDraftInternal(): Promise<SavedGatePassForm | null> {
    if (!form) return null;
    setSaving(true);
    setError('');
    setSuccess('');
    try {
      const payload = {
        location_id: selectedLocationId ? Number(selectedLocationId) : null,
        contract_id: selectedContractId ? Number(selectedContractId) : null,
        photo_file_id: photoFileId,
        form_data: form,
      };
      let saved: SavedGatePassForm;
      if (activeFormId) {
        const res = await apiFetch<{ form: SavedGatePassForm }>(`/api/gate-pass-forms/${activeFormId}`, {
          method: 'PUT',
          body: payload,
        });
        saved = res.form;
      } else {
        const res = await apiFetch<{ form: SavedGatePassForm }>(`/api/workers/${workerId}/gate-pass-forms`, {
          method: 'POST',
          body: payload,
        });
        saved = res.form;
      }

      // Upload queued photo if user chose one before initial save
      if (pendingPhotoFile) {
        const fd = new FormData();
        fd.append('photo', pendingPhotoFile);
        const photoRes = await apiFetch<{ form: SavedGatePassForm }>(`/api/gate-pass-forms/${saved.id}/photo`, {
          method: 'POST',
          body: fd,
          isFormData: true,
        });
        saved = photoRes.form;
        setPendingPhotoFile(null);
      }

      setSuccess(`Saved Gate Pass form ${saved.application_code} (v${saved.version_number}).`);
      await loadAll(saved.id);
      onSaved?.();
      return saved;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save Gate Pass form');
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function handlePhotoSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!/^image\/(jpeg|jpg|png)$/i.test(file.type)) {
      setError('Please upload a JPG or PNG colour passport-size photograph.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setError('Photograph size must be under 5 MB.');
      return;
    }
    setError('');

    // Immediate local preview
    const localUrl = URL.createObjectURL(file);
    setPhotoPreviewUrl((prev) => {
      if (prev.startsWith('blob:')) URL.revokeObjectURL(prev);
      return localUrl;
    });

    if (!activeFormId) {
      setPendingPhotoFile(file);
      setSuccess('Photograph selected. Click "Save Draft" or "Generate PDF" to store it permanently.');
      return;
    }

    setUploadingPhoto(true);
    try {
      const fd = new FormData();
      fd.append('photo', file);
      const res = await apiFetch<{ form: SavedGatePassForm }>(`/api/gate-pass-forms/${activeFormId}/photo`, {
        method: 'POST',
        body: fd,
        isFormData: true,
      });
      setPhotoFileId(res.form.photo_file_id);
      setSuccess('Passport-size colour photograph uploaded and attached.');
      await loadAll(activeFormId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to upload photograph');
    } finally {
      setUploadingPhoto(false);
    }
  }

  async function handleGeneratePdf(allowIncomplete: boolean) {
    setError('');
    setSuccess('');
    setGeneratingPdf(true);
    try {
      const saved = await saveDraftInternal();
      if (!saved) {
        setGeneratingPdf(false);
        return;
      }
      const res = await apiFetch<{
        ok: boolean;
        pdf_file_id: string;
        filename: string;
        size_bytes: number;
        missing_fields: MissingFieldItem[];
        form: SavedGatePassForm;
      }>(`/api/gate-pass-forms/${saved.id}/generate-pdf`, {
        method: 'POST',
        body: { allow_incomplete: allowIncomplete },
      });
      setSuccess(
        `Generated 2-page A4 IOCL Gate Pass PDF (${res.filename}) and saved it to the worker's Gate Pass / Documents section.`
      );
      await loadAll(res.form.id);
      setSubView('preview');
      onSaved?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate PDF');
    } finally {
      setGeneratingPdf(false);
    }
  }

  async function handleDownloadPdf(targetFileId: string, code: string) {
    setError('');
    try {
      await downloadPrivateFile(targetFileId, `IOCL_GatePass_${code}.pdf`, 'download');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to download Gate Pass PDF');
    }
  }

  async function handlePrintPdf(targetFileId: string) {
    setError('');
    try {
      const token = getAuthToken();
      const res = await fetch(`/api/files/${encodeURIComponent(targetFileId)}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error('Unable to fetch PDF for printing');
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      const iframe = document.createElement('iframe');
      iframe.style.position = 'fixed';
      iframe.style.right = '0';
      iframe.style.bottom = '0';
      iframe.style.width = '0';
      iframe.style.height = '0';
      iframe.style.border = '0';
      iframe.src = blobUrl;
      iframe.onload = () => {
        try {
          iframe.contentWindow?.focus();
          iframe.contentWindow?.print();
        } catch {
          // Fallback: user can print from preview iframe
        }
        setTimeout(() => {
          document.body.removeChild(iframe);
          URL.revokeObjectURL(blobUrl);
        }, 60000);
      };
      document.body.appendChild(iframe);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to prepare print view');
    }
  }

  async function handleCreateNewVersion(sourceFormId: number) {
    setError('');
    setSuccess('');
    setSaving(true);
    try {
      const res = await apiFetch<{ form: SavedGatePassForm }>(
        `/api/gate-pass-forms/${sourceFormId}/new-version`,
        { method: 'POST' }
      );
      setSuccess(`Created new editable version ${res.form.application_code} (v${res.form.version_number}).`);
      await loadAll(res.form.id);
      setSubView('form');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create new version');
    } finally {
      setSaving(false);
    }
  }

  async function handleUpdateStatus() {
    if (!statusModalForm) return;
    setError('');
    setSuccess('');
    setSaving(true);
    try {
      const res = await apiFetch<{ form: SavedGatePassForm }>(
        `/api/gate-pass-forms/${statusModalForm.id}/status`,
        {
          method: 'PATCH',
          body: { status: nextStatusChoice, remarks: statusRemarks },
        }
      );
      setSuccess(`Updated ${res.form.application_code} status to "${res.form.status}".`);
      setStatusModalForm(null);
      setStatusRemarks('');
      await loadAll(res.form.id);
      onSaved?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update status');
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteForm() {
    if (!deleteTarget) return;
    if (deleteReason.trim().length < 3) {
      setError('Please enter a removal reason (at least 3 characters).');
      return;
    }
    setError('');
    setSuccess('');
    setSaving(true);
    try {
      await apiFetch(`/api/gate-pass-forms/${deleteTarget.id}`, {
        method: 'DELETE',
        body: { reason: deleteReason.trim() },
      });
      setSuccess(`Archived Gate Pass form ${deleteTarget.application_code}.`);
      const wasActive = activeFormId === deleteTarget.id;
      setDeleteTarget(null);
      setDeleteReason('');
      await loadAll(wasActive ? null : activeFormId);
      onSaved?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove form');
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveContractorDefaults() {
    if (!form || !isAdmin) return;
    setSavingDefaults(true);
    setError('');
    setSuccess('');
    try {
      await apiFetch('/api/gate-pass-forms/contractor-defaults', {
        method: 'PUT',
        body: {
          contractor_name: form.contractor_name,
          contractor_father_name: form.contractor_father_name,
          contractor_mobile: form.contractor_mobile,
          contractor_address: form.contractor_address,
          contractor_pan: form.contractor_pan,
          contractor_aadhaar: form.contractor_aadhaar,
          contractor_pf_code: form.contractor_pf_code,
          contractor_esi_code: form.contractor_esi_code,
        },
      });
      setSuccess('Saved Contractor details as company-wide defaults for future Gate Pass forms.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save contractor defaults');
    } finally {
      setSavingDefaults(false);
    }
  }

  if (loading || !form) {
    return (
      <div className="py-10 flex items-center justify-center gap-2 text-sm text-slate-600">
        <Loader2 className="w-4 h-4 animate-spin text-[#0B4EA2]" />
        Loading IOCL Gate Pass / Character Verification profile...
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md">
            <button
              type="button"
              onClick={() => setSubView('form')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded ${
                subView === 'form' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              Form Editor
            </button>
            <button
              type="button"
              onClick={() => setSubView('preview')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded ${
                subView === 'preview' ? 'bg-white text-[#0B4EA2] shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Eye className="w-3.5 h-3.5" />
              2-Page A4 Preview
            </button>
            <button
              type="button"
              onClick={() => setSubView('history')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded ${
                subView === 'history' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <History className="w-3.5 h-3.5" />
              Previous Forms ({forms.length})
            </button>
          </div>

          <div className="flex items-center gap-1.5 text-xs">
            <span className="font-mono font-semibold text-slate-700 bg-slate-100 px-2 py-1 rounded">
              {activeCode}
            </span>
            <GatePassStatusBadge status={activeStatus} />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {prefillData && workerMeta && (
            <button
              type="button"
              onClick={() => {
                const nextVer = forms.reduce((acc, item) => Math.max(acc, item.version_number), 0) + 1;
                startNewApplication(prefillData, workerMeta, nextVer);
                setSubView('form');
              }}
              className={btnSecondary}
              title="Start a fresh Gate Pass application for a new Work Order or renewal"
            >
              <FilePlus2 className="w-3.5 h-3.5" />
              New Application
            </button>
          )}
          <button
            type="button"
            disabled={saving}
            onClick={() => void saveDraftInternal()}
            className={btnSecondary}
          >
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            Save Draft
          </button>
          <button
            type="button"
            disabled={generatingPdf || saving}
            onClick={() => void handleGeneratePdf(false)}
            className={btnPrimary}
          >
            {generatingPdf ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileCheck2 className="w-3.5 h-3.5" />}
            Generate PDF
          </button>
        </div>
      </div>

      {/* Missing Required Fields Warning */}
      {missingFields.length > 0 && subView !== 'history' && (
        <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-900 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-semibold">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
              {missingFields.length} Required Field{missingFields.length === 1 ? '' : 's'} Missing Before Final PDF Generation
            </div>
            <button
              type="button"
              disabled={generatingPdf || saving}
              onClick={() => void handleGeneratePdf(true)}
              className="px-2.5 py-1 bg-white border border-amber-300 text-amber-900 hover:bg-amber-100 rounded text-[11px] font-semibold"
            >
              Generate Draft PDF (Keep Blank Cells Empty)
            </button>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {missingFields.map((m) => (
              <span
                key={m.key}
                className="px-2 py-0.5 bg-white border border-amber-200 rounded text-[11px] text-amber-800"
              >
                {m.section}: {m.label}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Non-Approval Compliance Disclaimer */}
      {activeStatus !== 'Approved' && subView !== 'history' && (
        <div className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-md flex items-center gap-2 text-[11px] text-slate-600">
          <ShieldAlert className="w-3.5 h-3.5 text-slate-500 shrink-0" />
          <span>
            Status: <strong>{activeStatus}</strong>. Generated Gate Pass PDFs are application forms only and are not
            officially approved or police-verified until signed/stamped by IOCL &amp; CISF authorities and marked{' '}
            <strong>Approved</strong> by Admin.
          </span>
        </div>
      )}

      {/* ================================================================= */}
      {/* VIEW 1: FULL STRUCTURED FORM EDITOR                               */}
      {/* ================================================================= */}
      {subView === 'form' && (
        <div className="space-y-5 max-h-[65vh] overflow-y-auto pr-1">
          {/* Application Header + Passport Photo Upload */}
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4 p-3.5 bg-slate-50 border border-slate-200 rounded-lg">
            <div className="md:col-span-3 grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className={labelCls}>Refinery / Plant Unit</label>
                <input
                  type="text"
                  value={form.refinery_unit}
                  onChange={(e) => updateField('refinery_unit', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Worker Category</label>
                <select
                  value={form.category_type}
                  onChange={(e) =>
                    updateField('category_type', e.target.value as GatePassFormData['category_type'])
                  }
                  className={selectCls}
                >
                  <option value="General">General Contractor Worker</option>
                  <option value="TT Crew">TT Crew (Tank Truck Driver/Helper)</option>
                  <option value="Security Guard">Security Guard (ESM / Non-ESM)</option>
                </select>
              </div>
              <div>
                <label className={labelCls}>Application Date</label>
                <input
                  type="date"
                  value={form.application_date}
                  onChange={(e) => updateField('application_date', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Work Order (Prefills Contract Details)</label>
                <select
                  value={selectedContractId}
                  onChange={(e) => handleContractChange(e.target.value)}
                  className={selectCls}
                >
                  <option value="">-- Select Work Order --</option>
                  {contracts.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.work_order_number} {c.client_name ? `(${c.client_name})` : ''}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Work Location / Site</label>
                <select
                  value={selectedLocationId}
                  onChange={(e) => handleLocationChange(e.target.value)}
                  className={selectCls}
                >
                  <option value="">-- Select Site --</option>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Or Enter Location Name</label>
                <input
                  type="text"
                  value={form.location_name}
                  onChange={(e) => updateField('location_name', e.target.value)}
                  placeholder="IOCL Guwahati Refinery"
                  className={inputCls}
                />
              </div>
            </div>

            {/* Passport Photograph Box */}
            <div className="flex flex-col items-center justify-center p-2.5 bg-white border border-slate-300 rounded-md">
              <div className="w-[88px] h-[108px] border border-dashed border-slate-400 rounded bg-slate-50 flex items-center justify-center overflow-hidden">
                {photoPreviewUrl ? (
                  <img
                    src={photoPreviewUrl}
                    alt="Passport preview"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <span className="text-[10px] text-center text-slate-400 px-1 leading-tight">
                    Colour Passport Photo
                  </span>
                )}
              </div>
              <input
                ref={photoInputRef}
                type="file"
                accept="image/jpeg,image/png"
                onChange={handlePhotoSelected}
                className="hidden"
              />
              <button
                type="button"
                disabled={uploadingPhoto}
                onClick={() => photoInputRef.current?.click()}
                className="mt-2 inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-[#0B4EA2] text-white rounded hover:bg-[#083B7D]"
              >
                {uploadingPhoto ? <Loader2 className="w-3 h-3 animate-spin" /> : <Camera className="w-3 h-3" />}
                {photoPreviewUrl ? 'Change Photo' : 'Upload Photo'}
              </button>
              <span className="text-[10px] text-slate-500 mt-1">JPG / PNG, max 5 MB</span>
            </div>
          </div>

          {/* Section 1-3: Worker Personal Details */}
          <div className="p-3.5 bg-white border border-slate-200 rounded-lg space-y-3">
            <div className="text-xs font-bold uppercase tracking-wide text-[#0B4EA2]">
              1–3. Worker Personal Particulars
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className={labelCls}>1. Full Name *</label>
                <input
                  type="text"
                  value={form.full_name}
                  onChange={(e) => updateField('full_name', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>2. Father&apos;s / Husband&apos;s Name *</label>
                <input
                  type="text"
                  value={form.father_name}
                  onChange={(e) => updateField('father_name', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>3a. Date of Birth *</label>
                <input
                  type="date"
                  value={form.date_of_birth}
                  onChange={(e) => updateField('date_of_birth', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>3b. Age (Years)</label>
                <input
                  type="text"
                  value={form.age}
                  onChange={(e) => updateField('age', e.target.value)}
                  placeholder="Auto from DOB"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>3c. Blood Group *</label>
                <select
                  value={form.blood_group}
                  onChange={(e) => updateField('blood_group', e.target.value)}
                  className={selectCls}
                >
                  {BLOOD_GROUPS.map((bg) => (
                    <option key={bg || 'none'} value={bg}>
                      {bg || '-- Select --'}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>3d. Identification Mark *</label>
                <input
                  type="text"
                  value={form.identification_mark}
                  onChange={(e) => updateField('identification_mark', e.target.value)}
                  placeholder="e.g. Mole on right cheek / Cut mark on left hand"
                  className={inputCls}
                />
              </div>
            </div>
          </div>

          {/* Section 4-7: Addresses & Contact */}
          <div className="p-3.5 bg-white border border-slate-200 rounded-lg space-y-3">
            <div className="flex items-center justify-between">
              <div className="text-xs font-bold uppercase tracking-wide text-[#0B4EA2]">
                4–7. Present, Past &amp; Permanent Address Details
              </div>
              <button
                type="button"
                onClick={() => updateField('permanent_address', form.present_address)}
                className="text-[11px] font-medium text-[#0B4EA2] hover:underline"
              >
                Copy Present Address to Permanent
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label className={labelCls}>4a. Present Residential Address *</label>
                <input
                  type="text"
                  value={form.present_address}
                  onChange={(e) => updateField('present_address', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>4b. Period of Stay *</label>
                <input
                  type="text"
                  value={form.present_period_of_stay}
                  onChange={(e) => updateField('present_period_of_stay', e.target.value)}
                  placeholder="e.g. Jan 2023 to Present"
                  className={inputCls}
                />
              </div>
              <div className="sm:col-span-3">
                <label className={labelCls}>5. Past / Previous Residential Address</label>
                <input
                  type="text"
                  value={form.past_address}
                  onChange={(e) => updateField('past_address', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>6a. Village / Town</label>
                <input
                  type="text"
                  value={form.village_town}
                  onChange={(e) => updateField('village_town', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>6b. Post Office (P.O.)</label>
                <input
                  type="text"
                  value={form.post_office}
                  onChange={(e) => updateField('post_office', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>6c. Police Station (P.S.) *</label>
                <input
                  type="text"
                  value={form.police_station}
                  onChange={(e) => updateField('police_station', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>6d. District *</label>
                <input
                  type="text"
                  value={form.district}
                  onChange={(e) => updateField('district', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>6e. PIN Code *</label>
                <input
                  type="text"
                  value={form.pin_code}
                  onChange={(e) => updateField('pin_code', e.target.value)}
                  maxLength={10}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>6f. State *</label>
                <input
                  type="text"
                  value={form.state}
                  onChange={(e) => updateField('state', e.target.value)}
                  placeholder="Assam"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>6g. Mobile Number *</label>
                <input
                  type="tel"
                  value={form.mobile_number}
                  onChange={(e) => updateField('mobile_number', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div className="sm:col-span-2">
                <label className={labelCls}>7. Permanent Home Address *</label>
                <input
                  type="text"
                  value={form.permanent_address}
                  onChange={(e) => updateField('permanent_address', e.target.value)}
                  className={inputCls}
                />
              </div>
            </div>
          </div>

          {/* Section 8-10: Identity & Employment History */}
          <div className="p-3.5 bg-white border border-slate-200 rounded-lg space-y-3">
            <div className="text-xs font-bold uppercase tracking-wide text-[#0B4EA2]">
              8–10. Identity Proof, Place of Birth &amp; Previous Employment
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className={labelCls}>8a. Aadhaar Number (Encrypted at Rest)</label>
                <input
                  type="text"
                  value={form.aadhaar_number}
                  onChange={(e) => updateField('aadhaar_number', e.target.value)}
                  placeholder={workerMeta?.aadhaar_masked ? `Profile masked: ${workerMeta.aadhaar_masked}` : '12-digit Aadhaar'}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>8b. Other Govt.-Approved ID Type</label>
                <select
                  value={form.id_proof_type}
                  onChange={(e) => updateField('id_proof_type', e.target.value)}
                  className={selectCls}
                >
                  {ID_PROOF_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>8c. Other Govt. ID Number</label>
                <input
                  type="text"
                  value={form.other_govt_id_number}
                  onChange={(e) => updateField('other_govt_id_number', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>8d. PAN Number</label>
                <input
                  type="text"
                  value={form.pan_number}
                  onChange={(e) => updateField('pan_number', e.target.value.toUpperCase())}
                  placeholder="ABCDE1234F"
                  className={inputCls}
                />
              </div>
              <div className="sm:col-span-2">
                <label className={labelCls}>9. Place of Birth (Village/Town, District, State) *</label>
                <input
                  type="text"
                  value={form.place_of_birth}
                  onChange={(e) => updateField('place_of_birth', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div className="sm:col-span-3">
                <label className={labelCls}>10. Previous Contract Employment Details</label>
                <input
                  type="text"
                  value={form.previous_contract_employment}
                  onChange={(e) => updateField('previous_contract_employment', e.target.value)}
                  placeholder="Contractor name, refinery/plant, nature of work, period"
                  className={inputCls}
                />
              </div>
            </div>
          </div>

          {/* Section 11: 5-Year Residence History */}
          <div className="p-3.5 bg-white border border-slate-200 rounded-lg space-y-2.5">
            <div className="text-xs font-bold uppercase tracking-wide text-[#0B4EA2]">
              11. Residence History for the Last Five (5) Years
            </div>
            <div className="space-y-2">
              {form.residence_history.map((entry, idx) => (
                <div key={idx} className="grid grid-cols-1 sm:grid-cols-12 gap-2 p-2 bg-slate-50 rounded border border-slate-200">
                  <div className="sm:col-span-2">
                    <label className="text-[10px] font-semibold text-slate-600">From ({idx + 1})</label>
                    <input
                      type="text"
                      value={entry.from_date}
                      onChange={(e) => {
                        const copy = [...form.residence_history];
                        copy[idx] = { ...copy[idx], from_date: e.target.value };
                        updateField('residence_history', copy);
                      }}
                      placeholder="MM/YYYY"
                      className={inputCls}
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="text-[10px] font-semibold text-slate-600">To</label>
                    <input
                      type="text"
                      value={entry.to_date}
                      onChange={(e) => {
                        const copy = [...form.residence_history];
                        copy[idx] = { ...copy[idx], to_date: e.target.value };
                        updateField('residence_history', copy);
                      }}
                      placeholder="MM/YYYY"
                      className={inputCls}
                    />
                  </div>
                  <div className="sm:col-span-5">
                    <label className="text-[10px] font-semibold text-slate-600">Complete Address</label>
                    <input
                      type="text"
                      value={entry.address}
                      onChange={(e) => {
                        const copy = [...form.residence_history];
                        copy[idx] = { ...copy[idx], address: e.target.value };
                        updateField('residence_history', copy);
                      }}
                      className={inputCls}
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label className="text-[10px] font-semibold text-slate-600">Police Station &amp; District</label>
                    <input
                      type="text"
                      value={entry.police_station_district}
                      onChange={(e) => {
                        const copy = [...form.residence_history];
                        copy[idx] = { ...copy[idx], police_station_district: e.target.value };
                        updateField('residence_history', copy);
                      }}
                      className={inputCls}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Section 12-13: Arrest/Prosecution Declaration & Two References */}
          <div className="p-3.5 bg-white border border-slate-200 rounded-lg space-y-3">
            <div className="text-xs font-bold uppercase tracking-wide text-[#0B4EA2]">
              12–13. Antecedent Declaration &amp; Two References
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className={labelCls}>12a. Ever Arrested / Prosecuted / Convicted? *</label>
                <select
                  value={form.arrest_prosecution_flag}
                  onChange={(e) =>
                    updateField('arrest_prosecution_flag', e.target.value as 'No' | 'Yes' | '')
                  }
                  className={selectCls}
                >
                  <option value="">-- Select --</option>
                  <option value="No">No</option>
                  <option value="Yes">Yes (Specify Details)</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className={labelCls}>12b. Case / Court Details (Required if Yes)</label>
                <input
                  type="text"
                  value={form.arrest_prosecution_details}
                  onChange={(e) => updateField('arrest_prosecution_details', e.target.value)}
                  disabled={form.arrest_prosecution_flag !== 'Yes'}
                  placeholder="Leave blank if No"
                  className={inputCls}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              {[0, 1].map((idx) => (
                <div key={idx} className="p-2.5 bg-slate-50 border border-slate-200 rounded space-y-2">
                  <div className="text-[11px] font-semibold text-slate-700">13. Reference {idx + 1} *</div>
                  <input
                    type="text"
                    value={form.references[idx].name}
                    onChange={(e) => {
                      const copy: [ReferencePerson, ReferencePerson] = [
                        { ...form.references[0] },
                        { ...form.references[1] },
                      ];
                      copy[idx].name = e.target.value;
                      updateField('references', copy);
                    }}
                    placeholder="Full Name"
                    className={inputCls}
                  />
                  <input
                    type="text"
                    value={form.references[idx].address}
                    onChange={(e) => {
                      const copy: [ReferencePerson, ReferencePerson] = [
                        { ...form.references[0] },
                        { ...form.references[1] },
                      ];
                      copy[idx].address = e.target.value;
                      updateField('references', copy);
                    }}
                    placeholder="Complete Address"
                    className={inputCls}
                  />
                  <input
                    type="tel"
                    value={form.references[idx].mobile}
                    onChange={(e) => {
                      const copy: [ReferencePerson, ReferencePerson] = [
                        { ...form.references[0] },
                        { ...form.references[1] },
                      ];
                      copy[idx].mobile = e.target.value;
                      updateField('references', copy);
                    }}
                    placeholder="Contact Mobile Number"
                    className={inputCls}
                  />
                </div>
              ))}
            </div>
          </div>

          {/* Section 14: UAN, PF, Bank & Previous Pass */}
          <div className="p-3.5 bg-white border border-slate-200 rounded-lg space-y-3">
            <div className="text-xs font-bold uppercase tracking-wide text-[#0B4EA2]">
              14. UAN, PF, Bank Account &amp; Previous Gate Pass Details
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className={labelCls}>UAN Number</label>
                <input
                  type="text"
                  value={form.uan_number}
                  onChange={(e) => updateField('uan_number', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Previous PF Number</label>
                <input
                  type="text"
                  value={form.previous_pf_number}
                  onChange={(e) => updateField('previous_pf_number', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Previous Pass Reference</label>
                <input
                  type="text"
                  value={form.previous_pass_reference}
                  onChange={(e) => updateField('previous_pass_reference', e.target.value)}
                  placeholder="Pass No. & Validity"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Bank Name</label>
                <input
                  type="text"
                  value={form.bank_name}
                  onChange={(e) => updateField('bank_name', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Bank Branch</label>
                <input
                  type="text"
                  value={form.bank_branch}
                  onChange={(e) => updateField('bank_branch', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Bank Account No. (Encrypted)</label>
                <input
                  type="text"
                  value={form.bank_account_number}
                  onChange={(e) => updateField('bank_account_number', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>IFSC Code</label>
                <input
                  type="text"
                  value={form.bank_ifsc}
                  onChange={(e) => updateField('bank_ifsc', e.target.value.toUpperCase())}
                  className={inputCls}
                />
              </div>
            </div>
          </div>

          {/* Section 15-16: TT Crew & Security Guard Specifics */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div
              className={`p-3.5 border rounded-lg space-y-2.5 ${
                form.category_type === 'TT Crew'
                  ? 'bg-blue-50/60 border-blue-300'
                  : 'bg-white border-slate-200'
              }`}
            >
              <div className="text-xs font-bold uppercase tracking-wide text-[#0B4EA2]">
                15. For TT Crew Only {form.category_type === 'TT Crew' ? '(Required)' : '(Optional)'}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className={labelCls}>Driving Licence Number</label>
                  <input
                    type="text"
                    value={form.tt_driving_licence_no}
                    onChange={(e) => updateField('tt_driving_licence_no', e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>DL Validity Date</label>
                  <input
                    type="date"
                    value={form.tt_dl_validity}
                    onChange={(e) => updateField('tt_dl_validity', e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Issuing Authority (RTO)</label>
                  <input
                    type="text"
                    value={form.tt_issuing_authority}
                    onChange={(e) => updateField('tt_issuing_authority', e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Vehicle Registration No.</label>
                  <input
                    type="text"
                    value={form.tt_vehicle_reg_no}
                    onChange={(e) => updateField('tt_vehicle_reg_no', e.target.value.toUpperCase())}
                    placeholder="AS01XX1234"
                    className={inputCls}
                  />
                </div>
              </div>
            </div>

            <div
              className={`p-3.5 border rounded-lg space-y-2.5 ${
                form.category_type === 'Security Guard'
                  ? 'bg-blue-50/60 border-blue-300'
                  : 'bg-white border-slate-200'
              }`}
            >
              <div className="text-xs font-bold uppercase tracking-wide text-[#0B4EA2]">
                16. For Security Guards Only{' '}
                {form.category_type === 'Security Guard' ? '(Required)' : '(Optional)'}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className={labelCls}>ESM / Non-ESM Status</label>
                  <select
                    value={form.sg_esm_status}
                    onChange={(e) =>
                      updateField('sg_esm_status', e.target.value as '' | 'ESM' | 'Non-ESM')
                    }
                    className={selectCls}
                  >
                    <option value="">-- N/A --</option>
                    <option value="ESM">ESM (Ex-Serviceman)</option>
                    <option value="Non-ESM">Non-ESM</option>
                  </select>
                </div>
                <div>
                  <label className={labelCls}>Service Book Reference</label>
                  <input
                    type="text"
                    value={form.sg_service_book_ref}
                    onChange={(e) => updateField('sg_service_book_ref', e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className={labelCls}>Rank / Force / Unit (if ESM)</label>
                  <input
                    type="text"
                    value={form.sg_rank_unit}
                    onChange={(e) => updateField('sg_rank_unit', e.target.value)}
                    className={inputCls}
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Section 17: Worker Declaration */}
          <div className="p-3.5 bg-white border border-slate-200 rounded-lg space-y-3">
            <div className="text-xs font-bold uppercase tracking-wide text-[#0B4EA2]">
              17. Worker Declaration Place &amp; Date
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Declaration Place</label>
                <input
                  type="text"
                  value={form.declaration_place}
                  onChange={(e) => updateField('declaration_place', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Declaration Date</label>
                <input
                  type="date"
                  value={form.declaration_date}
                  onChange={(e) => updateField('declaration_date', e.target.value)}
                  className={inputCls}
                />
              </div>
            </div>
          </div>

          {/* Section 18: Contractor Details */}
          <div className="p-3.5 bg-white border border-slate-200 rounded-lg space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-bold uppercase tracking-wide text-[#0B4EA2]">
                18. Contractor / Agency Particulars &amp; Work Order Details
              </div>
              {isAdmin && (
                <button
                  type="button"
                  disabled={savingDefaults}
                  onClick={() => void handleSaveContractorDefaults()}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0B4EA2] hover:underline"
                >
                  {savingDefaults ? <Loader2 className="w-3 h-3 animate-spin" /> : <Save className="w-3 h-3" />}
                  Save as Default Contractor Details
                </button>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className={labelCls}>Contractor / Firm Name *</label>
                <input
                  type="text"
                  value={form.contractor_name}
                  onChange={(e) => updateField('contractor_name', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Contractor&apos;s Father&apos;s Name</label>
                <input
                  type="text"
                  value={form.contractor_father_name}
                  onChange={(e) => updateField('contractor_father_name', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Contractor Mobile Number *</label>
                <input
                  type="tel"
                  value={form.contractor_mobile}
                  onChange={(e) => updateField('contractor_mobile', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div className="sm:col-span-3">
                <label className={labelCls}>Contractor Full Postal Address *</label>
                <input
                  type="text"
                  value={form.contractor_address}
                  onChange={(e) => updateField('contractor_address', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Contractor PAN (Encrypted)</label>
                <input
                  type="text"
                  value={form.contractor_pan}
                  onChange={(e) => updateField('contractor_pan', e.target.value.toUpperCase())}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Contractor Aadhaar (Encrypted)</label>
                <input
                  type="text"
                  value={form.contractor_aadhaar}
                  onChange={(e) => updateField('contractor_aadhaar', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Work Order Number *</label>
                <input
                  type="text"
                  value={form.work_order_number}
                  onChange={(e) => updateField('work_order_number', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Work Order Date</label>
                <input
                  type="date"
                  value={form.work_order_date}
                  onChange={(e) => updateField('work_order_date', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>WO Completion Date *</label>
                <input
                  type="date"
                  value={form.work_order_completion_date}
                  onChange={(e) => updateField('work_order_completion_date', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Contractor PF Code</label>
                <input
                  type="text"
                  value={form.contractor_pf_code}
                  onChange={(e) => updateField('contractor_pf_code', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Contractor ESI Code</label>
                <input
                  type="text"
                  value={form.contractor_esi_code}
                  onChange={(e) => updateField('contractor_esi_code', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div className="sm:col-span-2">
                <label className={labelCls}>Name of Work / Contract Description *</label>
                <input
                  type="text"
                  value={form.name_of_work}
                  onChange={(e) => updateField('name_of_work', e.target.value)}
                  className={inputCls}
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* VIEW 2: EXACT 2-PAGE A4 PREVIEW & GENERATED PDF DOWNLOAD / PRINT  */}
      {/* ================================================================= */}
      {subView === 'preview' && (
        <div className="space-y-4 max-h-[66vh] overflow-y-auto pr-1">
          {/* Generated PDF Action Strip */}
          <div className="flex flex-wrap items-center justify-between gap-2 p-3 bg-blue-50 border border-blue-200 rounded-lg">
            <div className="text-xs text-blue-950">
              {pdfFileId ? (
                <span className="inline-flex items-center gap-1.5 font-semibold">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  Print-ready 2-page A4 PDF generated &amp; saved to Worker Profile ({activeCode})
                </span>
              ) : (
                <span className="font-medium">
                  Live 2-Page A4 Layout Preview — click <strong>Generate PDF</strong> to create and save the final
                  print-ready PDF.
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              {pdfFileId && (
                <>
                  <button
                    type="button"
                    onClick={() => void handleDownloadPdf(pdfFileId, activeCode)}
                    className={btnSecondary}
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download PDF
                  </button>
                  <button
                    type="button"
                    onClick={() => void handlePrintPdf(pdfFileId)}
                    className={btnPrimary}
                  >
                    <Printer className="w-3.5 h-3.5" />
                    Print A4 PDF
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Embedded Actual Generated PDF Viewer when available */}
          {pdfPreviewUrl && (
            <div className="border border-slate-300 rounded-lg overflow-hidden bg-slate-100">
              <div className="px-3 py-1.5 bg-slate-200 text-[11px] font-semibold text-slate-700 flex items-center justify-between">
                <span>Generated Official 2-Page A4 PDF ({activeCode})</span>
                <span>A4 Portrait (210 mm × 297 mm)</span>
              </div>
              <iframe
                src={pdfPreviewUrl}
                title={`IOCL Gate Pass PDF ${activeCode}`}
                className="w-full h-[520px] bg-white"
              />
            </div>
          )}

          {/* Live HTML A4 Sheet Mirror (Page 1 & Page 2) */}
          <div className="space-y-4">
            {/* PAGE 1 */}
            <div className="bg-white border-2 border-slate-800 p-4 text-[11px] text-slate-900 shadow-sm">
              <div className="flex gap-3 mb-2">
                <div className="flex-1 border border-slate-700 bg-slate-50 p-2 text-center flex flex-col justify-between">
                  <div>
                    <div className="text-xs font-bold text-[#0B4EA2]">
                      INDIAN OIL CORPORATION LIMITED (REFINERIES DIVISION)
                    </div>
                    <div className="text-[11px] font-bold">
                      {(form.refinery_unit || 'IOCL GUWAHATI REFINERY').toUpperCase()}, NOONMATI, GUWAHATI – 781020
                    </div>
                    <div className="border-t border-[#0B4EA2] my-1" />
                    <div className="text-[11px] font-bold">
                      APPLICATION FORM FOR CONTRACTOR WORKER GATE PASS &amp; CHARACTER / ANTECEDENT VERIFICATION
                    </div>
                  </div>
                  <div className="text-[10px] text-slate-600 pt-1 border-t border-slate-300 flex flex-wrap justify-between gap-2">
                    <span>
                      Ref: <strong>{activeCode}</strong> (v{activeVersion}) | Worker ID:{' '}
                      <strong>{workerMeta?.staff_code || `W-${workerId}`}</strong>
                    </span>
                    <span>
                      Category: <strong>{form.category_type}</strong> | WO:{' '}
                      <strong>{form.work_order_number || '—'}</strong>
                    </span>
                  </div>
                </div>
                <div className="w-[88px] h-[108px] border border-slate-900 bg-white flex items-center justify-center overflow-hidden shrink-0">
                  {photoPreviewUrl ? (
                    <img src={photoPreviewUrl} alt="Worker" className="w-full h-full object-cover" />
                  ) : (
                    <span className="text-[9px] font-semibold text-slate-400 text-center px-1">
                      AFFIX RECENT COLOUR PASSPORT PHOTOGRAPH
                    </span>
                  )}
                </div>
              </div>

              <div className="bg-blue-50 border border-slate-700 px-2 py-1 text-[10px] font-bold text-[#0B4EA2]">
                PART I — WORKER PERSONAL PARTICULARS, ADDRESSES &amp; ANTECEDENT VERIFICATION
              </div>
              <table className="w-full border-collapse text-[10.5px]">
                <tbody>
                  <tr>
                    <td className="border border-slate-700 bg-slate-50 w-7 text-center font-bold p-1">1</td>
                    <td className="border border-slate-700 font-semibold p-1 w-48">Full Name (BLOCK LETTERS)</td>
                    <td className="border border-slate-700 p-1 font-bold uppercase" colSpan={3}>
                      {form.full_name}
                    </td>
                  </tr>
                  <tr>
                    <td className="border border-slate-700 bg-slate-50 text-center font-bold p-1">2</td>
                    <td className="border border-slate-700 font-semibold p-1">Father&apos;s / Husband&apos;s Name</td>
                    <td className="border border-slate-700 p-1 uppercase" colSpan={3}>
                      {form.father_name}
                    </td>
                  </tr>
                  <tr>
                    <td className="border border-slate-700 bg-slate-50 text-center font-bold p-1">3</td>
                    <td className="border border-slate-700 p-1">
                      <span className="text-[9px] font-bold text-slate-500 block">Date of Birth</span>
                      {fmtDate(form.date_of_birth)}
                    </td>
                    <td className="border border-slate-700 p-1">
                      <span className="text-[9px] font-bold text-slate-500 block">Age / Blood Group</span>
                      {form.age || computeAgeClient(form.date_of_birth)} {form.blood_group ? `/ ${form.blood_group}` : ''}
                    </td>
                    <td className="border border-slate-700 p-1" colSpan={2}>
                      <span className="text-[9px] font-bold text-slate-500 block">Identification Mark</span>
                      {form.identification_mark}
                    </td>
                  </tr>
                  <tr>
                    <td className="border border-slate-700 bg-slate-50 text-center font-bold p-1">4</td>
                    <td className="border border-slate-700 p-1" colSpan={3}>
                      <span className="text-[9px] font-bold text-slate-500 block">Present Residential Address</span>
                      {form.present_address}
                    </td>
                    <td className="border border-slate-700 p-1">
                      <span className="text-[9px] font-bold text-slate-500 block">Period of Stay</span>
                      {form.present_period_of_stay}
                    </td>
                  </tr>
                  <tr>
                    <td className="border border-slate-700 bg-slate-50 text-center font-bold p-1">5</td>
                    <td className="border border-slate-700 font-semibold p-1">Past Address</td>
                    <td className="border border-slate-700 p-1" colSpan={3}>
                      {form.past_address}
                    </td>
                  </tr>
                  <tr>
                    <td className="border border-slate-700 bg-slate-50 text-center font-bold p-1" rowSpan={2}>
                      6
                    </td>
                    <td className="border border-slate-700 p-1">
                      <span className="text-[9px] font-bold text-slate-500 block">Village / Town</span>
                      {form.village_town}
                    </td>
                    <td className="border border-slate-700 p-1">
                      <span className="text-[9px] font-bold text-slate-500 block">Post Office</span>
                      {form.post_office}
                    </td>
                    <td className="border border-slate-700 p-1" colSpan={2}>
                      <span className="text-[9px] font-bold text-slate-500 block">Police Station</span>
                      {form.police_station}
                    </td>
                  </tr>
                  <tr>
                    <td className="border border-slate-700 p-1">
                      <span className="text-[9px] font-bold text-slate-500 block">District</span>
                      {form.district}
                    </td>
                    <td className="border border-slate-700 p-1">
                      <span className="text-[9px] font-bold text-slate-500 block">PIN Code</span>
                      {form.pin_code}
                    </td>
                    <td className="border border-slate-700 p-1">
                      <span className="text-[9px] font-bold text-slate-500 block">State</span>
                      {form.state}
                    </td>
                    <td className="border border-slate-700 p-1 font-semibold">
                      <span className="text-[9px] font-bold text-slate-500 block">Mobile Number</span>
                      {form.mobile_number}
                    </td>
                  </tr>
                  <tr>
                    <td className="border border-slate-700 bg-slate-50 text-center font-bold p-1">7</td>
                    <td className="border border-slate-700 font-semibold p-1">Permanent Address</td>
                    <td className="border border-slate-700 p-1" colSpan={3}>
                      {form.permanent_address}
                    </td>
                  </tr>
                  <tr>
                    <td className="border border-slate-700 bg-slate-50 text-center font-bold p-1">8</td>
                    <td className="border border-slate-700 p-1" colSpan={3}>
                      <span className="text-[9px] font-bold text-slate-500 block">Aadhaar / Other Govt.-Approved ID</span>
                      <span className="font-semibold">
                        {form.aadhaar_number ? `Aadhaar: ${form.aadhaar_number}` : ''}
                        {form.aadhaar_number && form.other_govt_id_number ? ' | ' : ''}
                        {form.other_govt_id_number ? `${form.id_proof_type}: ${form.other_govt_id_number}` : ''}
                      </span>
                    </td>
                    <td className="border border-slate-700 p-1 font-semibold">
                      <span className="text-[9px] font-bold text-slate-500 block">PAN Number</span>
                      {form.pan_number}
                    </td>
                  </tr>
                  <tr>
                    <td className="border border-slate-700 bg-slate-50 text-center font-bold p-1">9</td>
                    <td className="border border-slate-700 font-semibold p-1">Place of Birth</td>
                    <td className="border border-slate-700 p-1" colSpan={3}>
                      {form.place_of_birth}
                    </td>
                  </tr>
                  <tr>
                    <td className="border border-slate-700 bg-slate-50 text-center font-bold p-1">10</td>
                    <td className="border border-slate-700 font-semibold p-1">Previous Contract Employment</td>
                    <td className="border border-slate-700 p-1" colSpan={3}>
                      {form.previous_contract_employment}
                    </td>
                  </tr>
                  <tr>
                    <td className="border border-slate-700 bg-slate-50 text-center font-bold p-1">11</td>
                    <td className="border border-slate-700 p-1" colSpan={4}>
                      <div className="font-bold text-[10px] mb-1">Residence History for the Last Five (5) Years</div>
                      <table className="w-full border-collapse text-[10px]">
                        <thead>
                          <tr className="bg-slate-50">
                            <th className="border border-slate-500 p-0.5 w-20">From</th>
                            <th className="border border-slate-500 p-0.5 w-20">To</th>
                            <th className="border border-slate-500 p-0.5 text-left">Complete Address</th>
                            <th className="border border-slate-500 p-0.5 text-left w-36">PS &amp; District</th>
                          </tr>
                        </thead>
                        <tbody>
                          {form.residence_history.map((r, i) => (
                            <tr key={i}>
                              <td className="border border-slate-500 p-0.5 text-center h-5">{r.from_date}</td>
                              <td className="border border-slate-500 p-0.5 text-center">{r.to_date}</td>
                              <td className="border border-slate-500 p-0.5">{r.address}</td>
                              <td className="border border-slate-500 p-0.5">{r.police_station_district}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </td>
                  </tr>
                  <tr>
                    <td className="border border-slate-700 bg-slate-50 text-center font-bold p-1">12</td>
                    <td className="border border-slate-700 p-1" colSpan={4}>
                      <span className="text-[9px] font-bold text-slate-500 block">
                        Arrest / Prosecution / Detention / Conviction Declaration
                      </span>
                      {form.arrest_prosecution_flag === 'Yes'
                        ? `YES — ${form.arrest_prosecution_details}`
                        : form.arrest_prosecution_flag === 'No'
                        ? 'NO — Never arrested, prosecuted, detained or convicted by any Court of Law.'
                        : ''}
                    </td>
                  </tr>
                  <tr>
                    <td className="border border-slate-700 bg-slate-50 text-center font-bold p-1">13</td>
                    <td className="border border-slate-700 p-1" colSpan={4}>
                      <div className="font-bold text-[10px] mb-1">Two References (Not Relatives)</div>
                      {form.references.map((ref, i) => (
                        <div key={i} className="text-[10px]">
                          <strong>{i + 1}.</strong> {ref.name} {ref.address ? `— ${ref.address}` : ''}{' '}
                          {ref.mobile ? `(Mob: ${ref.mobile})` : ''}
                        </div>
                      ))}
                    </td>
                  </tr>
                  <tr>
                    <td className="border border-slate-700 bg-slate-50 text-center font-bold p-1">14</td>
                    <td className="border border-slate-700 p-1" colSpan={2}>
                      <span className="text-[9px] font-bold text-slate-500 block">UAN / Previous PF No.</span>
                      {form.uan_number} {form.previous_pf_number ? `/ Prev PF: ${form.previous_pf_number}` : ''}
                    </td>
                    <td className="border border-slate-700 p-1" colSpan={2}>
                      <span className="text-[9px] font-bold text-slate-500 block">Bank Account &amp; Previous Pass</span>
                      {[form.bank_name, form.bank_account_number, form.bank_ifsc].filter(Boolean).join(' | ')}
                      {form.previous_pass_reference ? ` (Prev Pass: ${form.previous_pass_reference})` : ''}
                    </td>
                  </tr>
                </tbody>
              </table>
              <div className="text-[9px] text-slate-500 italic mt-1.5">
                Page 1 of 2 — IOCL Guwahati Refinery Gate Pass &amp; Character / Antecedent Verification Form
              </div>
            </div>

            {/* PAGE 2 */}
            <div className="bg-white border-2 border-slate-800 p-4 text-[11px] text-slate-900 shadow-sm space-y-2.5">
              <div className="bg-slate-50 border border-slate-700 p-1.5 font-bold text-[#0B4EA2] text-[10.5px]">
                INDIAN OIL CORPORATION LIMITED — {form.refinery_unit || 'IOCL Guwahati Refinery'} (PAGE 2 OF 2)
              </div>

              <div>
                <div className="bg-blue-50 border border-slate-700 px-2 py-0.5 text-[10px] font-bold text-[#0B4EA2]">
                  15. FOR TT CREW ONLY &nbsp;|&nbsp; 16. FOR SECURITY GUARDS ONLY
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 border-x border-b border-slate-700 text-[10px]">
                  <div className="p-1.5 border-r border-slate-700">
                    <span className="text-[9px] font-bold text-slate-500 block">DL No. &amp; Validity</span>
                    {form.tt_driving_licence_no} {form.tt_dl_validity ? `(${fmtDate(form.tt_dl_validity)})` : ''}
                  </div>
                  <div className="p-1.5 border-r border-slate-700">
                    <span className="text-[9px] font-bold text-slate-500 block">Issuing Authority / Vehicle No.</span>
                    {[form.tt_issuing_authority, form.tt_vehicle_reg_no].filter(Boolean).join(' / ')}
                  </div>
                  <div className="p-1.5 border-r border-slate-700">
                    <span className="text-[9px] font-bold text-slate-500 block">Security Guard ESM Status</span>
                    {form.sg_esm_status}
                  </div>
                  <div className="p-1.5">
                    <span className="text-[9px] font-bold text-slate-500 block">Service Book Ref. / Unit</span>
                    {[form.sg_service_book_ref, form.sg_rank_unit].filter(Boolean).join(' / ')}
                  </div>
                </div>
              </div>

              <div>
                <div className="bg-blue-50 border border-slate-700 px-2 py-0.5 text-[10px] font-bold text-[#0B4EA2]">
                  17. DECLARATION BY APPLICANT / WORKER
                </div>
                <div className="border-x border-b border-slate-700 p-2 text-[10px] space-y-3">
                  <p className="leading-snug">
                    I hereby solemnly declare that all particulars furnished by me in this Gate Pass and Character &amp;
                    Antecedent Verification Form are true, complete, and correct to the best of my knowledge and belief.
                    I understand that if any statement or document is found false or incorrect at any stage, my Gate Pass
                    is liable to be cancelled immediately without notice.
                  </p>
                  <div className="flex items-end justify-between pt-2">
                    <div>
                      <div>Place: <strong>{form.declaration_place || '____________'}</strong></div>
                      <div>Date: <strong>{fmtDate(form.declaration_date) || '____________'}</strong></div>
                    </div>
                    <div className="text-right border-t border-slate-700 pt-1 w-52 text-[9.5px] font-semibold">
                      Signature / LTI of Worker
                    </div>
                  </div>
                </div>
              </div>

              <div>
                <div className="bg-blue-50 border border-slate-700 px-2 py-0.5 text-[10px] font-bold text-[#0B4EA2]">
                  18. CONTRACTOR PARTICULARS &amp; CERTIFICATION
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 border-x border-b border-slate-700 text-[10px]">
                  <div className="p-1.5 border-r border-b border-slate-700">
                    <span className="text-[9px] font-bold text-slate-500 block">Contractor / Firm Name</span>
                    <strong>{form.contractor_name}</strong>
                  </div>
                  <div className="p-1.5 border-r border-b border-slate-700">
                    <span className="text-[9px] font-bold text-slate-500 block">Contractor&apos;s Father&apos;s Name</span>
                    {form.contractor_father_name}
                  </div>
                  <div className="p-1.5 border-b border-slate-700">
                    <span className="text-[9px] font-bold text-slate-500 block">Mobile / PAN / Aadhaar</span>
                    {[form.contractor_mobile, form.contractor_pan, form.contractor_aadhaar].filter(Boolean).join(' | ')}
                  </div>
                  <div className="p-1.5 border-r border-b border-slate-700 sm:col-span-3">
                    <span className="text-[9px] font-bold text-slate-500 block">Full Address</span>
                    {form.contractor_address}
                  </div>
                  <div className="p-1.5 border-r border-b border-slate-700">
                    <span className="text-[9px] font-bold text-slate-500 block">Work Order No. &amp; Date</span>
                    <strong>{form.work_order_number}</strong>{' '}
                    {form.work_order_date ? `(${fmtDate(form.work_order_date)})` : ''}
                  </div>
                  <div className="p-1.5 border-r border-b border-slate-700">
                    <span className="text-[9px] font-bold text-slate-500 block">WO Completion Date</span>
                    {fmtDate(form.work_order_completion_date)}
                  </div>
                  <div className="p-1.5 border-b border-slate-700">
                    <span className="text-[9px] font-bold text-slate-500 block">PF Code / ESI Code</span>
                    {[form.contractor_pf_code, form.contractor_esi_code].filter(Boolean).join(' / ')}
                  </div>
                  <div className="p-1.5 sm:col-span-3 flex items-end justify-between gap-4 pt-3">
                    <div>
                      <span className="text-[9px] font-bold text-slate-500 block">Name of Work</span>
                      {form.name_of_work}
                    </div>
                    <div className="text-right border-t border-slate-700 pt-1 w-56 text-[9.5px] font-bold text-[#0B4EA2] shrink-0">
                      Signature of Contractor with Seal
                    </div>
                  </div>
                </div>
              </div>

              <div>
                <div className="bg-blue-50 border border-slate-700 px-2 py-0.5 text-[10px] font-bold text-[#0B4EA2]">
                  19. OFFICIAL ENDORSEMENTS &amp; PASS ISSUANCE (FOR OFFICE USE ONLY)
                </div>
                <div className="grid grid-cols-2 border-x border-b border-slate-700 text-[9.5px]">
                  {[
                    '1. EIC / SIC (Signature, Name, Date & Stamp)',
                    '2. HOD / Principal Employer (Signature, Name, Date & Stamp)',
                    '3. HR Department (Security) (Signature, Date & Stamp)',
                    '4. CISF Pass Section (Pass No., Validity, Signature & Stamp)',
                  ].map((title, idx) => (
                    <div
                      key={title}
                      className={`p-2 h-20 flex flex-col justify-between ${
                        idx % 2 === 0 ? 'border-r border-slate-700' : ''
                      } ${idx < 2 ? 'border-b border-slate-700' : ''}`}
                    >
                      <div className="font-bold text-[#0B4EA2]">{title}</div>
                      <div className="border-t border-slate-400 pt-0.5 text-slate-500 text-[8.5px]">
                        Signature &amp; Official Rubber Stamp
                      </div>
                    </div>
                  ))}
                </div>
              </div>
              <div className="text-[9px] text-slate-500 italic">
                Page 2 of 2 — Generated application form; not officially approved or police-verified until signed &amp;
                stamped by competent IOCL/CISF authorities.
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* VIEW 3: PREVIOUS FORMS, VERSIONS, STATUS & AUDIT HISTORY          */}
      {/* ================================================================= */}
      {subView === 'history' && (
        <div className="space-y-4 max-h-[65vh] overflow-y-auto pr-1">
          {forms.length === 0 ? (
            <div className="p-8 text-center border border-dashed border-slate-300 rounded-lg text-sm text-slate-500">
              No saved Gate Pass forms yet for this worker. Fill the form and click <strong>Save Draft</strong> or{' '}
              <strong>Generate PDF</strong>.
            </div>
          ) : (
            <div className="overflow-x-auto border border-slate-200 rounded-lg">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <th className="py-2.5 px-3">Version / Ref</th>
                    <th className="py-2.5 px-3">Work Order &amp; Location</th>
                    <th className="py-2.5 px-3">Category</th>
                    <th className="py-2.5 px-3">Created</th>
                    <th className="py-2.5 px-3">Status</th>
                    <th className="py-2.5 px-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {forms.map((f) => (
                    <tr
                      key={f.id}
                      className={f.id === activeFormId ? 'bg-blue-50/50' : 'hover:bg-slate-50'}
                    >
                      <td className="py-2.5 px-3">
                        <div className="font-mono font-semibold text-slate-900">{f.application_code}</div>
                        <div className="text-[11px] text-slate-500">
                          v{f.version_number} {f.pdf_file_id ? '• PDF Ready' : '• No PDF yet'}
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-medium text-slate-800">{f.work_order_number || '—'}</div>
                        <div className="text-[11px] text-slate-500">{f.location_name || '—'}</div>
                      </td>
                      <td className="py-2.5 px-3 text-slate-700">{f.category_type}</td>
                      <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">
                        <div>{String(f.created_at || '').slice(0, 10)}</div>
                        <div className="text-[10px] text-slate-400">by {f.created_by_name}</div>
                      </td>
                      <td className="py-2.5 px-3">
                        <GatePassStatusBadge status={f.status} />
                        {f.status_remarks && (
                          <div className="text-[10px] text-slate-500 mt-0.5 max-w-[160px] truncate" title={f.status_remarks}>
                            {f.status_remarks}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              selectSavedForm(f);
                              setSubView('form');
                            }}
                            className="text-[#0B4EA2] hover:underline font-medium"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              selectSavedForm(f);
                              setSubView('preview');
                            }}
                            className="text-slate-700 hover:underline font-medium"
                          >
                            Preview
                          </button>
                          {f.pdf_file_id && (
                            <>
                              <button
                                type="button"
                                onClick={() => void handleDownloadPdf(f.pdf_file_id!, f.application_code)}
                                className="inline-flex items-center gap-0.5 text-emerald-700 hover:underline font-medium"
                                title="Download PDF"
                              >
                                <Download className="w-3 h-3" />
                                PDF
                              </button>
                              <button
                                type="button"
                                onClick={() => void handlePrintPdf(f.pdf_file_id!)}
                                className="inline-flex items-center gap-0.5 text-slate-700 hover:underline font-medium"
                                title="Print A4 PDF"
                              >
                                <Printer className="w-3 h-3" />
                                Print
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleCreateNewVersion(f.id)}
                            className="inline-flex items-center gap-0.5 text-indigo-700 hover:underline font-medium"
                            title="Replace via a new version while keeping historical PDF"
                          >
                            <CopyPlus className="w-3 h-3" />
                            New Ver
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setStatusModalForm(f);
                              setNextStatusChoice(f.status);
                              setStatusRemarks(f.status_remarks || '');
                            }}
                            className="inline-flex items-center gap-0.5 text-amber-700 hover:underline font-medium"
                          >
                            <ShieldCheck className="w-3 h-3" />
                            Status
                          </button>
                          {canDelete && (
                            <button
                              type="button"
                              onClick={() => {
                                setDeleteTarget(f);
                                setDeleteReason('');
                              }}
                              className="inline-flex items-center gap-0.5 text-red-600 hover:underline font-medium"
                            >
                              <Trash2 className="w-3 h-3" />
                              Remove
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* Status Update Inline Panel */}
          {statusModalForm && (
            <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-lg space-y-2.5">
              <div className="text-xs font-bold text-amber-950">
                Update Status for {statusModalForm.application_code} (v{statusModalForm.version_number})
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div>
                  <label className={labelCls}>Application Status</label>
                  <select
                    value={nextStatusChoice}
                    onChange={(e) => setNextStatusChoice(e.target.value as GatePassStatus)}
                    className={selectCls}
                  >
                    <option value="Draft">Draft</option>
                    <option value="Ready for Review">Ready for Review</option>
                    <option value="Submitted">Submitted</option>
                    {canApprove && <option value="Approved">Approved (Admin Verified)</option>}
                    {canApprove && <option value="Rejected">Rejected (Admin)</option>}
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label className={labelCls}>Status / Verification Remarks</label>
                  <input
                    type="text"
                    value={statusRemarks}
                    onChange={(e) => setStatusRemarks(e.target.value)}
                    placeholder="e.g. Submitted to HR Security Cell / CISF Pass No. issued..."
                    className={inputCls}
                  />
                </div>
              </div>
              <div className="flex items-center justify-end gap-2">
                <button type="button" onClick={() => setStatusModalForm(null)} className={btnSecondary}>
                  Cancel
                </button>
                <button type="button" disabled={saving} onClick={() => void handleUpdateStatus()} className={btnPrimary}>
                  Save Status
                </button>
              </div>
            </div>
          )}

          {/* Admin Remove Confirmation Inline Panel */}
          {deleteTarget && canDelete && (
            <div className="p-3.5 bg-red-50 border border-red-200 rounded-lg space-y-2.5">
              <div className="text-xs font-bold text-red-900">
                Remove / Archive {deleteTarget.application_code} (Admin Only)
              </div>
              <input
                type="text"
                value={deleteReason}
                onChange={(e) => setDeleteReason(e.target.value)}
                placeholder="Enter mandatory audit reason (min 3 characters)"
                className={inputCls}
              />
              <div className="flex items-center justify-end gap-2">
                <button type="button" onClick={() => setDeleteTarget(null)} className={btnSecondary}>
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleDeleteForm()}
                  className="px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white text-xs font-semibold rounded-md"
                >
                  Confirm Archive
                </button>
              </div>
            </div>
          )}

          {/* Audit Trail Table */}
          {auditLogs.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-xs font-bold text-slate-700">Gate Pass Audit History</div>
              <div className="overflow-x-auto border border-slate-200 rounded-lg">
                <table className="w-full text-left border-collapse text-[11px]">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <th className="py-2 px-3">Date &amp; Time</th>
                      <th className="py-2 px-3">Action</th>
                      <th className="py-2 px-3">Details</th>
                      <th className="py-2 px-3">By</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {auditLogs.map((a) => (
                      <tr key={a.id}>
                        <td className="py-1.5 px-3 text-slate-500 whitespace-nowrap">{a.changed_at}</td>
                        <td className="py-1.5 px-3 font-semibold text-slate-700">{a.action}</td>
                        <td className="py-1.5 px-3 text-slate-700">{a.details}</td>
                        <td className="py-1.5 px-3 text-slate-600 whitespace-nowrap">{a.changed_by_name}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
