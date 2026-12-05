import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Mail,
  Send,
  Settings,
  Inbox,
  FileEdit,
  PenLine,
  RefreshCw,
  Eye,
  EyeOff,
  RotateCcw,
  CheckCircle2,
  Search,
  Paperclip,
  Reply,
  ReplyAll,
  Forward,
  Trash2,
  Save,
  X,
  MailOpen,
  SendHorizontal,
  Clock,
  UploadCloud,
  Download,
  FileText,
  Sparkles,
  BookUser,
  UserPlus,
  Pencil,
  Users,
} from 'lucide-react';
import { apiFetch, downloadPrivateFile, getRoleLabel, type AuthUser } from '../lib/api';
import { exportStructuredReport, TODAY_ISO } from '../lib/exportUtils';
import {
  EmptyState,
  InlineAlert,
  inputCls,
  labelCls,
  Modal,
  primaryBtnCls,
  ReportExportMenu,
  secondaryBtnCls,
  SectionHeader,
  StatCell,
  StatusText,
} from './ui';

interface RecipientRow {
  id: number;
  full_name: string;
  email: string;
  role: 'admin' | 'manager' | 'staff';
  sub_role: string;
  location_ids: number[];
  location_names: string[];
}

interface LocOpt {
  id: number;
  name: string;
}

interface EmailAttachmentMeta {
  file_id: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
}

interface EmailLogRow {
  id: number;
  sender_id: number;
  sender_name: string;
  sender_role: string;
  sender_email?: string;
  location_id: number | null;
  location_name: string;
  recipient_scope: string;
  recipient_emails: string;
  recipient_names: string;
  cc_emails?: string;
  cc_names?: string;
  subject: string;
  body: string;
  signature_text?: string;
  attachment_name: string;
  attachments?: EmailAttachmentMeta[];
  folder?: string;
  status: string;
  provider_message_id?: string;
  error_message?: string;
  recipient_user_ids_json?: string;
  cc_user_ids_json?: string;
  sent_at?: string | null;
  created_at: string;
  updated_at?: string | null;
  is_read?: boolean;
  recipient_match?: 'to' | 'cc' | 'admin_view';
}

interface SignatureState {
  signature_text: string;
  is_enabled: boolean;
  updated_at: string | null;
  is_saved: boolean;
}

interface SmtpSettingsState {
  using_env: boolean;
  using_ephemeral_key?: boolean;
  is_enabled: boolean;
  smtp_host: string;
  smtp_port: number;
  smtp_secure: boolean;
  smtp_user: string;
  has_password: boolean;
  password_needs_reentry?: boolean;
  from_name: string;
  from_email: string;
  reply_to: string;
  updated_at: string | null;
}

interface SavedContact {
  id: number;
  name: string;
  email: string;
  organization: string;
  group_label: string;
  notes: string;
  created_by: number | null;
  is_shared: number;
  created_at: string;
  updated_at?: string;
}

type MailTab = 'compose' | 'inbox' | 'outbox' | 'sent' | 'drafts' | 'contacts' | 'signature' | 'settings';
type DeleteFolder = 'inbox' | 'outbox' | 'sent' | 'drafts';

const CONTACT_GROUPS = ['General', 'Clients', 'IOCL / Officials', 'Vendors', 'HR / Staff', 'Accounts', 'Site Team'];

const ACCEPTED_ATTACHMENT_TYPES =
  '.pdf,.jpg,.jpeg,.png,.webp,.xlsx,.xls,.csv,.doc,.docx,.ppt,.pptx,.txt,.zip';

const PROFESSIONAL_TEMPLATES = [
  {
    id: 'document_submission',
    label: 'Document / Compliance Submission',
    subject: 'Official Document Submission — [Site / Work Order]',
    body: `Dear Sir / Madam,\n\nPlease find attached the required documents for your review and record.\n\nSummary of Enclosed Files:\n1. [Document Name / Description]\n2. [Additional Supporting File]\n\nKindly acknowledge receipt and let us know if any further clarification or supporting documentation is required from our end.`,
  },
  {
    id: 'site_update',
    label: 'Site Operations & Progress Update',
    subject: 'Site Progress & Operations Update — [Location Name]',
    body: `Dear Team,\n\nPlease find below the latest operational progress update for the site:\n\n- Work Progress: [Brief summary of completed milestones]\n- Manpower & Attendance: [Active strength / compliance status]\n- Next Scheduled Action: [Upcoming deliverable & target date]\n\nSupporting sheets / site photos are enclosed for reference. Please reach out for any coordination required.`,
  },
  {
    id: 'ra_bill',
    label: 'RA Bill / Invoice Follow-Up',
    subject: 'Submission / Follow-Up on RA Bill — [Bill No. / Work Order]',
    body: `Dear Sir / Madam,\n\nWith reference to the subject Work Order, please find enclosed the RA Bill along with measurement sheets and statutory compliance documents.\n\n- Work Order No.: [Enter Work Order]\n- Bill Period / Number: [Enter Period / RA Bill No.]\n- Enclosed Supporting Papers: Measurement Sheet, Attendance, Statutory Challans\n\nWe kindly request your review and processing at the earliest convenience.`,
  },
  {
    id: 'hr_compliance',
    label: 'HR, Payroll & Statutory Notice',
    subject: 'Monthly HR, Attendance & Statutory Compliance — [Month / Year]',
    body: `Dear Team,\n\nPlease find attached the monthly HR attendance register, payroll summary, and statutory compliance records (PF / ESIC / Wages) for your verification.\n\nKindly review the details and confirm approval before the scheduled disbursement date.`,
  },
  {
    id: 'general_formal',
    label: 'General Executive Correspondence',
    subject: 'Official Communication — [Topic]',
    body: `Dear Sir / Madam,\n\nI hope this email finds you well.\n\nI am writing to formally share an update regarding [subject matter]. Please review the details below and the attached reference documents if applicable.\n\nThank you for your continued support and cooperation.`,
  },
];

function parseIdJson(raw?: string): number[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.map(Number).filter((n) => Number.isInteger(n) && n > 0);
    }
  } catch {
    // ignore
  }
  return [];
}

const ALLOWED_ATTACHMENT_EXT_SET = new Set([
  '.pdf',
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.xls',
  '.xlsx',
  '.csv',
  '.doc',
  '.docx',
  '.ppt',
  '.pptx',
  '.txt',
  '.zip',
]);

function extractEmailToken(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const angleMatch = trimmed.match(/<\s*([^<>\s]+)\s*>$/);
  return (angleMatch ? angleMatch[1] : trimmed).trim().toLowerCase();
}

function splitEmailList(csv?: string): string[] {
  if (!csv) return [];
  const list: string[] = [];
  for (const part of csv.split(/[,;\n]+/)) {
    const em = extractEmailToken(part);
    if (em && !list.includes(em)) {
      list.push(em);
    }
  }
  return list;
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function EmailSystemModule({ user }: { user: AuthUser }) {
  const isAdmin = user.role === 'admin';
  const [tab, setTab] = useState<MailTab>('compose');
  const multiFileInputRef = useRef<HTMLInputElement | null>(null);
  const signatureInitializedRef = useRef(false);
  const contactFormRef = useRef<HTMLFormElement | null>(null);

  // Shared mailbox state
  const [recipients, setRecipients] = useState<RecipientRow[]>([]);
  const [locations, setLocations] = useState<LocOpt[]>([]);
  const [smtpConfigured, setSmtpConfigured] = useState(false);
  const [smtpFromEmail, setSmtpFromEmail] = useState('');
  const [companyName, setCompanyName] = useState('M/s Gulshan Kumar');
  const [companyAddress, setCompanyAddress] = useState('');

  const [inboxMessages, setInboxMessages] = useState<EmailLogRow[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [inboxScope, setInboxScope] = useState<'mine' | 'all'>('mine');
  const [outboxMessages, setOutboxMessages] = useState<EmailLogRow[]>([]);
  const [sentLogs, setSentLogs] = useState<EmailLogRow[]>([]);
  const [drafts, setDrafts] = useState<EmailLogRow[]>([]);
  const [savedContacts, setSavedContacts] = useState<SavedContact[]>([]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // Saved Contacts (Address Book) state
  const [composePickerMode, setComposePickerMode] = useState<'directory' | 'contacts'>('directory');
  const [composeContactGroup, setComposeContactGroup] = useState('All');
  const [contactSearch, setContactSearch] = useState('');
  const [contactGroupFilter, setContactGroupFilter] = useState('All');
  const [editingContactId, setEditingContactId] = useState<number | null>(null);
  const [singleContactForm, setSingleContactForm] = useState({
    name: '',
    email: '',
    organization: '',
    group_label: 'General',
    notes: '',
    is_shared: true,
  });
  const [bulkEmailsText, setBulkEmailsText] = useState('');
  const [bulkGroup, setBulkGroup] = useState('General');
  const [bulkOrg, setBulkOrg] = useState('');
  const [bulkShared, setBulkShared] = useState(true);
  const [savingContact, setSavingContact] = useState(false);
  const [savingBulkContacts, setSavingBulkContacts] = useState(false);
  const [quickSavingTyped, setQuickSavingTyped] = useState(false);
  const [contactDeleteTarget, setContactDeleteTarget] = useState<SavedContact | null>(null);
  const [deletingContactBusy, setDeletingContactBusy] = useState(false);

  // Signature state
  const [savedSignature, setSavedSignature] = useState<SignatureState>({
    signature_text: '',
    is_enabled: true,
    updated_at: null,
    is_saved: false,
  });
  const [defaultSignature, setDefaultSignature] = useState('');
  const [sigDraftText, setSigDraftText] = useState('');
  const [sigDraftEnabled, setSigDraftEnabled] = useState(true);
  const [savingSignature, setSavingSignature] = useState(false);

  // Compose state (To, CC, Multi-File Upload, Signature, Draft, Professional Preview)
  const [editingDraftId, setEditingDraftId] = useState<number | null>(null);
  const [selectedLocId, setSelectedLocId] = useState('');
  const [toUserIds, setToUserIds] = useState<number[]>([]);
  const [ccUserIds, setCcUserIds] = useState<number[]>([]);
  const [recipientSearch, setRecipientSearch] = useState('');
  const [customToEmails, setCustomToEmails] = useState('');
  const [customCcEmails, setCustomCcEmails] = useState('');
  const [showCcInputs, setShowCcInputs] = useState(true);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [includeSignature, setIncludeSignature] = useState(true);
  const [composeSignatureOverride, setComposeSignatureOverride] = useState<string | null>(null);
  const [newFiles, setNewFiles] = useState<File[]>([]);
  const [existingAttachments, setExistingAttachments] = useState<EmailAttachmentMeta[]>([]);
  const [dragOverFiles, setDragOverFiles] = useState(false);
  const [showPreviewModal, setShowPreviewModal] = useState(false);
  const [sending, setSending] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);

  // Filters, Multi-Select for Bulk Delete & Modals
  const [inboxFilter, setInboxFilter] = useState<'all' | 'unread'>('all');
  const [inboxSearch, setInboxSearch] = useState('');
  const [outboxSearch, setOutboxSearch] = useState('');
  const [sentStatus, setSentStatus] = useState('Sent');
  const [sentSearch, setSentSearch] = useState('');
  const [draftSearch, setDraftSearch] = useState('');

  const [selectedInboxIds, setSelectedInboxIds] = useState<number[]>([]);
  const [selectedOutboxIds, setSelectedOutboxIds] = useState<number[]>([]);
  const [selectedSentIds, setSelectedSentIds] = useState<number[]>([]);
  const [selectedDraftIds, setSelectedDraftIds] = useState<number[]>([]);

  const [viewingEmail, setViewingEmail] = useState<{ row: EmailLogRow; source: 'inbox' | 'outbox' | 'sent' } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{
    folder: DeleteFolder;
    ids: number[];
    title: string;
    subtitle: string;
  } | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);
  const [retryingId, setRetryingId] = useState<number | null>(null);

  // Admin SMTP Settings state
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [smtpForm, setSmtpForm] = useState({
    smtp_host: '',
    smtp_port: '587',
    smtp_secure: false,
    smtp_user: '',
    smtp_password: '',
    from_name: 'M/s Gulshan Kumar',
    from_email: '',
    reply_to: '',
    is_enabled: false,
  });
  const [smtpMeta, setSmtpMeta] = useState<{
    using_env: boolean;
    using_ephemeral_key: boolean;
    has_password: boolean;
    password_needs_reentry: boolean;
    updated_at: string | null;
  }>({
    using_env: false,
    using_ephemeral_key: false,
    has_password: false,
    password_needs_reentry: false,
    updated_at: null,
  });
  const [showSmtpPass, setShowSmtpPass] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [testEmail, setTestEmail] = useState(user.email || '');
  const [testingSmtp, setTestingSmtp] = useState(false);

  const activeComposeSignature = composeSignatureOverride !== null ? composeSignatureOverride : savedSignature.signature_text;

  async function loadAll(overrideInboxScope?: 'mine' | 'all') {
    const scope = overrideInboxScope ?? inboxScope;
    setLoading(true);
    setError('');
    try {
      const [recRes, sentRes, inboxRes, outboxRes, draftsRes, sigRes, contactsRes] = await Promise.all([
        apiFetch<{
          recipients: RecipientRow[];
          locations: LocOpt[];
          smtp_configured: boolean;
          smtp_from_email: string;
          company_name?: string;
          company_address?: string;
        }>('/api/email/recipients'),
        apiFetch<{ logs: EmailLogRow[] }>('/api/email/history'),
        apiFetch<{ messages: EmailLogRow[]; unread_count: number }>(
          `/api/email/inbox${isAdmin && scope === 'all' ? '?scope=all' : ''}`
        ),
        apiFetch<{ messages: EmailLogRow[] }>('/api/email/outbox'),
        apiFetch<{ drafts: EmailLogRow[] }>('/api/email/drafts'),
        apiFetch<{ signature: SignatureState; default_signature: string }>('/api/email/signature'),
        apiFetch<{ contacts: SavedContact[] }>('/api/email/contacts'),
      ]);

      setRecipients(recRes.recipients || []);
      setLocations(recRes.locations || []);
      setSmtpConfigured(Boolean(recRes.smtp_configured));
      setSmtpFromEmail(recRes.smtp_from_email || '');
      if (recRes.company_name) setCompanyName(recRes.company_name);
      setCompanyAddress(recRes.company_address || '');

      setSentLogs(sentRes.logs || []);
      setInboxMessages(inboxRes.messages || []);
      setUnreadCount(Number(inboxRes.unread_count || 0));
      setOutboxMessages(outboxRes.messages || []);
      setDrafts(draftsRes.drafts || []);
      setSavedContacts(contactsRes.contacts || []);

      // Clear stale selections
      setSelectedInboxIds([]);
      setSelectedOutboxIds([]);
      setSelectedSentIds([]);
      setSelectedDraftIds([]);

      if (sigRes?.signature) {
        setSavedSignature(sigRes.signature);
        setDefaultSignature(sigRes.default_signature || '');
        if (!signatureInitializedRef.current) {
          signatureInitializedRef.current = true;
          setSigDraftText(sigRes.signature.signature_text || '');
          setSigDraftEnabled(Boolean(sigRes.signature.is_enabled));
          setIncludeSignature(Boolean(sigRes.signature.is_enabled));
        }
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to load Email Center');
    } finally {
      setLoading(false);
    }
  }

  async function loadSettings() {
    if (!isAdmin) return;
    try {
      const res = await apiFetch<{ settings: SmtpSettingsState }>('/api/email/settings');
      const s = res.settings;
      setSmtpForm({
        smtp_host: s.smtp_host || '',
        smtp_port: String(s.smtp_port || 587),
        smtp_secure: Boolean(s.smtp_secure),
        smtp_user: s.smtp_user || '',
        smtp_password: '',
        from_name: s.from_name || 'M/s Gulshan Kumar',
        from_email: s.from_email || '',
        reply_to: s.reply_to || '',
        is_enabled: Boolean(s.is_enabled),
      });
      setSmtpMeta({
        using_env: Boolean(s.using_env),
        using_ephemeral_key: Boolean(s.using_ephemeral_key),
        has_password: Boolean(s.has_password),
        password_needs_reentry: Boolean(s.password_needs_reentry),
        updated_at: s.updated_at,
      });
      setSettingsLoaded(true);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to load SMTP settings');
    }
  }

  useEffect(() => {
    void loadAll();
  }, []);

  useEffect(() => {
    if (tab === 'settings' && isAdmin && !settingsLoaded) {
      void loadSettings();
    }
  }, [tab, isAdmin, settingsLoaded]);

  const recipientById = useMemo(() => {
    const map = new Map<number, RecipientRow>();
    for (const r of recipients) map.set(r.id, r);
    return map;
  }, [recipients]);

  const filteredRecipients = useMemo(() => {
    const locNum = selectedLocId ? Number(selectedLocId) : null;
    const q = recipientSearch.trim().toLowerCase();
    return recipients.filter((r) => {
      if (locNum && r.role !== 'admin' && !r.location_ids.includes(locNum)) {
        return false;
      }
      if (!q) return true;
      return (
        r.full_name.toLowerCase().includes(q) ||
        r.email.toLowerCase().includes(q) ||
        r.sub_role.toLowerCase().includes(q) ||
        r.location_names.some((ln) => ln.toLowerCase().includes(q))
      );
    });
  }, [recipients, selectedLocId, recipientSearch]);

  const savedContactEmailSet = useMemo(() => {
    const s = new Set<string>();
    for (const c of savedContacts) s.add(c.email.trim().toLowerCase());
    return s;
  }, [savedContacts]);

  const availableContactGroups = useMemo(() => {
    const set = new Set<string>(CONTACT_GROUPS);
    for (const c of savedContacts) {
      if (c.group_label) set.add(c.group_label);
    }
    return Array.from(set);
  }, [savedContacts]);

  const filteredComposeContacts = useMemo(() => {
    const q = recipientSearch.trim().toLowerCase();
    return savedContacts.filter((c) => {
      if (composeContactGroup !== 'All' && (c.group_label || 'General') !== composeContactGroup) {
        return false;
      }
      if (!q) return true;
      return (
        c.email.toLowerCase().includes(q) ||
        (c.name || '').toLowerCase().includes(q) ||
        (c.organization || '').toLowerCase().includes(q) ||
        (c.group_label || '').toLowerCase().includes(q)
      );
    });
  }, [savedContacts, composeContactGroup, recipientSearch]);

  const filteredContactsTab = useMemo(() => {
    const q = contactSearch.trim().toLowerCase();
    return savedContacts.filter((c) => {
      if (contactGroupFilter !== 'All' && (c.group_label || 'General') !== contactGroupFilter) {
        return false;
      }
      if (!q) return true;
      return (
        c.email.toLowerCase().includes(q) ||
        (c.name || '').toLowerCase().includes(q) ||
        (c.organization || '').toLowerCase().includes(q) ||
        (c.group_label || '').toLowerCase().includes(q) ||
        (c.notes || '').toLowerCase().includes(q)
      );
    });
  }, [savedContacts, contactGroupFilter, contactSearch]);

  const customToList = useMemo(() => splitEmailList(customToEmails), [customToEmails]);
  const customCcList = useMemo(() => splitEmailList(customCcEmails), [customCcEmails]);

  const unsavedTypedEmails = useMemo(() => {
    const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/i;
    const all = Array.from(new Set([...customToList, ...customCcList]));
    return all.filter((em) => emailRe.test(em) && !savedContactEmailSet.has(em));
  }, [customToList, customCcList, savedContactEmailSet]);

  const filteredInbox = useMemo(() => {
    const q = inboxSearch.trim().toLowerCase();
    return inboxMessages.filter((m) => {
      if (inboxFilter === 'unread' && m.is_read) return false;
      if (!q) return true;
      return (
        m.subject.toLowerCase().includes(q) ||
        m.sender_name.toLowerCase().includes(q) ||
        (m.sender_email || '').toLowerCase().includes(q) ||
        m.recipient_emails.toLowerCase().includes(q) ||
        (m.cc_emails || '').toLowerCase().includes(q) ||
        m.body.toLowerCase().includes(q) ||
        (m.location_name || '').toLowerCase().includes(q)
      );
    });
  }, [inboxMessages, inboxFilter, inboxSearch]);

  const filteredOutbox = useMemo(() => {
    const q = outboxSearch.trim().toLowerCase();
    return outboxMessages.filter((m) => {
      if (!q) return true;
      return (
        m.subject.toLowerCase().includes(q) ||
        m.recipient_emails.toLowerCase().includes(q) ||
        (m.cc_emails || '').toLowerCase().includes(q) ||
        m.sender_name.toLowerCase().includes(q) ||
        (m.error_message || '').toLowerCase().includes(q)
      );
    });
  }, [outboxMessages, outboxSearch]);

  const filteredSent = useMemo(() => {
    const q = sentSearch.trim().toLowerCase();
    return sentLogs.filter((l) => {
      if (sentStatus !== 'All' && l.status !== sentStatus) return false;
      if (!q) return true;
      return (
        l.subject.toLowerCase().includes(q) ||
        l.recipient_emails.toLowerCase().includes(q) ||
        (l.cc_emails || '').toLowerCase().includes(q) ||
        l.sender_name.toLowerCase().includes(q) ||
        (l.location_name || '').toLowerCase().includes(q) ||
        l.body.toLowerCase().includes(q)
      );
    });
  }, [sentLogs, sentStatus, sentSearch]);

  const filteredDrafts = useMemo(() => {
    const q = draftSearch.trim().toLowerCase();
    return drafts.filter((d) => {
      if (!q) return true;
      return (
        (d.subject || '').toLowerCase().includes(q) ||
        (d.recipient_emails || '').toLowerCase().includes(q) ||
        (d.cc_emails || '').toLowerCase().includes(q) ||
        (d.body || '').toLowerCase().includes(q)
      );
    });
  }, [drafts, draftSearch]);

  const sentDeliveredCount = useMemo(() => sentLogs.filter((l) => l.status === 'Sent').length, [sentLogs]);

  const visibleSelectedInboxIds = useMemo(() => {
    const visible = new Set(filteredInbox.map((m) => m.id));
    return selectedInboxIds.filter((id) => visible.has(id));
  }, [filteredInbox, selectedInboxIds]);

  const visibleSelectedOutboxIds = useMemo(() => {
    const visible = new Set(filteredOutbox.map((m) => m.id));
    return selectedOutboxIds.filter((id) => visible.has(id));
  }, [filteredOutbox, selectedOutboxIds]);

  const visibleSelectedSentIds = useMemo(() => {
    const visible = new Set(filteredSent.map((l) => l.id));
    return selectedSentIds.filter((id) => visible.has(id));
  }, [filteredSent, selectedSentIds]);

  const visibleSelectedDraftIds = useMemo(() => {
    const visible = new Set(filteredDrafts.map((d) => d.id));
    return selectedDraftIds.filter((id) => visible.has(id));
  }, [filteredDrafts, selectedDraftIds]);

  const totalAttachmentCount = existingAttachments.length + newFiles.length;
  const totalAttachmentBytes =
    existingAttachments.reduce((s, a) => s + (a.size_bytes || 0), 0) +
    newFiles.reduce((s, f) => s + (f.size || 0), 0);

  const uniqueToEmailsSet = useMemo(() => {
    const set = new Set<string>();
    for (const id of toUserIds) {
      const em = recipientById.get(id)?.email?.trim().toLowerCase();
      if (em) set.add(em);
    }
    for (const em of customToList) set.add(em);
    return set;
  }, [toUserIds, recipientById, customToList]);

  const uniqueCcEmailsSet = useMemo(() => {
    const set = new Set<string>();
    for (const id of ccUserIds) {
      const em = recipientById.get(id)?.email?.trim().toLowerCase();
      if (em && !uniqueToEmailsSet.has(em)) set.add(em);
    }
    for (const em of customCcList) {
      if (!uniqueToEmailsSet.has(em)) set.add(em);
    }
    return set;
  }, [ccUserIds, recipientById, customCcList, uniqueToEmailsSet]);

  const previewToDisplay = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const id of toUserIds) {
      const r = recipientById.get(id);
      if (!r) continue;
      const em = r.email.trim().toLowerCase();
      if (!seen.has(em)) {
        seen.add(em);
        out.push(`${r.full_name} <${r.email}>`);
      }
    }
    for (const em of customToList) {
      if (!seen.has(em)) {
        seen.add(em);
        out.push(em);
      }
    }
    return out;
  }, [toUserIds, recipientById, customToList]);

  const previewCcDisplay = useMemo(() => {
    const seen = new Set<string>(uniqueToEmailsSet);
    const out: string[] = [];
    for (const id of ccUserIds) {
      const r = recipientById.get(id);
      if (!r) continue;
      const em = r.email.trim().toLowerCase();
      if (!seen.has(em)) {
        seen.add(em);
        out.push(`${r.full_name} <${r.email}>`);
      }
    }
    for (const em of customCcList) {
      if (!seen.has(em)) {
        seen.add(em);
        out.push(em);
      }
    }
    return out;
  }, [ccUserIds, recipientById, customCcList, uniqueToEmailsSet]);

  function resetComposeForm() {
    setEditingDraftId(null);
    setSelectedLocId('');
    setToUserIds([]);
    setCcUserIds([]);
    setCustomToEmails('');
    setCustomCcEmails('');
    setSubject('');
    setBody('');
    setNewFiles([]);
    setExistingAttachments([]);
    setIncludeSignature(Boolean(savedSignature.is_enabled));
    setComposeSignatureOverride(null);
  }

  function addFilesToCompose(incoming: FileList | File[]) {
    const arr = Array.from(incoming || []);
    if (arr.length === 0) return;
    setError('');

    const next = [...newFiles];
    let runningNewBytes = next.reduce((sum, f) => sum + (f.size || 0), 0);
    const errors: string[] = [];

    for (const file of arr) {
      const dotIdx = file.name.lastIndexOf('.');
      const ext = dotIdx >= 0 ? file.name.slice(dotIdx).toLowerCase() : '';
      if (!ALLOWED_ATTACHMENT_EXT_SET.has(ext)) {
        errors.push(`"${file.name}" has an unsupported file type (${ext || 'unknown'}).`);
        continue;
      }
      if (file.size > 15 * 1024 * 1024) {
        errors.push(`"${file.name}" exceeds the 15 MB per-file limit.`);
        continue;
      }
      const dup = next.some((f) => f.name === file.name && f.size === file.size && f.lastModified === file.lastModified);
      if (dup) continue;
      if (existingAttachments.length + next.length >= 15) {
        errors.push('Maximum 15 files can be attached to a single email.');
        break;
      }
      if (runningNewBytes + file.size > 40 * 1024 * 1024) {
        errors.push('Total newly uploaded attachments cannot exceed 40 MB.');
        continue;
      }
      next.push(file);
      runningNewBytes += file.size;
    }

    if (errors.length > 0) {
      setError(errors[0]);
    }
    setNewFiles(next);
  }

  function removeNewFile(index: number) {
    setNewFiles((prev) => prev.filter((_, i) => i !== index));
  }

  function removeExistingAttachment(fileId: string) {
    setExistingAttachments((prev) => prev.filter((a) => a.file_id !== fileId));
  }

  function toggleToUser(id: number) {
    setToUserIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      setCcUserIds((cc) => cc.filter((x) => x !== id));
      return [...prev, id];
    });
  }

  function toggleCcUser(id: number) {
    setCcUserIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      setToUserIds((to) => to.filter((x) => x !== id));
      return [...prev, id];
    });
  }

  function selectAllVisibleTo() {
    const ids = filteredRecipients.map((r) => r.id);
    setToUserIds((prev) => Array.from(new Set([...prev, ...ids])));
    setCcUserIds((prev) => prev.filter((id) => !ids.includes(id)));
  }

  function selectAllAdminsTo() {
    const adminIds = recipients.filter((r) => r.role === 'admin').map((r) => r.id);
    setToUserIds((prev) => Array.from(new Set([...prev, ...adminIds])));
    setCcUserIds((prev) => prev.filter((id) => !adminIds.includes(id)));
  }

  function selectAllVisibleCc() {
    const ids = filteredRecipients.map((r) => r.id).filter((id) => !toUserIds.includes(id));
    setCcUserIds((prev) => Array.from(new Set([...prev, ...ids])));
  }

  function toggleSavedContactEmail(email: string, target: 'to' | 'cc') {
    const clean = email.trim().toLowerCase();
    if (!clean) return;
    if (target === 'to') {
      const currentTo = splitEmailList(customToEmails);
      if (currentTo.includes(clean)) {
        setCustomToEmails(currentTo.filter((x) => x !== clean).join(', '));
      } else {
        setCustomToEmails([...currentTo, clean].join(', '));
        const currentCc = splitEmailList(customCcEmails);
        if (currentCc.includes(clean)) {
          setCustomCcEmails(currentCc.filter((x) => x !== clean).join(', '));
        }
      }
    } else {
      setShowCcInputs(true);
      const currentCc = splitEmailList(customCcEmails);
      if (currentCc.includes(clean)) {
        setCustomCcEmails(currentCc.filter((x) => x !== clean).join(', '));
      } else {
        setCustomCcEmails([...currentCc, clean].join(', '));
        const currentTo = splitEmailList(customToEmails);
        if (currentTo.includes(clean)) {
          setCustomToEmails(currentTo.filter((x) => x !== clean).join(', '));
        }
      }
    }
  }

  function selectAllVisibleContacts(target: 'to' | 'cc') {
    const emails = filteredComposeContacts.map((c) => c.email.trim().toLowerCase()).filter(Boolean);
    if (emails.length === 0) return;
    if (target === 'to') {
      const nextTo = Array.from(new Set([...splitEmailList(customToEmails), ...emails]));
      setCustomToEmails(nextTo.join(', '));
      const nextCc = splitEmailList(customCcEmails).filter((em) => !emails.includes(em));
      setCustomCcEmails(nextCc.join(', '));
    } else {
      setShowCcInputs(true);
      const existingTo = new Set(splitEmailList(customToEmails));
      const nextCc = Array.from(
        new Set([...splitEmailList(customCcEmails), ...emails.filter((em) => !existingTo.has(em))])
      );
      setCustomCcEmails(nextCc.join(', '));
    }
  }

  async function handleSaveSingleContact(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSuccess('');
    setSavingContact(true);
    try {
      if (editingContactId) {
        await apiFetch(`/api/email/contacts/${editingContactId}`, {
          method: 'PUT',
          body: singleContactForm,
        });
        setSuccess(`Updated saved email ID (${singleContactForm.email.trim().toLowerCase()}).`);
      } else {
        const res = await apiFetch<{ added_count: number; skipped_count: number }>('/api/email/contacts', {
          method: 'POST',
          body: singleContactForm,
        });
        if (res.added_count > 0) {
          setSuccess(`Saved email ID (${singleContactForm.email.trim().toLowerCase()}) to Saved Mail IDs.`);
        } else {
          setSuccess(`Email ID (${singleContactForm.email.trim().toLowerCase()}) is already saved.`);
        }
      }
      setEditingContactId(null);
      setSingleContactForm({
        name: '',
        email: '',
        organization: '',
        group_label: 'General',
        notes: '',
        is_shared: true,
      });
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save email ID');
    } finally {
      setSavingContact(false);
    }
  }

  async function handleSaveBulkContacts(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSuccess('');
    if (!bulkEmailsText.trim()) {
      setError('Paste or enter one or more email addresses to bulk-save.');
      return;
    }
    setSavingBulkContacts(true);
    try {
      const res = await apiFetch<{ added_count: number; skipped_count: number }>('/api/email/contacts', {
        method: 'POST',
        body: {
          emails_bulk: bulkEmailsText,
          group_label: bulkGroup,
          organization: bulkOrg,
          is_shared: bulkShared,
        },
      });
      const skipNote = res.skipped_count > 0 ? ` (${res.skipped_count} duplicate skipped)` : '';
      setSuccess(`Saved ${res.added_count} email ID${res.added_count === 1 ? '' : 's'} to Saved Mail IDs${skipNote}.`);
      setBulkEmailsText('');
      setBulkOrg('');
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to bulk-save email IDs');
    } finally {
      setSavingBulkContacts(false);
    }
  }

  async function handleQuickSaveTypedEmails() {
    if (unsavedTypedEmails.length === 0) return;
    setError('');
    setSuccess('');
    setQuickSavingTyped(true);
    try {
      const res = await apiFetch<{ added_count: number; skipped_count: number }>('/api/email/contacts', {
        method: 'POST',
        body: {
          emails_bulk: unsavedTypedEmails.join('\n'),
          group_label: 'General',
          is_shared: true,
        },
      });
      setSuccess(`Saved ${res.added_count} email ID${res.added_count === 1 ? '' : 's'} to Saved Mail IDs for quick future selection.`);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save typed email IDs');
    } finally {
      setQuickSavingTyped(false);
    }
  }

  async function handleConfirmDeleteContact() {
    if (!contactDeleteTarget) return;
    setDeletingContactBusy(true);
    setError('');
    setSuccess('');
    try {
      await apiFetch(`/api/email/contacts/${contactDeleteTarget.id}`, { method: 'DELETE' });
      if (editingContactId === contactDeleteTarget.id) {
        setEditingContactId(null);
      }
      setSuccess(`Removed "${contactDeleteTarget.email}" from Saved Mail IDs.`);
      setContactDeleteTarget(null);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to delete saved email ID');
    } finally {
      setDeletingContactBusy(false);
    }
  }

  function inferRecipientScope(): string {
    if (selectedLocId) {
      const loc = locations.find((l) => String(l.id) === selectedLocId);
      return loc ? `Location: ${loc.name}` : 'Location Recipients';
    }
    if (toUserIds.length > 0 && ccUserIds.length > 0) return 'To & CC Recipients';
    if (toUserIds.length > 0 && customToEmails.trim()) return 'Directory + Custom Emails';
    if (customToEmails.trim()) return 'Custom Email Recipients';
    return 'Selected Recipients';
  }

  function buildComposeFormData(): FormData {
    const fd = new FormData();
    fd.append('subject', subject.trim());
    fd.append('body', body.trim());
    if (selectedLocId) fd.append('location_id', selectedLocId);
    if (editingDraftId) fd.append('draft_id', String(editingDraftId));
    fd.append('recipient_scope', inferRecipientScope());
    fd.append('recipient_user_ids', JSON.stringify(toUserIds));
    fd.append('cc_user_ids', JSON.stringify(ccUserIds));
    if (customToEmails.trim()) fd.append('custom_emails', customToEmails.trim());
    if (customCcEmails.trim()) fd.append('custom_cc_emails', customCcEmails.trim());
    fd.append('include_signature', includeSignature ? 'true' : 'false');
    if (includeSignature && activeComposeSignature.trim()) {
      fd.append('signature_text', activeComposeSignature.trim());
    }
    if (existingAttachments.length > 0) {
      fd.append('existing_attachment_ids', JSON.stringify(existingAttachments.map((a) => a.file_id)));
    }
    for (const file of newFiles) {
      fd.append('attachments', file);
    }
    return fd;
  }

  async function handleSaveDraft() {
    setError('');
    setSuccess('');
    setSavingDraft(true);
    try {
      const fd = buildComposeFormData();
      if (editingDraftId) {
        const res = await apiFetch<{ id: number; attachments?: EmailAttachmentMeta[] }>(
          `/api/email/drafts/${editingDraftId}`,
          { method: 'PUT', body: fd, isFormData: true }
        );
        if (res.attachments) {
          setExistingAttachments(res.attachments);
          setNewFiles([]);
        }
        setSuccess(`Draft #${editingDraftId} updated with all recipients and files.`);
      } else {
        const res = await apiFetch<{ id: number; attachments?: EmailAttachmentMeta[] }>('/api/email/drafts', {
          method: 'POST',
          body: fd,
          isFormData: true,
        });
        setEditingDraftId(res.id);
        if (res.attachments) {
          setExistingAttachments(res.attachments);
          setNewFiles([]);
        }
        setSuccess(`Saved to Drafts (#${res.id}). You can resume and send it anytime.`);
      }
      await loadAll();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to save draft');
    } finally {
      setSavingDraft(false);
    }
  }

  async function handleSendEmail(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSuccess('');

    if (toUserIds.length === 0 && !customToEmails.trim()) {
      setError('Please add at least one "To" recipient before sending.');
      return;
    }

    if (!body.trim() && totalAttachmentCount === 0) {
      setError('Please enter a message body or attach at least one file before sending.');
      return;
    }

    setSending(true);
    try {
      const fd = buildComposeFormData();
      const res = await apiFetch<{
        id: number;
        status: string;
        recipient_count: number;
        cc_count?: number;
        attachment_count?: number;
        error_message?: string;
      }>('/api/email/send', {
        method: 'POST',
        body: fd,
        isFormData: true,
      });

      const ccNote = res.cc_count ? ` + ${res.cc_count} CC` : '';
      const attNote = res.attachment_count ? ` with ${res.attachment_count} attachment(s)` : '';

      if (res.status === 'Sent') {
        setSuccess(`Professional email delivered to ${res.recipient_count} recipient(s)${ccNote}${attNote} and moved to Sent Box.`);
      } else if (res.status === 'Logged (SMTP Not Configured)') {
        setSuccess(
          `Saved in Outbox (Pending SMTP) & delivered to internal Inbox for ${res.recipient_count} recipient(s)${ccNote}${attNote}. Enable SMTP in Email Settings to dispatch via external mail.`
        );
      } else {
        setError(res.error_message || 'Email delivery failed — saved in Outbox so you can retry anytime.');
      }

      resetComposeForm();
      setShowPreviewModal(false);
      await loadAll();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to send email');
    } finally {
      setSending(false);
    }
  }

  function loadRecordIntoCompose(record: EmailLogRow, asDraft: boolean) {
    setError('');
    setSuccess('');

    const dirIds = parseIdJson(record.recipient_user_ids_json);
    const dirCcIds = parseIdJson(record.cc_user_ids_json);

    const matchedToEmails = new Set(
      dirIds
        .map((id) => recipientById.get(id)?.email?.toLowerCase())
        .filter((em): em is string => Boolean(em))
    );
    const remainingTo = splitEmailList(record.recipient_emails).filter((em) => !matchedToEmails.has(em));

    const matchedCcEmails = new Set(
      dirCcIds
        .map((id) => recipientById.get(id)?.email?.toLowerCase())
        .filter((em): em is string => Boolean(em))
    );
    const remainingCc = splitEmailList(record.cc_emails).filter((em) => !matchedCcEmails.has(em));

    setEditingDraftId(asDraft ? record.id : null);
    setSelectedLocId(record.location_id ? String(record.location_id) : '');
    setToUserIds(dirIds);
    setCcUserIds(dirCcIds);
    setCustomToEmails(remainingTo.join(', '));
    setCustomCcEmails(remainingCc.join(', '));
    setShowCcInputs(true);
    setSubject(record.subject || '');
    setBody(record.body || '');
    setNewFiles([]);
    setExistingAttachments(record.attachments || []);

    if (record.signature_text && record.signature_text.trim()) {
      setIncludeSignature(true);
      setComposeSignatureOverride(record.signature_text);
    } else {
      setIncludeSignature(Boolean(savedSignature.is_enabled));
      setComposeSignatureOverride(null);
    }

    setViewingEmail(null);
    setTab('compose');
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    setDeletingBusy(true);
    setError('');
    setSuccess('');
    try {
      const { folder, ids } = deleteTarget;
      if (ids.length === 1) {
        const id = ids[0];
        if (folder === 'inbox') {
          await apiFetch(`/api/email/inbox/${id}`, { method: 'DELETE' });
        } else if (folder === 'outbox') {
          await apiFetch(`/api/email/outbox/${id}`, { method: 'DELETE' });
        } else if (folder === 'sent') {
          await apiFetch(`/api/email/sent/${id}`, { method: 'DELETE' });
        } else {
          await apiFetch(`/api/email/drafts/${id}`, { method: 'DELETE' });
        }
        if (folder === 'drafts' && editingDraftId === id) {
          resetComposeForm();
        }
      } else {
        await apiFetch('/api/email/bulk-delete', {
          method: 'POST',
          body: { folder, ids },
        });
        if (folder === 'drafts' && editingDraftId && ids.includes(editingDraftId)) {
          resetComposeForm();
        }
      }

      if (viewingEmail && ids.includes(viewingEmail.row.id)) {
        setViewingEmail(null);
      }

      const folderLabel =
        folder === 'inbox' ? 'Inbox' : folder === 'outbox' ? 'Outbox' : folder === 'sent' ? 'Sent Box' : 'Drafts';
      setSuccess(`Deleted ${ids.length} email${ids.length > 1 ? 's' : ''} from ${folderLabel}.`);
      setDeleteTarget(null);
      await loadAll();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to delete email(s)');
    } finally {
      setDeletingBusy(false);
    }
  }

  async function handleOpenEmail(row: EmailLogRow, source: 'inbox' | 'outbox' | 'sent') {
    setViewingEmail({ row, source });
    if (source === 'inbox' && !row.is_read) {
      try {
        await apiFetch(`/api/email/inbox/${row.id}/read`, {
          method: 'POST',
          body: { read: true },
        });
        setInboxMessages((prev) => prev.map((m) => (m.id === row.id ? { ...m, is_read: true } : m)));
        if (row.recipient_match !== 'admin_view') {
          setUnreadCount((c) => Math.max(0, c - 1));
        }
      } catch {
        // Non-blocking
      }
    }
  }

  async function handleToggleRead(row: EmailLogRow, nextRead: boolean) {
    try {
      await apiFetch(`/api/email/inbox/${row.id}/read`, {
        method: 'POST',
        body: { read: nextRead },
      });
      setInboxMessages((prev) => prev.map((m) => (m.id === row.id ? { ...m, is_read: nextRead } : m)));
      setUnreadCount((prev) => {
        if (row.recipient_match === 'admin_view') return prev;
        if (nextRead && !row.is_read) return Math.max(0, prev - 1);
        if (!nextRead && row.is_read) return prev + 1;
        return prev;
      });
      if (viewingEmail && viewingEmail.row.id === row.id) {
        setViewingEmail({ ...viewingEmail, row: { ...viewingEmail.row, is_read: nextRead } });
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to update read status');
    }
  }

  function startReplyOrForward(row: EmailLogRow, mode: 'reply' | 'replyAll' | 'forward') {
    setError('');
    setSuccess('');
    setEditingDraftId(null);
    setNewFiles([]);
    setSelectedLocId(row.location_id ? String(row.location_id) : '');
    setIncludeSignature(Boolean(savedSignature.is_enabled));
    setComposeSignatureOverride(null);

    const myEmail = (user.email || '').trim().toLowerCase();
    const senderInDir = recipients.find(
      (r) => r.id === row.sender_id || (row.sender_email && r.email.toLowerCase() === row.sender_email.toLowerCase())
    );

    if (mode === 'forward') {
      setToUserIds([]);
      setCcUserIds([]);
      setCustomToEmails('');
      setCustomCcEmails('');
      setExistingAttachments(row.attachments || []);
      const fwdSubject = (row.subject || '').trim();
      setSubject(fwdSubject ? (fwdSubject.toLowerCase().startsWith('fwd:') ? fwdSubject : `Fwd: ${fwdSubject}`) : '');
      const sigBlock = row.signature_text ? `\n\n--\n${row.signature_text}` : '';
      const ccLine = row.cc_emails ? `\nCC: ${row.cc_emails}` : '';
      setBody(
        `\n\n---------- Forwarded message ----------\nFrom: ${row.sender_name}${row.sender_email ? ` <${row.sender_email}>` : ''}\nDate: ${row.sent_at || row.created_at}\nSubject: ${fwdSubject || '(No Subject)'}\nTo: ${row.recipient_emails}${ccLine}\n\n${row.body}${sigBlock}`
      );
    } else {
      setExistingAttachments([]);
      const nextToIds: number[] = [];
      const nextCustomTo: string[] = [];
      if (senderInDir) {
        nextToIds.push(senderInDir.id);
      } else if (row.sender_email) {
        nextCustomTo.push(row.sender_email.toLowerCase());
      }

      const nextCcIds: number[] = [];
      const nextCustomCc: string[] = [];

      if (mode === 'replyAll') {
        const allOtherEmails = Array.from(
          new Set([...splitEmailList(row.recipient_emails), ...splitEmailList(row.cc_emails)])
        ).filter((em) => em !== myEmail && em !== (senderInDir?.email.toLowerCase() || (row.sender_email || '').toLowerCase()));

        for (const em of allOtherEmails) {
          const dirMatch = recipients.find((r) => r.email.toLowerCase() === em);
          if (dirMatch) {
            if (!nextToIds.includes(dirMatch.id) && !nextCcIds.includes(dirMatch.id)) {
              nextCcIds.push(dirMatch.id);
            }
          } else if (isAdmin || savedContactEmailSet.has(em)) {
            nextCustomCc.push(em);
          }
        }
      }

      setToUserIds(nextToIds);
      setCcUserIds(nextCcIds);
      setCustomToEmails(nextCustomTo.join(', '));
      setCustomCcEmails(nextCustomCc.join(', '));
      setShowCcInputs(true);

      const replySubject = (row.subject || '').trim();
      setSubject(replySubject ? (replySubject.toLowerCase().startsWith('re:') ? replySubject : `Re: ${replySubject}`) : '');
      setBody(
        `\n\n--- On ${row.sent_at || row.created_at}, ${row.sender_name} wrote: ---\n${row.body}`
      );
    }

    setViewingEmail(null);
    setTab('compose');
  }

  async function handleRetryOutbox(logId: number) {
    setError('');
    setSuccess('');
    setRetryingId(logId);
    try {
      await apiFetch(`/api/email/outbox/${logId}/retry`, { method: 'POST' });
      setSuccess(`Email #${logId} delivered via SMTP and moved to Sent Box.`);
      setViewingEmail(null);
      await loadAll();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to deliver email');
    } finally {
      setRetryingId(null);
    }
  }

  async function handleDownloadAttachment(att: EmailAttachmentMeta) {
    try {
      await downloadPrivateFile(att.file_id, att.filename, 'download');
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : `Could not download "${att.filename}"`);
    }
  }

  async function handleSaveSignature(e: React.FormEvent) {
    e.preventDefault();
    setSavingSignature(true);
    setError('');
    setSuccess('');
    try {
      const res = await apiFetch<{ signature: SignatureState }>('/api/email/signature', {
        method: 'PUT',
        body: {
          signature_text: sigDraftText.trim(),
          is_enabled: sigDraftEnabled,
        },
      });
      setSavedSignature(res.signature);
      setSigDraftText(res.signature.signature_text || '');
      setSigDraftEnabled(Boolean(res.signature.is_enabled));
      setIncludeSignature(Boolean(res.signature.is_enabled));
      setComposeSignatureOverride(null);
      setSuccess('Email signature saved. It will automatically attach to outgoing professional emails.');
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to save signature');
    } finally {
      setSavingSignature(false);
    }
  }

  function applySmtpPreset(preset: 'gmail_ssl' | 'gmail_tls' | 'outlook' | 'zoho' | 'hostinger' | 'custom') {
    if (preset === 'gmail_ssl') {
      setSmtpForm((f) => ({ ...f, smtp_host: 'smtp.gmail.com', smtp_port: '465', smtp_secure: true }));
    } else if (preset === 'gmail_tls') {
      setSmtpForm((f) => ({ ...f, smtp_host: 'smtp.gmail.com', smtp_port: '587', smtp_secure: false }));
    } else if (preset === 'outlook') {
      setSmtpForm((f) => ({ ...f, smtp_host: 'smtp.office365.com', smtp_port: '587', smtp_secure: false }));
    } else if (preset === 'zoho') {
      setSmtpForm((f) => ({ ...f, smtp_host: 'smtp.zoho.in', smtp_port: '465', smtp_secure: true }));
    } else if (preset === 'hostinger') {
      setSmtpForm((f) => ({ ...f, smtp_host: 'smtp.hostinger.com', smtp_port: '465', smtp_secure: true }));
    } else {
      setSmtpForm((f) => ({ ...f, smtp_host: '', smtp_port: '587', smtp_secure: false }));
    }
  }

  async function handleSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSuccess('');
    setSavingSettings(true);
    try {
      const res = await apiFetch<{ ok: boolean; resolved_secure?: boolean; from_email?: string }>('/api/email/settings', {
        method: 'PUT',
        body: {
          ...smtpForm,
          smtp_port: Number(smtpForm.smtp_port) || 587,
        },
      });
      setSuccess(
        `SMTP Email settings saved${res.from_email ? ` (${res.from_email})` : ''}. Use "Send Test Email" to verify delivery.`
      );
      await loadSettings();
      await loadAll();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to save SMTP settings');
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleTestSmtp(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSuccess('');
    setTestingSmtp(true);
    try {
      const res = await apiFetch<{ message: string }>('/api/email/settings/test', {
        method: 'POST',
        body: { test_email: testEmail.trim() },
      });
      setSuccess(res.message);
      await loadAll();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'SMTP test failed');
    } finally {
      setTestingSmtp(false);
    }
  }

  function handleExportSent(format: 'pdf' | 'excel' | 'csv') {
    void exportStructuredReport({
      format,
      title: 'M/s Gulshan Kumar — Email Sent Box Report',
      subtitle: `${isAdmin ? 'All Company Sent Emails' : 'My Sent Emails'} · Filter: ${sentStatus}`,
      filenameBase: `Gulshan_Kumar_Sent_Emails_${TODAY_ISO()}`,
      sheetName: 'Sent Emails',
      columns: ['Date & Time', 'Sender', 'To', 'CC', 'Location / Scope', 'Subject', 'Attachments', 'Status'],
      rows: filteredSent.map((l) => [
        l.sent_at || l.created_at,
        `${l.sender_name} (${getRoleLabel(l.sender_role)})`,
        l.recipient_emails,
        l.cc_emails || '—',
        l.location_name || l.recipient_scope || '—',
        l.subject || '(No Subject)',
        l.attachment_name || '—',
        l.status,
      ]),
    });
  }

  function toggleSelection(id: number, list: number[], setList: React.Dispatch<React.SetStateAction<number[]>>) {
    setList((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  function toggleSelectAll(rows: EmailLogRow[], list: number[], setList: React.Dispatch<React.SetStateAction<number[]>>) {
    const visibleIds = rows.map((r) => r.id);
    const allSelected = visibleIds.length > 0 && visibleIds.every((id) => list.includes(id));
    setList(allSelected ? [] : visibleIds);
  }

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Email Center"
        subtitle={
          isAdmin
            ? 'Executive corporate mail with Inbox, Outbox, Sent Box, Drafts, To & CC, multi-file uploads, delete controls, and personal signatures.'
            : 'Send professional emails with To & CC, multiple file attachments, Inbox, Outbox, Sent Box, Drafts, and personal signature.'
        }
        actions={
          <button type="button" onClick={() => void loadAll()} className={secondaryBtnCls}>
            <RefreshCw className="w-4 h-4" />
            Refresh Mail
          </button>
        }
      />

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      {/* Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 border border-slate-200 bg-white rounded-lg divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
        <StatCell
          label="Inbox"
          value={inboxMessages.length}
          subtext={unreadCount > 0 ? `${unreadCount} unread message(s)` : 'All caught up'}
          tone={unreadCount > 0 ? 'warning' : 'default'}
        />
        <StatCell
          label="Outbox"
          value={outboxMessages.length}
          subtext={outboxMessages.length > 0 ? 'Pending / Retry available' : 'No queued mail'}
          tone={outboxMessages.length > 0 ? 'warning' : 'default'}
        />
        <StatCell
          label="Sent Box"
          value={sentDeliveredCount}
          subtext={`${sentLogs.length} total outgoing`}
          tone="positive"
        />
        <StatCell
          label="Saved Drafts"
          value={drafts.length}
          subtext={editingDraftId ? `Editing Draft #${editingDraftId}` : 'Resume anytime'}
          tone="default"
        />
        <StatCell
          label="SMTP & Signature"
          value={smtpConfigured ? 'SMTP Active' : 'Internal Mode'}
          subtext={
            savedSignature.is_enabled && savedSignature.signature_text
              ? `Signature ON${smtpFromEmail ? ` · ${smtpFromEmail}` : ''}`
              : 'Signature OFF'
          }
          tone={smtpConfigured ? 'positive' : 'warning'}
        />
      </div>

      {/* Mail Folder Navigation Tabs */}
      <div className="flex flex-wrap items-center gap-1 border-b border-slate-200">
        <button
          type="button"
          onClick={() => setTab('compose')}
          className={`px-3.5 py-2.5 text-sm font-medium border-b-2 transition inline-flex items-center gap-2 ${
            tab === 'compose'
              ? 'border-[#0B4EA2] text-[#0B4EA2]'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <Send className="w-4 h-4" />
          Compose
          {editingDraftId && (
            <span className="text-[11px] font-semibold bg-amber-100 text-amber-800 px-1.5 py-0.5 rounded">
              Draft #{editingDraftId}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setTab('inbox')}
          className={`px-3.5 py-2.5 text-sm font-medium border-b-2 transition inline-flex items-center gap-2 ${
            tab === 'inbox'
              ? 'border-[#0B4EA2] text-[#0B4EA2]'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <Inbox className="w-4 h-4" />
          Inbox
          {unreadCount > 0 ? (
            <span className="text-[11px] font-semibold bg-[#0B4EA2] text-white px-1.5 py-0.5 rounded">
              {unreadCount}
            </span>
          ) : (
            <span className="text-xs text-slate-400">({inboxMessages.length})</span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setTab('outbox')}
          className={`px-3.5 py-2.5 text-sm font-medium border-b-2 transition inline-flex items-center gap-2 ${
            tab === 'outbox'
              ? 'border-[#0B4EA2] text-[#0B4EA2]'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <Clock className="w-4 h-4" />
          Outbox
          {outboxMessages.length > 0 ? (
            <span className="text-[11px] font-semibold bg-amber-100 text-amber-800 px-1.5 py-0.5 rounded">
              {outboxMessages.length}
            </span>
          ) : (
            <span className="text-xs text-slate-400">(0)</span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setTab('sent')}
          className={`px-3.5 py-2.5 text-sm font-medium border-b-2 transition inline-flex items-center gap-2 ${
            tab === 'sent'
              ? 'border-[#0B4EA2] text-[#0B4EA2]'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <SendHorizontal className="w-4 h-4" />
          Sent Mail ({sentDeliveredCount})
        </button>

        <button
          type="button"
          onClick={() => setTab('drafts')}
          className={`px-3.5 py-2.5 text-sm font-medium border-b-2 transition inline-flex items-center gap-2 ${
            tab === 'drafts'
              ? 'border-[#0B4EA2] text-[#0B4EA2]'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <FileEdit className="w-4 h-4" />
          Drafts ({drafts.length})
        </button>

        <button
          type="button"
          onClick={() => setTab('contacts')}
          className={`px-3.5 py-2.5 text-sm font-medium border-b-2 transition inline-flex items-center gap-2 ${
            tab === 'contacts'
              ? 'border-[#0B4EA2] text-[#0B4EA2]'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <BookUser className="w-4 h-4" />
          Saved Mail IDs ({savedContacts.length})
        </button>

        <button
          type="button"
          onClick={() => setTab('signature')}
          className={`px-3.5 py-2.5 text-sm font-medium border-b-2 transition inline-flex items-center gap-2 ${
            tab === 'signature'
              ? 'border-[#0B4EA2] text-[#0B4EA2]'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <PenLine className="w-4 h-4" />
          Signature
        </button>

        {isAdmin && (
          <button
            type="button"
            onClick={() => setTab('settings')}
            className={`px-3.5 py-2.5 text-sm font-medium border-b-2 transition inline-flex items-center gap-2 ${
              tab === 'settings'
                ? 'border-[#0B4EA2] text-[#0B4EA2]'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            <Settings className="w-4 h-4" />
            SMTP Settings
          </button>
        )}
      </div>

      {loading ? (
        <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-sm text-slate-500">
          Loading Email Center...
        </div>
      ) : (
        <>
          {/* ==================== TAB 1: COMPOSE ==================== */}
          {tab === 'compose' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              {/* Left Column: Directory & Saved Mail IDs Recipient Selector */}
              <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
                <div className="flex items-start justify-between gap-2 pb-3 border-b border-slate-200">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">1. Select Recipients (To &amp; CC)</h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Pick from Team Directory or your Saved Mail IDs to add to To / CC.
                    </p>
                  </div>
                  <div className="text-right text-xs shrink-0">
                    <div className="font-semibold text-[#0B4EA2]">{uniqueToEmailsSet.size} To</div>
                    <div className="font-medium text-slate-500">{uniqueCcEmailsSet.size} CC</div>
                  </div>
                </div>

                {/* Picker Mode Toggle: Team Directory vs Saved Mail IDs */}
                <div className="grid grid-cols-2 border border-slate-200 rounded-md overflow-hidden text-xs">
                  <button
                    type="button"
                    onClick={() => setComposePickerMode('directory')}
                    className={`px-3 py-2 font-semibold inline-flex items-center justify-center gap-1.5 transition ${
                      composePickerMode === 'directory'
                        ? 'bg-[#0B4EA2] text-white'
                        : 'bg-slate-50 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <Users className="w-3.5 h-3.5" />
                    Team Directory ({recipients.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setComposePickerMode('contacts')}
                    className={`px-3 py-2 font-semibold border-l border-slate-200 inline-flex items-center justify-center gap-1.5 transition ${
                      composePickerMode === 'contacts'
                        ? 'bg-[#0B4EA2] text-white'
                        : 'bg-slate-50 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <BookUser className="w-3.5 h-3.5" />
                    Saved Mail IDs ({savedContacts.length})
                  </button>
                </div>

                {composePickerMode === 'directory' ? (
                  <>
                    <div>
                      <label className={labelCls}>Filter by Location (Optional)</label>
                      <select
                        value={selectedLocId}
                        onChange={(e) => setSelectedLocId(e.target.value)}
                        className={inputCls}
                      >
                        <option value="">All Authorized Locations</option>
                        {locations.map((l) => (
                          <option key={l.id} value={l.id}>
                            {l.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={selectAllVisibleTo}
                        className="px-2.5 py-1 text-xs font-medium bg-slate-100 hover:bg-slate-200 text-slate-800 rounded border border-slate-200"
                      >
                        All Visible → To
                      </button>
                      <button
                        type="button"
                        onClick={selectAllVisibleCc}
                        className="px-2.5 py-1 text-xs font-medium bg-slate-100 hover:bg-slate-200 text-slate-800 rounded border border-slate-200"
                      >
                        All Visible → CC
                      </button>
                      <button
                        type="button"
                        onClick={selectAllAdminsTo}
                        className="px-2.5 py-1 text-xs font-medium bg-slate-100 hover:bg-slate-200 text-slate-800 rounded border border-slate-200"
                      >
                        Admin → To
                      </button>
                      {(toUserIds.length > 0 || ccUserIds.length > 0) && (
                        <button
                          type="button"
                          onClick={() => {
                            setToUserIds([]);
                            setCcUserIds([]);
                          }}
                          className="px-2.5 py-1 text-xs font-medium bg-white hover:bg-slate-50 text-slate-600 rounded border border-slate-200"
                        >
                          Clear Dir
                        </button>
                      )}
                    </div>

                    <div className="relative">
                      <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                      <input
                        value={recipientSearch}
                        onChange={(e) => setRecipientSearch(e.target.value)}
                        placeholder="Search name, email, role, or location..."
                        className={`${inputCls} pl-9`}
                      />
                    </div>

                    <div className="border border-slate-200 rounded-md divide-y divide-slate-100 max-h-96 overflow-y-auto">
                      {filteredRecipients.length === 0 ? (
                        <div className="p-4 text-center text-xs text-slate-500">
                          No matching authorized recipients with email addresses found.
                        </div>
                      ) : (
                        filteredRecipients.map((r) => {
                          const inTo = toUserIds.includes(r.id);
                          const inCc = ccUserIds.includes(r.id);
                          return (
                            <div
                              key={r.id}
                              className={`flex items-center justify-between gap-2 px-3 py-2.5 transition ${
                                inTo ? 'bg-blue-50/70' : inCc ? 'bg-slate-50' : 'hover:bg-slate-50'
                              }`}
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="text-sm font-medium text-slate-900 truncate">{r.full_name}</span>
                                  <span className="text-[11px] font-medium text-slate-500">
                                    ({getRoleLabel(r.role)}
                                    {r.sub_role ? ` · ${r.sub_role}` : ''})
                                  </span>
                                </div>
                                <div className="text-xs text-slate-600 font-mono truncate">{r.email}</div>
                                {r.location_names.length > 0 && (
                                  <div className="text-[11px] text-slate-500 truncate mt-0.5">
                                    {r.location_names.join(', ')}
                                  </div>
                                )}
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => toggleToUser(r.id)}
                                  className={`px-2 py-1 text-xs font-semibold rounded border transition ${
                                    inTo
                                      ? 'bg-[#0B4EA2] text-white border-[#0B4EA2]'
                                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                                  }`}
                                >
                                  To
                                </button>
                                <button
                                  type="button"
                                  onClick={() => toggleCcUser(r.id)}
                                  className={`px-2 py-1 text-xs font-semibold rounded border transition ${
                                    inCc
                                      ? 'bg-slate-800 text-white border-slate-800'
                                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                                  }`}
                                >
                                  CC
                                </button>
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </>
                ) : (
                  <>
                    <div>
                      <label className={labelCls}>Filter by Group</label>
                      <select
                        value={composeContactGroup}
                        onChange={(e) => setComposeContactGroup(e.target.value)}
                        className={inputCls}
                      >
                        <option value="All">All Groups ({savedContacts.length})</option>
                        {availableContactGroups.map((grp) => (
                          <option key={grp} value={grp}>
                            {grp}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          onClick={() => selectAllVisibleContacts('to')}
                          className="px-2.5 py-1 text-xs font-medium bg-slate-100 hover:bg-slate-200 text-slate-800 rounded border border-slate-200"
                        >
                          All Visible → To
                        </button>
                        <button
                          type="button"
                          onClick={() => selectAllVisibleContacts('cc')}
                          className="px-2.5 py-1 text-xs font-medium bg-slate-100 hover:bg-slate-200 text-slate-800 rounded border border-slate-200"
                        >
                          All Visible → CC
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() => setTab('contacts')}
                        className="px-2.5 py-1 text-xs font-semibold text-[#0B4EA2] hover:bg-blue-50 rounded border border-[#0B4EA2]/30 inline-flex items-center gap-1"
                      >
                        <UserPlus className="w-3.5 h-3.5" />
                        Add / Bulk Save
                      </button>
                    </div>

                    <div className="relative">
                      <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                      <input
                        value={recipientSearch}
                        onChange={(e) => setRecipientSearch(e.target.value)}
                        placeholder="Search saved email, name, or company..."
                        className={`${inputCls} pl-9`}
                      />
                    </div>

                    <div className="border border-slate-200 rounded-md divide-y divide-slate-100 max-h-96 overflow-y-auto">
                      {filteredComposeContacts.length === 0 ? (
                        <div className="p-5 text-center space-y-2">
                          <div className="text-xs text-slate-500">
                            {savedContacts.length === 0
                              ? 'No saved email IDs yet. Save single or many email IDs in bulk to pick them quickly.'
                              : 'No saved email IDs match your filter.'}
                          </div>
                          <button
                            type="button"
                            onClick={() => setTab('contacts')}
                            className="text-xs font-semibold text-[#0B4EA2] hover:underline"
                          >
                            Open Saved Mail IDs →
                          </button>
                        </div>
                      ) : (
                        filteredComposeContacts.map((c) => {
                          const em = c.email.trim().toLowerCase();
                          const inTo = customToList.includes(em);
                          const inCc = customCcList.includes(em);
                          return (
                            <div
                              key={c.id}
                              className={`flex items-center justify-between gap-2 px-3 py-2.5 transition ${
                                inTo ? 'bg-blue-50/70' : inCc ? 'bg-slate-50' : 'hover:bg-slate-50'
                              }`}
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="text-sm font-medium text-slate-900 truncate">
                                    {c.name || c.email}
                                  </span>
                                  <span className="text-[10px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                                    {c.group_label || 'General'}
                                  </span>
                                </div>
                                <div className="text-xs text-slate-600 font-mono truncate">{c.email}</div>
                                {c.organization && (
                                  <div className="text-[11px] text-slate-500 truncate mt-0.5">{c.organization}</div>
                                )}
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => toggleSavedContactEmail(c.email, 'to')}
                                  className={`px-2 py-1 text-xs font-semibold rounded border transition ${
                                    inTo
                                      ? 'bg-[#0B4EA2] text-white border-[#0B4EA2]'
                                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                                  }`}
                                >
                                  To
                                </button>
                                <button
                                  type="button"
                                  onClick={() => toggleSavedContactEmail(c.email, 'cc')}
                                  className={`px-2 py-1 text-xs font-semibold rounded border transition ${
                                    inCc
                                      ? 'bg-slate-800 text-white border-slate-800'
                                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                                  }`}
                                >
                                  CC
                                </button>
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </>
                )}
              </div>

              {/* Right Column: Compose Professional Message Form */}
              <form
                onSubmit={handleSendEmail}
                className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-5 space-y-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">
                      {editingDraftId ? `2. Editing Draft #${editingDraftId}` : '2. Compose Professional Email'}
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Sent on official <strong className="text-slate-700">{companyName}</strong> letterhead with reference ID &amp; confidentiality footer.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <select
                      value=""
                      onChange={(e) => {
                        const tpl = PROFESSIONAL_TEMPLATES.find((t) => t.id === e.target.value);
                        if (tpl) {
                          setSubject(tpl.subject);
                          setBody(tpl.body);
                        }
                      }}
                      className="text-xs border border-slate-300 rounded-md px-2.5 py-1.5 bg-white text-slate-700 focus:outline-none focus:ring-2 focus:ring-[#0B4EA2]/20"
                    >
                      <option value="">Insert Professional Template...</option>
                      {PROFESSIONAL_TEMPLATES.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.label}
                        </option>
                      ))}
                    </select>
                    {editingDraftId && (
                      <button
                        type="button"
                        onClick={resetComposeForm}
                        className="text-xs font-medium text-slate-600 hover:text-slate-900 underline"
                      >
                        Start Blank
                      </button>
                    )}
                  </div>
                </div>

                {/* To & CC Header Block */}
                <div className="space-y-3 p-3.5 bg-slate-50 border border-slate-200 rounded-md">
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <label className="text-xs font-semibold text-slate-700 uppercase tracking-wide">
                        Send To <span className="text-red-600">*</span>
                      </label>
                      {!showCcInputs && (
                        <button
                          type="button"
                          onClick={() => setShowCcInputs(true)}
                          className="text-xs font-semibold text-[#0B4EA2] hover:underline"
                        >
                          + Add CC
                        </button>
                      )}
                    </div>
                    {toUserIds.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 mb-2">
                        {toUserIds.map((uid) => {
                          const rec = recipientById.get(uid);
                          if (!rec) return null;
                          return (
                            <span
                              key={uid}
                              className="inline-flex items-center gap-1.5 text-xs bg-white border border-[#0B4EA2]/30 text-slate-800 px-2 py-1 rounded"
                            >
                              <span className="font-medium">{rec.full_name}</span>
                              <span className="text-slate-500 font-mono text-[11px]">&lt;{rec.email}&gt;</span>
                              <button
                                type="button"
                                onClick={() => toggleToUser(uid)}
                                className="text-slate-400 hover:text-red-600"
                                aria-label={`Remove ${rec.full_name} from To`}
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </span>
                          );
                        })}
                      </div>
                    )}
                    <input
                      value={customToEmails}
                      onChange={(e) => setCustomToEmails(e.target.value)}
                      placeholder={
                        isAdmin
                          ? 'Enter To email addresses (comma-separated, e.g. client@company.com, officer@iocl.in)'
                          : 'Select from Saved Mail IDs / Team Directory or enter saved email(s)'
                      }
                      className={inputCls}
                    />
                  </div>

                  {showCcInputs && (
                    <div className="pt-2 border-t border-slate-200">
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <label className="text-xs font-semibold text-slate-700 uppercase tracking-wide">
                          CC (Carbon Copy)
                        </label>
                        {ccUserIds.length === 0 && !customCcEmails.trim() && (
                          <button
                            type="button"
                            onClick={() => setShowCcInputs(false)}
                            className="text-xs text-slate-400 hover:text-slate-600"
                          >
                            Hide CC
                          </button>
                        )}
                      </div>
                      {ccUserIds.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 mb-2">
                          {ccUserIds.map((uid) => {
                            const rec = recipientById.get(uid);
                            if (!rec) return null;
                            return (
                              <span
                                key={uid}
                                className="inline-flex items-center gap-1.5 text-xs bg-white border border-slate-300 text-slate-800 px-2 py-1 rounded"
                              >
                                <span className="text-[10px] font-bold uppercase text-slate-500">CC</span>
                                <span className="font-medium">{rec.full_name}</span>
                                <span className="text-slate-500 font-mono text-[11px]">&lt;{rec.email}&gt;</span>
                                <button
                                  type="button"
                                  onClick={() => toggleCcUser(uid)}
                                  className="text-slate-400 hover:text-red-600"
                                  aria-label={`Remove ${rec.full_name} from CC`}
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </span>
                            );
                          })}
                        </div>
                      )}
                      <input
                        value={customCcEmails}
                        onChange={(e) => setCustomCcEmails(e.target.value)}
                        placeholder={
                          isAdmin
                            ? 'Enter CC email addresses (comma-separated, e.g. accounts@company.com, hr@site.in)'
                            : 'Optional: select from Saved Mail IDs / directory or enter saved CC email'
                        }
                        className={inputCls}
                      />
                    </div>
                  )}

                  {unsavedTypedEmails.length > 0 && (
                    <div className="pt-2 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs text-slate-600">
                        {unsavedTypedEmails.length} typed email{unsavedTypedEmails.length > 1 ? 's' : ''} not yet in Saved Mail IDs
                      </span>
                      <button
                        type="button"
                        disabled={quickSavingTyped}
                        onClick={() => void handleQuickSaveTypedEmails()}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold text-[#0B4EA2] bg-white hover:bg-blue-50 border border-[#0B4EA2]/30 rounded transition disabled:opacity-50"
                      >
                        <UserPlus className="w-3.5 h-3.5" />
                        {quickSavingTyped ? 'Saving...' : `Save ${unsavedTypedEmails.length} Email ID${unsavedTypedEmails.length > 1 ? 's' : ''}`}
                      </button>
                    </div>
                  )}
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className={labelCls}>Subject (Optional)</label>
                    <span className="text-[11px] text-slate-400">Can send without subject</span>
                  </div>
                  <input
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                    placeholder="Optional — leave blank to send without subject"
                    className={inputCls}
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className={labelCls}>
                      Message Body {totalAttachmentCount === 0 ? '*' : '(Optional when files attached)'}
                    </label>
                  </div>
                  <textarea
                    rows={7}
                    value={body}
                    onChange={(e) => setBody(e.target.value)}
                    placeholder="Dear Sir / Madam,&#10;&#10;Please find enclosed..."
                    className={inputCls}
                  />
                </div>

                {/* Multi-File Upload System (Up to 15 files) */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <label className={labelCls}>
                      Attachments — Multi-File Upload (Up to 15 files · PDF, Excel, Word, Images, PPT, ZIP)
                    </label>
                    {totalAttachmentCount > 0 && (
                      <span className="text-xs font-semibold text-[#0B4EA2]">
                        {totalAttachmentCount} file{totalAttachmentCount > 1 ? 's' : ''} · {formatFileSize(totalAttachmentBytes)}
                      </span>
                    )}
                  </div>

                  <div
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragOverFiles(true);
                    }}
                    onDragLeave={() => setDragOverFiles(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setDragOverFiles(false);
                      if (e.dataTransfer.files?.length) {
                        addFilesToCompose(e.dataTransfer.files);
                      }
                    }}
                    className={`border-2 border-dashed rounded-lg p-4 text-center transition ${
                      dragOverFiles
                        ? 'border-[#0B4EA2] bg-blue-50/70'
                        : 'border-slate-300 bg-slate-50/60 hover:border-slate-400'
                    }`}
                  >
                    <input
                      ref={multiFileInputRef}
                      type="file"
                      multiple
                      accept={ACCEPTED_ATTACHMENT_TYPES}
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files?.length) {
                          addFilesToCompose(e.target.files);
                        }
                        e.target.value = '';
                      }}
                    />
                    <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
                      <UploadCloud className="w-5 h-5 text-[#0B4EA2]" />
                      <div className="text-xs text-slate-600">
                        Drag &amp; drop multiple files here, or{' '}
                        <button
                          type="button"
                          onClick={() => multiFileInputRef.current?.click()}
                          className="font-semibold text-[#0B4EA2] hover:underline"
                        >
                          browse to select multiple files
                        </button>{' '}
                        (max 15 MB per file, 40 MB total)
                      </div>
                    </div>
                  </div>

                  {/* Attached Files List (Existing saved + Newly queued) */}
                  {(existingAttachments.length > 0 || newFiles.length > 0) && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {existingAttachments.map((att) => (
                        <div
                          key={att.file_id}
                          className="flex items-center justify-between gap-2 px-3 py-2 bg-blue-50/60 border border-[#0B4EA2]/25 rounded-md text-xs"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <FileText className="w-4 h-4 text-[#0B4EA2] shrink-0" />
                            <div className="min-w-0">
                              <div className="font-medium text-slate-900 truncate" title={att.filename}>
                                {att.filename}
                              </div>
                              <div className="text-[11px] text-slate-500">
                                {formatFileSize(att.size_bytes)} · Saved
                              </div>
                            </div>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => void handleDownloadAttachment(att)}
                              className="p-1 text-slate-500 hover:text-[#0B4EA2]"
                              title="Download File"
                            >
                              <Download className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => removeExistingAttachment(att.file_id)}
                              className="p-1 text-slate-400 hover:text-red-600"
                              title="Remove File"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}

                      {newFiles.map((file, idx) => (
                        <div
                          key={`${file.name}-${file.size}-${idx}`}
                          className="flex items-center justify-between gap-2 px-3 py-2 bg-white border border-slate-200 rounded-md text-xs"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <Paperclip className="w-4 h-4 text-slate-500 shrink-0" />
                            <div className="min-w-0">
                              <div className="font-medium text-slate-900 truncate" title={file.name}>
                                {file.name}
                              </div>
                              <div className="text-[11px] text-slate-500">{formatFileSize(file.size)} · Ready</div>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => removeNewFile(idx)}
                            className="p-1 text-slate-400 hover:text-red-600 shrink-0"
                            title="Remove File"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Email Signature Option inside Compose */}
                <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-md space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={includeSignature}
                        onChange={(e) => setIncludeSignature(e.target.checked)}
                        className="rounded border-slate-300 text-[#0B4EA2]"
                      />
                      Include Official Email Signature
                    </label>
                    <button
                      type="button"
                      onClick={() => setTab('signature')}
                      className="text-xs font-medium text-[#0B4EA2] hover:underline inline-flex items-center gap-1"
                    >
                      <PenLine className="w-3.5 h-3.5" />
                      Edit Default Signature
                    </button>
                  </div>

                  {includeSignature && (
                    <div className="text-xs text-slate-600 bg-white border-l-2 border-[#0B4EA2] border border-slate-200 rounded p-2.5 whitespace-pre-wrap leading-relaxed">
                      {activeComposeSignature.trim() || (
                        <span className="italic text-slate-400">
                          No signature text set yet. Click "Edit Default Signature" to configure one.
                        </span>
                      )}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-200">
                  <div className="text-xs text-slate-500">
                    To: <strong className="text-slate-800">{uniqueToEmailsSet.size}</strong>
                    {' · '}
                    CC: <strong className="text-slate-800">{uniqueCcEmailsSet.size}</strong>
                    {totalAttachmentCount > 0 ? ` · ${totalAttachmentCount} file(s)` : ''}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowPreviewModal(true)}
                      className={secondaryBtnCls}
                    >
                      <Sparkles className="w-4 h-4 text-[#0B4EA2]" />
                      Preview Mail
                    </button>
                    <button
                      type="button"
                      disabled={savingDraft || sending}
                      onClick={() => void handleSaveDraft()}
                      className={secondaryBtnCls}
                    >
                      <Save className="w-4 h-4" />
                      {savingDraft ? 'Saving...' : editingDraftId ? 'Update Draft' : 'Save Draft'}
                    </button>
                    <button type="submit" disabled={sending || savingDraft} className={primaryBtnCls}>
                      <Send className="w-4 h-4" />
                      {sending ? 'Sending...' : 'Send Email'}
                    </button>
                  </div>
                </div>
              </form>
            </div>
          )}

          {/* ==================== TAB 2: INBOX ==================== */}
          {tab === 'inbox' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-slate-200 rounded-lg p-3.5">
                <div className="flex flex-wrap items-center gap-2.5">
                  {filteredInbox.length > 0 && (
                    <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 cursor-pointer pr-1">
                      <input
                        type="checkbox"
                        checked={
                          filteredInbox.length > 0 && filteredInbox.every((m) => selectedInboxIds.includes(m.id))
                        }
                        onChange={() => toggleSelectAll(filteredInbox, selectedInboxIds, setSelectedInboxIds)}
                        className="rounded border-slate-300 text-[#0B4EA2]"
                      />
                      All
                    </label>
                  )}
                  <div className="relative">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                    <input
                      value={inboxSearch}
                      onChange={(e) => setInboxSearch(e.target.value)}
                      placeholder="Search sender, subject, CC, or message..."
                      className={`${inputCls} pl-9 w-64`}
                    />
                  </div>
                  <select
                    value={inboxFilter}
                    onChange={(e) => setInboxFilter(e.target.value as 'all' | 'unread')}
                    className={`${inputCls} w-auto`}
                  >
                    <option value="all">All Messages ({inboxMessages.length})</option>
                    <option value="unread">Unread Only ({unreadCount})</option>
                  </select>
                  {isAdmin && (
                    <div className="inline-flex border border-slate-200 rounded-md overflow-hidden text-xs">
                      <button
                        type="button"
                        onClick={() => {
                          setInboxScope('mine');
                          void loadAll('mine');
                        }}
                        className={`px-3 py-1.5 font-medium ${
                          inboxScope === 'mine' ? 'bg-[#0B4EA2] text-white' : 'bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        My Inbox
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setInboxScope('all');
                          void loadAll('all');
                        }}
                        className={`px-3 py-1.5 font-medium border-l border-slate-200 ${
                          inboxScope === 'all' ? 'bg-[#0B4EA2] text-white' : 'bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        All Company Mail
                      </button>
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {visibleSelectedInboxIds.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        setDeleteTarget({
                          folder: 'inbox',
                          ids: visibleSelectedInboxIds,
                          title: `Delete ${visibleSelectedInboxIds.length} Inbox Email(s)`,
                          subtitle: 'Selected emails will be removed from your Inbox view.',
                        })
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-red-50 text-red-700 hover:bg-red-100 border border-red-200 rounded-md"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Delete Selected ({visibleSelectedInboxIds.length})
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      resetComposeForm();
                      setTab('compose');
                    }}
                    className={primaryBtnCls}
                  >
                    <Send className="w-4 h-4" />
                    Compose
                  </button>
                </div>
              </div>

              {filteredInbox.length === 0 ? (
                <EmptyState
                  title="Inbox is empty"
                  description={
                    inboxFilter === 'unread'
                      ? 'You have no unread messages.'
                      : 'Emails sent to your account (To or CC) will appear right here.'
                  }
                />
              ) : (
                <div className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-200 overflow-hidden">
                  {filteredInbox.map((msg) => {
                    const isUnread = !msg.is_read && msg.recipient_match !== 'admin_view';
                    const attCount = msg.attachments?.length || (msg.attachment_name ? 1 : 0);
                    return (
                      <div
                        key={msg.id}
                        className={`p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition ${
                          isUnread ? 'bg-blue-50/40 hover:bg-blue-50/70' : 'hover:bg-slate-50'
                        }`}
                      >
                        <div className="flex items-start gap-3 flex-1 min-w-0">
                          <input
                            type="checkbox"
                            checked={selectedInboxIds.includes(msg.id)}
                            onChange={() => toggleSelection(msg.id, selectedInboxIds, setSelectedInboxIds)}
                            className="mt-1 rounded border-slate-300 text-[#0B4EA2]"
                            aria-label={`Select inbox message ${msg.subject}`}
                          />
                          <button
                            type="button"
                            onClick={() => void handleOpenEmail(msg, 'inbox')}
                            className="text-left flex-1 min-w-0 space-y-1"
                          >
                            <div className="flex items-center gap-2 flex-wrap">
                              {isUnread && <span className="w-2 h-2 rounded-full bg-[#0B4EA2] shrink-0" />}
                              <span className={`text-sm ${isUnread ? 'font-bold text-slate-950' : 'font-semibold text-slate-800'}`}>
                                {msg.sender_name}
                              </span>
                              <span className="text-xs text-slate-500">({getRoleLabel(msg.sender_role)})</span>
                              {msg.recipient_match === 'cc' && (
                                <span className="text-[10px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded bg-slate-200 text-slate-700">
                                  CC
                                </span>
                              )}
                              {msg.recipient_match === 'to' && (
                                <span className="text-[10px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded bg-blue-100 text-[#0B4EA2]">
                                  TO
                                </span>
                              )}
                              {msg.location_name && (
                                <span className="text-xs text-slate-500">· {msg.location_name}</span>
                              )}
                            </div>
                            <div className={`text-sm truncate ${isUnread ? 'font-semibold text-slate-900' : 'text-slate-800'}`}>
                              {msg.subject || <span className="italic text-slate-400">(No Subject)</span>}
                            </div>
                            <div className="text-xs text-slate-500 truncate">
                              {msg.body || (attCount > 0 ? `${attCount} attached file(s)` : '')}
                            </div>
                          </button>
                        </div>

                        <div className="flex items-center gap-3 shrink-0 pl-7 sm:pl-0">
                          <div className="text-right">
                            <div className="text-xs text-slate-500 font-mono whitespace-nowrap">
                              {(msg.sent_at || msg.created_at).slice(0, 16).replace('T', ' ')}
                            </div>
                            {attCount > 0 && (
                              <div className="text-[11px] text-[#0B4EA2] inline-flex items-center gap-1 mt-0.5">
                                <Paperclip className="w-3 h-3" />
                                {attCount} file{attCount > 1 ? 's' : ''}
                              </div>
                            )}
                          </div>

                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => void handleOpenEmail(msg, 'inbox')}
                              className="p-1.5 text-slate-600 hover:text-[#0B4EA2] hover:bg-slate-100 rounded"
                              title="Read Email"
                            >
                              <Eye className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => startReplyOrForward(msg, 'reply')}
                              className="p-1.5 text-slate-600 hover:text-[#0B4EA2] hover:bg-slate-100 rounded"
                              title="Reply"
                            >
                              <Reply className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleToggleRead(msg, !msg.is_read)}
                              className="p-1.5 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded"
                              title={msg.is_read ? 'Mark as Unread' : 'Mark as Read'}
                            >
                              {msg.is_read ? <Mail className="w-4 h-4" /> : <MailOpen className="w-4 h-4" />}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setDeleteTarget({
                                  folder: 'inbox',
                                  ids: [msg.id],
                                  title: 'Delete Inbox Email',
                                  subtitle: `Remove "${msg.subject || '(No Subject)'}" from your Inbox?`,
                                })
                              }
                              className="p-1.5 text-slate-500 hover:text-red-700 hover:bg-red-50 rounded"
                              title="Delete from Inbox"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* ==================== TAB 3: OUTBOX (PENDING / FAILED / QUEUED) ==================== */}
          {tab === 'outbox' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-slate-200 rounded-lg p-3.5">
                <div className="flex flex-wrap items-center gap-2.5">
                  {filteredOutbox.length > 0 && (
                    <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 cursor-pointer pr-1">
                      <input
                        type="checkbox"
                        checked={
                          filteredOutbox.length > 0 && filteredOutbox.every((m) => selectedOutboxIds.includes(m.id))
                        }
                        onChange={() => toggleSelectAll(filteredOutbox, selectedOutboxIds, setSelectedOutboxIds)}
                        className="rounded border-slate-300 text-[#0B4EA2]"
                      />
                      All
                    </label>
                  )}
                  <div className="relative">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                    <input
                      value={outboxSearch}
                      onChange={(e) => setOutboxSearch(e.target.value)}
                      placeholder="Search outbox subject, To, CC, or error..."
                      className={`${inputCls} pl-9 w-64`}
                    />
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {visibleSelectedOutboxIds.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        setDeleteTarget({
                          folder: 'outbox',
                          ids: visibleSelectedOutboxIds,
                          title: `Delete ${visibleSelectedOutboxIds.length} Outbox Email(s)`,
                          subtitle: 'Selected pending/failed emails will be removed from Outbox.',
                        })
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-red-50 text-red-700 hover:bg-red-100 border border-red-200 rounded-md"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Delete Selected ({visibleSelectedOutboxIds.length})
                    </button>
                  )}
                  {isAdmin && !smtpConfigured && (
                    <button type="button" onClick={() => setTab('settings')} className={secondaryBtnCls}>
                      <Settings className="w-4 h-4" />
                      Configure SMTP
                    </button>
                  )}
                </div>
              </div>

              {filteredOutbox.length === 0 ? (
                <EmptyState
                  title="Outbox is clear"
                  description="Queued, pending SMTP, or failed outgoing emails appear here so you can retry sending with all attached files or delete them."
                />
              ) : (
                <div className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-200">
                  {filteredOutbox.map((item) => {
                    const attCount = item.attachments?.length || (item.attachment_name ? 1 : 0);
                    return (
                      <div
                        key={item.id}
                        className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3 hover:bg-slate-50 transition"
                      >
                        <div className="flex items-start gap-3 flex-1 min-w-0">
                          <input
                            type="checkbox"
                            checked={selectedOutboxIds.includes(item.id)}
                            onChange={() => toggleSelection(item.id, selectedOutboxIds, setSelectedOutboxIds)}
                            className="mt-1 rounded border-slate-300 text-[#0B4EA2]"
                            aria-label={`Select outbox email ${item.subject}`}
                          />
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <StatusText status={item.status === 'Failed' ? 'Rejected' : 'Pending'} />
                              <span className="text-xs font-medium text-slate-500">{item.status}</span>
                              {attCount > 0 && (
                                <span className="inline-flex items-center gap-1 text-xs font-medium text-[#0B4EA2]">
                                  <Paperclip className="w-3 h-3" />
                                  {attCount} file{attCount > 1 ? 's' : ''}
                                </span>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={() => void handleOpenEmail(item, 'outbox')}
                              className="text-left text-sm font-semibold text-slate-900 hover:text-[#0B4EA2] truncate block max-w-full"
                            >
                              {item.subject || <span className="italic text-slate-400 font-normal">(No Subject)</span>}
                            </button>
                            <div className="text-xs text-slate-600 truncate">
                              <span className="font-semibold text-slate-500">To:</span> {item.recipient_emails}
                              {item.cc_emails ? ` · CC: ${item.cc_emails}` : ''}
                            </div>
                            {item.error_message && (
                              <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-2.5 py-1 inline-block">
                                {item.error_message}
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0 pl-7 lg:pl-0">
                          <span className="text-xs text-slate-500 font-mono whitespace-nowrap mr-1">
                            {(item.updated_at || item.created_at).slice(0, 16).replace('T', ' ')}
                          </span>
                          <button
                            type="button"
                            disabled={retryingId === item.id}
                            onClick={() => void handleRetryOutbox(item.id)}
                            className={primaryBtnCls}
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            {retryingId === item.id ? 'Sending...' : 'Send Now'}
                          </button>
                          <button
                            type="button"
                            onClick={() => loadRecordIntoCompose(item, false)}
                            className={secondaryBtnCls}
                            title="Edit in Compose"
                          >
                            <FileEdit className="w-3.5 h-3.5" />
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setDeleteTarget({
                                folder: 'outbox',
                                ids: [item.id],
                                title: 'Delete Outbox Email',
                                subtitle: `Delete "${item.subject || '(No Subject)'}" from Outbox?`,
                              })
                            }
                            className="p-2 text-slate-500 hover:text-red-700 hover:bg-red-50 rounded border border-slate-200"
                            title="Delete from Outbox"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* ==================== TAB 4: SENT MAIL ==================== */}
          {tab === 'sent' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-slate-200 rounded-lg p-3.5">
                <div className="flex flex-wrap items-center gap-2.5">
                  <div className="relative">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                    <input
                      value={sentSearch}
                      onChange={(e) => setSentSearch(e.target.value)}
                      placeholder="Search subject, To, CC, or location..."
                      className={`${inputCls} pl-9 w-64`}
                    />
                  </div>
                  <select
                    value={sentStatus}
                    onChange={(e) => setSentStatus(e.target.value)}
                    className={`${inputCls} w-auto`}
                  >
                    <option value="Sent">Delivered via SMTP ({sentDeliveredCount})</option>
                    <option value="All">All Outgoing ({sentLogs.length})</option>
                    <option value="Logged (SMTP Not Configured)">Pending SMTP</option>
                    <option value="Failed">Failed</option>
                  </select>
                </div>

                <div className="flex items-center gap-2">
                  {visibleSelectedSentIds.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        setDeleteTarget({
                          folder: 'sent',
                          ids: visibleSelectedSentIds,
                          title: `Delete ${visibleSelectedSentIds.length} Sent Email(s)`,
                          subtitle: 'Selected emails will be archived and removed from Sent Mail.',
                        })
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-red-50 text-red-700 hover:bg-red-100 border border-red-200 rounded-md"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Delete Selected ({visibleSelectedSentIds.length})
                    </button>
                  )}
                  <ReportExportMenu
                    label="Export Sent Mail"
                    disabled={filteredSent.length === 0}
                    onExport={handleExportSent}
                  />
                </div>
              </div>

              {filteredSent.length === 0 ? (
                <EmptyState
                  title={sentStatus === 'Sent' ? 'No SMTP-delivered emails yet' : 'No sent emails found'}
                  description={
                    sentStatus === 'Sent' && outboxMessages.length > 0
                      ? `You have ${outboxMessages.length} email(s) waiting in Outbox, or switch filter to "All Outgoing".`
                      : 'Delivered professional emails with To, CC, attachments, and signatures appear here.'
                  }
                />
              ) : (
                <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 border-b border-slate-200 text-xs uppercase tracking-wider text-slate-500">
                      <tr>
                        <th className="px-3 py-3 w-10">
                          <input
                            type="checkbox"
                            checked={
                              filteredSent.length > 0 && filteredSent.every((l) => selectedSentIds.includes(l.id))
                            }
                            onChange={() => toggleSelectAll(filteredSent, selectedSentIds, setSelectedSentIds)}
                            className="rounded border-slate-300 text-[#0B4EA2]"
                            aria-label="Select all sent emails"
                          />
                        </th>
                        <th className="text-left px-4 py-3 font-semibold">Date &amp; Time</th>
                        <th className="text-left px-4 py-3 font-semibold">Sender</th>
                        <th className="text-left px-4 py-3 font-semibold">To / CC</th>
                        <th className="text-left px-4 py-3 font-semibold">Subject &amp; Files</th>
                        <th className="text-left px-4 py-3 font-semibold">Status</th>
                        <th className="text-right px-4 py-3 font-semibold">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {filteredSent.map((log) => {
                        const attCount = log.attachments?.length || (log.attachment_name ? 1 : 0);
                        return (
                          <tr key={log.id} className="hover:bg-slate-50">
                            <td className="px-3 py-3">
                              <input
                                type="checkbox"
                                checked={selectedSentIds.includes(log.id)}
                                onChange={() => toggleSelection(log.id, selectedSentIds, setSelectedSentIds)}
                                className="rounded border-slate-300 text-[#0B4EA2]"
                                aria-label={`Select sent email ${log.subject}`}
                              />
                            </td>
                            <td className="px-4 py-3 text-xs text-slate-600 whitespace-nowrap font-mono">
                              {(log.sent_at || log.created_at).slice(0, 16).replace('T', ' ')}
                            </td>
                            <td className="px-4 py-3">
                              <div className="font-medium text-slate-900">{log.sender_name}</div>
                              <div className="text-xs text-slate-500">
                                {getRoleLabel(log.sender_role)}
                                {log.location_name ? ` · ${log.location_name}` : ''}
                              </div>
                            </td>
                            <td className="px-4 py-3 max-w-xs">
                              <div className="text-xs text-slate-800 truncate" title={log.recipient_emails}>
                                <span className="font-semibold text-slate-500">To:</span> {log.recipient_emails}
                              </div>
                              {log.cc_emails && (
                                <div className="text-xs text-slate-600 truncate mt-0.5" title={log.cc_emails}>
                                  <span className="font-semibold text-slate-500">CC:</span> {log.cc_emails}
                                </div>
                              )}
                            </td>
                            <td className="px-4 py-3 max-w-xs">
                              <div className="font-medium text-slate-900 truncate">
                                {log.subject || <span className="italic text-slate-400 font-normal">(No Subject)</span>}
                              </div>
                              <div className="flex items-center gap-2 mt-0.5 text-xs text-slate-500">
                                {attCount > 0 && (
                                  <span className="inline-flex items-center gap-1 text-[#0B4EA2] font-medium">
                                    <Paperclip className="w-3 h-3" />
                                    {attCount} file{attCount > 1 ? 's' : ''}
                                  </span>
                                )}
                                {log.signature_text && <span>· Signed</span>}
                              </div>
                            </td>
                            <td className="px-4 py-3 whitespace-nowrap">
                              <StatusText
                                status={
                                  log.status === 'Sent'
                                    ? 'Approved'
                                    : log.status === 'Failed'
                                    ? 'Rejected'
                                    : 'Pending'
                                }
                              />
                              <div className="text-[11px] text-slate-500 mt-0.5">{log.status}</div>
                            </td>
                            <td className="px-4 py-3 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => void handleOpenEmail(log, 'sent')}
                                  className="inline-flex items-center gap-1 text-xs font-medium text-[#0B4EA2] hover:underline"
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                  View
                                </button>
                                <button
                                  type="button"
                                  onClick={() => startReplyOrForward(log, 'forward')}
                                  className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 hover:underline"
                                >
                                  <Forward className="w-3.5 h-3.5" />
                                  Fwd
                                </button>
                                {log.status !== 'Sent' && (
                                  <button
                                    type="button"
                                    disabled={retryingId === log.id}
                                    onClick={() => void handleRetryOutbox(log.id)}
                                    className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 hover:underline disabled:opacity-50"
                                  >
                                    <RotateCcw className="w-3.5 h-3.5" />
                                    {retryingId === log.id ? 'Sending...' : 'Resend'}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() =>
                                    setDeleteTarget({
                                      folder: 'sent',
                                      ids: [log.id],
                                      title: 'Delete Sent Email',
                                      subtitle: `Delete "${log.subject || '(No Subject)'}" from Sent Mail?`,
                                    })
                                  }
                                  className="p-1 text-slate-400 hover:text-red-700 hover:bg-red-50 rounded"
                                  title="Delete Sent Email"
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
            </div>
          )}

          {/* ==================== TAB 5: DRAFTS ==================== */}
          {tab === 'drafts' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-slate-200 rounded-lg p-3.5">
                <div className="flex flex-wrap items-center gap-2.5">
                  {filteredDrafts.length > 0 && (
                    <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 cursor-pointer pr-1">
                      <input
                        type="checkbox"
                        checked={
                          filteredDrafts.length > 0 && filteredDrafts.every((d) => selectedDraftIds.includes(d.id))
                        }
                        onChange={() => toggleSelectAll(filteredDrafts, selectedDraftIds, setSelectedDraftIds)}
                        className="rounded border-slate-300 text-[#0B4EA2]"
                      />
                      All
                    </label>
                  )}
                  <div className="relative">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                    <input
                      value={draftSearch}
                      onChange={(e) => setDraftSearch(e.target.value)}
                      placeholder="Search saved drafts..."
                      className={`${inputCls} pl-9 w-64`}
                    />
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {visibleSelectedDraftIds.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        setDeleteTarget({
                          folder: 'drafts',
                          ids: visibleSelectedDraftIds,
                          title: `Delete ${visibleSelectedDraftIds.length} Draft(s)`,
                          subtitle: 'Selected drafts will be removed from your Drafts folder.',
                        })
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-red-50 text-red-700 hover:bg-red-100 border border-red-200 rounded-md"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Delete Selected ({visibleSelectedDraftIds.length})
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      resetComposeForm();
                      setTab('compose');
                    }}
                    className={primaryBtnCls}
                  >
                    <FileEdit className="w-4 h-4" />
                    New Draft
                  </button>
                </div>
              </div>

              {filteredDrafts.length === 0 ? (
                <EmptyState
                  title="No saved drafts"
                  description='Click "Save Draft" in Compose anytime to store unfinished emails along with To, CC, signature, and uploaded files.'
                />
              ) : (
                <div className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-200">
                  {filteredDrafts.map((draft) => {
                    const attCount = draft.attachments?.length || (draft.attachment_name ? 1 : 0);
                    return (
                      <div
                        key={draft.id}
                        className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50 transition"
                      >
                        <div className="flex items-start gap-3 flex-1 min-w-0">
                          <input
                            type="checkbox"
                            checked={selectedDraftIds.includes(draft.id)}
                            onChange={() => toggleSelection(draft.id, selectedDraftIds, setSelectedDraftIds)}
                            className="mt-1 rounded border-slate-300 text-[#0B4EA2]"
                            aria-label={`Select draft ${draft.subject || draft.id}`}
                          />
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-[11px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">
                                Draft #{draft.id}
                              </span>
                              <span className="text-sm font-semibold text-slate-900 truncate">
                                {draft.subject || '(No Subject)'}
                              </span>
                              {attCount > 0 && (
                                <span className="inline-flex items-center gap-1 text-xs font-medium text-[#0B4EA2]">
                                  <Paperclip className="w-3 h-3" />
                                  {attCount} file{attCount > 1 ? 's' : ''}
                                </span>
                              )}
                            </div>
                            <div className="text-xs text-slate-600 truncate">
                              <span className="font-semibold text-slate-500">To:</span>{' '}
                              {draft.recipient_emails || 'No recipients selected yet'}
                              {draft.cc_emails ? ` · CC: ${draft.cc_emails}` : ''}
                            </div>
                            {draft.body && <div className="text-xs text-slate-500 truncate">{draft.body}</div>}
                          </div>
                        </div>

                        <div className="flex items-center gap-2.5 shrink-0 pl-7 sm:pl-0">
                          <span className="text-xs text-slate-500 font-mono whitespace-nowrap">
                            Saved {(draft.updated_at || draft.created_at).slice(0, 16).replace('T', ' ')}
                          </span>
                          <button
                            type="button"
                            onClick={() => loadRecordIntoCompose(draft, true)}
                            className={primaryBtnCls}
                          >
                            <FileEdit className="w-3.5 h-3.5" />
                            Resume
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setDeleteTarget({
                                folder: 'drafts',
                                ids: [draft.id],
                                title: 'Delete Saved Draft',
                                subtitle: `Discard "${draft.subject || '(No Subject)'}" from Drafts?`,
                              })
                            }
                            className="p-2 text-slate-500 hover:text-red-700 hover:bg-red-50 rounded border border-slate-200"
                            title="Delete Draft"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* ==================== TAB 6: SAVED MAIL IDS (ADDRESS BOOK — SINGLE & BULK) ==================== */}
          {tab === 'contacts' && (
            <div className="space-y-5">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                {/* Bulk Save Many Email IDs */}
                <form
                  onSubmit={handleSaveBulkContacts}
                  className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-5 space-y-4"
                >
                  <div className="pb-3 border-b border-slate-200">
                    <h3 className="text-sm font-semibold text-slate-900">Save Many Email IDs at Once (Bulk Save)</h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Paste or type multiple email addresses separated by commas, semicolons, or new lines. You can also include names like{' '}
                      <span className="font-mono text-slate-700">Rajesh Sharma &lt;rajesh@iocl.in&gt;</span>.
                    </p>
                  </div>

                  <div>
                    <label className={labelCls}>Email IDs List *</label>
                    <textarea
                      rows={5}
                      value={bulkEmailsText}
                      onChange={(e) => setBulkEmailsText(e.target.value)}
                      placeholder={`client1@company.com\nRajesh Sharma <rajesh@iocl.in>\naccounts@vendor.com, hr@site.in`}
                      className={`${inputCls} font-mono text-xs`}
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className={labelCls}>Group / Category</label>
                      <select
                        value={bulkGroup}
                        onChange={(e) => setBulkGroup(e.target.value)}
                        className={inputCls}
                      >
                        {availableContactGroups.map((g) => (
                          <option key={g} value={g}>
                            {g}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className={labelCls}>Company / Organization (Optional)</label>
                      <input
                        value={bulkOrg}
                        onChange={(e) => setBulkOrg(e.target.value)}
                        placeholder="e.g., IOCL Depot / Contractor Office"
                        className={inputCls}
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200">
                    <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={bulkShared}
                        onChange={(e) => setBulkShared(e.target.checked)}
                        className="rounded border-slate-300 text-[#0B4EA2]"
                      />
                      Share with Admin &amp; Staff / HR team
                    </label>
                    <button type="submit" disabled={savingBulkContacts} className={primaryBtnCls}>
                      <UserPlus className="w-4 h-4" />
                      {savingBulkContacts ? 'Saving...' : 'Save All Email IDs'}
                    </button>
                  </div>
                </form>

                {/* Add / Edit Single Contact */}
                <form
                  ref={contactFormRef}
                  onSubmit={handleSaveSingleContact}
                  className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5 space-y-3.5"
                >
                  <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900">
                        {editingContactId ? 'Edit Saved Email ID' : 'Add Single Email ID'}
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Store individual contact details with name, company &amp; notes.
                      </p>
                    </div>
                    {editingContactId && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingContactId(null);
                          setSingleContactForm({
                            name: '',
                            email: '',
                            organization: '',
                            group_label: 'General',
                            notes: '',
                            is_shared: true,
                          });
                        }}
                        className="text-xs text-slate-500 hover:text-slate-900 underline"
                      >
                        Cancel Edit
                      </button>
                    )}
                  </div>

                  <div>
                    <label className={labelCls}>Email Address *</label>
                    <input
                      type="email"
                      required
                      value={singleContactForm.email}
                      onChange={(e) => setSingleContactForm({ ...singleContactForm, email: e.target.value })}
                      placeholder="name@company.com"
                      className={inputCls}
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className={labelCls}>Contact Name</label>
                      <input
                        value={singleContactForm.name}
                        onChange={(e) => setSingleContactForm({ ...singleContactForm, name: e.target.value })}
                        placeholder="e.g., Rajesh Sharma"
                        className={inputCls}
                      />
                    </div>
                    <div>
                      <label className={labelCls}>Group</label>
                      <select
                        value={singleContactForm.group_label}
                        onChange={(e) => setSingleContactForm({ ...singleContactForm, group_label: e.target.value })}
                        className={inputCls}
                      >
                        {availableContactGroups.map((g) => (
                          <option key={g} value={g}>
                            {g}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className={labelCls}>Company / Organization</label>
                    <input
                      value={singleContactForm.organization}
                      onChange={(e) => setSingleContactForm({ ...singleContactForm, organization: e.target.value })}
                      placeholder="Optional"
                      className={inputCls}
                    />
                  </div>

                  <div>
                    <label className={labelCls}>Notes (Optional)</label>
                    <input
                      value={singleContactForm.notes}
                      onChange={(e) => setSingleContactForm({ ...singleContactForm, notes: e.target.value })}
                      placeholder="e.g., Billing officer / Site HR"
                      className={inputCls}
                    />
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-200">
                    <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={singleContactForm.is_shared}
                        onChange={(e) => setSingleContactForm({ ...singleContactForm, is_shared: e.target.checked })}
                        className="rounded border-slate-300 text-[#0B4EA2]"
                      />
                      Shared
                    </label>
                    <button type="submit" disabled={savingContact} className={primaryBtnCls}>
                      <CheckCircle2 className="w-4 h-4" />
                      {savingContact ? 'Saving...' : editingContactId ? 'Update Contact' : 'Save Email ID'}
                    </button>
                  </div>
                </form>
              </div>

              {/* Saved Email IDs Directory List */}
              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="p-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <div className="relative">
                      <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                      <input
                        value={contactSearch}
                        onChange={(e) => setContactSearch(e.target.value)}
                        placeholder="Search saved email, name, company..."
                        className={`${inputCls} pl-9 w-64`}
                      />
                    </div>
                    <select
                      value={contactGroupFilter}
                      onChange={(e) => setContactGroupFilter(e.target.value)}
                      className={`${inputCls} w-auto`}
                    >
                      <option value="All">All Groups ({savedContacts.length})</option>
                      {availableContactGroups.map((g) => (
                        <option key={g} value={g}>
                          {g}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="text-xs text-slate-500">
                    Showing <strong className="text-slate-800">{filteredContactsTab.length}</strong> saved email ID(s)
                  </div>
                </div>

                {filteredContactsTab.length === 0 ? (
                  <div className="p-8">
                    <EmptyState
                      title="No saved email IDs yet"
                      description="Use the Bulk Save box or Single Email form above to store frequently used email addresses for one-click To / CC selection."
                    />
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead className="bg-slate-50 border-b border-slate-200 text-xs uppercase tracking-wider text-slate-500">
                        <tr>
                          <th className="text-left px-4 py-3 font-semibold">Name &amp; Email ID</th>
                          <th className="text-left px-4 py-3 font-semibold">Group</th>
                          <th className="text-left px-4 py-3 font-semibold">Company / Notes</th>
                          <th className="text-right px-4 py-3 font-semibold">Quick Use &amp; Manage</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {filteredContactsTab.map((c) => {
                          const canModify = isAdmin || c.created_by === user.id;
                          const em = c.email.trim().toLowerCase();
                          const inTo = customToList.includes(em);
                          const inCc = customCcList.includes(em);
                          return (
                            <tr key={c.id} className="hover:bg-slate-50">
                              <td className="px-4 py-3">
                                <div className="font-medium text-slate-900">{c.name || '—'}</div>
                                <div className="text-xs font-mono text-[#0B4EA2]">{c.email}</div>
                              </td>
                              <td className="px-4 py-3 whitespace-nowrap">
                                <span className="text-xs font-medium px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200">
                                  {c.group_label || 'General'}
                                </span>
                                {c.is_shared ? (
                                  <span className="ml-1.5 text-[11px] text-slate-500">Shared</span>
                                ) : (
                                  <span className="ml-1.5 text-[11px] text-amber-700">Private</span>
                                )}
                              </td>
                              <td className="px-4 py-3 text-xs text-slate-600 max-w-xs">
                                {c.organization && <div className="font-medium text-slate-800">{c.organization}</div>}
                                {c.notes && <div className="text-slate-500 truncate">{c.notes}</div>}
                                {!c.organization && !c.notes && <span className="text-slate-400">—</span>}
                              </td>
                              <td className="px-4 py-3 text-right whitespace-nowrap">
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (!inTo) toggleSavedContactEmail(c.email, 'to');
                                      setComposePickerMode('contacts');
                                      setTab('compose');
                                    }}
                                    className={`px-2.5 py-1 text-xs font-semibold rounded border transition ${
                                      inTo
                                        ? 'bg-[#0B4EA2] text-white border-[#0B4EA2]'
                                        : 'bg-white text-[#0B4EA2] border-[#0B4EA2]/40 hover:bg-blue-50'
                                    }`}
                                    title="Add to To and open Compose"
                                  >
                                    {inTo ? 'In To' : '+ To'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (!inCc) toggleSavedContactEmail(c.email, 'cc');
                                      setComposePickerMode('contacts');
                                      setTab('compose');
                                    }}
                                    className={`px-2.5 py-1 text-xs font-semibold rounded border transition ${
                                      inCc
                                        ? 'bg-slate-800 text-white border-slate-800'
                                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                                    }`}
                                    title="Add to CC and open Compose"
                                  >
                                    {inCc ? 'In CC' : '+ CC'}
                                  </button>
                                  {canModify && (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setEditingContactId(c.id);
                                          setSingleContactForm({
                                            name: c.name || '',
                                            email: c.email,
                                            organization: c.organization || '',
                                            group_label: c.group_label || 'General',
                                            notes: c.notes || '',
                                            is_shared: Boolean(c.is_shared),
                                          });
                                          contactFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                                        }}
                                        className="p-1.5 text-slate-500 hover:text-[#0B4EA2] hover:bg-slate-100 rounded"
                                        title="Edit Contact"
                                      >
                                        <Pencil className="w-3.5 h-3.5" />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setContactDeleteTarget(c)}
                                        className="p-1.5 text-slate-500 hover:text-red-700 hover:bg-red-50 rounded"
                                        title="Delete Contact"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                    </>
                                  )}
                                </div>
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
          )}

          {/* ==================== TAB 7: SIGNATURE ==================== */}
          {tab === 'signature' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              <form
                onSubmit={handleSaveSignature}
                className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-5 space-y-4"
              >
                <div className="pb-3 border-b border-slate-200">
                  <h3 className="text-sm font-semibold text-slate-900">Personal Email Signature</h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Saved separately for your account ({user.full_name}). Automatically formatted in your professional outgoing emails.
                  </p>
                </div>

                <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-900 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={sigDraftEnabled}
                    onChange={(e) => setSigDraftEnabled(e.target.checked)}
                    className="rounded border-slate-300 text-[#0B4EA2]"
                  />
                  Automatically include my signature in new emails
                </label>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className={labelCls}>Signature Text</label>
                    <span className="text-xs text-slate-400">{sigDraftText.length} / 1500</span>
                  </div>
                  <textarea
                    rows={7}
                    maxLength={1500}
                    value={sigDraftText}
                    onChange={(e) => setSigDraftText(e.target.value)}
                    placeholder={`Best regards,\n${user.full_name}\n${getRoleLabel(user.role)} | ${companyName}\n${user.email || ''}`}
                    className={inputCls}
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-200">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setSigDraftText(defaultSignature)}
                      className={secondaryBtnCls}
                    >
                      Use Default Template
                    </button>
                    {sigDraftText && (
                      <button
                        type="button"
                        onClick={() => setSigDraftText('')}
                        className="text-xs font-medium text-slate-600 hover:text-red-700 px-2 py-1"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  <button type="submit" disabled={savingSignature} className={primaryBtnCls}>
                    <CheckCircle2 className="w-4 h-4" />
                    {savingSignature ? 'Saving...' : 'Save Signature'}
                  </button>
                </div>
              </form>

              <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5 space-y-3">
                <div className="pb-3 border-b border-slate-200">
                  <h3 className="text-sm font-semibold text-slate-900">Executive Letterhead Preview</h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Preview of how your signature renders inside outgoing professional emails.
                  </p>
                </div>

                <div className="border border-slate-200 rounded-md overflow-hidden text-xs">
                  <div className="h-1 bg-[#0B4EA2]" />
                  <div className="px-4 py-3 border-b border-slate-200 bg-white">
                    <div className="font-bold text-slate-900 text-sm">{companyName}</div>
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-[#0B4EA2] mt-0.5">
                      Official Business &amp; Operations Communication
                    </div>
                  </div>
                  <div className="p-4 space-y-3 bg-white">
                    <div className="text-slate-600 leading-relaxed">
                      Dear Sir / Madam,<br />
                      Please find enclosed the latest site progress report and compliance documents for your review.
                    </div>
                    {sigDraftEnabled && sigDraftText.trim() ? (
                      <div className="border-l-2 border-[#0B4EA2] pl-3 py-0.5 text-slate-700 whitespace-pre-wrap leading-relaxed">
                        {sigDraftText.trim()}
                      </div>
                    ) : (
                      <div className="pt-2 border-t border-dashed border-slate-200 text-slate-400 italic">
                        Signature is currently turned off or empty.
                      </div>
                    )}
                  </div>
                </div>

                {savedSignature.updated_at && (
                  <div className="text-xs text-slate-500">
                    Last saved: <span className="font-mono">{savedSignature.updated_at}</span>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ==================== TAB 7: SMTP SETTINGS (ADMIN ONLY) ==================== */}
          {tab === 'settings' && isAdmin && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              <form
                onSubmit={handleSaveSettings}
                className="lg:col-span-8 bg-white border border-slate-200 rounded-lg p-5 space-y-4"
              >
                <div className="pb-3 border-b border-slate-200">
                  <h3 className="text-sm font-semibold text-slate-900">SMTP Mail Server Configuration</h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Connect Gmail (App Password), Outlook/Office 365, Zoho, Hostinger, or your company SMTP relay.
                    Passwords are encrypted at rest with AES-256-GCM.
                  </p>
                </div>

                {smtpMeta.using_env && (
                  <InlineAlert
                    type="info"
                    message="Environment SMTP variables (SMTP_HOST, SMTP_USER, SMTP_PASS) are active on the server and take precedence over UI settings."
                  />
                )}

                {smtpMeta.password_needs_reentry && !smtpMeta.using_env && (
                  <InlineAlert
                    type="error"
                    message="Your saved SMTP password needs to be re-entered once and saved so live Gmail / SMTP sending works cleanly."
                  />
                )}

                <div className="bg-slate-50 border border-slate-200 rounded-md p-3 space-y-2">
                  <div className="text-xs font-semibold text-slate-700">Quick Provider Presets (Auto-fills Host, Port &amp; SSL)</div>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => applySmtpPreset('gmail_ssl')}
                      className="px-2.5 py-1 text-xs font-medium bg-white hover:bg-blue-50 hover:border-[#0B4EA2] text-slate-800 rounded border border-slate-200 transition"
                    >
                      Gmail (App Password · Port 465)
                    </button>
                    <button
                      type="button"
                      onClick={() => applySmtpPreset('gmail_tls')}
                      className="px-2.5 py-1 text-xs font-medium bg-white hover:bg-blue-50 hover:border-[#0B4EA2] text-slate-800 rounded border border-slate-200 transition"
                    >
                      Gmail (STARTTLS · Port 587)
                    </button>
                    <button
                      type="button"
                      onClick={() => applySmtpPreset('outlook')}
                      className="px-2.5 py-1 text-xs font-medium bg-white hover:bg-blue-50 hover:border-[#0B4EA2] text-slate-800 rounded border border-slate-200 transition"
                    >
                      Outlook / Office 365
                    </button>
                    <button
                      type="button"
                      onClick={() => applySmtpPreset('zoho')}
                      className="px-2.5 py-1 text-xs font-medium bg-white hover:bg-blue-50 hover:border-[#0B4EA2] text-slate-800 rounded border border-slate-200 transition"
                    >
                      Zoho Mail India
                    </button>
                    <button
                      type="button"
                      onClick={() => applySmtpPreset('hostinger')}
                      className="px-2.5 py-1 text-xs font-medium bg-white hover:bg-blue-50 hover:border-[#0B4EA2] text-slate-800 rounded border border-slate-200 transition"
                    >
                      Hostinger
                    </button>
                    <button
                      type="button"
                      onClick={() => applySmtpPreset('custom')}
                      className="px-2.5 py-1 text-xs font-medium bg-white hover:bg-slate-100 text-slate-600 rounded border border-slate-200 transition"
                    >
                      Custom SMTP
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="sm:col-span-2">
                    <label className={labelCls}>SMTP Host</label>
                    <input
                      value={smtpForm.smtp_host}
                      onChange={(e) => setSmtpForm({ ...smtpForm, smtp_host: e.target.value })}
                      placeholder="smtp.gmail.com"
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>SMTP Port</label>
                    <input
                      type="number"
                      min={1}
                      max={65535}
                      value={smtpForm.smtp_port}
                      onChange={(e) => {
                        const portVal = e.target.value;
                        setSmtpForm({
                          ...smtpForm,
                          smtp_port: portVal,
                          smtp_secure: Number(portVal) === 465 ? true : Number(portVal) === 587 ? false : smtpForm.smtp_secure,
                        });
                      }}
                      placeholder="465 or 587"
                      className={inputCls}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className={labelCls}>SMTP Username / Gmail Address</label>
                    <input
                      value={smtpForm.smtp_user}
                      onChange={(e) => {
                        const val = e.target.value;
                        setSmtpForm((f) => ({
                          ...f,
                          smtp_user: val,
                          from_email: !f.from_email || f.from_email === f.smtp_user ? val : f.from_email,
                        }));
                      }}
                      placeholder="yourmail@gmail.com"
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>
                      SMTP Password / Gmail 16-Char App Password{' '}
                      {smtpMeta.has_password ? '(Saved · leave blank to keep)' : ''}
                    </label>
                    <div className="relative">
                      <input
                        type={showSmtpPass ? 'text' : 'password'}
                        value={smtpForm.smtp_password}
                        onChange={(e) => setSmtpForm({ ...smtpForm, smtp_password: e.target.value })}
                        placeholder={
                          smtpMeta.has_password
                            ? '•••••••••••• (leave blank to keep existing)'
                            : 'e.g. abcd efgh ijkl mnop (spaces auto-cleaned)'
                        }
                        className={`${inputCls} pr-9`}
                      />
                      <button
                        type="button"
                        onClick={() => setShowSmtpPass((v) => !v)}
                        className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-700"
                        title={showSmtpPass ? 'Hide password' : 'Show password'}
                      >
                        {showSmtpPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label className={labelCls}>From Display Name</label>
                    <input
                      value={smtpForm.from_name}
                      onChange={(e) => setSmtpForm({ ...smtpForm, from_name: e.target.value })}
                      placeholder="M/s Gulshan Kumar"
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>From Email Address</label>
                    <input
                      type="email"
                      value={smtpForm.from_email}
                      onChange={(e) => setSmtpForm({ ...smtpForm, from_email: e.target.value })}
                      placeholder="yourmail@gmail.com"
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Reply-To Email (Optional)</label>
                    <input
                      type="email"
                      value={smtpForm.reply_to}
                      onChange={(e) => setSmtpForm({ ...smtpForm, reply_to: e.target.value })}
                      placeholder="office@company.com"
                      className={inputCls}
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-6 pt-1">
                  <label className="inline-flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={smtpForm.smtp_secure}
                      onChange={(e) => setSmtpForm({ ...smtpForm, smtp_secure: e.target.checked })}
                      className="rounded border-slate-300 text-[#0B4EA2]"
                    />
                    Use Direct SSL/TLS (auto ON for Port 465; OFF for STARTTLS Port 587)
                  </label>
                  <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-900 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={smtpForm.is_enabled}
                      onChange={(e) => setSmtpForm({ ...smtpForm, is_enabled: e.target.checked })}
                      className="rounded border-slate-300 text-[#0B4EA2]"
                    />
                    Enable Live SMTP Email Delivery
                  </label>
                </div>

                <div className="flex items-center justify-between gap-3 pt-3 border-t border-slate-200">
                  <div className="text-xs text-slate-500">
                    {smtpMeta.updated_at ? `Last updated: ${smtpMeta.updated_at}` : 'Not saved yet'}
                  </div>
                  <button type="submit" disabled={savingSettings} className={primaryBtnCls}>
                    <CheckCircle2 className="w-4 h-4" />
                    {savingSettings ? 'Saving...' : 'Save Email Settings'}
                  </button>
                </div>
              </form>

              <div className="lg:col-span-4 space-y-4">
                <form
                  onSubmit={handleTestSmtp}
                  className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
                >
                  <div className="pb-3 border-b border-slate-200">
                    <h3 className="text-sm font-semibold text-slate-900">Verify SMTP Connection</h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Save your settings first, then send a live test email to confirm inbox delivery.
                    </p>
                  </div>

                  <div>
                    <label className={labelCls}>Test Recipient Email</label>
                    <input
                      type="email"
                      required
                      value={testEmail}
                      onChange={(e) => setTestEmail(e.target.value)}
                      placeholder="yourmail@gmail.com"
                      className={inputCls}
                    />
                  </div>

                  <button type="submit" disabled={testingSmtp} className={`${secondaryBtnCls} w-full justify-center`}>
                    <Mail className="w-4 h-4 text-[#0B4EA2]" />
                    {testingSmtp ? 'Testing Connection...' : 'Send Test Email'}
                  </button>
                </form>

                <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-2 text-xs text-slate-700">
                  <div className="font-semibold text-slate-900">Gmail Setup Checklist</div>
                  <ol className="list-decimal pl-4 space-y-1.5 leading-relaxed">
                    <li>
                      Click <strong>Gmail (App Password · Port 465)</strong> preset above.
                    </li>
                    <li>
                      Enter your full Gmail address in <strong>SMTP Username</strong> &amp; <strong>From Email</strong>.
                    </li>
                    <li>
                      Open <strong>Google Account → Security → 2-Step Verification → App passwords</strong>, create a
                      16-letter App Password, paste it in <strong>SMTP Password</strong>, check{' '}
                      <strong>Enable Live SMTP</strong>, and click <strong>Save Email Settings</strong>.
                    </li>
                  </ol>
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {/* Professional Email Preview Modal (Before Sending) */}
      <Modal
        open={showPreviewModal}
        title="Professional Email Preview"
        subtitle="Exact corporate letterhead layout delivered to recipients"
        onClose={() => setShowPreviewModal(false)}
        maxWidth="max-w-2xl"
      >
        <div className="space-y-4">
          <div className="border border-slate-300 rounded-lg overflow-hidden bg-white shadow-sm">
            <div className="h-1.5 bg-[#0B4EA2]" />
            <div className="px-6 py-4 border-b border-slate-200 flex items-start justify-between gap-4">
              <div>
                <div className="text-base font-bold text-slate-900">{companyName}</div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[#0B4EA2] mt-0.5">
                  Official Business &amp; Operations Communication
                </div>
                {companyAddress && <div className="text-[11px] text-slate-500 mt-1">{companyAddress}</div>}
              </div>
              <div className="text-right shrink-0">
                <span className="inline-block text-[11px] font-mono font-semibold bg-slate-100 border border-slate-300 text-slate-700 px-2 py-0.5 rounded">
                  REF: {editingDraftId ? `SL-MAIL-${String(editingDraftId).padStart(4, '0')}` : 'SL-PREVIEW'}
                </span>
                <div className="text-[11px] text-slate-500 mt-1">{TODAY_ISO()}</div>
              </div>
            </div>

            <div className="px-6 py-3.5 bg-slate-50 border-b border-slate-200 space-y-1.5 text-xs">
              {subject.trim() ? (
                <div className="text-sm font-bold text-slate-900">{subject.trim()}</div>
              ) : (
                <div className="text-xs italic text-slate-400">(No Subject — sending without subject)</div>
              )}
              <div className="text-slate-600">
                <strong className="text-slate-500">From:</strong> {user.full_name} ({getRoleLabel(user.role)})
                {user.email ? ` <${user.email}>` : ''}
              </div>
              <div className="text-slate-600 break-all">
                <strong className="text-slate-500">To:</strong>{' '}
                {previewToDisplay.length > 0 ? previewToDisplay.join(', ') : '(Select To recipients)'}
              </div>
              {previewCcDisplay.length > 0 && (
                <div className="text-slate-600 break-all">
                  <strong className="text-slate-500">CC:</strong> {previewCcDisplay.join(', ')}
                </div>
              )}
            </div>

            <div className="px-6 py-5 text-sm text-slate-800 whitespace-pre-wrap leading-relaxed">
              {body.trim() ||
                (totalAttachmentCount > 0
                  ? 'Please find the enclosed document(s) for your reference.'
                  : '(Message body preview)')}
            </div>

            {(existingAttachments.length > 0 || newFiles.length > 0) && (
              <div className="px-6 pb-4">
                <div className="bg-slate-50 border border-slate-200 rounded-md p-3 text-xs space-y-1">
                  <div className="font-semibold uppercase tracking-wider text-slate-500 text-[10px]">
                    Enclosed Documents ({totalAttachmentCount})
                  </div>
                  {existingAttachments.map((a) => (
                    <div key={a.file_id} className="font-mono text-slate-700">
                      • {a.filename} ({formatFileSize(a.size_bytes)})
                    </div>
                  ))}
                  {newFiles.map((f, idx) => (
                    <div key={`${f.name}-${idx}`} className="font-mono text-slate-700">
                      • {f.name} ({formatFileSize(f.size)})
                    </div>
                  ))}
                </div>
              </div>
            )}

            {includeSignature && activeComposeSignature.trim() && (
              <div className="px-6 pb-5">
                <div className="border-l-2 border-[#0B4EA2] pl-3 text-xs text-slate-700 whitespace-pre-wrap leading-relaxed">
                  {activeComposeSignature.trim()}
                </div>
              </div>
            )}

            <div className="px-6 py-3 bg-slate-50 border-t border-slate-200 text-[11px] text-slate-500 leading-relaxed">
              <div className="font-semibold text-slate-700">{companyName}</div>
              <div>
                This communication and any accompanying documents are confidential and intended solely for the designated recipient(s).
              </div>
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShowPreviewModal(false)} className={secondaryBtnCls}>
              Close Preview
            </button>
          </div>
        </div>
      </Modal>

      {/* Email Detail Inspection Modal (Inbox, Outbox & Sent Mail) */}
      <Modal
        open={Boolean(viewingEmail)}
        title={viewingEmail?.row.subject || '(No Subject)'}
        subtitle={
          viewingEmail
            ? `From ${viewingEmail.row.sender_name} (${getRoleLabel(viewingEmail.row.sender_role)})${
                viewingEmail.row.sender_email ? ` <${viewingEmail.row.sender_email}>` : ''
              } · ${viewingEmail.row.sent_at || viewingEmail.row.created_at}`
            : undefined
        }
        onClose={() => setViewingEmail(null)}
        maxWidth="max-w-2xl"
      >
        {viewingEmail && (
          <div className="space-y-4 text-sm">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3.5 bg-slate-50 border border-slate-200 rounded-md text-xs">
              <div>
                <div className="text-slate-500">Status</div>
                <div className="font-semibold text-slate-900 mt-0.5">{viewingEmail.row.status}</div>
              </div>
              <div>
                <div className="text-slate-500">Location / Scope</div>
                <div className="font-medium text-slate-900 mt-0.5">
                  {viewingEmail.row.location_name || viewingEmail.row.recipient_scope || 'General'}
                </div>
              </div>
              <div className="sm:col-span-2">
                <div className="text-slate-500">To</div>
                <div className="font-mono text-slate-800 mt-0.5 break-all">
                  {viewingEmail.row.recipient_names || viewingEmail.row.recipient_emails}
                </div>
              </div>
              {viewingEmail.row.cc_emails && (
                <div className="sm:col-span-2">
                  <div className="text-slate-500">CC</div>
                  <div className="font-mono text-slate-800 mt-0.5 break-all">
                    {viewingEmail.row.cc_names || viewingEmail.row.cc_emails}
                  </div>
                </div>
              )}
              {viewingEmail.row.error_message && (
                <div className="sm:col-span-2">
                  <div className="text-red-700 font-medium">Delivery Note / Error</div>
                  <div className="text-red-700 mt-0.5">{viewingEmail.row.error_message}</div>
                </div>
              )}
            </div>

            {/* Downloadable Multi-Attachments Section */}
            {((viewingEmail.row.attachments && viewingEmail.row.attachments.length > 0) ||
              viewingEmail.row.attachment_name) && (
              <div className="space-y-1.5">
                <div className="text-xs font-medium text-slate-500">
                  Attached Files ({viewingEmail.row.attachments?.length || 1})
                </div>
                {viewingEmail.row.attachments && viewingEmail.row.attachments.length > 0 ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {viewingEmail.row.attachments.map((att) => (
                      <button
                        key={att.file_id}
                        type="button"
                        onClick={() => void handleDownloadAttachment(att)}
                        className="flex items-center justify-between gap-2 px-3 py-2 bg-slate-50 hover:bg-blue-50 border border-slate-200 hover:border-[#0B4EA2]/40 rounded-md text-xs text-left transition"
                      >
                        <span className="inline-flex items-center gap-2 min-w-0">
                          <FileText className="w-4 h-4 text-[#0B4EA2] shrink-0" />
                          <span className="truncate font-medium text-slate-900">{att.filename}</span>
                        </span>
                        <span className="inline-flex items-center gap-1 text-[#0B4EA2] font-semibold shrink-0">
                          <span className="text-[11px] text-slate-500 font-normal">
                            {formatFileSize(att.size_bytes)}
                          </span>
                          <Download className="w-3.5 h-3.5" />
                        </span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded px-3 py-2 inline-flex items-center gap-1.5">
                    <Paperclip className="w-3.5 h-3.5 text-[#0B4EA2]" />
                    {viewingEmail.row.attachment_name}
                  </div>
                )}
              </div>
            )}

            <div>
              <div className="text-xs font-medium text-slate-500 mb-1.5">Message</div>
              <div className="p-4 bg-white border border-slate-200 rounded-md whitespace-pre-wrap text-slate-800 leading-relaxed">
                {viewingEmail.row.body || (
                  <span className="italic text-slate-400">No text body (files attached).</span>
                )}
                {viewingEmail.row.signature_text && (
                  <div className="mt-4 pt-3 border-l-2 border-[#0B4EA2] pl-3 text-xs text-slate-600 whitespace-pre-wrap">
                    {viewingEmail.row.signature_text}
                  </div>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-200">
              <div className="flex flex-wrap items-center gap-2">
                {viewingEmail.source === 'inbox' && (
                  <>
                    <button
                      type="button"
                      onClick={() => startReplyOrForward(viewingEmail.row, 'reply')}
                      className={secondaryBtnCls}
                    >
                      <Reply className="w-4 h-4" />
                      Reply
                    </button>
                    <button
                      type="button"
                      onClick={() => startReplyOrForward(viewingEmail.row, 'replyAll')}
                      className={secondaryBtnCls}
                    >
                      <ReplyAll className="w-4 h-4" />
                      Reply All
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => startReplyOrForward(viewingEmail.row, 'forward')}
                  className={secondaryBtnCls}
                >
                  <Forward className="w-4 h-4" />
                  Forward
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setDeleteTarget({
                      folder: viewingEmail.source,
                      ids: [viewingEmail.row.id],
                      title: `Delete from ${
                        viewingEmail.source === 'inbox'
                          ? 'Inbox'
                          : viewingEmail.source === 'outbox'
                          ? 'Outbox'
                          : 'Sent Mail'
                      }`,
                      subtitle: `Remove "${viewingEmail.row.subject || '(No Subject)'}"?`,
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 rounded-md"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Delete
                </button>
              </div>

              <div className="flex items-center gap-2">
                {viewingEmail.source !== 'inbox' && viewingEmail.row.status !== 'Sent' && (
                  <button
                    type="button"
                    disabled={retryingId === viewingEmail.row.id}
                    onClick={() => void handleRetryOutbox(viewingEmail.row.id)}
                    className={primaryBtnCls}
                  >
                    <RotateCcw className="w-4 h-4" />
                    Send Now via SMTP
                  </button>
                )}
                <button type="button" onClick={() => setViewingEmail(null)} className={secondaryBtnCls}>
                  Close
                </button>
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* Unified Delete Confirmation Modal (Inbox, Outbox, Sent Mail, Drafts) */}
      <Modal
        open={Boolean(deleteTarget)}
        title={deleteTarget?.title || 'Confirm Delete'}
        subtitle={deleteTarget?.subtitle}
        onClose={() => setDeleteTarget(null)}
        maxWidth="max-w-md"
      >
        {deleteTarget && (
          <div className="space-y-4 text-sm">
            <p className="text-xs text-slate-600 leading-relaxed">
              {deleteTarget.folder === 'inbox'
                ? 'This removes the selected email(s) from your personal Inbox. The sender copy and audit trail remain intact.'
                : 'This moves the selected email(s) out of your folder while preserving administrative audit records.'}
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                disabled={deletingBusy}
                className={secondaryBtnCls}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingBusy}
                onClick={() => void handleConfirmDelete()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium bg-red-600 hover:bg-red-700 text-white rounded-md disabled:opacity-50"
              >
                <Trash2 className="w-4 h-4" />
                {deletingBusy ? 'Deleting...' : 'Confirm Delete'}
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Delete Saved Email Contact Confirmation Modal */}
      <Modal
        open={Boolean(contactDeleteTarget)}
        title="Remove Saved Email ID"
        subtitle={
          contactDeleteTarget
            ? `${contactDeleteTarget.name ? `${contactDeleteTarget.name} · ` : ''}${contactDeleteTarget.email}`
            : undefined
        }
        onClose={() => setContactDeleteTarget(null)}
        maxWidth="max-w-md"
      >
        {contactDeleteTarget && (
          <div className="space-y-4 text-sm">
            <p className="text-xs text-slate-600 leading-relaxed">
              This removes the address from Saved Mail IDs. Previous sent emails and inbox records are not affected.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setContactDeleteTarget(null)}
                disabled={deletingContactBusy}
                className={secondaryBtnCls}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingContactBusy}
                onClick={() => void handleConfirmDeleteContact()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium bg-red-600 hover:bg-red-700 text-white rounded-md disabled:opacity-50"
              >
                <Trash2 className="w-4 h-4" />
                {deletingContactBusy ? 'Removing...' : 'Remove Email ID'}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
