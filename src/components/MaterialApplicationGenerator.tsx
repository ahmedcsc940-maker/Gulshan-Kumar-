import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Download,
  Edit3,
  Eye,
  FileCheck2,
  FileText,
  FolderOpen,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import { apiFetch, apiFetchBlob, downloadPrivateFile, isSupervisorUser, type AuthUser } from '../lib/api';
import { TODAY_ISO } from '../lib/exportUtils';
import { useActiveWorkOrder } from '../lib/workOrderContext';
import { convertQuantityToWords } from '../../shared/quantityToWords';
import {
  FileInputWithRemove,
  InlineAlert,
  Modal,
  inputCls,
  labelCls,
  primaryBtnCls,
  secondaryBtnCls,
} from './ui';

const STANDARD_CATEGORIES = [
  'PAINTING MATERIAL',
  'SCAFFOLDING MATERIAL',
  'SAFETY ITEMS',
  'SURFACE PREPARATION ITEMS',
  'OTHER MATERIALS',
] as const;

const APPLICATION_UNIT_OPTIONS = [
  'L',
  'KG',
  'NOS.',
  'METER',
  'SET',
  'DRUM',
  'PIECE',
  'BAG',
  'BOX',
  'PAIR',
  'ROLL',
  'MT',
  'TIN',
  'BUCKET',
  'BUNDLE',
];

interface LocOpt {
  id: number;
  name: string;
}

interface ConOpt {
  id: number;
  location_id: number;
  work_order_number: string;
  client_name?: string;
}

interface LetterheadRecord {
  id: number;
  name: string;
  file_id: string;
  file_type: 'pdf' | 'jpg' | 'png';
  original_name: string;
  top_margin_mm: number;
  bottom_margin_mm: number;
  left_margin_mm: number;
  right_margin_mm: number;
  apply_on_all_pages: number;
  is_default: number;
  uploaded_by_name?: string;
  created_at: string;
}

interface ExistingMaterialOption {
  id: number;
  material_name: string;
  material_code: string;
  category: string;
  description?: string;
  unit: string;
}

interface AppItemRow {
  row_id: string;
  id?: number | null;
  material_item_id: number | null;
  category: string;
  description: string;
  quantity_raw: string;
  unit: string;
  returned_qty?: number;
  expected_return_date?: string;
  actual_return_date?: string;
  return_status?: string;
  return_remarks?: string;
}

interface ReturnLogRow {
  id: number;
  application_item_id: number;
  returned_qty: number;
  actual_return_date: string;
  remarks: string;
  verified_by_name: string;
  created_at: string;
}

interface SavedApplicationSummary {
  id: number;
  application_code: string;
  status: 'Draft' | 'Finalized';
  letterhead_id: number | null;
  letterhead_name?: string;
  location_id: number | null;
  location_name?: string;
  contract_id: number | null;
  application_date: string;
  recipient_name: string;
  reference_number: string;
  work_order_number: string;
  subject: string;
  material_category: string;
  pass_type: 'RETURNABLE' | 'NON-RETURNABLE';
  movement_type: 'MATERIAL IN' | 'MATERIAL OUT';
  vehicle_number: string;
  driver_name: string;
  pdf_file_id: string | null;
  pdf_generated_at: string | null;
  item_count: number;
  pending_return_items: number;
  created_by_name?: string;
  updated_at: string;
}

function makeRowId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `row-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function createEmptyItemRow(defaultCategory = 'PAINTING MATERIAL'): AppItemRow {
  return {
    row_id: makeRowId(),
    id: null,
    material_item_id: null,
    category: defaultCategory,
    description: '',
    quantity_raw: '',
    unit: 'L',
  };
}

function formatDateDdMmYyyy(iso: string): string {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : iso || '-';
}

export function MaterialApplicationGenerator({
  user,
  isAdmin,
  locations,
  contracts,
  categories,
  existingMaterials,
  onCategoriesOrMaterialsChanged,
}: {
  user: AuthUser;
  isAdmin: boolean;
  locations: LocOpt[];
  contracts: ConOpt[];
  categories: string[];
  existingMaterials: ExistingMaterialOption[];
  onCategoriesOrMaterialsChanged?: () => void;
}) {
  const { activeContract } = useActiveWorkOrder();
  const isSupervisor = isSupervisorUser(user);
  const canManageCatalog = isAdmin || !isSupervisor;

  // View mode: 'edit' or 'preview'
  const [viewMode, setViewMode] = useState<'edit' | 'preview'>('edit');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // Letterheads state
  const [letterheads, setLetterheads] = useState<LetterheadRecord[]>([]);
  const [selectedLetterheadId, setSelectedLetterheadId] = useState<number | null>(null);
  const [letterheadPreviewUrl, setLetterheadPreviewUrl] = useState<string | null>(null);
  const [letterheadPreviewType, setLetterheadPreviewType] = useState<'pdf' | 'jpg' | 'png' | null>(null);

  // Modals
  const [uploadLhOpen, setUploadLhOpen] = useState(false);
  const [selectLhOpen, setSelectLhOpen] = useState(false);
  const [savedAppsOpen, setSavedAppsOpen] = useState(false);
  const [addCatOpen, setAddCatOpen] = useState(false);
  const [addMatOpen, setAddMatOpen] = useState(false);
  const [returnModalItem, setReturnModalItem] = useState<AppItemRow | null>(null);

  // Upload letterhead form
  const [lhFile, setLhFile] = useState<File | null>(null);
  const [lhName, setLhName] = useState('');
  const [lhTopMargin, setLhTopMargin] = useState('48');
  const [lhBottomMargin, setLhBottomMargin] = useState('26');
  const [lhLeftMargin, setLhLeftMargin] = useState('15');
  const [lhRightMargin, setLhRightMargin] = useState('15');
  const [lhAllPages, setLhAllPages] = useState(true);
  const [lhSetDefault, setLhSetDefault] = useState(true);
  const [lhBusy, setLhBusy] = useState(false);
  const [lhError, setLhError] = useState('');

  // Application editable state
  const [currentAppId, setCurrentAppId] = useState<number | null>(null);
  const [currentAppCode, setCurrentAppCode] = useState('');
  const [currentStatus, setCurrentStatus] = useState<'Draft' | 'Finalized'>('Draft');
  const [savedPdfFileId, setSavedPdfFileId] = useState<string | null>(null);

  const [locationId, setLocationId] = useState('');
  const [contractId, setContractId] = useState('');
  const [applicationDate, setApplicationDate] = useState(TODAY_ISO());
  const [recipientName, setRecipientName] = useState('The Chief Manager / Engineer-In-Charge');
  const [recipientAddress, setRecipientAddress] = useState('');
  const [referenceNumber, setReferenceNumber] = useState('');
  const [workOrderNumber, setWorkOrderNumber] = useState('');
  const [workOrderDate, setWorkOrderDate] = useState('');
  const [nameOfWork, setNameOfWork] = useState('');
  const [subject, setSubject] = useState('Permission for Entry / Gate Pass of Materials');
  const [applicationBody, setApplicationBody] = useState(
    'Dear Sir,\n\nWith reference to the above subject and Work Order, we request your kind permission to bring / move the following materials required for execution of the awarded work at site. The detailed list of materials is furnished below:'
  );
  const [materialCategory, setMaterialCategory] = useState<string>('PAINTING MATERIAL');
  const [passType, setPassType] = useState<'RETURNABLE' | 'NON-RETURNABLE'>('NON-RETURNABLE');
  const [movementType, setMovementType] = useState<'MATERIAL IN' | 'MATERIAL OUT'>('MATERIAL IN');
  const [vehicleNumber, setVehicleNumber] = useState('');
  const [driverName, setDriverName] = useState('');
  const [driverMobile, setDriverMobile] = useState('');
  const [driverGatePassNo, setDriverGatePassNo] = useState('');
  const [destinationLocation, setDestinationLocation] = useState('');
  const [expectedReturnDate, setExpectedReturnDate] = useState('');
  const [remarks, setRemarks] = useState('');
  const [signatoryName, setSignatoryName] = useState(user.full_name || 'Authorized Signatory');
  const [signatoryDesignation, setSignatoryDesignation] = useState('For M/s Gulshan Kumar');

  // Printable margins (mm)
  const [topMarginMm, setTopMarginMm] = useState(48);
  const [bottomMarginMm, setBottomMarginMm] = useState(26);
  const [leftMarginMm, setLeftMarginMm] = useState(15);
  const [rightMarginMm, setRightMarginMm] = useState(15);
  const [applyLhAllPages, setApplyLhAllPages] = useState(true);

  // Material table rows (SL. NO. | DESCRIPTION | QTY.)
  const [items, setItems] = useState<AppItemRow[]>([createEmptyItemRow('PAINTING MATERIAL')]);
  const [returnLogs, setReturnLogs] = useState<ReturnLogRow[]>([]);

  // Generated A4 PDF preview state
  const [pdfBlobUrl, setPdfBlobUrl] = useState<string | null>(null);
  const [pdfPageCount, setPdfPageCount] = useState<number>(1);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [savingBusy, setSavingBusy] = useState(false);
  const printIframeRef = useRef<HTMLIFrameElement | null>(null);

  // Saved Applications list state
  const [savedApps, setSavedApps] = useState<SavedApplicationSummary[]>([]);
  const [savedAppsLoading, setSavedAppsLoading] = useState(false);
  const [savedAppsSearch, setSavedAppsSearch] = useState('');
  const [savedAppsPassFilter, setSavedAppsPassFilter] = useState('');

  // Quick Add Category / Material states
  const [newCatName, setNewCatName] = useState('');
  const [newCatDesc, setNewCatDesc] = useState('');
  const [catBusy, setCatBusy] = useState(false);
  const [newMatName, setNewMatName] = useState('');
  const [newMatCategory, setNewMatCategory] = useState('PAINTING MATERIAL');
  const [newMatUnit, setNewMatUnit] = useState('L');
  const [newMatDesc, setNewMatDesc] = useState('');
  const [matBusy, setMatBusy] = useState(false);

  // Record Return modal state
  const [retQtyInput, setRetQtyInput] = useState('');
  const [retDateInput, setRetDateInput] = useState(TODAY_ISO());
  const [retRemarksInput, setRetRemarksInput] = useState('');
  const [retBusy, setRetBusy] = useState(false);

  const allCategories = useMemo(
    () => Array.from(new Set([...STANDARD_CATEGORIES, ...categories])),
    [categories]
  );

  // Initialize default site / work order
  useEffect(() => {
    if (!locationId) {
      if (activeContract) {
        setLocationId(String(activeContract.location_id));
        setContractId(String(activeContract.id));
        if (!workOrderNumber) setWorkOrderNumber(activeContract.work_order_number || '');
      } else if (!isAdmin && contracts[0]) {
        setLocationId(String(contracts[0].location_id));
        setContractId(String(contracts[0].id));
        if (!workOrderNumber) setWorkOrderNumber(contracts[0].work_order_number || '');
      } else if (locations[0]) {
        setLocationId(String(locations[0].id));
      }
    }
  }, [activeContract, contracts, isAdmin, locationId, locations, workOrderNumber]);

  const loadLetterheads = useCallback(async () => {
    try {
      const res = await apiFetch<{ letterheads: LetterheadRecord[] }>('/api/material-applications/letterheads');
      const list = res.letterheads || [];
      setLetterheads(list);
      setSelectedLetterheadId((prev) => {
        if (prev && list.some((l) => l.id === prev)) return prev;
        const def = list.find((l) => l.is_default === 1) || list[0] || null;
        if (def) {
          setTopMarginMm(def.top_margin_mm);
          setBottomMarginMm(def.bottom_margin_mm);
          setLeftMarginMm(def.left_margin_mm);
          setRightMarginMm(def.right_margin_mm);
          setApplyLhAllPages(def.apply_on_all_pages === 1);
          return def.id;
        }
        return null;
      });
    } catch {
      // ignore initial empty
    }
  }, []);

  const loadSavedApplications = useCallback(async () => {
    setSavedAppsLoading(true);
    try {
      const qs = new URLSearchParams();
      if (savedAppsSearch.trim()) qs.set('search', savedAppsSearch.trim());
      if (savedAppsPassFilter) qs.set('pass_type', savedAppsPassFilter);
      const res = await apiFetch<{ applications: SavedApplicationSummary[] }>(
        `/api/material-applications?${qs.toString()}`
      );
      setSavedApps(res.applications || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load saved applications');
    } finally {
      setSavedAppsLoading(false);
    }
  }, [savedAppsSearch, savedAppsPassFilter]);

  useEffect(() => {
    void loadLetterheads();
    void loadSavedApplications();
  }, [loadLetterheads, loadSavedApplications]);

  // Fetch selected letterhead file for live visual preview (JPG/PNG directly, PDF handled by server PDF preview)
  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    const lh = letterheads.find((l) => l.id === selectedLetterheadId);
    if (!lh) {
      setLetterheadPreviewUrl(null);
      setLetterheadPreviewType(null);
      return;
    }
    setLetterheadPreviewType(lh.file_type);
    if (lh.file_type === 'jpg' || lh.file_type === 'png') {
      void apiFetchBlob(`/api/material-applications/letterheads/${lh.id}/file`)
        .then(({ blob }) => {
          if (!active) return;
          objectUrl = URL.createObjectURL(blob);
          setLetterheadPreviewUrl(objectUrl);
        })
        .catch(() => {
          if (active) setLetterheadPreviewUrl(null);
        });
    } else {
      setLetterheadPreviewUrl(null);
    }
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [selectedLetterheadId, letterheads]);

  // Clean up generated PDF blob URL on unmount or replace
  const replacePdfBlobUrl = useCallback((nextUrl: string | null) => {
    setPdfBlobUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return nextUrl;
    });
  }, []);

  useEffect(() => {
    return () => {
      setPdfBlobUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
    };
  }, []);

  const selectedLetterhead = useMemo(
    () => letterheads.find((l) => l.id === selectedLetterheadId) || null,
    [letterheads, selectedLetterheadId]
  );

  const filteredContracts = useMemo(
    () => contracts.filter((c) => !locationId || c.location_id === Number(locationId)),
    [contracts, locationId]
  );

  function buildPayload(status: 'Draft' | 'Finalized') {
    return {
      status,
      application_code: currentAppCode || undefined,
      letterhead_id: selectedLetterheadId,
      location_id: locationId ? Number(locationId) : null,
      contract_id: contractId ? Number(contractId) : null,
      application_date: applicationDate,
      recipient_name: recipientName,
      recipient_address: recipientAddress,
      reference_number: referenceNumber,
      work_order_number: workOrderNumber,
      work_order_date: workOrderDate,
      name_of_work: nameOfWork,
      subject,
      application_body: applicationBody,
      material_category: materialCategory,
      pass_type: passType,
      movement_type: movementType,
      vehicle_number: vehicleNumber.toUpperCase(),
      driver_name: driverName,
      driver_mobile: driverMobile,
      driver_gate_pass_no: driverGatePassNo,
      destination_location: destinationLocation,
      expected_return_date: expectedReturnDate,
      remarks,
      signatory_name: signatoryName,
      signatory_designation: signatoryDesignation,
      top_margin_mm: topMarginMm,
      bottom_margin_mm: bottomMarginMm,
      left_margin_mm: leftMarginMm,
      right_margin_mm: rightMarginMm,
      apply_letterhead_all_pages: applyLhAllPages,
      items: items.map((it, idx) => ({
        id: it.id || null,
        sl_no: idx + 1,
        material_item_id: it.material_item_id,
        category: it.category || materialCategory,
        description: it.description,
        quantity_raw: it.quantity_raw,
        unit: it.unit,
        expected_return_date: it.expected_return_date || expectedReturnDate,
      })),
    };
  }

  // ---------------- LETTERHEAD HANDLERS ----------------

  async function handleUploadLetterhead(e: React.FormEvent) {
    e.preventDefault();
    setLhError('');
    if (!lhFile) {
      setLhError('Please select a PDF, JPG, or PNG letterhead file.');
      return;
    }
    setLhBusy(true);
    try {
      const fd = new FormData();
      fd.append('letterhead_file', lhFile);
      fd.append('name', lhName.trim() || lhFile.name.replace(/\.[^.]+$/, ''));
      fd.append('top_margin_mm', lhTopMargin);
      fd.append('bottom_margin_mm', lhBottomMargin);
      fd.append('left_margin_mm', lhLeftMargin);
      fd.append('right_margin_mm', lhRightMargin);
      fd.append('apply_on_all_pages', lhAllPages ? 'true' : 'false');
      fd.append('is_default', lhSetDefault ? 'true' : 'false');

      const res = await apiFetch<{ ok: boolean; letterhead: LetterheadRecord }>(
        '/api/material-applications/letterheads',
        { method: 'POST', body: fd }
      );
      const created = res.letterhead;
      await loadLetterheads();
      if (created) {
        setSelectedLetterheadId(created.id);
        setTopMarginMm(created.top_margin_mm);
        setBottomMarginMm(created.bottom_margin_mm);
        setLeftMarginMm(created.left_margin_mm);
        setRightMarginMm(created.right_margin_mm);
        setApplyLhAllPages(created.apply_on_all_pages === 1);
      }
      setLhFile(null);
      setLhName('');
      setUploadLhOpen(false);
      setSuccess(`Letterhead "${created?.name || 'Uploaded'}" saved and selected for reuse.`);
    } catch (err: unknown) {
      setLhError(err instanceof Error ? err.message : 'Failed to upload letterhead');
    } finally {
      setLhBusy(false);
    }
  }

  function handleSelectSavedLetterhead(lh: LetterheadRecord | null) {
    if (!lh) {
      setSelectedLetterheadId(null);
      setSelectLhOpen(false);
      return;
    }
    setSelectedLetterheadId(lh.id);
    setTopMarginMm(lh.top_margin_mm);
    setBottomMarginMm(lh.bottom_margin_mm);
    setLeftMarginMm(lh.left_margin_mm);
    setRightMarginMm(lh.right_margin_mm);
    setApplyLhAllPages(lh.apply_on_all_pages === 1);
    setSelectLhOpen(false);
    setSuccess(`Selected saved letterhead "${lh.name}".`);
  }

  async function handleDeleteLetterhead(id: number) {
    try {
      await apiFetch(`/api/material-applications/letterheads/${id}`, { method: 'DELETE' });
      if (selectedLetterheadId === id) setSelectedLetterheadId(null);
      await loadLetterheads();
      setSuccess('Letterhead archived.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not archive letterhead');
    }
  }

  // ---------------- ROW HANDLERS ----------------

  function updateRow(rowId: string, patch: Partial<AppItemRow>) {
    setItems((prev) => prev.map((r) => (r.row_id === rowId ? { ...r, ...patch } : r)));
  }

  function handleAddRow() {
    setItems((prev) => [...prev, createEmptyItemRow(materialCategory)]);
  }

  function handleRemoveRow(rowId: string) {
    setItems((prev) => (prev.length <= 1 ? prev : prev.filter((r) => r.row_id !== rowId)));
  }

  function handlePickAutocompleteDescription(rowId: string, value: string) {
    const match = existingMaterials.find((m) => m.material_name.toLowerCase() === value.trim().toLowerCase());
    if (match) {
      const fullDesc = match.description ? `${match.material_name} — ${match.description}` : match.material_name;
      const mappedUnit =
        match.unit.toLowerCase() === 'litre'
          ? 'L'
          : match.unit.toLowerCase() === 'nos'
          ? 'NOS.'
          : match.unit.toUpperCase();
      updateRow(rowId, {
        description: fullDesc,
        material_item_id: match.id,
        category: match.category || materialCategory,
        unit: APPLICATION_UNIT_OPTIONS.includes(mappedUnit) ? mappedUnit : match.unit.toUpperCase(),
      });
    } else {
      updateRow(rowId, { description: value, material_item_id: null });
    }
  }

  // ---------------- SAVE DRAFT / SAVE FINAL / REOPEN ----------------

  async function saveApplication(targetStatus: 'Draft' | 'Finalized'): Promise<number | null> {
    setError('');
    setSuccess('');
    setSavingBusy(true);
    try {
      const payload = buildPayload(targetStatus);
      const res = currentAppId
        ? await apiFetch<{ ok: boolean; application: SavedApplicationSummary & { id: number }; items: Array<Record<string, unknown>> }>(
            `/api/material-applications/${currentAppId}`,
            { method: 'PUT', body: payload }
          )
        : await apiFetch<{ ok: boolean; application: SavedApplicationSummary & { id: number }; items: Array<Record<string, unknown>> }>(
            '/api/material-applications',
            { method: 'POST', body: payload }
          );

      const saved = res.application;
      setCurrentAppId(saved.id);
      setCurrentAppCode(saved.application_code);
      setCurrentStatus(saved.status);

      if (Array.isArray(res.items) && res.items.length > 0) {
        setItems(
          res.items.map((it) => ({
            row_id: makeRowId(),
            id: Number(it.id),
            material_item_id: it.material_item_id ? Number(it.material_item_id) : null,
            category: String(it.category || materialCategory),
            description: String(it.description || ''),
            quantity_raw: String(it.quantity_raw || ''),
            unit: String(it.unit || 'NOS.'),
            returned_qty: Number(it.returned_qty || 0),
            expected_return_date: String(it.expected_return_date || ''),
            actual_return_date: String(it.actual_return_date || ''),
            return_status: String(it.return_status || 'N/A'),
            return_remarks: String(it.return_remarks || ''),
          }))
        );
      }

      if (targetStatus === 'Finalized') {
        // Also generate and persist the official A4 PDF record on the server
        const pdfMeta = await apiFetch<{ ok: boolean; pdf_file_id: string; page_count: number }>(
          `/api/material-applications/${saved.id}/generate-pdf`,
          { method: 'POST' }
        );
        setSavedPdfFileId(pdfMeta.pdf_file_id);
        setPdfPageCount(pdfMeta.page_count);
        setSuccess(
          `Final Application ${saved.application_code} saved permanently and A4 PDF (${pdfMeta.page_count} page${
            pdfMeta.page_count > 1 ? 's' : ''
          }) stored.`
        );
      } else {
        setSuccess(`Draft ${saved.application_code} saved permanently to GK CMS database.`);
      }

      await loadSavedApplications();
      return saved.id;
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save material application');
      return null;
    } finally {
      setSavingBusy(false);
    }
  }

  async function handleReopenApplication(appId: number) {
    setError('');
    setSuccess('');
    try {
      const res = await apiFetch<{
        application: Record<string, unknown>;
        items: Array<Record<string, unknown>>;
        return_logs: ReturnLogRow[];
      }>(`/api/material-applications/${appId}`);
      const a = res.application;
      setCurrentAppId(Number(a.id));
      setCurrentAppCode(String(a.application_code || ''));
      setCurrentStatus(a.status === 'Finalized' ? 'Finalized' : 'Draft');
      setSelectedLetterheadId(a.letterhead_id ? Number(a.letterhead_id) : null);
      setLocationId(a.location_id ? String(a.location_id) : '');
      setContractId(a.contract_id ? String(a.contract_id) : '');
      setApplicationDate(String(a.application_date || TODAY_ISO()));
      setRecipientName(String(a.recipient_name || ''));
      setRecipientAddress(String(a.recipient_address || ''));
      setReferenceNumber(String(a.reference_number || ''));
      setWorkOrderNumber(String(a.work_order_number || ''));
      setWorkOrderDate(String(a.work_order_date || ''));
      setNameOfWork(String(a.name_of_work || ''));
      setSubject(String(a.subject || ''));
      setApplicationBody(String(a.application_body || ''));
      setMaterialCategory(String(a.material_category || 'PAINTING MATERIAL'));
      setPassType(a.pass_type === 'RETURNABLE' ? 'RETURNABLE' : 'NON-RETURNABLE');
      setMovementType(a.movement_type === 'MATERIAL OUT' ? 'MATERIAL OUT' : 'MATERIAL IN');
      setVehicleNumber(String(a.vehicle_number || ''));
      setDriverName(String(a.driver_name || ''));
      setDriverMobile(String(a.driver_mobile || ''));
      setDriverGatePassNo(String(a.driver_gate_pass_no || ''));
      setDestinationLocation(String(a.destination_location || ''));
      setExpectedReturnDate(String(a.expected_return_date || ''));
      setRemarks(String(a.remarks || ''));
      setSignatoryName(String(a.signatory_name || ''));
      setSignatoryDesignation(String(a.signatory_designation || ''));
      setTopMarginMm(Number(a.top_margin_mm ?? 48));
      setBottomMarginMm(Number(a.bottom_margin_mm ?? 26));
      setLeftMarginMm(Number(a.left_margin_mm ?? 15));
      setRightMarginMm(Number(a.right_margin_mm ?? 15));
      setApplyLhAllPages(Number(a.apply_letterhead_all_pages ?? 1) === 1);
      setSavedPdfFileId(a.pdf_file_id ? String(a.pdf_file_id) : null);

      const loadedItems: AppItemRow[] = (res.items || []).map((it) => ({
        row_id: makeRowId(),
        id: Number(it.id),
        material_item_id: it.material_item_id ? Number(it.material_item_id) : null,
        category: String(it.category || a.material_category || 'PAINTING MATERIAL'),
        description: String(it.description || ''),
        quantity_raw: String(it.quantity_raw || ''),
        unit: String(it.unit || 'NOS.'),
        returned_qty: Number(it.returned_qty || 0),
        expected_return_date: String(it.expected_return_date || ''),
        actual_return_date: String(it.actual_return_date || ''),
        return_status: String(it.return_status || 'N/A'),
        return_remarks: String(it.return_remarks || ''),
      }));
      setItems(loadedItems.length > 0 ? loadedItems : [createEmptyItemRow('PAINTING MATERIAL')]);
      setReturnLogs(res.return_logs || []);
      replacePdfBlobUrl(null);
      setSavedAppsOpen(false);
      setViewMode('edit');
      setSuccess(`Reopened saved application ${a.application_code} (${a.status}).`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not reopen saved application');
    }
  }

  function handleStartNewApplication() {
    setCurrentAppId(null);
    setCurrentAppCode('');
    setCurrentStatus('Draft');
    setSavedPdfFileId(null);
    setApplicationDate(TODAY_ISO());
    setReferenceNumber('');
    setVehicleNumber('');
    setDriverName('');
    setDriverMobile('');
    setDriverGatePassNo('');
    setDestinationLocation('');
    setExpectedReturnDate('');
    setRemarks('');
    setItems([createEmptyItemRow(materialCategory)]);
    setReturnLogs([]);
    replacePdfBlobUrl(null);
    setViewMode('edit');
    setSuccess('Started a new blank A4 Material Application.');
  }

  // ---------------- PDF GENERATION, PREVIEW, DOWNLOAD, PRINT A4 ----------------

  async function buildAndFetchLivePdfBlob(): Promise<{ blob: Blob; url: string; pageCount: number }> {
    const payload = buildPayload(currentStatus);
    const { blob, headers } = await apiFetchBlob('/api/material-applications/preview-pdf', {
      method: 'POST',
      body: payload,
    });
    const pgCount = Number(headers.get('X-PDF-Page-Count') || '1') || 1;
    const url = URL.createObjectURL(blob);
    setPdfPageCount(pgCount);
    replacePdfBlobUrl(url);
    return { blob, url, pageCount: pgCount };
  }

  async function handleGeneratePdf(switchToPreview = true) {
    setError('');
    setPdfBusy(true);
    try {
      const { pageCount } = await buildAndFetchLivePdfBlob();
      if (switchToPreview) setViewMode('preview');
      setSuccess(
        `A4 PDF generated (${pageCount} page${pageCount > 1 ? 's' : ''})${
          selectedLetterhead ? ` on "${selectedLetterhead.name}" letterhead` : ''
        }.`
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to generate A4 PDF');
    } finally {
      setPdfBusy(false);
    }
  }

  async function handleDownloadPdf() {
    setError('');
    setPdfBusy(true);
    try {
      const { blob } = await buildAndFetchLivePdfBlob();
      const dlUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = dlUrl;
      const baseCode = currentAppCode || referenceNumber.replace(/[^a-zA-Z0-9_-]/g, '-') || `Material-App-${applicationDate}`;
      a.download = `${baseCode}-A4.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(dlUrl), 10000);
      setSuccess('A4 PDF downloaded.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to download A4 PDF');
    } finally {
      setPdfBusy(false);
    }
  }

  async function handlePrintA4() {
    setError('');
    setPdfBusy(true);
    try {
      const { url } = await buildAndFetchLivePdfBlob();
      const iframe = printIframeRef.current;
      if (iframe) {
        iframe.onload = () => {
          try {
            iframe.contentWindow?.focus();
            iframe.contentWindow?.print();
          } catch {
            window.print();
          }
        };
        iframe.src = url;
      } else {
        window.print();
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to prepare A4 print output');
    } finally {
      setPdfBusy(false);
    }
  }

  // ---------------- ADD CATEGORY & ADD MATERIAL WITHOUT DUPLICATES ----------------

  async function handleQuickAddCategory(e: React.FormEvent) {
    e.preventDefault();
    if (newCatName.trim().length < 2) return;
    setCatBusy(true);
    setError('');
    try {
      const res = await apiFetch<{ ok: boolean; category: { name: string } }>('/api/material-stock/categories', {
        method: 'POST',
        body: { name: newCatName.trim(), description: newCatDesc.trim() },
      });
      const createdName = res.category?.name || newCatName.trim().toUpperCase();
      setMaterialCategory(createdName);
      setNewCatName('');
      setNewCatDesc('');
      setAddCatOpen(false);
      onCategoriesOrMaterialsChanged?.();
      setSuccess(`Category "${createdName}" added.`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not add category');
    } finally {
      setCatBusy(false);
    }
  }

  async function handleQuickAddMaterial(e: React.FormEvent) {
    e.preventDefault();
    const targetLoc = Number(locationId) || locations[0]?.id;
    if (!targetLoc) {
      setError('Please select a Site / Location before adding a new material master.');
      return;
    }
    if (newMatName.trim().length < 2) return;
    setMatBusy(true);
    setError('');
    try {
      // Prevent duplicate material name at the selected site
      const dup = existingMaterials.find(
        (m) => m.material_name.trim().toLowerCase() === newMatName.trim().toLowerCase()
      );
      if (dup) {
        setError(`Material "${dup.material_name}" already exists (${dup.material_code}). Select it from autocomplete instead.`);
        setMatBusy(false);
        return;
      }
      await apiFetch('/api/material-stock/items', {
        method: 'POST',
        body: {
          name: newMatName.trim(),
          category: newMatCategory,
          description: newMatDesc.trim(),
          location_id: targetLoc,
          contract_id: contractId ? Number(contractId) : null,
          unit: newMatUnit,
          opening_stock: 0,
          min_stock_level: 0,
          is_returnable: passType === 'RETURNABLE' ? 1 : 0,
        },
      });
      setNewMatName('');
      setNewMatDesc('');
      setAddMatOpen(false);
      onCategoriesOrMaterialsChanged?.();
      setSuccess(`Material "${newMatName.trim()}" added to master catalog without duplicates.`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not add material');
    } finally {
      setMatBusy(false);
    }
  }

  // ---------------- RECORD VERIFIED RETURN ON RETURNABLE APPLICATION ITEM ----------------

  async function handleSubmitReturnVerification(e: React.FormEvent) {
    e.preventDefault();
    if (!currentAppId || !returnModalItem?.id) return;
    setRetBusy(true);
    setError('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        items: Array<Record<string, unknown>>;
        return_logs: ReturnLogRow[];
      }>(`/api/material-applications/${currentAppId}/items/${returnModalItem.id}/record-return`, {
        method: 'POST',
        body: {
          returned_qty: Number(retQtyInput),
          actual_return_date: retDateInput,
          remarks: retRemarksInput.trim(),
        },
      });
      setItems(
        (res.items || []).map((it) => ({
          row_id: makeRowId(),
          id: Number(it.id),
          material_item_id: it.material_item_id ? Number(it.material_item_id) : null,
          category: String(it.category || materialCategory),
          description: String(it.description || ''),
          quantity_raw: String(it.quantity_raw || ''),
          unit: String(it.unit || 'NOS.'),
          returned_qty: Number(it.returned_qty || 0),
          expected_return_date: String(it.expected_return_date || ''),
          actual_return_date: String(it.actual_return_date || ''),
          return_status: String(it.return_status || 'N/A'),
          return_remarks: String(it.return_remarks || ''),
        }))
      );
      setReturnLogs(res.return_logs || []);
      setReturnModalItem(null);
      setRetQtyInput('');
      setRetRemarksInput('');
      await loadSavedApplications();
      setSuccess('Material return verified and logged permanently.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to record return');
    } finally {
      setRetBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* Hidden iframe strictly for clean A4 PDF printing without popups */}
      <iframe
        ref={printIframeRef}
        title="A4 Material Application Print Frame"
        className="hidden"
        aria-hidden="true"
      />

      {/* Top Action Bar — Every required button, single-line controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setLhError('');
              setUploadLhOpen(true);
            }}
            className={`${secondaryBtnCls} whitespace-nowrap shrink-0`}
          >
            <Upload className="w-3.5 h-3.5 text-[#0B4EA2]" />
            Upload Letterhead
          </button>
          <button
            type="button"
            onClick={() => setSelectLhOpen(true)}
            className={`${secondaryBtnCls} whitespace-nowrap shrink-0`}
          >
            <FileText className="w-3.5 h-3.5 text-slate-600" />
            Select Saved Letterhead
          </button>
          <button
            type="button"
            onClick={() => {
              void loadSavedApplications();
              setSavedAppsOpen(true);
            }}
            className={`${secondaryBtnCls} whitespace-nowrap shrink-0`}
          >
            <FolderOpen className="w-3.5 h-3.5 text-amber-700" />
            Reopen Saved Application ({savedApps.length})
          </button>
          {currentAppId && (
            <button
              type="button"
              onClick={handleStartNewApplication}
              className={`${secondaryBtnCls} whitespace-nowrap shrink-0`}
            >
              <Plus className="w-3.5 h-3.5" />
              New Application
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {viewMode === 'edit' ? (
            <button
              type="button"
              disabled={pdfBusy}
              onClick={() => void handleGeneratePdf(true)}
              className={`${secondaryBtnCls} whitespace-nowrap shrink-0`}
            >
              <Eye className="w-3.5 h-3.5 text-[#0B4EA2]" />
              {pdfBusy ? 'Preparing...' : 'Preview'}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setViewMode('edit')}
              className={`${secondaryBtnCls} whitespace-nowrap shrink-0`}
            >
              <Edit3 className="w-3.5 h-3.5 text-[#0B4EA2]" />
              Edit Application
            </button>
          )}
          <button
            type="button"
            disabled={savingBusy}
            onClick={() => void saveApplication('Draft')}
            className={`${secondaryBtnCls} whitespace-nowrap shrink-0`}
          >
            <Save className="w-3.5 h-3.5" />
            Save Draft
          </button>
          <button
            type="button"
            disabled={pdfBusy}
            onClick={() => void handleGeneratePdf(true)}
            className={`${secondaryBtnCls} whitespace-nowrap shrink-0`}
          >
            <FileCheck2 className="w-3.5 h-3.5 text-emerald-700" />
            Generate PDF
          </button>
          <button
            type="button"
            disabled={pdfBusy}
            onClick={() => void handleDownloadPdf()}
            className={`${secondaryBtnCls} whitespace-nowrap shrink-0`}
          >
            <Download className="w-3.5 h-3.5 text-[#0B4EA2]" />
            Download PDF
          </button>
          <button
            type="button"
            disabled={pdfBusy}
            onClick={() => void handlePrintA4()}
            className={`${secondaryBtnCls} whitespace-nowrap shrink-0`}
          >
            <Printer className="w-3.5 h-3.5 text-slate-700" />
            Print A4
          </button>
          <button
            type="button"
            disabled={savingBusy}
            onClick={() => void saveApplication('Finalized')}
            className={`${primaryBtnCls} whitespace-nowrap shrink-0`}
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            {savingBusy ? 'Saving...' : 'Save Final Application'}
          </button>
        </div>
      </div>

      {/* Quiet Unboxed Status & Active Letterhead Metadata Line */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-slate-900">
            {currentAppCode ? currentAppCode : 'Unsaved Material Application'}
          </span>
          <span aria-hidden="true">·</span>
          <span>Status: {currentStatus}</span>
          <span aria-hidden="true">·</span>
          <span>
            Letterhead:{' '}
            <strong className="text-slate-900">
              {selectedLetterhead
                ? `${selectedLetterhead.name} (${selectedLetterhead.file_type.toUpperCase()})`
                : 'None uploaded (Blank A4)'}
            </strong>
          </span>
          {savedPdfFileId && (
            <>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                onClick={() => void downloadPrivateFile(savedPdfFileId, `${currentAppCode || 'application'}.pdf`)}
                className="text-[#0B4EA2] hover:underline font-medium"
              >
                Download Stored PDF
              </button>
            </>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-slate-500">
          <span>A4 Portrait (210 × 297 mm)</span>
          <span aria-hidden="true">·</span>
          <span>
            Margins T:{topMarginMm} B:{bottomMarginMm} L:{leftMarginMm} R:{rightMarginMm} mm
          </span>
        </div>
      </div>

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      {/* ==================== PREVIEW MODE (EXACT A4 PDF VIEWER) ==================== */}
      {viewMode === 'preview' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 p-3 bg-slate-50 border border-slate-200 rounded-md">
            <div className="text-xs text-slate-700">
              <span className="font-semibold text-slate-900">Exact A4 Portrait Preview</span>
              <span className="mx-2 text-slate-400">·</span>
              <span>
                {pdfPageCount} page{pdfPageCount > 1 ? 's' : ''} (210 × 297 mm)
              </span>
              <span className="mx-2 text-slate-400">·</span>
              <span>{passType} / {movementType}</span>
            </div>
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => setViewMode('edit')} className={secondaryBtnCls}>
                <Edit3 className="w-3.5 h-3.5" />
                Back to Edit Application
              </button>
              <button type="button" onClick={() => void handleDownloadPdf()} className={secondaryBtnCls}>
                <Download className="w-3.5 h-3.5" />
                Download PDF
              </button>
              <button type="button" onClick={() => void handlePrintA4()} className={primaryBtnCls}>
                <Printer className="w-3.5 h-3.5" />
                Print A4
              </button>
            </div>
          </div>

          {pdfBlobUrl ? (
            <div className="border border-slate-300 rounded-md overflow-hidden bg-slate-200/70">
              <iframe
                src={pdfBlobUrl}
                title="Generated A4 Material Application PDF"
                className="w-full h-[820px] bg-white"
              />
            </div>
          ) : (
            <div className="py-12 text-center border border-dashed border-slate-300 rounded-md text-xs text-slate-500">
              Click <strong>Generate PDF</strong> to render the exact multi-page A4 document with your uploaded letterhead.
            </div>
          )}
        </div>
      )}

      {/* ==================== EDIT MODE (FORM + LIVE A4 PAPER PREVIEW) ==================== */}
      {viewMode === 'edit' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
          {/* Left Column: Complete Application Form & 3-Column Material Table */}
          <div className="xl:col-span-7 space-y-5">
            {/* Classification & Movement Segmented Controls */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 p-3.5 bg-slate-50 border border-slate-200 rounded-md">
              <div>
                <div className="text-xs font-semibold text-slate-700 mb-1.5">Pass Type</div>
                <div className="grid grid-cols-2 gap-1.5">
                  {(['NON-RETURNABLE', 'RETURNABLE'] as const).map((pt) => (
                    <button
                      key={pt}
                      type="button"
                      onClick={() => setPassType(pt)}
                      className={`px-3 py-2 text-xs font-semibold rounded-md border transition-colors whitespace-nowrap ${
                        passType === pt
                          ? pt === 'RETURNABLE'
                            ? 'bg-amber-600 text-white border-amber-700'
                            : 'bg-[#0B4EA2] text-white border-[#0B4EA2]'
                          : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                      }`}
                    >
                      {pt}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <div className="text-xs font-semibold text-slate-700 mb-1.5">Movement Type</div>
                <div className="grid grid-cols-2 gap-1.5">
                  {(['MATERIAL IN', 'MATERIAL OUT'] as const).map((mt) => (
                    <button
                      key={mt}
                      type="button"
                      onClick={() => setMovementType(mt)}
                      className={`px-3 py-2 text-xs font-semibold rounded-md border transition-colors whitespace-nowrap ${
                        movementType === mt
                          ? mt === 'MATERIAL IN'
                            ? 'bg-emerald-700 text-white border-emerald-800'
                            : 'bg-red-700 text-white border-red-800'
                          : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                      }`}
                    >
                      {mt}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Letterhead Printable Area Margin Controls */}
            <div className="p-3.5 border border-slate-200 rounded-md space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-900">
                  Letterhead Printable Area Margins (mm)
                </span>
                <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={applyLhAllPages}
                    onChange={(e) => setApplyLhAllPages(e.target.checked)}
                  />
                  Apply letterhead on continuation pages
                </label>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div>
                  <label className={labelCls}>Top (below header)</label>
                  <input
                    type="number"
                    min={10}
                    max={120}
                    step={1}
                    value={topMarginMm}
                    onChange={(e) => setTopMarginMm(Number(e.target.value) || 48)}
                    className={`${inputCls} font-mono`}
                  />
                </div>
                <div>
                  <label className={labelCls}>Bottom (above footer)</label>
                  <input
                    type="number"
                    min={10}
                    max={80}
                    step={1}
                    value={bottomMarginMm}
                    onChange={(e) => setBottomMarginMm(Number(e.target.value) || 26)}
                    className={`${inputCls} font-mono`}
                  />
                </div>
                <div>
                  <label className={labelCls}>Left Margin</label>
                  <input
                    type="number"
                    min={8}
                    max={40}
                    step={1}
                    value={leftMarginMm}
                    onChange={(e) => setLeftMarginMm(Number(e.target.value) || 15)}
                    className={`${inputCls} font-mono`}
                  />
                </div>
                <div>
                  <label className={labelCls}>Right Margin</label>
                  <input
                    type="number"
                    min={8}
                    max={40}
                    step={1}
                    value={rightMarginMm}
                    onChange={(e) => setRightMarginMm(Number(e.target.value) || 15)}
                    className={`${inputCls} font-mono`}
                  />
                </div>
              </div>
            </div>

            {/* Application Header & Details */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              <div>
                <label className={labelCls}>Date *</label>
                <input
                  type="date"
                  value={applicationDate}
                  onChange={(e) => setApplicationDate(e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Reference Number</label>
                <input
                  type="text"
                  value={referenceNumber}
                  onChange={(e) => setReferenceNumber(e.target.value)}
                  placeholder="e.g. GK/IOCL/MAT/2026/014"
                  className={inputCls}
                />
              </div>
              <div>
                <div className="flex items-center justify-between">
                  <label className={labelCls}>Material Category *</label>
                  {canManageCatalog && (
                    <button
                      type="button"
                      onClick={() => setAddCatOpen(true)}
                      className="text-[11px] font-medium text-[#0B4EA2] hover:underline mb-1"
                    >
                      + Add Category
                    </button>
                  )}
                </div>
                <select
                  value={materialCategory}
                  onChange={(e) => setMaterialCategory(e.target.value)}
                  className={inputCls}
                >
                  {allCategories.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className={labelCls}>Site / Location</label>
                <select
                  value={locationId}
                  onChange={(e) => {
                    setLocationId(e.target.value);
                    setContractId('');
                  }}
                  className={inputCls}
                >
                  <option value="">Select Site</option>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Link Work Order (Auto-fill)</label>
                <select
                  value={contractId}
                  onChange={(e) => {
                    setContractId(e.target.value);
                    const matched = contracts.find((c) => String(c.id) === e.target.value);
                    if (matched) {
                      setLocationId(String(matched.location_id));
                      setWorkOrderNumber(matched.work_order_number || '');
                    }
                  }}
                  className={inputCls}
                >
                  <option value="">Optional Work Order Link</option>
                  {filteredContracts.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.work_order_number} {c.client_name ? `— ${c.client_name}` : ''}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Work Order Number</label>
                <input
                  type="text"
                  value={workOrderNumber}
                  onChange={(e) => setWorkOrderNumber(e.target.value)}
                  placeholder="Work Order No."
                  className={inputCls}
                />
              </div>

              <div>
                <label className={labelCls}>Work Order Date</label>
                <input
                  type="date"
                  value={workOrderDate}
                  onChange={(e) => setWorkOrderDate(e.target.value)}
                  className={inputCls}
                />
              </div>
              <div className="sm:col-span-2">
                <label className={labelCls}>Name of Work</label>
                <input
                  type="text"
                  value={nameOfWork}
                  onChange={(e) => setNameOfWork(e.target.value)}
                  placeholder="e.g. Painting, Blasting & Scaffolding Maintenance Work"
                  className={inputCls}
                />
              </div>

              <div className="sm:col-span-1">
                <label className={labelCls}>Recipient Name / Designation</label>
                <input
                  type="text"
                  value={recipientName}
                  onChange={(e) => setRecipientName(e.target.value)}
                  placeholder="e.g. The Chief Manager (Maintenance)"
                  className={inputCls}
                />
              </div>
              <div className="sm:col-span-2">
                <label className={labelCls}>Recipient Address</label>
                <textarea
                  rows={2}
                  value={recipientAddress}
                  onChange={(e) => setRecipientAddress(e.target.value)}
                  placeholder="Plant / Refinery / Site Office Address"
                  className={inputCls}
                />
              </div>

              <div className="sm:col-span-3">
                <label className={labelCls}>Subject *</label>
                <input
                  type="text"
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder="Subject of the material gate pass / entry application"
                  className={inputCls}
                />
              </div>

              <div className="sm:col-span-3">
                <label className={labelCls}>Application Body</label>
                <textarea
                  rows={4}
                  value={applicationBody}
                  onChange={(e) => setApplicationBody(e.target.value)}
                  placeholder="Enter the formal application text..."
                  className={inputCls}
                />
              </div>
            </div>

            {/* Dynamic 3-Column Material Table: SL. NO. | DESCRIPTION | QTY. */}
            <div className="border border-slate-200 rounded-md overflow-hidden">
              <div className="px-3.5 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-bold text-slate-900">
                    Material Table ({items.length} row{items.length === 1 ? '' : 's'}) — SL. NO. | DESCRIPTION | QTY.
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Quantity automatically converts to CAPITAL LETTERS words without rounding.
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  {canManageCatalog && (
                    <button
                      type="button"
                      onClick={() => {
                        setNewMatCategory(materialCategory);
                        setAddMatOpen(true);
                      }}
                      className={secondaryBtnCls}
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add Material Name
                    </button>
                  )}
                  <button type="button" onClick={handleAddRow} className={primaryBtnCls}>
                    <Plus className="w-3.5 h-3.5" />
                    Add Row
                  </button>
                </div>
              </div>

              <datalist id="gk-app-material-datalist">
                {existingMaterials.map((m) => (
                  <option key={m.id} value={m.material_name}>
                    {m.category} · {m.unit}
                  </option>
                ))}
              </datalist>

              <div className="overflow-x-auto">
                <table className="w-full text-xs border-collapse min-w-[680px]">
                  <thead>
                    <tr className="bg-slate-100 text-slate-700 text-[11px] font-bold uppercase tracking-wider border-b border-slate-200">
                      <th className="py-2 px-2.5 text-center w-14">SL. NO.</th>
                      <th className="py-2 px-2.5 text-left">DESCRIPTION</th>
                      <th className="py-2 px-2.5 text-left w-64">QTY.</th>
                      <th className="py-2 px-2 text-center w-12">Remove</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {items.map((row, idx) => {
                      const parsed = convertQuantityToWords(row.quantity_raw, row.unit);
                      return (
                        <tr key={row.row_id} className="align-top hover:bg-slate-50/50">
                          <td className="py-2.5 px-2.5 text-center font-mono font-bold text-slate-800 pt-3.5">
                            {idx + 1}
                          </td>
                          <td className="py-2 px-2 space-y-1.5">
                            <input
                              type="text"
                              list="gk-app-material-datalist"
                              value=""
                              onChange={(e) => {
                                if (e.target.value) handlePickAutocompleteDescription(row.row_id, e.target.value);
                              }}
                              placeholder="Quick-fill from saved materials (optional)..."
                              className="w-full px-2 py-1 text-[11px] border border-slate-200 rounded bg-slate-50 text-slate-700"
                            />
                            <textarea
                              rows={2}
                              value={row.description}
                              onChange={(e) => updateRow(row.row_id, { description: e.target.value })}
                              placeholder="Full material description, paint spec, pack size, catalyst/hardener details..."
                              className={inputCls}
                            />
                          </td>
                          <td className="py-2 px-2 space-y-1.5">
                            <div className="grid grid-cols-5 gap-1.5">
                              <input
                                type="text"
                                inputMode="decimal"
                                value={row.quantity_raw}
                                onChange={(e) => updateRow(row.row_id, { quantity_raw: e.target.value })}
                                placeholder="e.g. 44.42"
                                className={`${inputCls} col-span-3 font-mono tabular-nums`}
                              />
                              <select
                                value={row.unit}
                                onChange={(e) => updateRow(row.row_id, { unit: e.target.value })}
                                className={`${inputCls} col-span-2`}
                              >
                                {Array.from(new Set([...APPLICATION_UNIT_OPTIONS, row.unit])).map((u) => (
                                  <option key={u} value={u}>
                                    {u}
                                  </option>
                                ))}
                              </select>
                            </div>
                            {/* Compulsory Automatic Quantity-to-Words Live Preview */}
                            <div className="text-[11px] leading-snug text-slate-700 font-medium min-h-[18px]">
                              {parsed.valid ? (
                                <span className="text-[#0B4EA2] font-semibold">{parsed.formattedCell}</span>
                              ) : row.quantity_raw.trim() ? (
                                <span className="text-red-600">Enter a valid positive number</span>
                              ) : (
                                <span className="text-slate-400">Quantity in words appears automatically</span>
                              )}
                            </div>
                          </td>
                          <td className="py-2.5 px-2 text-center pt-3">
                            <button
                              type="button"
                              onClick={() => handleRemoveRow(row.row_id)}
                              disabled={items.length <= 1}
                              title="Remove Row"
                              className="p-1.5 text-slate-400 hover:text-red-600 disabled:opacity-30"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Vehicle, Driver, Destination, Signatory & Remarks */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 pt-1">
              <div>
                <label className={labelCls}>Vehicle Registration No.</label>
                <input
                  type="text"
                  value={vehicleNumber}
                  onChange={(e) => setVehicleNumber(e.target.value.toUpperCase())}
                  placeholder="e.g. WB-23-AB-4521"
                  className={`${inputCls} font-mono uppercase`}
                />
              </div>
              <div>
                <label className={labelCls}>Driver Name</label>
                <input
                  type="text"
                  value={driverName}
                  onChange={(e) => setDriverName(e.target.value)}
                  placeholder="Driver Full Name"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Driver Mobile Number</label>
                <input
                  type="tel"
                  value={driverMobile}
                  onChange={(e) => setDriverMobile(e.target.value)}
                  placeholder="10-digit mobile"
                  className={`${inputCls} font-mono`}
                />
              </div>
              <div>
                <label className={labelCls}>Driver Gate Pass Number</label>
                <input
                  type="text"
                  value={driverGatePassNo}
                  onChange={(e) => setDriverGatePassNo(e.target.value)}
                  placeholder="Gate Pass / Entry Pass No."
                  className={`${inputCls} font-mono`}
                />
              </div>
              <div className="sm:col-span-2">
                <label className={labelCls}>Unloading / Destination Location</label>
                <input
                  type="text"
                  value={destinationLocation}
                  onChange={(e) => setDestinationLocation(e.target.value)}
                  placeholder="e.g. Site Store / Tank Farm Area / Unit-2 Yard"
                  className={inputCls}
                />
              </div>
              {passType === 'RETURNABLE' && (
                <div>
                  <label className={labelCls}>Expected Return Date</label>
                  <input
                    type="date"
                    value={expectedReturnDate}
                    onChange={(e) => setExpectedReturnDate(e.target.value)}
                    className={inputCls}
                  />
                </div>
              )}
              <div className={passType === 'RETURNABLE' ? 'sm:col-span-2' : 'sm:col-span-3'}>
                <label className={labelCls}>Remarks</label>
                <input
                  type="text"
                  value={remarks}
                  onChange={(e) => setRemarks(e.target.value)}
                  placeholder="Any special security, safety, or unloading instructions"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Authorized Signatory Name</label>
                <input
                  type="text"
                  value={signatoryName}
                  onChange={(e) => setSignatoryName(e.target.value)}
                  placeholder="Signatory Name"
                  className={inputCls}
                />
              </div>
              <div className="sm:col-span-2">
                <label className={labelCls}>Designation / Company Line</label>
                <input
                  type="text"
                  value={signatoryDesignation}
                  onChange={(e) => setSignatoryDesignation(e.target.value)}
                  placeholder="e.g. Site In-Charge, For M/s Gulshan Kumar"
                  className={inputCls}
                />
              </div>
            </div>

            {/* Verified Return Tracking Panel (Shown for saved RETURNABLE applications) */}
            {currentAppId && passType === 'RETURNABLE' && (
              <div className="border border-amber-200 bg-amber-50/40 rounded-md p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="text-xs font-bold text-slate-900">
                      Returnable Material Tracking &amp; Verified Returns
                    </h4>
                    <p className="text-[11px] text-slate-600">
                      Items remain pending until an actual partial or full return is verified and recorded.
                    </p>
                  </div>
                </div>
                <div className="overflow-x-auto bg-white border border-slate-200 rounded">
                  <table className="w-full text-xs border-collapse">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 text-[11px]">
                        <th className="py-2 px-2.5 text-left">SL</th>
                        <th className="py-2 px-2.5 text-left">Material</th>
                        <th className="py-2 px-2.5 text-right">Outward</th>
                        <th className="py-2 px-2.5 text-right">Returned</th>
                        <th className="py-2 px-2.5 text-right">Outstanding</th>
                        <th className="py-2 px-2.5 text-left">Status</th>
                        <th className="py-2 px-2.5 text-right">Verify Return</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {items.map((it, idx) => {
                        const parsed = convertQuantityToWords(it.quantity_raw, it.unit);
                        const outQty = parsed.valid ? parsed.numericValue : 0;
                        const retQty = Number(it.returned_qty || 0);
                        const remQty = Math.max(0, Math.round((outQty - retQty) * 1000) / 1000);
                        return (
                          <tr key={it.row_id}>
                            <td className="py-2 px-2.5 font-mono">{idx + 1}</td>
                            <td className="py-2 px-2.5 max-w-[220px] truncate">{it.description}</td>
                            <td className="py-2 px-2.5 text-right font-mono">
                              {outQty} {it.unit}
                            </td>
                            <td className="py-2 px-2.5 text-right font-mono text-emerald-700">
                              {retQty} {it.unit}
                            </td>
                            <td className="py-2 px-2.5 text-right font-mono font-semibold">
                              {remQty} {it.unit}
                            </td>
                            <td className="py-2 px-2.5 font-medium text-slate-700">{it.return_status || 'Pending Return'}</td>
                            <td className="py-2 px-2.5 text-right">
                              {it.id && remQty > 0 ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setReturnModalItem(it);
                                    setRetQtyInput(String(remQty));
                                    setRetDateInput(TODAY_ISO());
                                    setRetRemarksInput('');
                                  }}
                                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold rounded bg-[#0B4EA2] text-white hover:bg-[#083B7D]"
                                >
                                  <RotateCcw className="w-3 h-3" />
                                  Record Return
                                </button>
                              ) : (
                                <span className="text-[11px] text-emerald-700 font-medium">
                                  {it.return_status === 'Returned' ? 'Verified' : 'Save first'}
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {returnLogs.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[11px] font-semibold text-slate-700">Return Verification History</div>
                    <div className="divide-y divide-slate-200 bg-white border border-slate-200 rounded text-[11px]">
                      {returnLogs.map((lg) => (
                        <div key={lg.id} className="px-3 py-1.5 flex flex-wrap items-center justify-between gap-2">
                          <span>
                            Returned <strong className="font-mono">{lg.returned_qty}</strong> on{' '}
                            <span className="font-mono">{formatDateDdMmYyyy(lg.actual_return_date)}</span>
                            {lg.remarks ? ` — ${lg.remarks}` : ''}
                          </span>
                          <span className="text-slate-500">Verified by {lg.verified_by_name}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Right Column: Live A4 Portrait Sheet Preview (210 × 297 mm proportions) */}
          <div className="xl:col-span-5 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-800">
                Live A4 Portrait Layout Preview
              </span>
              <button
                type="button"
                disabled={pdfBusy}
                onClick={() => void handleGeneratePdf(true)}
                className="text-xs font-semibold text-[#0B4EA2] hover:underline"
              >
                {pdfBusy ? 'Generating...' : 'Open Exact Multi-Page PDF →'}
              </button>
            </div>

            <div className="bg-slate-200/70 p-3 rounded-md border border-slate-300 overflow-hidden">
              {/* Exact A4 210:297 ratio visual sheet */}
              <div
                className="relative bg-white shadow-sm mx-auto w-full text-slate-900 overflow-hidden border border-slate-300"
                style={{ aspectRatio: '210 / 297' }}
              >
                {/* Actual Uploaded Image Letterhead Background (never stretched) */}
                {letterheadPreviewUrl && (letterheadPreviewType === 'jpg' || letterheadPreviewType === 'png') && (
                  <img
                    src={letterheadPreviewUrl}
                    alt={selectedLetterhead?.name || 'Uploaded Company Letterhead'}
                    referrerPolicy="no-referrer"
                    className="absolute inset-0 w-full h-full object-contain object-top pointer-events-none select-none"
                  />
                )}

                {/* Notice when PDF letterhead is active (full vector rendered in exact PDF view) */}
                {letterheadPreviewType === 'pdf' && selectedLetterhead && (
                  <div className="absolute top-2 inset-x-3 px-2.5 py-1.5 bg-blue-50/90 border border-blue-200 rounded text-[10px] text-[#0B4EA2] font-medium flex items-center justify-between z-10">
                    <span>PDF Letterhead Active: {selectedLetterhead.name}</span>
                    <button
                      type="button"
                      onClick={() => void handleGeneratePdf(true)}
                      className="underline font-semibold"
                    >
                      View with PDF overlay
                    </button>
                  </div>
                )}

                {/* Content strictly inside configured printable margins */}
                <div
                  className="relative z-10 h-full overflow-y-auto text-[9.5px] leading-[1.38]"
                  style={{
                    paddingTop: `${(topMarginMm / 297) * 100}%`,
                    paddingBottom: `${(bottomMarginMm / 297) * 100}%`,
                    paddingLeft: `${(leftMarginMm / 210) * 100}%`,
                    paddingRight: `${(rightMarginMm / 210) * 100}%`,
                  }}
                >
                  <div className="flex items-center justify-between font-bold mb-1.5">
                    <span>{referenceNumber ? `Ref. No.: ${referenceNumber}` : ''}</span>
                    <span>Date: {formatDateDdMmYyyy(applicationDate)}</span>
                  </div>

                  <div
                    className={`text-center font-bold py-1 px-2 mb-2 border text-[9px] tracking-wide ${
                      passType === 'RETURNABLE'
                        ? 'border-amber-600 text-amber-800 bg-amber-50/70'
                        : 'border-[#0B4EA2] text-[#0B4EA2] bg-blue-50/70'
                    }`}
                  >
                    {passType} | {movementType} | {materialCategory}
                  </div>

                  {(recipientName || recipientAddress) && (
                    <div className="mb-2">
                      <div className="font-bold">To,</div>
                      {recipientName && <div className="font-bold">{recipientName}</div>}
                      {recipientAddress && <div className="whitespace-pre-line">{recipientAddress}</div>}
                    </div>
                  )}

                  {(workOrderNumber || nameOfWork) && (
                    <div className="mb-2 space-y-0.5">
                      {workOrderNumber && (
                        <div>
                          <strong>Work Order No.:</strong> {workOrderNumber}
                          {workOrderDate ? `  |  Dated: ${formatDateDdMmYyyy(workOrderDate)}` : ''}
                        </div>
                      )}
                      {nameOfWork && (
                        <div>
                          <strong>Name of Work:</strong> {nameOfWork}
                        </div>
                      )}
                    </div>
                  )}

                  {subject && (
                    <div className="font-bold mb-1.5">
                      Subject: {subject}
                    </div>
                  )}

                  {applicationBody && (
                    <div className="whitespace-pre-line mb-2">{applicationBody}</div>
                  )}

                  {/* Exact 3-Column Preview Table */}
                  <table className="w-full border-collapse border border-slate-600 text-[8.5px] mb-2">
                    <thead>
                      <tr className="bg-slate-100 font-bold">
                        <th className="border border-slate-600 py-1 px-1 text-center w-[10%]">SL. NO.</th>
                        <th className="border border-slate-600 py-1 px-1.5 text-left w-[54%]">DESCRIPTION</th>
                        <th className="border border-slate-600 py-1 px-1.5 text-left w-[36%]">QTY.</th>
                      </tr>
                    </thead>
                    <tbody>
                      {items.map((it, idx) => {
                        const parsed = convertQuantityToWords(it.quantity_raw, it.unit);
                        return (
                          <tr key={it.row_id} className="align-top">
                            <td className="border border-slate-600 py-1 px-1 text-center font-mono font-bold">
                              {idx + 1}
                            </td>
                            <td className="border border-slate-600 py-1 px-1.5 whitespace-pre-line break-words">
                              {it.description || '-'}
                            </td>
                            <td className="border border-slate-600 py-1 px-1.5 break-words">
                              <div className="font-bold font-mono">
                                {it.quantity_raw ? `${it.quantity_raw} ${it.unit}` : '-'}
                              </div>
                              {parsed.valid && (
                                <div className="text-[7.5px] text-slate-600 leading-tight mt-0.5">
                                  ({parsed.wordsOnly})
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>

                  {/* Transport Details Mini Summary */}
                  <div className="border border-slate-400 text-[8px] mb-3">
                    <div className="bg-slate-100 px-1.5 py-0.5 font-bold border-b border-slate-400">
                      VEHICLE, DRIVER &amp; GATE PASS DETAILS
                    </div>
                    <div className="p-1.5 space-y-0.5">
                      {vehicleNumber && (
                        <div>
                          <strong>Vehicle No.:</strong> {vehicleNumber}
                        </div>
                      )}
                      {(driverName || driverMobile) && (
                        <div>
                          <strong>Driver:</strong> {driverName}
                          {driverMobile ? ` (Mob: ${driverMobile})` : ''}
                        </div>
                      )}
                      {driverGatePassNo && (
                        <div>
                          <strong>Gate Pass No.:</strong> {driverGatePassNo}
                        </div>
                      )}
                      {destinationLocation && (
                        <div>
                          <strong>Destination:</strong> {destinationLocation}
                        </div>
                      )}
                      <div>
                        <strong>Pass Type:</strong> {passType} ({movementType})
                      </div>
                      {passType === 'RETURNABLE' && expectedReturnDate && (
                        <div>
                          <strong>Expected Return:</strong> {formatDateDdMmYyyy(expectedReturnDate)}
                        </div>
                      )}
                      {remarks && (
                        <div>
                          <strong>Remarks:</strong> {remarks}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Signature Footer */}
                  <div className="flex justify-between items-end pt-2 text-[8.5px]">
                    <div>
                      <div>Thanking you,</div>
                      <div className="font-bold">Yours faithfully,</div>
                      <div className="h-7" />
                      <div className="border-t border-slate-600 pt-0.5 font-bold">
                        {signatoryName || 'Authorized Signatory'}
                      </div>
                      <div className="text-slate-600">{signatoryDesignation || 'For M/s Gulshan Kumar'}</div>
                    </div>
                    <div className="text-right">
                      <div className="font-bold text-slate-600">Security / Receiver</div>
                      <div className="h-7" />
                      <div className="border-t border-slate-400 pt-0.5 text-[7.5px] text-slate-500">
                        Signature &amp; Stamp
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ==================== MODAL: UPLOAD LETTERHEAD ==================== */}
      <Modal
        open={uploadLhOpen}
        title="Upload Original Company Letterhead"
        subtitle="Upload your authentic letterhead in PDF, JPG, or PNG format. GK CMS preserves your original logo, colours, header, and footer exactly without distortion."
        onClose={() => setUploadLhOpen(false)}
        maxWidth="max-w-lg"
      >
        <form onSubmit={handleUploadLetterhead} className="space-y-3.5">
          {lhError && <InlineAlert type="error" message={lhError} onDismiss={() => setLhError('')} />}
          <div>
            <label className={labelCls}>Letterhead Name *</label>
            <input
              type="text"
              value={lhName}
              onChange={(e) => setLhName(e.target.value)}
              placeholder="e.g. M/s Gulshan Kumar Official A4 Letterhead"
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>Letterhead File (PDF, JPG, or PNG) *</label>
            <FileInputWithRemove file={lhFile} onChange={setLhFile} accept=".pdf,.jpg,.jpeg,.png" />
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <div>
              <label className={labelCls}>Top (mm)</label>
              <input type="number" value={lhTopMargin} onChange={(e) => setLhTopMargin(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Bottom (mm)</label>
              <input type="number" value={lhBottomMargin} onChange={(e) => setLhBottomMargin(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Left (mm)</label>
              <input type="number" value={lhLeftMargin} onChange={(e) => setLhLeftMargin(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Right (mm)</label>
              <input type="number" value={lhRightMargin} onChange={(e) => setLhRightMargin(e.target.value)} className={inputCls} />
            </div>
          </div>
          <div className="flex flex-col gap-1.5 text-xs text-slate-700">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={lhAllPages} onChange={(e) => setLhAllPages(e.target.checked)} />
              Show letterhead on continuation pages when application spans multiple A4 pages
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={lhSetDefault} onChange={(e) => setLhSetDefault(e.target.checked)} />
              Set as default company letterhead for future applications
            </label>
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setUploadLhOpen(false)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" disabled={lhBusy} className={primaryBtnCls}>
              {lhBusy ? 'Uploading...' : 'Save Letterhead'}
            </button>
          </div>
        </form>
      </Modal>

      {/* ==================== MODAL: SELECT SAVED LETTERHEAD ==================== */}
      <Modal
        open={selectLhOpen}
        title="Select Saved Company Letterhead"
        subtitle="Reuse any previously uploaded PDF, JPG, or PNG letterhead without re-uploading."
        onClose={() => setSelectLhOpen(false)}
        maxWidth="max-w-lg"
      >
        <div className="space-y-3">
          {letterheads.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-500 border border-dashed border-slate-300 rounded-md">
              No company letterheads uploaded yet. Click <strong>Upload Letterhead</strong> to add your PDF, JPG, or PNG letterhead.
            </div>
          ) : (
            <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
              <div className="p-3 flex items-center justify-between gap-2 hover:bg-slate-50">
                <div>
                  <div className="text-xs font-semibold text-slate-800">Plain A4 (No Letterhead)</div>
                  <div className="text-[11px] text-slate-500">Use blank A4 paper (e.g. when printing directly onto pre-printed paper)</div>
                </div>
                <button
                  type="button"
                  onClick={() => handleSelectSavedLetterhead(null)}
                  className={selectedLetterheadId === null ? primaryBtnCls : secondaryBtnCls}
                >
                  {selectedLetterheadId === null ? 'Selected' : 'Use Plain A4'}
                </button>
              </div>
              {letterheads.map((lh) => {
                const active = selectedLetterheadId === lh.id;
                return (
                  <div key={lh.id} className="p-3 flex items-center justify-between gap-3 hover:bg-slate-50">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-900 truncate">
                        {lh.name} {lh.is_default === 1 ? '· Default' : ''}
                      </div>
                      <div className="text-[11px] text-slate-500 font-mono">
                        {lh.file_type.toUpperCase()} · {lh.original_name} · T:{lh.top_margin_mm} B:{lh.bottom_margin_mm} mm
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleSelectSavedLetterhead(lh)}
                        className={active ? primaryBtnCls : secondaryBtnCls}
                      >
                        {active ? 'Selected' : 'Select'}
                      </button>
                      {isAdmin && (
                        <button
                          type="button"
                          onClick={() => void handleDeleteLetterhead(lh.id)}
                          title="Archive Letterhead"
                          className="p-1.5 text-slate-400 hover:text-red-600"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          <div className="flex justify-between pt-2">
            <button
              type="button"
              onClick={() => {
                setSelectLhOpen(false);
                setUploadLhOpen(true);
              }}
              className={secondaryBtnCls}
            >
              <Upload className="w-3.5 h-3.5" />
              Upload New Letterhead
            </button>
            <button type="button" onClick={() => setSelectLhOpen(false)} className={secondaryBtnCls}>
              Close
            </button>
          </div>
        </div>
      </Modal>

      {/* ==================== MODAL: REOPEN SAVED APPLICATION ==================== */}
      <Modal
        open={savedAppsOpen}
        title="Saved Material Applications"
        subtitle="Reopen any saved Draft or Finalized A4 application, download its stored PDF, or track returnable items."
        onClose={() => setSavedAppsOpen(false)}
        maxWidth="max-w-4xl"
      >
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-4 h-4 text-slate-400 absolute left-2.5 top-2.5" />
              <input
                type="text"
                value={savedAppsSearch}
                onChange={(e) => setSavedAppsSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void loadSavedApplications();
                }}
                placeholder="Search code, ref no., subject, work order, vehicle..."
                className={`${inputCls} pl-8`}
              />
            </div>
            <select
              value={savedAppsPassFilter}
              onChange={(e) => setSavedAppsPassFilter(e.target.value)}
              className={`${inputCls} w-auto`}
            >
              <option value="">All Pass Types</option>
              <option value="RETURNABLE">RETURNABLE</option>
              <option value="NON-RETURNABLE">NON-RETURNABLE</option>
            </select>
            <button type="button" onClick={() => void loadSavedApplications()} className={secondaryBtnCls}>
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh
            </button>
          </div>

          {savedAppsLoading ? (
            <div className="py-8 text-center text-xs text-slate-500">Loading saved applications...</div>
          ) : savedApps.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500 border border-dashed border-slate-300 rounded-md">
              No saved material applications yet. Fill out the form and click <strong>Save Draft</strong> or{' '}
              <strong>Save Final Application</strong>.
            </div>
          ) : (
            <div className="overflow-x-auto border border-slate-200 rounded-md max-h-[440px]">
              <table className="w-full text-xs border-collapse min-w-[760px]">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 text-[11px]">
                    <th className="py-2 px-3 text-left">Code / Date</th>
                    <th className="py-2 px-3 text-left">Pass &amp; Category</th>
                    <th className="py-2 px-3 text-left">Subject / Work Order</th>
                    <th className="py-2 px-3 text-left">Items / Status</th>
                    <th className="py-2 px-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {savedApps.map((app) => (
                    <tr key={app.id} className="hover:bg-slate-50">
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <div className="font-mono font-semibold text-slate-900">{app.application_code}</div>
                        <div className="text-[11px] text-slate-500 font-mono">
                          {formatDateDdMmYyyy(app.application_date)}
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-semibold text-slate-800">
                          {app.pass_type} · {app.movement_type}
                        </div>
                        <div className="text-[11px] text-slate-500">{app.material_category}</div>
                      </td>
                      <td className="py-2.5 px-3 max-w-[260px]">
                        <div className="font-medium text-slate-900 truncate">{app.subject || 'Untitled Application'}</div>
                        <div className="text-[11px] text-slate-500 truncate">
                          {app.work_order_number || app.reference_number || app.recipient_name || '-'}
                          {app.vehicle_number ? ` · ${app.vehicle_number}` : ''}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <div className="font-medium text-slate-800">
                          {app.status} · {app.item_count} item{app.item_count === 1 ? '' : 's'}
                        </div>
                        {app.pass_type === 'RETURNABLE' && app.pending_return_items > 0 && (
                          <div className="text-[11px] text-amber-700 font-medium">
                            {app.pending_return_items} pending return
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap space-x-1.5">
                        <button
                          type="button"
                          onClick={() => void handleReopenApplication(app.id)}
                          className="px-2.5 py-1 text-[11px] font-semibold rounded bg-[#0B4EA2] text-white hover:bg-[#083B7D]"
                        >
                          Reopen
                        </button>
                        {app.pdf_file_id && (
                          <button
                            type="button"
                            onClick={() => void downloadPrivateFile(app.pdf_file_id!, `${app.application_code}.pdf`)}
                            className="px-2 py-1 text-[11px] font-semibold rounded border border-slate-300 text-slate-700 hover:bg-slate-100"
                          >
                            PDF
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
      </Modal>

      {/* ==================== MODAL: ADD CUSTOM CATEGORY ==================== */}
      <Modal
        open={addCatOpen}
        title="Add New Material Category"
        subtitle="Saved permanently to GK CMS without duplicating existing categories."
        onClose={() => setAddCatOpen(false)}
        maxWidth="max-w-md"
      >
        <form onSubmit={handleQuickAddCategory} className="space-y-3">
          <div>
            <label className={labelCls}>Category Name *</label>
            <input
              type="text"
              required
              value={newCatName}
              onChange={(e) => setNewCatName(e.target.value)}
              placeholder="e.g. INSULATION MATERIAL"
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>Description (Optional)</label>
            <input
              type="text"
              value={newCatDesc}
              onChange={(e) => setNewCatDesc(e.target.value)}
              className={inputCls}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
            <button type="button" onClick={() => setAddCatOpen(false)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" disabled={catBusy} className={primaryBtnCls}>
              {catBusy ? 'Saving...' : 'Save Category'}
            </button>
          </div>
        </form>
      </Modal>

      {/* ==================== MODAL: ADD MATERIAL NAME (NO DUPLICATES) ==================== */}
      <Modal
        open={addMatOpen}
        title="Add New Material to Catalog"
        subtitle="Adds a new material name for autocomplete reuse without duplicating existing material records."
        onClose={() => setAddMatOpen(false)}
        maxWidth="max-w-md"
      >
        <form onSubmit={handleQuickAddMaterial} className="space-y-3">
          <div>
            <label className={labelCls}>Material Name *</label>
            <input
              type="text"
              required
              value={newMatName}
              onChange={(e) => setNewMatName(e.target.value)}
              placeholder="e.g. Epoxy Zinc Phosphate Primer (20L Pack)"
              className={inputCls}
            />
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className={labelCls}>Category *</label>
              <select
                value={newMatCategory}
                onChange={(e) => setNewMatCategory(e.target.value)}
                className={inputCls}
              >
                {allCategories.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Default Unit *</label>
              <select value={newMatUnit} onChange={(e) => setNewMatUnit(e.target.value)} className={inputCls}>
                {APPLICATION_UNIT_OPTIONS.map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div>
            <label className={labelCls}>Specification / Pack / Catalyst Details</label>
            <input
              type="text"
              value={newMatDesc}
              onChange={(e) => setNewMatDesc(e.target.value)}
              placeholder="Optional technical specification"
              className={inputCls}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
            <button type="button" onClick={() => setAddMatOpen(false)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" disabled={matBusy} className={primaryBtnCls}>
              {matBusy ? 'Saving...' : 'Save Material'}
            </button>
          </div>
        </form>
      </Modal>

      {/* ==================== MODAL: VERIFY RETURN FOR RETURNABLE ITEM ==================== */}
      <Modal
        open={Boolean(returnModalItem)}
        title="Verify Material Return (Partial or Full)"
        subtitle={returnModalItem ? returnModalItem.description : undefined}
        onClose={() => setReturnModalItem(null)}
        maxWidth="max-w-md"
      >
        <form onSubmit={handleSubmitReturnVerification} className="space-y-3">
          <div>
            <label className={labelCls}>Returned Quantity ({returnModalItem?.unit}) *</label>
            <input
              type="number"
              step="0.001"
              min="0.001"
              required
              value={retQtyInput}
              onChange={(e) => setRetQtyInput(e.target.value)}
              className={`${inputCls} font-mono`}
            />
          </div>
          <div>
            <label className={labelCls}>Actual Return Date *</label>
            <input
              type="date"
              required
              value={retDateInput}
              onChange={(e) => setRetDateInput(e.target.value)}
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>Verification Remarks / Gate Challan</label>
            <input
              type="text"
              value={retRemarksInput}
              onChange={(e) => setRetRemarksInput(e.target.value)}
              placeholder="e.g. Verified at Main Gate by Security"
              className={inputCls}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
            <button type="button" onClick={() => setReturnModalItem(null)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" disabled={retBusy} className={primaryBtnCls}>
              {retBusy ? 'Verifying...' : 'Confirm Verified Return'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
