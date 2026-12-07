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
  FolderOpen,
  History,
  Loader2,
  Paperclip,
  Pencil,
  Printer,
  RefreshCw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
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

type GatePassStatus = 'Draft' | 'Ready for Review' | 'Submitted' | 'Approved' | 'Rejected';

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

  // Particulars 1–6
  full_name: string;
  father_name: string;
  date_of_birth: string;
  age: string;
  blood_group: string;
  identification_mark: string;

  // Particular 7(A): Present Address (Period of Stay)
  present_address: string;
  present_period_of_stay: string;
  village_town: string;
  post_office: string;
  police_station: string;
  district: string;
  pin_code: string;
  state: string;
  mobile_number: string;

  // Particular 7(B): Past Address (Period)
  past_address: string;
  past_period_of_stay: string;
  past_village_town: string;
  past_post_office: string;
  past_police_station: string;
  past_district: string;
  past_pin_code: string;
  past_state: string;
  past_mobile_number: string;

  // Particulars 8–9
  id_proof_type: string;
  other_govt_id_number: string;
  aadhaar_number: string;
  pan_number: string;

  // Particular 10: Permanent Address & Place of Birth
  permanent_address: string;
  perm_village_town: string;
  perm_post_office: string;
  perm_police_station: string;
  perm_district_pin: string;
  perm_state: string;
  place_of_birth: string;

  // Particulars 11–14
  previous_contract_employment: string;
  residence_history: ResidenceHistoryEntry[];
  arrest_prosecution_flag: 'No' | 'Yes' | '';
  arrest_prosecution_details: string;
  references: [ReferencePerson, ReferencePerson];

  // Particulars 15–18
  uan_number: string;
  previous_pf_number: string;
  bank_name: string;
  bank_branch: string;
  bank_account_number: string;
  bank_ifsc: string;
  previous_pass_reference: string;

  // Particular 19: For TT Crew
  tt_driving_licence_no: string;
  tt_dl_validity: string;
  tt_issuing_authority: string;
  tt_vehicle_reg_no: string;

  // Particular 20: For Security Guards
  sg_esm_status: '' | 'ESM' | 'Non-ESM';
  sg_service_book_ref: string;
  sg_rank_unit: string;

  // Particular 21: Declaration
  declaration_place: string;
  declaration_date: string;

  // Particular 22: Details of Contractor Engaging the Above Person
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

interface SupportingDocRow {
  id: number;
  document_type: string;
  document_number: string;
  file_id: string;
  original_name: string | null;
  mime_type: string | null;
  size_bytes: number | null;
  upload_date: string;
  expiry_date: string;
  verification_status: string;
  remarks: string;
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
  supporting_docs: SupportingDocRow[];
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
const SUPPORTING_DOC_TYPES = [
  'Aadhaar',
  'PAN',
  'Police Verification',
  'Medical Certificate',
  'Bank Passbook',
  'Cancelled Cheque',
  'UAN Card',
  'ESIC Card',
  'Driving Licence (Other)',
  'Discharge Book / ESM (Other)',
  'Voter ID / Govt ID (Other)',
  'Other',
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

function fmtSize(bytes: number | null): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function computeClientMissing(data: GatePassFormData, hasPhoto: boolean): MissingFieldItem[] {
  const missing: MissingFieldItem[] = [];
  const req = (val: string | undefined, key: string, label: string, section: string) => {
    if (!String(val || '').trim()) missing.push({ key, label, section });
  };

  req(data.full_name, 'full_name', '1. Name in Full', 'Personal');
  req(data.father_name, 'father_name', "2. Father's Name", 'Personal');
  req(data.date_of_birth, 'date_of_birth', '3. Date of Birth', 'Personal');
  req(data.blood_group, 'blood_group', '5. Blood Group', 'Personal');
  req(data.identification_mark, 'identification_mark', '6. Identification Mark', 'Personal');

  req(data.present_period_of_stay, 'present_period_of_stay', '7(A). Period of Stay', 'Address');
  if (!data.village_town.trim() && !data.present_address.trim()) {
    missing.push({ key: 'village_town', label: '7(A). Present Village/Town or Address', section: 'Address' });
  }
  req(data.police_station, 'police_station', '7(A). Present Police Station', 'Address');
  req(data.district, 'district', '7(A). Present District', 'Address');
  req(data.pin_code, 'pin_code', '7(A). Present Pin Code', 'Address');
  req(data.state, 'state', '7(A). Present State', 'Address');
  req(data.mobile_number, 'mobile_number', '7(A). Present Mobile No.', 'Address');

  if (!data.aadhaar_number.trim() && !data.other_govt_id_number.trim()) {
    missing.push({ key: 'aadhaar_number', label: '8. Aadhar No. or Govt. ID', section: 'Identity' });
  }
  if (!data.perm_village_town.trim() && !data.permanent_address.trim()) {
    missing.push({ key: 'permanent_address', label: '10. Permanent Address / Village-Town', section: 'Address' });
  }
  req(data.place_of_birth, 'place_of_birth', '10. Place of Birth', 'Address');

  req(data.arrest_prosecution_flag, 'arrest_prosecution_flag', '13. Arrest/Prosecution Declaration', 'Antecedent');
  if (data.arrest_prosecution_flag === 'Yes') {
    req(data.arrest_prosecution_details, 'arrest_prosecution_details', '13. Arrest/Prosecution Details', 'Antecedent');
  }
  req(data.references?.[0]?.name, 'ref_1_name', '14. Reference 1 Name', 'References');
  req(data.references?.[0]?.mobile, 'ref_1_mobile', '14. Reference 1 Mobile', 'References');
  req(data.references?.[1]?.name, 'ref_2_name', '14. Reference 2 Name', 'References');
  req(data.references?.[1]?.mobile, 'ref_2_mobile', '14. Reference 2 Mobile', 'References');

  if (data.category_type === 'TT Crew') {
    req(data.tt_driving_licence_no, 'tt_driving_licence_no', '19(a). Driving License No.', 'TT Crew');
    req(data.tt_dl_validity, 'tt_dl_validity', '19(a). DL Validity', 'TT Crew');
    req(data.tt_issuing_authority, 'tt_issuing_authority', '19(b). Issuing Authority', 'TT Crew');
    req(data.tt_vehicle_reg_no, 'tt_vehicle_reg_no', '19(c). Operating Vehicle Reg. No.', 'TT Crew');
  }

  if (data.category_type === 'Security Guard') {
    req(data.sg_esm_status, 'sg_esm_status', '20. ESM / Non-ESM Status', 'Security Guard');
    if (data.sg_esm_status === 'ESM') {
      req(data.sg_service_book_ref, 'sg_service_book_ref', '20. Conduct & Discharge Book Ref. No.', 'Security Guard');
    }
  }

  req(data.contractor_name, 'contractor_name', '22(a). Name of Contractor', 'Contractor');
  req(data.contractor_mobile, 'contractor_mobile', '22(c). Contractor Mobile No.', 'Contractor');
  req(data.contractor_address, 'contractor_address', '22(d). Full Address of Contractor', 'Contractor');
  req(data.work_order_number, 'work_order_number', '22(g). Work Order No.', 'Contractor');
  req(data.name_of_work, 'name_of_work', '22(h). Name of Work', 'Contractor');
  req(data.work_order_completion_date, 'work_order_completion_date', '22(i). Date of Completion of WO', 'Contractor');

  if (!hasPhoto) {
    missing.push({ key: 'photo_file_id', label: 'Colour Passport Photograph', section: 'Photo' });
  }
  return missing;
}

export function WorkerGatePassPanel({
  workerId,
  user,
  initialContractId,
  onSaved,
}: {
  workerId: number;
  user: AuthUser;
  initialContractId?: number | null;
  onSaved?: () => void;
}) {
  const isAdmin = user.role === 'admin';
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [generatingPdf, setGeneratingPdf] = useState(false);
  const [loadingLivePreview, setLoadingLivePreview] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [uploadingDoc, setUploadingDoc] = useState(false);
  const [savingDefaults, setSavingDefaults] = useState(false);

  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const [subView, setSubView] = useState<'form' | 'preview' | 'docs' | 'history'>('form');
  const [workerMeta, setWorkerMeta] = useState<GatePassListResponse['worker'] | null>(null);
  const [prefillData, setPrefillData] = useState<GatePassFormData | null>(null);
  const [forms, setForms] = useState<SavedGatePassForm[]>([]);
  const [supportingDocs, setSupportingDocs] = useState<SupportingDocRow[]>([]);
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
  const [livePreviewPdfUrl, setLivePreviewPdfUrl] = useState<string>('');
  const [form, setForm] = useState<GatePassFormData | null>(null);

  // Supporting document upload state
  const [docType, setDocType] = useState<string>('Aadhaar');
  const [docNumber, setDocNumber] = useState<string>('');
  const [docExpiry, setDocExpiry] = useState<string>('');
  const [docRemarks, setDocRemarks] = useState<string>('');

  // Status / Delete modal state
  const [statusModalForm, setStatusModalForm] = useState<SavedGatePassForm | null>(null);
  const [nextStatusChoice, setNextStatusChoice] = useState<GatePassStatus>('Ready for Review');
  const [statusRemarks, setStatusRemarks] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<SavedGatePassForm | null>(null);
  const [deleteReason, setDeleteReason] = useState('');

  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const supportingDocInputRef = useRef<HTMLInputElement | null>(null);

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
    },
    [loadPhotoBlobUrl]
  );

  const applyContractToPrefill = (
    base: GatePassFormData,
    contractId: number | null | undefined,
    contractList: ContractOption[],
    locList: LocationOption[]
  ): { data: GatePassFormData; locId: string; conId: string } => {
    const cloned = JSON.parse(JSON.stringify(base)) as GatePassFormData;
    const con = contractId ? contractList.find((c) => c.id === contractId) : undefined;
    if (!con) {
      return { data: cloned, locId: '', conId: '' };
    }
    cloned.work_order_number = con.work_order_number || cloned.work_order_number;
    cloned.work_order_date = con.start_date || cloned.work_order_date;
    cloned.work_order_completion_date = con.end_date || cloned.work_order_completion_date;
    cloned.name_of_work = con.description || cloned.name_of_work;
    let locId = '';
    if (con.location_id) {
      locId = String(con.location_id);
      const loc = locList.find((l) => l.id === con.location_id);
      if (loc) cloned.location_name = loc.name;
    }
    return { data: cloned, locId, conId: String(con.id) };
  };

  const startNewApplication = useCallback(
    (
      prefill: GatePassFormData,
      wMeta: GatePassListResponse['worker'],
      nextVer: number,
      overrideContractId?: number | null,
      contractList?: ContractOption[],
      locList?: LocationOption[]
    ) => {
      setActiveFormId(null);
      setActiveCode(`GP-${(wMeta.staff_code || `W${wMeta.id}`).replace(/[^A-Za-z0-9-]/g, '')}-V${nextVer}`);
      setActiveVersion(nextVer);
      setActiveStatus('Draft');
      setPhotoFileId(wMeta.photo_file_id || null);
      setPendingPhotoFile(null);
      setPdfFileId(null);

      const cid = overrideContractId ?? wMeta.contract_id;
      const applied = applyContractToPrefill(prefill, cid, contractList || contracts, locList || locations);
      setSelectedContractId(applied.conId || (wMeta.contract_id ? String(wMeta.contract_id) : ''));
      setSelectedLocationId(applied.locId || (wMeta.location_id ? String(wMeta.location_id) : ''));
      setForm(applied.data);
      void loadPhotoBlobUrl(wMeta.photo_file_id || null);
    },
    [contracts, loadPhotoBlobUrl, locations]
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
        setSupportingDocs(res.supporting_docs || []);
        setAuditLogs(res.audit);
        setLocations(res.locations);
        setContracts(res.contracts);
        setCanApprove(res.can_approve);
        setCanDelete(res.can_delete);

        const targetId = keepSelectedId !== undefined ? keepSelectedId : activeFormId;
        let matched = targetId ? res.forms.find((x) => x.id === targetId) : undefined;
        if (!matched && !targetId && initialContractId) {
          matched = res.forms.find((x) => x.contract_id === initialContractId);
        }
        if (!matched && !targetId && !initialContractId) {
          matched = res.forms[0];
        }

        if (matched) {
          selectSavedForm(matched);
        } else {
          const nextVer = res.forms.reduce((acc, item) => Math.max(acc, item.version_number), 0) + 1;
          startNewApplication(res.prefill, res.worker, nextVer, initialContractId, res.contracts, res.locations);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load Gate Pass forms');
      } finally {
        setLoading(false);
      }
    },
    [workerId, activeFormId, initialContractId, selectSavedForm, startNewApplication]
  );

  useEffect(() => {
    void loadAll(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workerId, initialContractId]);

  useEffect(() => {
    return () => {
      if (photoPreviewUrl.startsWith('blob:')) URL.revokeObjectURL(photoPreviewUrl);
      if (livePreviewPdfUrl.startsWith('blob:')) URL.revokeObjectURL(livePreviewPdfUrl);
    };
  }, [photoPreviewUrl, livePreviewPdfUrl]);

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

  // =========================================================================
  // BUTTON 1 & 2: SAVE DRAFT / SAVE DETAILS
  // =========================================================================
  async function saveFormInternal(label: 'Draft' | 'Details'): Promise<SavedGatePassForm | null> {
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

      setSuccess(
        label === 'Draft'
          ? `Saved Gate Pass draft ${saved.application_code} (v${saved.version_number}).`
          : `Saved all worker & contractor Gate Pass details (${saved.application_code}, v${saved.version_number}).`
      );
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

  // =========================================================================
  // BUTTON 3: PREVIEW PDF (REAL 2-PAGE A4 PDF RENDERED LIVE BY SERVER)
  // =========================================================================
  async function handlePreviewPdf(overrideData?: GatePassFormData, overridePhotoId?: string | null) {
    const targetData = overrideData || form;
    if (!targetData) return;
    setError('');
    setSubView('preview');
    setLoadingLivePreview(true);
    try {
      const token = getAuthToken();
      const res = await fetch(`/api/workers/${workerId}/gate-pass-forms/preview-pdf`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          form_data: targetData,
          photo_file_id: overridePhotoId !== undefined ? overridePhotoId : photoFileId,
          application_code: activeCode,
          version_number: activeVersion,
        }),
      });
      if (!res.ok) {
        const errJson = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errJson.error || 'Failed to render live 2-page PDF preview');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      setLivePreviewPdfUrl((prev) => {
        if (prev.startsWith('blob:')) URL.revokeObjectURL(prev);
        return url;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to render PDF preview');
    } finally {
      setLoadingLivePreview(false);
    }
  }

  // =========================================================================
  // BUTTON 4: GENERATE FINAL PDF (SAVES + EMBEDS PHOTO + LINKS TO DOCUMENTS)
  // =========================================================================
  async function handleGeneratePdf(allowIncomplete: boolean) {
    setError('');
    setSuccess('');
    setGeneratingPdf(true);
    try {
      const saved = await saveFormInternal('Details');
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
        `Generated 2-page A4 IOCL Gate Pass PDF (${res.filename}) and linked it to the worker's documents without duplicates.`
      );
      await loadAll(res.form.id);
      await handlePreviewPdf(res.form.form_data, res.form.photo_file_id);
      onSaved?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate Final PDF');
    } finally {
      setGeneratingPdf(false);
    }
  }

  // =========================================================================
  // BUTTON 5: DOWNLOAD PDF
  // =========================================================================
  async function handleDownloadPdf(targetFileId?: string | null, code?: string) {
    setError('');
    const fid = targetFileId ?? pdfFileId;
    if (!fid) {
      setError('No saved PDF exists for this version yet. Click "Generate Final PDF" first to save and download.');
      return;
    }
    try {
      await downloadPrivateFile(fid, `IOCL_GatePass_${code || activeCode}.pdf`, 'download');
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
          // user can print from embedded preview toolbar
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

  // =========================================================================
  // BUTTON 6: REOPEN AND EDIT DRAFT (OPENS LATEST DRAFT OR CREATES EDITABLE VERSION)
  // =========================================================================
  async function handleReopenAndEditDraft(targetForm?: SavedGatePassForm) {
    setError('');
    setSuccess('');
    const candidate =
      targetForm ||
      forms.find((f) => f.status === 'Draft' || f.status === 'Ready for Review') ||
      forms[0];

    if (!candidate) {
      setSubView('form');
      setSuccess('Ready to edit the new Gate Pass draft.');
      return;
    }

    if ((candidate.status === 'Approved' || candidate.status === 'Submitted') && !isAdmin) {
      // Clone into an editable draft version for non-admin managers without overwriting submitted/approved PDF
      await handleCreateNewVersion(candidate.id);
      return;
    }

    selectSavedForm(candidate);
    setSubView('form');
    setSuccess(`Reopened ${candidate.application_code} (v${candidate.version_number}) in the form editor.`);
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
      setSuccess(`Created new editable draft version ${res.form.application_code} (v${res.form.version_number}).`);
      await loadAll(res.form.id);
      setSubView('form');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create new draft version');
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

    const localUrl = URL.createObjectURL(file);
    setPhotoPreviewUrl((prev) => {
      if (prev.startsWith('blob:')) URL.revokeObjectURL(prev);
      return localUrl;
    });

    if (!activeFormId) {
      setPendingPhotoFile(file);
      setSuccess('Photograph selected. Click "Save Draft" or "Save Details" to attach it permanently.');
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

  async function handleSupportingDocSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      setError('Supporting document must be under 10 MB.');
      return;
    }
    setError('');
    setSuccess('');
    setUploadingDoc(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('document_type', docType);
      fd.append('document_number', docNumber);
      fd.append('expiry_date', docExpiry);
      fd.append('remarks', docRemarks);
      if (selectedContractId) fd.append('contract_id', selectedContractId);
      if (selectedLocationId) fd.append('location_id', selectedLocationId);

      const res = await apiFetch<{ ok: boolean; supporting_docs: SupportingDocRow[] }>(
        `/api/workers/${workerId}/gate-pass-forms/supporting-docs`,
        {
          method: 'POST',
          body: fd,
          isFormData: true,
        }
      );
      setSupportingDocs(res.supporting_docs || []);
      setDocNumber('');
      setDocExpiry('');
      setDocRemarks('');
      setSuccess(`Attached "${file.name}" as ${docType} to the worker's profile.`);
      onSaved?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to upload supporting document');
    } finally {
      setUploadingDoc(false);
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

  const copyPresentToPermanent = () => {
    if (!form) return;
    setForm({
      ...form,
      permanent_address: form.present_address,
      perm_village_town: form.village_town,
      perm_post_office: form.post_office,
      perm_police_station: form.police_station,
      perm_district_pin: [form.district, form.pin_code].filter(Boolean).join(' - '),
      perm_state: form.state,
    });
  };

  if (loading || !form) {
    return (
      <div className="py-10 flex items-center justify-center gap-2 text-sm text-slate-600">
        <Loader2 className="w-4 h-4 animate-spin text-[#0B4EA2]" />
        Loading IOCL Guwahati Refinery Character &amp; Antecedent Verification Form...
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      {/* Top Navigation & Active Version Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-md">
            <button
              type="button"
              onClick={() => setSubView('form')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded ${
                subView === 'form' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              Particulars 1–22 Form
            </button>
            <button
              type="button"
              onClick={() => void handlePreviewPdf()}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded ${
                subView === 'preview' ? 'bg-white text-[#0B4EA2] shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Eye className="w-3.5 h-3.5" />
              Preview PDF
            </button>
            <button
              type="button"
              onClick={() => setSubView('docs')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded ${
                subView === 'docs' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Paperclip className="w-3.5 h-3.5" />
              Supporting Docs ({supportingDocs.length})
            </button>
            <button
              type="button"
              onClick={() => setSubView('history')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded ${
                subView === 'history' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <History className="w-3.5 h-3.5" />
              View Previously Generated Forms ({forms.length})
            </button>
          </div>

          <div className="flex items-center gap-1.5 text-xs">
            <span className="font-mono font-semibold text-slate-700 bg-slate-100 px-2 py-1 rounded">
              {activeCode}
            </span>
            <GatePassStatusBadge status={activeStatus} />
          </div>
        </div>

        {prefillData && workerMeta && (
          <button
            type="button"
            onClick={() => {
              const nextVer = forms.reduce((acc, item) => Math.max(acc, item.version_number), 0) + 1;
              startNewApplication(prefillData, workerMeta, nextVer, initialContractId);
              setSubView('form');
            }}
            className={btnSecondary}
            title="Start a fresh Gate Pass application version"
          >
            <FilePlus2 className="w-3.5 h-3.5" />
            New Application
          </button>
        )}
      </div>

      {/* Explicit 7-Action Functional Bar */}
      <div className="flex flex-wrap items-center gap-2 p-2.5 bg-slate-50 border border-slate-200 rounded-lg">
        <button
          type="button"
          disabled={saving}
          onClick={() => void saveFormInternal('Draft')}
          className={btnSecondary}
        >
          {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
          Save Draft
        </button>

        <button
          type="button"
          disabled={saving}
          onClick={() => void saveFormInternal('Details')}
          className={btnSecondary}
        >
          {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
          Save Details
        </button>

        <button
          type="button"
          disabled={loadingLivePreview}
          onClick={() => void handlePreviewPdf()}
          className={btnSecondary}
        >
          {loadingLivePreview ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Eye className="w-3.5 h-3.5" />}
          Preview PDF
        </button>

        <button
          type="button"
          disabled={generatingPdf || saving}
          onClick={() => void handleGeneratePdf(false)}
          className={btnPrimary}
        >
          {generatingPdf ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileCheck2 className="w-3.5 h-3.5" />}
          Generate Final PDF
        </button>

        <button
          type="button"
          disabled={!pdfFileId}
          onClick={() => void handleDownloadPdf(pdfFileId, activeCode)}
          className={`${btnSecondary} disabled:opacity-50`}
          title={pdfFileId ? 'Download generated 2-page A4 PDF' : 'Generate Final PDF first'}
        >
          <Download className="w-3.5 h-3.5" />
          Download PDF
        </button>

        <button
          type="button"
          disabled={saving}
          onClick={() => void handleReopenAndEditDraft()}
          className={btnSecondary}
        >
          <Pencil className="w-3.5 h-3.5" />
          Reopen and Edit Draft
        </button>

        <button
          type="button"
          onClick={() => setSubView('history')}
          className={btnSecondary}
        >
          <FolderOpen className="w-3.5 h-3.5" />
          View Previously Generated Forms
        </button>
      </div>

      {/* Missing Required Fields Warning */}
      {missingFields.length > 0 && subView !== 'history' && subView !== 'docs' && (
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
              Generate Draft PDF (Leave Blank Cells Empty)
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

      {/* Compliance Notice */}
      {activeStatus !== 'Approved' && subView !== 'history' && (
        <div className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-md flex items-center gap-2 text-[11px] text-slate-600">
          <ShieldAlert className="w-3.5 h-3.5 text-slate-500 shrink-0" />
          <span>
            Status: <strong>{activeStatus}</strong>. Generated PDFs reproduce the official 2-page IOCL Guwahati
            Refinery Character &amp; Antecedent Verification Form for printing, signature, and submission — they are
            not police-verified or officially approved until signed/stamped by EIC/SIC, HOD, HR (Security), and CISF.
          </span>
        </div>
      )}

      {/* ================================================================= */}
      {/* VIEW 1: PARTICULARS 1–22 FORM EDITOR                              */}
      {/* ================================================================= */}
      {subView === 'form' && (
        <div className="space-y-5 max-h-[62vh] overflow-y-auto pr-1">
          {/* Application Context + Passport Photograph */}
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
                  <option value="TT Crew">TT Crew (Driver / Tank Truck Crew)</option>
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
                <label className={labelCls}>Work Order (Prefills Particular 22 g–i)</label>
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
                <label className={labelCls}>Location Name (Printable)</label>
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
                    Affix Recent Passport Photo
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

          {/* Particulars 1–6 */}
          <div className="p-3.5 bg-white border border-slate-200 rounded-lg space-y-3">
            <div className="text-xs font-bold uppercase tracking-wide text-[#0B4EA2]">
              Particulars 1–6: Details of Contractor / Contract Worker / Drivers
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className={labelCls}>1. Name in Full *</label>
                <input
                  type="text"
                  value={form.full_name}
                  onChange={(e) => updateField('full_name', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>2. Father&apos;s Name *</label>
                <input
                  type="text"
                  value={form.father_name}
                  onChange={(e) => updateField('father_name', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>3. DOB (dd/mm/yy) *</label>
                <input
                  type="date"
                  value={form.date_of_birth}
                  onChange={(e) => updateField('date_of_birth', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>4. Age (Years)</label>
                <input
                  type="text"
                  value={form.age}
                  onChange={(e) => updateField('age', e.target.value)}
                  placeholder="Auto from DOB"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>5. Blood Group *</label>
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
                <label className={labelCls}>6. Identification Mark *</label>
                <input
                  type="text"
                  value={form.identification_mark}
                  onChange={(e) => updateField('identification_mark', e.target.value)}
                  placeholder="e.g. Mole on right cheek"
                  className={inputCls}
                />
              </div>
            </div>
          </div>

          {/* Particular 7: 7(A) Present Address & 7(B) Past Address Side-by-Side */}
          <div className="p-3.5 bg-white border border-slate-200 rounded-lg space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-bold uppercase tracking-wide text-[#0B4EA2]">
                7. Present Address (A) &amp; Past Address (B)
              </div>
              <span className="text-[11px] text-slate-500">
                If staying at present address &lt; 5 years, also fill 7(B) Past Address
              </span>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* 7(A) Present Address */}
              <div className="p-3 bg-slate-50/70 border border-slate-200 rounded-md space-y-2.5">
                <div className="text-xs font-semibold text-slate-800">
                  7(A). Present Address (Period of Stay)
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div className="sm:col-span-2">
                    <label className={labelCls}>Period of Stay *</label>
                    <input
                      type="text"
                      value={form.present_period_of_stay}
                      onChange={(e) => updateField('present_period_of_stay', e.target.value)}
                      placeholder="e.g. Jan 2022 to Present (4 Years)"
                      className={inputCls}
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className={labelCls}>House / Street / Locality (Optional)</label>
                    <input
                      type="text"
                      value={form.present_address}
                      onChange={(e) => updateField('present_address', e.target.value)}
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Village / Town *</label>
                    <input
                      type="text"
                      value={form.village_town}
                      onChange={(e) => updateField('village_town', e.target.value)}
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Post Office</label>
                    <input
                      type="text"
                      value={form.post_office}
                      onChange={(e) => updateField('post_office', e.target.value)}
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Police Station *</label>
                    <input
                      type="text"
                      value={form.police_station}
                      onChange={(e) => updateField('police_station', e.target.value)}
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>District *</label>
                    <input
                      type="text"
                      value={form.district}
                      onChange={(e) => updateField('district', e.target.value)}
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Pin Code *</label>
                    <input
                      type="text"
                      value={form.pin_code}
                      onChange={(e) => updateField('pin_code', e.target.value)}
                      maxLength={10}
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>State *</label>
                    <input
                      type="text"
                      value={form.state}
                      onChange={(e) => updateField('state', e.target.value)}
                      placeholder="Assam"
                      className={inputCls}
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className={labelCls}>Mobile No. *</label>
                    <input
                      type="tel"
                      value={form.mobile_number}
                      onChange={(e) => updateField('mobile_number', e.target.value)}
                      className={inputCls}
                    />
                  </div>
                </div>
              </div>

              {/* 7(B) Past Address */}
              <div className="p-3 bg-slate-50/70 border border-slate-200 rounded-md space-y-2.5">
                <div className="text-xs font-semibold text-slate-800">
                  7(B). Past Address (Period)
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div className="sm:col-span-2">
                    <label className={labelCls}>Past Period of Stay</label>
                    <input
                      type="text"
                      value={form.past_period_of_stay}
                      onChange={(e) => updateField('past_period_of_stay', e.target.value)}
                      placeholder="e.g. 2019 to Dec 2021"
                      className={inputCls}
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className={labelCls}>Past House / Street / Locality</label>
                    <input
                      type="text"
                      value={form.past_address}
                      onChange={(e) => updateField('past_address', e.target.value)}
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Village / Town</label>
                    <input
                      type="text"
                      value={form.past_village_town}
                      onChange={(e) => updateField('past_village_town', e.target.value)}
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Post Office</label>
                    <input
                      type="text"
                      value={form.past_post_office}
                      onChange={(e) => updateField('past_post_office', e.target.value)}
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Police Station</label>
                    <input
                      type="text"
                      value={form.past_police_station}
                      onChange={(e) => updateField('past_police_station', e.target.value)}
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>District</label>
                    <input
                      type="text"
                      value={form.past_district}
                      onChange={(e) => updateField('past_district', e.target.value)}
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Pin Code</label>
                    <input
                      type="text"
                      value={form.past_pin_code}
                      onChange={(e) => updateField('past_pin_code', e.target.value)}
                      maxLength={10}
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>State</label>
                    <input
                      type="text"
                      value={form.past_state}
                      onChange={(e) => updateField('past_state', e.target.value)}
                      className={inputCls}
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className={labelCls}>Mobile No.</label>
                    <input
                      type="tel"
                      value={form.past_mobile_number}
                      onChange={(e) => updateField('past_mobile_number', e.target.value)}
                      className={inputCls}
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Particulars 8–10: Aadhaar, PAN, Permanent Address & Place of Birth */}
          <div className="p-3.5 bg-white border border-slate-200 rounded-lg space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-bold uppercase tracking-wide text-[#0B4EA2]">
                Particulars 8–10: Aadhar / Govt. ID, PAN &amp; Permanent Address
              </div>
              <button
                type="button"
                onClick={copyPresentToPermanent}
                className="text-[11px] font-medium text-[#0B4EA2] hover:underline"
              >
                Copy 7(A) Present Address into 10. Permanent Address
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className={labelCls}>8a. Aadhar No. (Encrypted at Rest) *</label>
                <input
                  type="text"
                  value={form.aadhaar_number}
                  onChange={(e) => updateField('aadhaar_number', e.target.value)}
                  placeholder="12-digit Aadhaar Number"
                  className={inputCls}
                />
                {workerMeta?.aadhaar_masked && !form.aadhaar_number && (
                  <p className="text-[10px] text-slate-500 mt-0.5">
                    Profile has masked Aadhaar ({workerMeta.aadhaar_masked}) — enter full number manually if required.
                  </p>
                )}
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
                <label className={labelCls}>8c. Other Govt. ID Number (if no Aadhaar)</label>
                <input
                  type="text"
                  value={form.other_govt_id_number}
                  onChange={(e) => updateField('other_govt_id_number', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>9. PAN No. (Encrypted at Rest)</label>
                <input
                  type="text"
                  value={form.pan_number}
                  onChange={(e) => updateField('pan_number', e.target.value.toUpperCase())}
                  placeholder="ABCDE1234F"
                  maxLength={12}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>10. Permanent Village / Town *</label>
                <input
                  type="text"
                  value={form.perm_village_town}
                  onChange={(e) => updateField('perm_village_town', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>10. Permanent Post Office</label>
                <input
                  type="text"
                  value={form.perm_post_office}
                  onChange={(e) => updateField('perm_post_office', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>10. Permanent Police Station</label>
                <input
                  type="text"
                  value={form.perm_police_station}
                  onChange={(e) => updateField('perm_police_station', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>10. Permanent District and Pin Code</label>
                <input
                  type="text"
                  value={form.perm_district_pin}
                  onChange={(e) => updateField('perm_district_pin', e.target.value)}
                  placeholder="e.g. Kamrup Metro - 781020"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>10. Permanent State</label>
                <input
                  type="text"
                  value={form.perm_state}
                  onChange={(e) => updateField('perm_state', e.target.value)}
                  placeholder="Assam"
                  className={inputCls}
                />
              </div>
              <div className="sm:col-span-2">
                <label className={labelCls}>10. Permanent Full Street / House Line (Optional)</label>
                <input
                  type="text"
                  value={form.permanent_address}
                  onChange={(e) => updateField('permanent_address', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>10. Place of Birth *</label>
                <input
                  type="text"
                  value={form.place_of_birth}
                  onChange={(e) => updateField('place_of_birth', e.target.value)}
                  placeholder="Village / Town, District, State"
                  className={inputCls}
                />
              </div>
            </div>
          </div>

          {/* Particulars 11–14: Previous Employment, 5-Year Residence, Antecedent, 2 References */}
          <div className="p-3.5 bg-white border border-slate-200 rounded-lg space-y-3">
            <div className="text-xs font-bold uppercase tracking-wide text-[#0B4EA2]">
              Particulars 11–14: Previous Contract Work, 5-Year Residence, Antecedent &amp; References
            </div>

            <div>
              <label className={labelCls}>
                11. Whether employed previously as contract workman (if so, Contractor / Establishment &amp; Duration)
              </label>
              <input
                type="text"
                value={form.previous_contract_employment}
                onChange={(e) => updateField('previous_contract_employment', e.target.value)}
                placeholder="Leave blank or enter Nil / Contractor name & duration"
                className={inputCls}
              />
            </div>

            <div>
              <label className={labelCls}>12. Places where resided during the last five years</label>
              <div className="space-y-2 mt-1">
                {form.residence_history.map((row, idx) => (
                  <div key={idx} className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                    <input
                      type="text"
                      value={row.from_date}
                      onChange={(e) => {
                        const next = [...form.residence_history];
                        next[idx] = { ...next[idx], from_date: e.target.value };
                        updateField('residence_history', next);
                      }}
                      placeholder="From (MM/YYYY)"
                      className={`${inputCls} sm:col-span-2`}
                    />
                    <input
                      type="text"
                      value={row.to_date}
                      onChange={(e) => {
                        const next = [...form.residence_history];
                        next[idx] = { ...next[idx], to_date: e.target.value };
                        updateField('residence_history', next);
                      }}
                      placeholder="To (MM/YYYY)"
                      className={`${inputCls} sm:col-span-2`}
                    />
                    <input
                      type="text"
                      value={row.address}
                      onChange={(e) => {
                        const next = [...form.residence_history];
                        next[idx] = { ...next[idx], address: e.target.value };
                        updateField('residence_history', next);
                      }}
                      placeholder={`Residential Address #${idx + 1}`}
                      className={`${inputCls} sm:col-span-5`}
                    />
                    <input
                      type="text"
                      value={row.police_station_district}
                      onChange={(e) => {
                        const next = [...form.residence_history];
                        next[idx] = { ...next[idx], police_station_district: e.target.value };
                        updateField('residence_history', next);
                      }}
                      placeholder="P.S. / District"
                      className={`${inputCls} sm:col-span-3`}
                    />
                  </div>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className={labelCls}>
                  13. Ever arrested / prosecuted / kept under detention / fined / convicted? *
                </label>
                <select
                  value={form.arrest_prosecution_flag}
                  onChange={(e) =>
                    updateField('arrest_prosecution_flag', e.target.value as 'No' | 'Yes' | '')
                  }
                  className={selectCls}
                >
                  <option value="">-- Select --</option>
                  <option value="No">No</option>
                  <option value="Yes">Yes (Specify full particulars)</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className={labelCls}>13. Particulars / Details (if Yes)</label>
                <input
                  type="text"
                  value={form.arrest_prosecution_details}
                  onChange={(e) => updateField('arrest_prosecution_details', e.target.value)}
                  placeholder="Case / FIR / Court details if applicable"
                  className={inputCls}
                />
              </div>
            </div>

            <div className="space-y-2">
              <label className={labelCls}>
                14. Names, Addresses &amp; Contact / Mobile Numbers of Two References (Not Relatives) *
              </label>
              {[0, 1].map((idx) => (
                <div key={idx} className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                  <input
                    type="text"
                    value={form.references[idx].name}
                    onChange={(e) => {
                      const next: [ReferencePerson, ReferencePerson] = [
                        { ...form.references[0] },
                        { ...form.references[1] },
                      ];
                      next[idx].name = e.target.value;
                      updateField('references', next);
                    }}
                    placeholder={`Reference ${idx + 1} Full Name *`}
                    className={`${inputCls} sm:col-span-3`}
                  />
                  <input
                    type="text"
                    value={form.references[idx].address}
                    onChange={(e) => {
                      const next: [ReferencePerson, ReferencePerson] = [
                        { ...form.references[0] },
                        { ...form.references[1] },
                      ];
                      next[idx].address = e.target.value;
                      updateField('references', next);
                    }}
                    placeholder={`Reference ${idx + 1} Full Address`}
                    className={`${inputCls} sm:col-span-6`}
                  />
                  <input
                    type="tel"
                    value={form.references[idx].mobile}
                    onChange={(e) => {
                      const next: [ReferencePerson, ReferencePerson] = [
                        { ...form.references[0] },
                        { ...form.references[1] },
                      ];
                      next[idx].mobile = e.target.value;
                      updateField('references', next);
                    }}
                    placeholder={`Mobile No. *`}
                    className={`${inputCls} sm:col-span-3`}
                  />
                </div>
              ))}
            </div>
          </div>

          {/* Particulars 15–18: UAN, PF, Bank, Previous Pass */}
          <div className="p-3.5 bg-white border border-slate-200 rounded-lg space-y-3">
            <div className="text-xs font-bold uppercase tracking-wide text-[#0B4EA2]">
              Particulars 15–18: UAN, Previous PF, Bank A/C &amp; Previous Pass Reference
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className={labelCls}>15. UAN No.</label>
                <input
                  type="text"
                  value={form.uan_number}
                  onChange={(e) => updateField('uan_number', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>16. PF No. of Last Employment</label>
                <input
                  type="text"
                  value={form.previous_pf_number}
                  onChange={(e) => updateField('previous_pf_number', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>18. Previous Pass Reference (if any)</label>
                <input
                  type="text"
                  value={form.previous_pass_reference}
                  onChange={(e) => updateField('previous_pass_reference', e.target.value)}
                  placeholder="Previous Gate Pass No. & Validity"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>17a. Bank Name</label>
                <input
                  type="text"
                  value={form.bank_name}
                  onChange={(e) => updateField('bank_name', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>17b. Bank A/C No. (Encrypted at Rest)</label>
                <input
                  type="text"
                  value={form.bank_account_number}
                  onChange={(e) => updateField('bank_account_number', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className={labelCls}>17c. IFSC Code</label>
                  <input
                    type="text"
                    value={form.bank_ifsc}
                    onChange={(e) => updateField('bank_ifsc', e.target.value.toUpperCase())}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>17d. Branch</label>
                  <input
                    type="text"
                    value={form.bank_branch}
                    onChange={(e) => updateField('bank_branch', e.target.value)}
                    className={inputCls}
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Particulars 19 & 20: TT Crew & Security Guards */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="p-3.5 bg-white border border-slate-200 rounded-lg space-y-3">
              <div className="text-xs font-bold uppercase tracking-wide text-[#0B4EA2]">
                19. For TT Crew {form.category_type === 'TT Crew' ? '(Required)' : '(If Applicable)'}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>19(a). Driving License No.</label>
                  <input
                    type="text"
                    value={form.tt_driving_licence_no}
                    onChange={(e) => updateField('tt_driving_licence_no', e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>19(a). DL Validity Date</label>
                  <input
                    type="date"
                    value={form.tt_dl_validity}
                    onChange={(e) => updateField('tt_dl_validity', e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>19(b). Issuing Authority</label>
                  <input
                    type="text"
                    value={form.tt_issuing_authority}
                    onChange={(e) => updateField('tt_issuing_authority', e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>19(c). Operating Vehicle Registration No.</label>
                  <input
                    type="text"
                    value={form.tt_vehicle_reg_no}
                    onChange={(e) => updateField('tt_vehicle_reg_no', e.target.value.toUpperCase())}
                    className={inputCls}
                  />
                </div>
              </div>
            </div>

            <div className="p-3.5 bg-white border border-slate-200 rounded-lg space-y-3">
              <div className="text-xs font-bold uppercase tracking-wide text-[#0B4EA2]">
                20. For Security Guards {form.category_type === 'Security Guard' ? '(Required)' : '(If Applicable)'}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>20(a). ESM / Non-ESM Status</label>
                  <select
                    value={form.sg_esm_status}
                    onChange={(e) =>
                      updateField('sg_esm_status', e.target.value as '' | 'ESM' | 'Non-ESM')
                    }
                    className={selectCls}
                  >
                    <option value="">-- Select --</option>
                    <option value="ESM">ESM (Ex-Serviceman)</option>
                    <option value="Non-ESM">Non-ESM</option>
                  </select>
                </div>
                <div>
                  <label className={labelCls}>20(b). Conduct &amp; Discharge Book Ref. No.</label>
                  <input
                    type="text"
                    value={form.sg_service_book_ref}
                    onChange={(e) => updateField('sg_service_book_ref', e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className={labelCls}>Rank / Service Unit (Optional)</label>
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

          {/* Particular 21: Worker Declaration */}
          <div className="p-3.5 bg-white border border-slate-200 rounded-lg space-y-3">
            <div className="text-xs font-bold uppercase tracking-wide text-[#0B4EA2]">
              21. Worker Declaration (Page 2)
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Declaration Place</label>
                <input
                  type="text"
                  value={form.declaration_place}
                  onChange={(e) => updateField('declaration_place', e.target.value)}
                  placeholder="Guwahati"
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

          {/* Particular 22: Details of Contractor Engaging the Above Person */}
          <div className="p-3.5 bg-white border border-slate-200 rounded-lg space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-bold uppercase tracking-wide text-[#0B4EA2]">
                22. Details of Contractor Engaging the Above Person (Page 2)
              </div>
              {isAdmin && (
                <button
                  type="button"
                  disabled={savingDefaults}
                  onClick={() => void handleSaveContractorDefaults()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-slate-100 hover:bg-slate-200 text-slate-800 rounded border border-slate-300"
                >
                  {savingDefaults ? <Loader2 className="w-3 h-3 animate-spin" /> : <ShieldCheck className="w-3 h-3" />}
                  Save as Company-Wide Defaults
                </button>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className={labelCls}>22(a). Name of Contractor *</label>
                <input
                  type="text"
                  value={form.contractor_name}
                  onChange={(e) => updateField('contractor_name', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>22(b). Father&apos;s Name</label>
                <input
                  type="text"
                  value={form.contractor_father_name}
                  onChange={(e) => updateField('contractor_father_name', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>22(c). Mobile No. *</label>
                <input
                  type="tel"
                  value={form.contractor_mobile}
                  onChange={(e) => updateField('contractor_mobile', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div className="sm:col-span-3">
                <label className={labelCls}>22(d). Full Address of Contractor *</label>
                <input
                  type="text"
                  value={form.contractor_address}
                  onChange={(e) => updateField('contractor_address', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>22(e). PAN No. (Encrypted)</label>
                <input
                  type="text"
                  value={form.contractor_pan}
                  onChange={(e) => updateField('contractor_pan', e.target.value.toUpperCase())}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>22(f). Aadhar No. (Encrypted)</label>
                <input
                  type="text"
                  value={form.contractor_aadhaar}
                  onChange={(e) => updateField('contractor_aadhaar', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>22(g). Work Order No. *</label>
                <input
                  type="text"
                  value={form.work_order_number}
                  onChange={(e) => updateField('work_order_number', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>22(g). Work Order Date</label>
                <input
                  type="date"
                  value={form.work_order_date}
                  onChange={(e) => updateField('work_order_date', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>22(i). Date of Completion of Work Order *</label>
                <input
                  type="date"
                  value={form.work_order_completion_date}
                  onChange={(e) => updateField('work_order_completion_date', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>22(j). P.F. Code</label>
                <input
                  type="text"
                  value={form.contractor_pf_code}
                  onChange={(e) => updateField('contractor_pf_code', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div className="sm:col-span-2">
                <label className={labelCls}>22(h). Name of Work *</label>
                <input
                  type="text"
                  value={form.name_of_work}
                  onChange={(e) => updateField('name_of_work', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>22(k). ESI Code</label>
                <input
                  type="text"
                  value={form.contractor_esi_code}
                  onChange={(e) => updateField('contractor_esi_code', e.target.value)}
                  className={inputCls}
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* VIEW 2: EXACT 2-PAGE A4 LIVE PDF PREVIEW                          */}
      {/* ================================================================= */}
      {subView === 'preview' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 p-3 bg-slate-50 border border-slate-200 rounded-lg">
            <div className="text-xs text-slate-700">
              Live 2-page A4 IOCL Guwahati Refinery Character &amp; Antecedent Verification Form (Particulars 1–22).
              Preview reflects your current editor values without creating duplicate files.
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={loadingLivePreview}
                onClick={() => void handlePreviewPdf()}
                className={btnSecondary}
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingLivePreview ? 'animate-spin' : ''}`} />
                Refresh Live Preview
              </button>
              {pdfFileId && (
                <>
                  <button
                    type="button"
                    onClick={() => void handleDownloadPdf(pdfFileId, activeCode)}
                    className={btnSecondary}
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download Saved PDF
                  </button>
                  <button
                    type="button"
                    onClick={() => void handlePrintPdf(pdfFileId)}
                    className={btnSecondary}
                  >
                    <Printer className="w-3.5 h-3.5" />
                    Print PDF
                  </button>
                </>
              )}
            </div>
          </div>

          {loadingLivePreview ? (
            <div className="h-[60vh] border border-slate-200 rounded-lg bg-white flex flex-col items-center justify-center gap-2 text-sm text-slate-600">
              <Loader2 className="w-5 h-5 animate-spin text-[#0B4EA2]" />
              Rendering exact 2-page A4 PDF preview...
            </div>
          ) : livePreviewPdfUrl ? (
            <div className="border border-slate-300 rounded-lg overflow-hidden bg-slate-100">
              <iframe
                src={livePreviewPdfUrl}
                title="IOCL Gate Pass 2-Page A4 Preview"
                className="w-full h-[64vh] bg-white"
              />
            </div>
          ) : (
            <div className="p-8 text-center border border-dashed border-slate-300 rounded-lg bg-white space-y-2">
              <p className="text-sm text-slate-600">Click &ldquo;Preview PDF&rdquo; to render the exact 2-page form.</p>
              <button type="button" onClick={() => void handlePreviewPdf()} className={btnPrimary}>
                <Eye className="w-3.5 h-3.5" />
                Render Preview Now
              </button>
            </div>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* VIEW 3: SUPPORTING DOCUMENTS UPLOAD & LIST                        */}
      {/* ================================================================= */}
      {subView === 'docs' && (
        <div className="space-y-4 max-h-[62vh] overflow-y-auto pr-1">
          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-3">
            <div className="text-xs font-bold uppercase tracking-wide text-[#0B4EA2]">
              Upload Gate Pass Supporting Documents (Saved to Worker Profile)
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
              <div>
                <label className={labelCls}>Document Type</label>
                <select
                  value={docType}
                  onChange={(e) => setDocType(e.target.value)}
                  className={selectCls}
                >
                  {SUPPORTING_DOC_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Document / Ref. No. (Optional)</label>
                <input
                  type="text"
                  value={docNumber}
                  onChange={(e) => setDocNumber(e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Expiry / Valid Upto (Optional)</label>
                <input
                  type="date"
                  value={docExpiry}
                  onChange={(e) => setDocExpiry(e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Remarks</label>
                <input
                  type="text"
                  value={docRemarks}
                  onChange={(e) => setDocRemarks(e.target.value)}
                  placeholder="Optional note"
                  className={inputCls}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-slate-500">
                Accepted: PDF, JPG, PNG up to 10 MB. Duplicate files for the same document type are prevented automatically.
              </span>
              <input
                ref={supportingDocInputRef}
                type="file"
                accept="application/pdf,image/jpeg,image/png"
                onChange={handleSupportingDocSelected}
                className="hidden"
              />
              <button
                type="button"
                disabled={uploadingDoc}
                onClick={() => supportingDocInputRef.current?.click()}
                className={btnPrimary}
              >
                {uploadingDoc ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                Select &amp; Upload Document
              </button>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-3.5 py-2.5 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-700">
              Attached Worker Documents ({supportingDocs.length})
            </div>
            {supportingDocs.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                No supporting documents attached to this worker yet.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500">
                      <th className="py-2 px-3">Type</th>
                      <th className="py-2 px-3">File Name</th>
                      <th className="py-2 px-3">Ref. No.</th>
                      <th className="py-2 px-3">Uploaded</th>
                      <th className="py-2 px-3">Status</th>
                      <th className="py-2 px-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {supportingDocs.map((d) => (
                      <tr key={d.id} className="hover:bg-slate-50/70">
                        <td className="py-2 px-3 font-medium text-slate-900">{d.document_type}</td>
                        <td className="py-2 px-3 text-slate-700">
                          <div>{d.original_name || d.file_id}</div>
                          {d.size_bytes ? (
                            <div className="text-[10px] text-slate-400">{fmtSize(d.size_bytes)}</div>
                          ) : null}
                        </td>
                        <td className="py-2 px-3 font-mono text-slate-600">{d.document_number || '—'}</td>
                        <td className="py-2 px-3 text-slate-600 whitespace-nowrap">{d.upload_date}</td>
                        <td className="py-2 px-3 text-slate-700">{d.verification_status}</td>
                        <td className="py-2 px-3 text-right whitespace-nowrap">
                          {d.file_id && (
                            <button
                              type="button"
                              onClick={() =>
                                void downloadPrivateFile(
                                  d.file_id,
                                  d.original_name || `${d.document_type}.pdf`,
                                  'download'
                                )
                              }
                              className="inline-flex items-center gap-1 text-[#0B4EA2] hover:underline font-medium"
                            >
                              <Download className="w-3.5 h-3.5" />
                              Download
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* VIEW 4: PREVIOUSLY GENERATED FORMS & AUDIT TRAIL                  */}
      {/* ================================================================= */}
      {subView === 'history' && (
        <div className="space-y-4 max-h-[62vh] overflow-y-auto pr-1">
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-3.5 py-2.5 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-700">
              Previously Generated &amp; Saved Gate Pass Forms ({forms.length})
            </div>
            {forms.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                No saved Gate Pass forms yet. Complete the form and click &ldquo;Save Draft&rdquo; or &ldquo;Generate Final PDF&rdquo;.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500">
                      <th className="py-2.5 px-3">Code / Version</th>
                      <th className="py-2.5 px-3">Category</th>
                      <th className="py-2.5 px-3">Work Order / Site</th>
                      <th className="py-2.5 px-3">Status</th>
                      <th className="py-2.5 px-3">Last Updated</th>
                      <th className="py-2.5 px-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {forms.map((f) => (
                      <tr key={f.id} className={f.id === activeFormId ? 'bg-blue-50/50' : 'hover:bg-slate-50'}>
                        <td className="py-2.5 px-3 font-mono font-semibold text-slate-900">
                          {f.application_code}
                          <div className="text-[10px] font-normal text-slate-500">v{f.version_number}</div>
                        </td>
                        <td className="py-2.5 px-3 text-slate-700">{f.category_type}</td>
                        <td className="py-2.5 px-3 text-slate-700">
                          <div>{f.work_order_number || 'Unassigned'}</div>
                          {f.location_name && <div className="text-[10px] text-slate-500">{f.location_name}</div>}
                        </td>
                        <td className="py-2.5 px-3">
                          <GatePassStatusBadge status={f.status} />
                          {f.status_remarks && (
                            <div className="text-[10px] text-slate-500 mt-0.5 max-w-[160px] truncate">
                              {f.status_remarks}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">
                          <div>{f.updated_at?.slice(0, 16).replace('T', ' ')}</div>
                          <div className="text-[10px] text-slate-400">{f.updated_by_name}</div>
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap space-x-2">
                          <button
                            type="button"
                            onClick={() => void handleReopenAndEditDraft(f)}
                            className="inline-flex items-center gap-1 text-[#0B4EA2] hover:underline font-medium"
                          >
                            <Pencil className="w-3 h-3" />
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleCreateNewVersion(f.id)}
                            className="inline-flex items-center gap-1 text-slate-700 hover:underline font-medium"
                            title="Clone into a new editable draft version without overwriting historical PDF"
                          >
                            <CopyPlus className="w-3 h-3" />
                            New Ver.
                          </button>
                          {f.pdf_file_id && (
                            <>
                              <button
                                type="button"
                                onClick={() => void handleDownloadPdf(f.pdf_file_id, f.application_code)}
                                className="inline-flex items-center gap-1 text-emerald-700 hover:underline font-medium"
                              >
                                <Download className="w-3 h-3" />
                                PDF
                              </button>
                              <button
                                type="button"
                                onClick={() => void handlePrintPdf(f.pdf_file_id!)}
                                className="inline-flex items-center gap-1 text-slate-700 hover:underline font-medium"
                              >
                                <Printer className="w-3 h-3" />
                                Print
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setStatusModalForm(f);
                              setNextStatusChoice(f.status);
                              setStatusRemarks(f.status_remarks || '');
                            }}
                            className="inline-flex items-center gap-1 text-amber-700 hover:underline font-medium"
                          >
                            Status
                          </button>
                          {canDelete && (
                            <button
                              type="button"
                              onClick={() => {
                                setDeleteTarget(f);
                                setDeleteReason('');
                              }}
                              className="inline-flex items-center gap-1 text-red-700 hover:underline font-medium"
                            >
                              <Trash2 className="w-3 h-3" />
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
          </div>

          {/* Audit History */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-3.5 py-2.5 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-700">
              Audit History ({auditLogs.length})
            </div>
            {auditLogs.length === 0 ? (
              <div className="p-4 text-center text-xs text-slate-500">No audit entries yet.</div>
            ) : (
              <div className="divide-y divide-slate-100 text-xs max-h-56 overflow-y-auto">
                {auditLogs.map((a) => (
                  <div key={a.id} className="px-3.5 py-2 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-mono font-semibold text-slate-800 mr-2">{a.action}</span>
                      <span className="text-slate-700">{a.details}</span>
                    </div>
                    <div className="text-[11px] text-slate-500 whitespace-nowrap">
                      {a.changed_by_name} · {a.changed_at?.slice(0, 16).replace('T', ' ')}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Status Update Inline Modal */}
      {statusModalForm && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-lg shadow-xl max-w-md w-full p-4 space-y-3">
            <h4 className="text-sm font-semibold text-slate-900">
              Update Status — {statusModalForm.application_code}
            </h4>
            <div>
              <label className={labelCls}>Workflow Status</label>
              <select
                value={nextStatusChoice}
                onChange={(e) => setNextStatusChoice(e.target.value as GatePassStatus)}
                className={selectCls}
              >
                <option value="Draft">Draft</option>
                <option value="Ready for Review">Ready for Review</option>
                <option value="Submitted">Submitted (Handed to IOCL / CISF)</option>
                {canApprove && <option value="Approved">Approved (Admin Only)</option>}
                {canApprove && <option value="Rejected">Rejected (Admin Only)</option>}
              </select>
            </div>
            <div>
              <label className={labelCls}>Remarks</label>
              <input
                type="text"
                value={statusRemarks}
                onChange={(e) => setStatusRemarks(e.target.value)}
                placeholder="e.g. Submitted to EIC/SIC for forwarding"
                className={inputCls}
              />
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
              <button type="button" onClick={() => setStatusModalForm(null)} className={btnSecondary}>
                Cancel
              </button>
              <button type="button" disabled={saving} onClick={() => void handleUpdateStatus()} className={btnPrimary}>
                Update Status
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Archive / Delete Inline Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-lg shadow-xl max-w-md w-full p-4 space-y-3">
            <h4 className="text-sm font-semibold text-red-700">
              Archive Gate Pass Form — {deleteTarget.application_code}
            </h4>
            <p className="text-xs text-slate-600">
              This safely archives the form version and hides its linked Gate Pass PDF document while keeping full
              audit history intact.
            </p>
            <div>
              <label className={labelCls}>Removal Reason *</label>
              <input
                type="text"
                value={deleteReason}
                onChange={(e) => setDeleteReason(e.target.value)}
                placeholder="e.g. Duplicate draft created by mistake"
                className={inputCls}
              />
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
              <button type="button" onClick={() => setDeleteTarget(null)} className={btnSecondary}>
                Cancel
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleDeleteForm()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-red-600 text-white rounded hover:bg-red-700"
              >
                Archive Form
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
