import React from 'react';
import {
  X,
  AlertCircle,
  CheckCircle2,
  Clock,
  Ban,
  Trash2,
  Download,
  ChevronDown,
  FileText,
  FileSpreadsheet,
  Table2,
  Check,
} from 'lucide-react';
import { getReportCompanyHeader, type ExportFormat } from '../lib/reportHeader';

export function SectionHeader({
  title,
  subtitle,
  actions,
}: {
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-slate-200">
      <div className="min-w-0">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-slate-500">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2 shrink-0">{actions}</div>}
    </div>
  );
}

export function StatCell({
  label,
  value,
  subtext,
  tone = 'default',
}: {
  label: string;
  value: string | number;
  subtext?: string;
  tone?: 'default' | 'positive' | 'warning' | 'danger';
}) {
  const toneClass =
    tone === 'positive'
      ? 'text-emerald-700'
      : tone === 'warning'
      ? 'text-amber-700'
      : tone === 'danger'
      ? 'text-red-700'
      : 'text-slate-900';

  return (
    <div className="bg-white border border-slate-200 rounded-lg px-5 py-4">
      <div className="text-xs font-medium text-slate-500">{label}</div>
      <div className={`mt-1.5 text-2xl font-semibold tabular-nums font-mono tracking-tight ${toneClass}`}>
        {value}
      </div>
      {subtext && <div className="mt-1 text-xs text-slate-500">{subtext}</div>}
    </div>
  );
}

export function StatusText({
  status,
}: {
  status: string;
}) {
  const lower = status.toLowerCase();
  if (
    [
      'active',
      'approved',
      'verified',
      'present',
      'received',
      'completed',
      'inward',
      'return',
      'high',
      'paid',
      'confirmed',
      'balanced',
      'linked receipt',
      'valid',
      'resolved',
      'holiday',
      'weekly off',
      'iocl/customer receipt',
      'contractor receipt',
      'sent',
    ].includes(lower)
  ) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 whitespace-nowrap">
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
        {status}
      </span>
    );
  }
  if (
    [
      'pending',
      'pending approval',
      'review required',
      'half-day',
      'leave',
      'partially received',
      'partially paid',
      'payment pending',
      'under review',
      'submitted',
      'uploaded',
      'on hold',
      'draft',
      'medium',
      'correction requested',
      'correction required',
      'in progress',
      'fully consumed',
      'own account transfer',
      'loan',
      'loan recovery',
      'unknown/review required',
      'logged (smtp not configured)',
    ].includes(lower)
  ) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 whitespace-nowrap">
        <Clock className="w-3.5 h-3.5 shrink-0" />
        {status}
      </span>
    );
  }
  if (
    [
      'rejected',
      'absent',
      'expired',
      'inactive',
      'outward',
      'consumption',
      'issue',
      'low',
      'critical',
      'reversed',
      'negative discrepancy',
      'unbalanced',
      'failed',
    ].includes(lower)
  ) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700 whitespace-nowrap">
        <AlertCircle className="w-3.5 h-3.5 shrink-0" />
        {status}
      </span>
    );
  }
  if (['excluded credit'].includes(lower)) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 whitespace-nowrap">
        <Ban className="w-3.5 h-3.5 shrink-0" />
        {status}
      </span>
    );
  }
  return <span className="text-xs font-medium text-slate-600 whitespace-nowrap">{status}</span>;
}

export function EmptyState({
  title,
  description,
  actionLabel,
  onAction,
}: {
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <div className="bg-white border border-slate-200 rounded-lg py-12 px-6 text-center">
      <h3 className="text-base font-semibold text-slate-900">{title}</h3>
      <p className="mt-1.5 text-sm text-slate-500 max-w-md mx-auto">{description}</p>
      {actionLabel && onAction && (
        <button
          type="button"
          onClick={onAction}
          className="mt-5 px-4 py-2 text-sm font-medium text-white bg-[#0B4EA2] hover:bg-[#083B7D] rounded-md transition-colors whitespace-nowrap"
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
}

export function Modal({
  open,
  title,
  subtitle,
  onClose,
  children,
  maxWidth = 'max-w-xl',
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
  maxWidth?: string;
}) {
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
    >
      <div className={`w-full ${maxWidth} bg-white border border-slate-200 rounded-lg shadow-xl my-8`}>
        <div className="flex items-start justify-between gap-4 px-6 py-4 border-b border-slate-200">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">{title}</h2>
            {subtitle && <p className="text-xs text-slate-500 mt-0.5">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-md transition-colors"
            aria-label="Close modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="p-6 max-h-[78vh] overflow-y-auto">{children}</div>
      </div>
    </div>
  );
}

export function ConfirmDeleteModal({
  open,
  title = 'Confirm Archive / Delete',
  itemLabel,
  description,
  busy = false,
  confirmLabel = 'Confirm Archive',
  onCancel,
  onConfirm,
}: {
  open: boolean;
  title?: string;
  itemLabel: string;
  description?: string;
  busy?: boolean;
  confirmLabel?: string;
  onCancel: () => void;
  onConfirm: (reason: string) => Promise<void> | void;
}) {
  const [reason, setReason] = React.useState('');

  React.useEffect(() => {
    if (open) setReason('');
  }, [open]);

  if (!open) return null;

  return (
    <Modal open={open} title={title} onClose={busy ? () => {} : onCancel} maxWidth="max-w-md">
      <div className="space-y-4">
        <div className="flex items-start gap-3 p-3.5 bg-red-50/70 border border-red-200 rounded-md">
          <AlertCircle className="w-5 h-5 text-red-700 shrink-0 mt-0.5" />
          <div className="text-sm text-slate-800 space-y-1">
            <div>
              Are you sure you want to archive <span className="font-semibold text-slate-900">{itemLabel}</span>?
            </div>
            <p className="text-xs text-slate-600">
              {description ||
                'This record will be soft-deleted (moved to Admin Recovery) and never permanently destroyed. An Administrator can restore it at any time.'}
            </p>
          </div>
        </div>

        <div>
          <label className={labelCls}>Reason for Archiving (Optional)</label>
          <input
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Duplicate entry or entered on wrong site"
            className={inputCls}
            disabled={busy}
          />
        </div>

        <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
          <button type="button" disabled={busy} onClick={onCancel} className={secondaryBtnCls}>
            Cancel
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => onConfirm(reason.trim())}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-red-600 hover:bg-red-700 rounded-md transition-colors disabled:opacity-50 whitespace-nowrap"
          >
            <Trash2 className="w-4 h-4" />
            {busy ? 'Archiving...' : confirmLabel}
          </button>
        </div>
      </div>
    </Modal>
  );
}

export function InlineAlert({
  type = 'error',
  message,
  onDismiss,
}: {
  type?: 'error' | 'success' | 'info';
  message: string;
  onDismiss?: () => void;
}) {
  if (!message) return null;
  const styles =
    type === 'success'
      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
      : type === 'info'
      ? 'bg-slate-50 border-slate-200 text-slate-700'
      : 'bg-red-50 border-red-200 text-red-800';
  return (
    <div className={`flex items-center justify-between gap-3 px-4 py-3 text-sm border rounded-md ${styles}`}>
      <span>{message}</span>
      {onDismiss && (
        <button type="button" onClick={onDismiss} className="text-current opacity-70 hover:opacity-100">
          <X className="w-4 h-4" />
        </button>
      )}
    </div>
  );
}

export const inputCls =
  'w-full px-3 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-[#0B4EA2]/25 focus:border-[#0B4EA2] disabled:bg-slate-50 disabled:text-slate-500';

export const labelCls = 'block text-xs font-medium text-slate-700 mb-1.5';

export const primaryBtnCls =
  'inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#0B4EA2] hover:bg-[#083B7D] rounded-md transition-colors disabled:opacity-50 whitespace-nowrap shrink-0';

export const secondaryBtnCls =
  'inline-flex items-center justify-center gap-2 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors disabled:opacity-50 whitespace-nowrap shrink-0';

export const dangerBtnCls =
  'inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded-md transition-colors whitespace-nowrap shrink-0';

export function FileInputWithRemove({
  file,
  onChange,
  accept,
  required = false,
}: {
  file: File | null;
  onChange: (file: File | null) => void;
  accept?: string;
  required?: boolean;
}) {
  const inputRef = React.useRef<HTMLInputElement | null>(null);

  React.useEffect(() => {
    if (!file && inputRef.current) {
      inputRef.current.value = '';
    }
  }, [file]);

  function handleClear() {
    if (inputRef.current) {
      inputRef.current.value = '';
    }
    onChange(null);
  }

  return (
    <div className="space-y-2">
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        required={required && !file}
        onChange={(e) => onChange(e.target.files?.[0] || null)}
        className={inputCls}
      />
      {file && (
        <div className="flex items-center justify-between gap-3 px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md">
          <div className="min-w-0 truncate text-slate-700 font-medium">
            {file.name}{' '}
            <span className="text-slate-500 font-normal font-mono">
              (
              {file.size < 1024
                ? `${file.size} B`
                : file.size < 1024 * 1024
                ? `${(file.size / 1024).toFixed(1)} KB`
                : `${(file.size / (1024 * 1024)).toFixed(2)} MB`}
              )
            </span>
          </div>
          <button
            type="button"
            onClick={handleClear}
            className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded transition-colors shrink-0"
          >
            <X className="w-3.5 h-3.5" />
            Remove
          </button>
        </div>
      )}
    </div>
  );
}

export function RemoveFileAction({
  onConfirm,
  label = 'Remove',
  busy = false,
}: {
  onConfirm: () => Promise<void> | void;
  label?: string;
  busy?: boolean;
}) {
  const [confirming, setConfirming] = React.useState(false);
  const [working, setWorking] = React.useState(false);

  async function handleConfirm() {
    setWorking(true);
    try {
      await onConfirm();
    } finally {
      setWorking(false);
      setConfirming(false);
    }
  }

  if (confirming) {
    return (
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
        <button
          type="button"
          disabled={working || busy}
          onClick={handleConfirm}
          className="inline-flex items-center gap-1 px-2 py-0.5 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded transition-colors disabled:opacity-50"
        >
          {working ? 'Removing...' : 'Confirm'}
        </button>
        <button
          type="button"
          disabled={working}
          onClick={() => setConfirming(false)}
          className="text-xs font-medium text-slate-500 hover:text-slate-800"
        >
          Cancel
        </button>
      </span>
    );
  }

  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => setConfirming(true)}
      className="inline-flex items-center gap-1 text-xs font-medium text-red-700 hover:text-red-900 hover:underline disabled:opacity-50 whitespace-nowrap"
    >
      <Trash2 className="w-3.5 h-3.5" />
      {label}
    </button>
  );
}

const EXPORT_FORMAT_OPTIONS: Array<{
  id: ExportFormat;
  label: string;
  ext: string;
  description: string;
  icon: React.ReactNode;
}> = [
  {
    id: 'pdf',
    label: 'PDF Document',
    ext: '.pdf',
    description: 'Print-ready table with header & page numbers',
    icon: <FileText className="w-4 h-4 text-[#0B4EA2]" />,
  },
  {
    id: 'excel',
    label: 'Excel Workbook',
    ext: '.xlsx',
    description: 'Styled spreadsheet with company banner',
    icon: <FileSpreadsheet className="w-4 h-4 text-emerald-700" />,
  },
  {
    id: 'csv',
    label: 'CSV Data File',
    ext: '.csv',
    description: 'Plain ledger with header & timestamp',
    icon: <Table2 className="w-4 h-4 text-slate-700" />,
  },
];

export function ReportExportMenu({
  onExport,
  label = 'Export Report',
  reportLabel,
  disabled = false,
  variant = 'outline',
  align = 'right',
}: {
  onExport: (format: ExportFormat) => Promise<void> | void;
  label?: string;
  reportLabel?: string;
  disabled?: boolean;
  variant?: 'brand' | 'outline';
  align?: 'left' | 'right';
}) {
  const [open, setOpen] = React.useState(false);
  const [busyFormat, setBusyFormat] = React.useState<ExportFormat | null>(null);
  const [recentFormat, setRecentFormat] = React.useState<ExportFormat | null>(null);
  const containerRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    if (!open) return;
    function handleOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [open]);

  async function handleSelect(format: ExportFormat) {
    setBusyFormat(format);
    try {
      await onExport(format);
      setOpen(false);
      setRecentFormat(format);
      window.setTimeout(() => {
        setRecentFormat((prev) => (prev === format ? null : prev));
      }, 1800);
    } finally {
      setBusyFormat(null);
    }
  }

  const companyHeader = getReportCompanyHeader();
  const isBusy = busyFormat !== null;

  const triggerCls =
    variant === 'brand'
      ? 'inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#0B4EA2] hover:bg-[#083B7D] rounded-md transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B4EA2]/35 disabled:opacity-50 whitespace-nowrap shrink-0'
      : 'inline-flex items-center justify-center gap-2 px-3.5 py-2 text-sm font-medium text-slate-800 bg-white border border-slate-300 hover:border-[#0B4EA2]/50 hover:bg-slate-50 rounded-md transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B4EA2]/25 disabled:opacity-50 whitespace-nowrap shrink-0';

  const recentLabel =
    recentFormat === 'pdf'
      ? 'Exported PDF'
      : recentFormat === 'excel'
      ? 'Exported Excel'
      : recentFormat === 'csv'
      ? 'Exported CSV'
      : null;

  return (
    <div ref={containerRef} className="relative inline-block">
      <button
        type="button"
        disabled={disabled || isBusy}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        className={triggerCls}
      >
        {recentLabel ? (
          <Check className={`w-4 h-4 shrink-0 ${variant === 'brand' ? 'text-white' : 'text-emerald-700'}`} />
        ) : (
          <Download className={`w-4 h-4 shrink-0 ${variant === 'brand' ? 'text-white' : 'text-[#0B4EA2]'}`} />
        )}
        <span>{isBusy ? 'Exporting...' : recentLabel || label}</span>
        <ChevronDown
          className={`w-3.5 h-3.5 shrink-0 transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          } ${variant === 'brand' ? 'text-white/80' : 'text-slate-400'}`}
        />
      </button>

      {open && (
        <div
          role="menu"
          aria-label="Choose export format"
          className={`absolute ${
            align === 'left' ? 'left-0' : 'right-0'
          } mt-1.5 w-72 max-w-[calc(100vw-2rem)] bg-white border border-slate-200 rounded-lg shadow-lg z-40 overflow-hidden`}
        >
          <div className="px-3.5 py-2.5 bg-slate-50 border-b border-slate-200">
            <div className="text-xs font-semibold text-[#0B4EA2] truncate">
              {reportLabel || companyHeader.companyName}
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5 truncate">
              {companyHeader.companyName} · Header &amp; timestamp included
            </div>
          </div>

          <div className="p-1.5 space-y-0.5">
            {EXPORT_FORMAT_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                role="menuitem"
                disabled={isBusy}
                onClick={() => handleSelect(opt.id)}
                className="w-full flex items-start gap-3 px-2.5 py-2 text-left rounded-md hover:bg-slate-50 focus-visible:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B4EA2]/25 transition-colors duration-150 disabled:opacity-50"
              >
                <span className="w-8 h-8 rounded-md bg-slate-100/90 border border-slate-200/80 flex items-center justify-center shrink-0 mt-0.5">
                  {opt.icon}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="text-sm font-medium text-slate-900 whitespace-nowrap">{opt.label}</span>
                    <span className="text-[11px] font-mono text-slate-400">{opt.ext}</span>
                  </span>
                  <span className="block text-[11px] text-slate-500 leading-snug mt-0.5">{opt.description}</span>
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
