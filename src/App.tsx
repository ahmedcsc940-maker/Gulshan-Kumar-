import React, { Suspense, useEffect, useState } from 'react';
import {
  LayoutDashboard,
  MapPin,
  FileSignature,
  Paintbrush,
  Layers,
  Users,
  CalendarCheck,
  CalendarOff,
  Wallet,
  Home,
  Package,
  Receipt,
  Landmark,
  FileSpreadsheet,
  FolderCheck,
  IdCard,
  BarChart3,
  Bell,
  Shield,
  Database,
  LogOut,
  KeyRound,
  Menu,
  X,
  HardHat,
  FileCheck2,
  Building2,
  UserCheck,
  Archive,
  Mail,
  FileText,
  CheckCircle2,
  AlertCircle,
  Loader2,
  UserCog,
  ShieldCheck,
  FolderOpen,
  CreditCard,
  Activity,
  WifiOff,
  Clock,
  History,
  ArrowRight,
  Smartphone,
  Fingerprint,
  Camera,
  SlidersHorizontal,
  BedDouble,
  UtensilsCrossed,
  Flame,
  GitMerge,
  HardDrive,
  Monitor,
} from 'lucide-react';
import {
  apiFetch,
  getAuthToken,
  getRoleLabel,
  hasGranularPermission,
  isHrUser,
  isSupervisorUser,
  registerAdminDuplicatePromptHandler,
  retryLastFailedSave,
  setAuthToken,
  subscribeSessionExpired,
  type AdminDuplicatePromptDecision,
  type AdminDuplicatePromptPayload,
  type AuthUser,
  type UserRole,
} from './lib/api';
import { clearGoogleDriveAccessToken } from './lib/firebase';
import { flushOfflineQueue, initOfflineQueueSync } from './lib/offlineQueue';
import { setReportCompanyHeader } from './lib/reportHeader';
import {
  clearRecoveryBanner,
  getCloudSyncStatus,
  hydrateServerFromCloud,
  initCloudPersistenceObserver,
  setCloudSyncAdminSessionActive,
  subscribeCloudSyncStatus,
  type CloudSyncStatus,
} from './lib/cloudSync';
import { ActiveWorkOrderStrip, HeaderWorkOrderSelector } from './components/GlobalWorkOrderBar';
import { UniversalImportExportBar } from './components/UniversalImportExportBar';
import { WorkOrderProvider, useActiveWorkOrder } from './lib/workOrderContext';
import { COMPANY_BRAND, CompanyBrandLockup, CompanyLogoMark } from './components/CompanyBrand';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallBanner';
import { lazyWithRetry as lazy } from './lib/lazyWithRetry';
import {
  getPcFolderState,
  initPcFolderBackupState,
  reauthorizePcBackupFolder,
  startPcFolderRealtimeObserver,
  stopPcFolderRealtimeObserver,
  subscribePcFolderState,
  type PcFolderBackupState,
} from './lib/pcFolderBackup';
import {
  getDrDirectFolderState,
  initDrDirectFolderState,
  resumeDrDirectFolderPermission,
  startDrDirectFolderRealtimeObserver,
  stopDrDirectFolderRealtimeObserver,
  subscribeDrDirectFolderState,
  type DrDirectFolderState,
} from './lib/drDirectFolderSync';
import {
  startOfflineDriveBufferObserver,
  stopOfflineDriveBufferObserver,
} from './lib/offlineDriveBuffer';
import { consumeBridgeHashFromLocation } from './lib/windowsDesktopBridge';

const AuthScreen = lazy(() => import('./components/AuthScreen').then((m) => ({ default: m.AuthScreen })));
const PublicCompanyWebsite = lazy(() =>
  import('./components/PublicCompanyWebsite').then((m) => ({ default: m.PublicCompanyWebsite }))
);
const DashboardReports = lazy(() =>
  import('./components/DashboardReports').then((m) => ({ default: m.DashboardReports }))
);
const ContractsModule = lazy(() =>
  import('./components/UsersLocationsContracts').then((m) => ({ default: m.ContractsModule }))
);
const LocationsModule = lazy(() =>
  import('./components/UsersLocationsContracts').then((m) => ({ default: m.LocationsModule }))
);
const UsersModule = lazy(() =>
  import('./components/UsersLocationsContracts').then((m) => ({ default: m.UsersModule }))
);
const MaterialsModule = lazy(() =>
  import('./components/SiteOperations').then((m) => ({ default: m.MaterialsModule }))
);
const PaintingModule = lazy(() =>
  import('./components/SiteOperations').then((m) => ({ default: m.PaintingModule }))
);
const ScaffoldingModule = lazy(() =>
  import('./components/SiteOperations').then((m) => ({ default: m.ScaffoldingModule }))
);
const AttendanceModule = lazy(() =>
  import('./components/ManpowerAttendancePayments').then((m) => ({ default: m.AttendanceModule }))
);
const LabourPaymentsModule = lazy(() =>
  import('./components/ManpowerAttendancePayments').then((m) => ({ default: m.LabourPaymentsModule }))
);
const ManpowerModule = lazy(() =>
  import('./components/ManpowerAttendancePayments').then((m) => ({ default: m.ManpowerModule }))
);
const BankStatementsModule = lazy(() =>
  import('./components/ExpensesBankRaBills').then((m) => ({ default: m.BankStatementsModule }))
);
const ExpensesModule = lazy(() =>
  import('./components/ExpensesBankRaBills').then((m) => ({ default: m.ExpensesModule }))
);
const RaBillsModule = lazy(() =>
  import('./components/ExpensesBankRaBills').then((m) => ({ default: m.RaBillsModule }))
);
const HrDocumentsModule = lazy(() =>
  import('./components/DocumentsCompliance').then((m) => ({ default: m.HrDocumentsModule }))
);
const MeasurementsModule = lazy(() =>
  import('./components/DocumentsCompliance').then((m) => ({ default: m.MeasurementsModule }))
);
const WorkerDocumentsModule = lazy(() =>
  import('./components/DocumentsCompliance').then((m) => ({ default: m.WorkerDocumentsModule }))
);
const SiteFinancialsModule = lazy(() =>
  import('./components/SiteFinancialsAndRegistrations').then((m) => ({ default: m.SiteFinancialsModule }))
);
const StaffRegistrationsModule = lazy(() =>
  import('./components/SiteFinancialsAndRegistrations').then((m) => ({ default: m.StaffRegistrationsModule }))
);
const AuditBackupModule = lazy(() =>
  import('./components/StaffPortalAndSystem').then((m) => ({ default: m.AuditBackupModule }))
);
const ChangePasswordModal = lazy(() =>
  import('./components/StaffPortalAndSystem').then((m) => ({ default: m.ChangePasswordModal }))
);
const NotificationsModule = lazy(() =>
  import('./components/StaffPortalAndSystem').then((m) => ({ default: m.NotificationsModule }))
);
const OwnerProfileModal = lazy(() =>
  import('./components/StaffPortalAndSystem').then((m) => ({ default: m.OwnerProfileModal }))
);
const StaffPortalModule = lazy(() =>
  import('./components/StaffPortalAndSystem').then((m) => ({ default: m.StaffPortalModule }))
);
const ArchivedFilesModule = lazy(() =>
  import('./components/ArchivedFilesModule').then((m) => ({ default: m.ArchivedFilesModule }))
);
const IoclFormsModule = lazy(() =>
  import('./components/PayrollAndIoclModule').then((m) => ({ default: m.IoclFormsModule }))
);
const PayrollModule = lazy(() =>
  import('./components/PayrollAndIoclModule').then((m) => ({ default: m.PayrollModule }))
);
const EmailSystemModule = lazy(() =>
  import('./components/EmailSystemModule').then((m) => ({ default: m.EmailSystemModule }))
);
const PdfToolsModule = lazy(() =>
  import('./components/PdfToolsModule').then((m) => ({ default: m.PdfToolsModule }))
);
const AttendanceApprovalModule = lazy(() =>
  import('./components/AttendanceApprovalModule').then((m) => ({ default: m.AttendanceApprovalModule }))
);
const DocumentFolderManagerModule = lazy(() =>
  import('./components/DocumentFolderManagerModule').then((m) => ({ default: m.DocumentFolderManagerModule }))
);
const WorkerBankAccountsModule = lazy(() =>
  import('./components/WorkerBankAccountsModule').then((m) => ({ default: m.WorkerBankAccountsModule }))
);
const SupervisorDashboardModule = lazy(() =>
  import('./components/SupervisorModule').then((m) => ({ default: m.SupervisorDashboardModule }))
);
const SupervisorManagementModule = lazy(() =>
  import('./components/SupervisorModule').then((m) => ({ default: m.SupervisorManagementModule }))
);
const SystemHealthModule = lazy(() =>
  import('./components/SystemHealthModule').then((m) => ({ default: m.SystemHealthModule }))
);
const LeaveManagementModule = lazy(() =>
  import('./components/LeaveManagementModule').then((m) => ({ default: m.LeaveManagementModule }))
);
const PermissionsAssignmentsModule = lazy(() =>
  import('./components/PermissionsAssignmentsModule').then((m) => ({ default: m.PermissionsAssignmentsModule }))
);
const AndroidAppApkModule = lazy(() =>
  import('./components/AndroidAppApkModule').then((m) => ({ default: m.AndroidAppApkModule }))
);
const WindowsAppExeModule = lazy(() =>
  import('./components/WindowsAppExeModule').then((m) => ({ default: m.WindowsAppExeModule }))
);
const BiometricAttendanceModule = lazy(() =>
  import('./components/BiometricAttendanceModule').then((m) => ({ default: m.BiometricAttendanceModule }))
);
const WorkOrderAttendanceAssignmentModule = lazy(() =>
  import('./components/WorkOrderAttendanceAssignmentModule').then((m) => ({
    default: m.WorkOrderAttendanceAssignmentModule,
  }))
);
const AttendanceSuiteModule = lazy(() =>
  import('./components/AttendanceSuiteModule').then((m) => ({ default: m.AttendanceSuiteModule }))
);
const SelfiePunchModule = lazy(() =>
  import('./components/AttendanceSuiteModule').then((m) => ({ default: m.SelfiePunchModule }))
);
const AccommodationKitchenModule = lazy(() =>
  import('./components/AccommodationKitchenModule').then((m) => ({ default: m.AccommodationKitchenModule }))
);
const OnlineDocumentWorkspaceModule = lazy(() =>
  import('./components/OnlineDocumentWorkspaceModule').then((m) => ({ default: m.OnlineDocumentWorkspaceModule }))
);
const DuplicateControlCenterModule = lazy(() =>
  import('./components/DuplicateControlCenterModule').then((m) => ({ default: m.DuplicateControlCenterModule }))
);
import {
  isAdminLoginRoute,
  isLoginRoute,
  PUBLIC_PAGES,
  resolvePublicPageFromPathname,
  type PublicPageId,
} from './lib/publicSiteConfig';

interface NavItem {
  id: string;
  label: string;
  group: string;
  roles: UserRole[];
  icon: React.ReactNode;
}

const NAV_ITEMS: NavItem[] = [
  { id: 'dashboard', label: 'Dashboard', group: 'Overview', roles: ['admin', 'manager'], icon: <LayoutDashboard className="w-4 h-4" /> },
  { id: 'supervisor-dashboard', label: 'Supervisor Workspace', group: 'Overview', roles: ['manager'], icon: <HardHat className="w-4 h-4" /> },
  { id: 'staff-portal', label: 'My Worker Portal', group: 'Personal', roles: ['staff'], icon: <HardHat className="w-4 h-4" /> },
  { id: 'notifications', label: 'Notifications', group: 'Overview', roles: ['admin', 'manager', 'staff'], icon: <Bell className="w-4 h-4" /> },
  { id: 'android-app', label: 'Android App (APK)', group: 'Overview', roles: ['admin', 'manager', 'staff'], icon: <Smartphone className="w-4 h-4" /> },
  { id: 'windows-app', label: 'Windows App (.exe)', group: 'Overview', roles: ['admin', 'manager', 'staff'], icon: <Monitor className="w-4 h-4" /> },
  { id: 'reports', label: 'Reports & Export', group: 'Overview', roles: ['admin', 'manager'], icon: <BarChart3 className="w-4 h-4" /> },

  { id: 'locations', label: 'Locations', group: 'Site Operations', roles: ['admin', 'manager'], icon: <MapPin className="w-4 h-4" /> },
  { id: 'contracts', label: 'Contracts & WO', group: 'Site Operations', roles: ['admin', 'manager'], icon: <FileSignature className="w-4 h-4" /> },
  { id: 'painting', label: 'Painting Work', group: 'Site Operations', roles: ['admin', 'manager'], icon: <Paintbrush className="w-4 h-4" /> },
  { id: 'scaffolding', label: 'Scaffolding Work', group: 'Site Operations', roles: ['admin', 'manager'], icon: <Layers className="w-4 h-4" /> },
  { id: 'materials', label: 'Materials', group: 'Site Operations', roles: ['admin', 'manager'], icon: <Package className="w-4 h-4" /> },

  { id: 'manpower', label: 'Manpower', group: 'Workforce', roles: ['admin', 'manager'], icon: <Users className="w-4 h-4" /> },
  { id: 'supervisors', label: 'Supervisor Management', group: 'Workforce', roles: ['admin'], icon: <HardHat className="w-4 h-4" /> },
  { id: 'bank-accounts', label: 'Bank Account Details', group: 'Workforce', roles: ['admin', 'manager'], icon: <CreditCard className="w-4 h-4" /> },
  { id: 'staff-registrations', label: 'Worker Registrations', group: 'Workforce', roles: ['admin', 'manager'], icon: <UserCheck className="w-4 h-4" /> },
  { id: 'attendance', label: 'Attendance Register', group: 'Workforce', roles: ['admin', 'manager'], icon: <CalendarCheck className="w-4 h-4" /> },
  { id: 'attendance-approval', label: 'Attendance Approval', group: 'Workforce', roles: ['admin'], icon: <ShieldCheck className="w-4 h-4" /> },
  { id: 'attendance-suite', label: 'Attendance Master & Reports', group: 'Workforce', roles: ['admin'], icon: <SlidersHorizontal className="w-4 h-4" /> },
  { id: 'selfie-punch', label: 'Selfie Punch', group: 'Workforce', roles: ['admin', 'manager', 'staff'], icon: <Camera className="w-4 h-4" /> },
  { id: 'biometric-attendance', label: 'Biometric Device (eTimeOffice)', group: 'Workforce', roles: ['admin'], icon: <Fingerprint className="w-4 h-4" /> },
  { id: 'wo-attendance-assignment', label: 'WO Attendance Assignment', group: 'Workforce', roles: ['admin'], icon: <FileSignature className="w-4 h-4" /> },
  { id: 'leave-management', label: 'Staff & Worker Leave', group: 'Workforce', roles: ['admin', 'manager'], icon: <CalendarOff className="w-4 h-4" /> },
  { id: 'labour-payments', label: 'Labour Payments', group: 'Workforce', roles: ['admin', 'manager'], icon: <Wallet className="w-4 h-4" /> },
  { id: 'payroll', label: 'Payroll & Payslips', group: 'Workforce', roles: ['admin', 'manager'], icon: <FileCheck2 className="w-4 h-4" /> },

  { id: 'site-financials', label: 'Site Financials', group: 'Finance & Billing', roles: ['admin', 'manager'], icon: <Building2 className="w-4 h-4" /> },
  { id: 'ration-rent', label: 'Ration & Room Rent', group: 'Finance & Billing', roles: ['admin', 'manager'], icon: <Home className="w-4 h-4" /> },
  { id: 'expenses', label: 'Daily Finance (Debit & Credit)', group: 'Finance & Billing', roles: ['admin', 'manager'], icon: <Receipt className="w-4 h-4" /> },
  { id: 'bank-statements', label: 'Bank Statements', group: 'Finance & Billing', roles: ['admin', 'manager'], icon: <Landmark className="w-4 h-4" /> },
  { id: 'ra-bills', label: 'RA Bills', group: 'Finance & Billing', roles: ['admin', 'manager'], icon: <FileCheck2 className="w-4 h-4" /> },

  { id: 'acc-rooms', label: 'Rooms & Workers', group: 'Accommodation & Kitchen Management', roles: ['admin', 'manager'], icon: <BedDouble className="w-4 h-4" /> },
  { id: 'acc-rent', label: 'Rent Register', group: 'Accommodation & Kitchen Management', roles: ['admin', 'manager'], icon: <Receipt className="w-4 h-4" /> },
  { id: 'acc-kitchen', label: 'Kitchen Stock', group: 'Accommodation & Kitchen Management', roles: ['admin', 'manager'], icon: <UtensilsCrossed className="w-4 h-4" /> },
  { id: 'acc-cylinders', label: 'LPG Cylinders', group: 'Accommodation & Kitchen Management', roles: ['admin', 'manager'], icon: <Flame className="w-4 h-4" /> },
  { id: 'acc-reports', label: 'Reports', group: 'Accommodation & Kitchen Management', roles: ['admin', 'manager'], icon: <BarChart3 className="w-4 h-4" /> },

  { id: 'online-documents', label: 'Online Excel & Word Editor', group: 'Documents & Files', roles: ['admin', 'manager'], icon: <FileSpreadsheet className="w-4 h-4" /> },
  { id: 'document-folders', label: 'Document & Folder Manager', group: 'Documents & Files', roles: ['admin'], icon: <FolderOpen className="w-4 h-4" /> },
  { id: 'iocl-forms', label: 'IOCL Forms & Annexure IV', group: 'Documents & Files', roles: ['admin', 'manager'], icon: <FileSpreadsheet className="w-4 h-4" /> },
  { id: 'hr-documents', label: 'HR Documents', group: 'Documents & Files', roles: ['admin', 'manager'], icon: <FolderCheck className="w-4 h-4" /> },
  { id: 'worker-documents', label: 'Worker Documents', group: 'Documents & Files', roles: ['admin', 'manager'], icon: <IdCard className="w-4 h-4" /> },
  { id: 'measurements', label: 'Measurement Excel', group: 'Documents & Files', roles: ['admin', 'manager'], icon: <FileSpreadsheet className="w-4 h-4" /> },
  { id: 'pdf-tools', label: 'PDF Tools', group: 'Documents & Files', roles: ['admin', 'manager', 'staff'], icon: <FileText className="w-4 h-4" /> },

  { id: 'email-center', label: 'Email Center', group: 'Communications', roles: ['admin', 'manager'], icon: <Mail className="w-4 h-4" /> },

  { id: 'users', label: 'User Accounts', group: 'Admin Control', roles: ['admin'], icon: <Shield className="w-4 h-4" /> },
  { id: 'permissions-assignments', label: 'Permissions & Assignments', group: 'Admin Control', roles: ['admin'], icon: <ShieldCheck className="w-4 h-4" /> },
  { id: 'duplicate-control', label: 'Duplicate Control & Policy', group: 'Admin Control', roles: ['admin'], icon: <GitMerge className="w-4 h-4" /> },
  { id: 'audit-backup', label: 'Backup & Audit', group: 'Admin Control', roles: ['admin'], icon: <Database className="w-4 h-4" /> },
  { id: 'system-health', label: 'System Health', group: 'Admin Control', roles: ['admin'], icon: <Activity className="w-4 h-4" /> },
  { id: 'archived-files', label: 'Archived & Recovery', group: 'Admin Control', roles: ['admin'], icon: <Archive className="w-4 h-4" /> },
];

const HR_ALLOWED_MODULE_IDS = new Set([
  'dashboard',
  'notifications',
  'android-app',
  'windows-app',
  'reports',
  'locations',
  'contracts',
  'manpower',
  'staff-registrations',
  'attendance',
  'selfie-punch',
  'leave-management',
  'labour-payments',
  'payroll',
  'iocl-forms',
  'online-documents',
  'hr-documents',
  'worker-documents',
  'pdf-tools',
  'email-center',
  'acc-rooms',
  'acc-rent',
  'acc-kitchen',
  'acc-cylinders',
  'acc-reports',
]);

function WorkOrderScopedView({
  refreshVersion = 0,
  children,
}: {
  refreshVersion?: number;
  children: React.ReactNode;
}) {
  const { activeContractId } = useActiveWorkOrder();
  return <div key={`${activeContractId || 'all'}-${refreshVersion}`}>{children}</div>;
}

class PortalModuleErrorBoundary extends React.Component<
  {
    resetKey: string;
    moduleLabel: string;
    onReturnDashboard: () => void;
    children: React.ReactNode;
  },
  { hasError: boolean; message: string }
> {
  constructor(props: {
    resetKey: string;
    moduleLabel: string;
    onReturnDashboard: () => void;
    children: React.ReactNode;
  }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error) {
    return {
      hasError: true,
      message: error?.message || 'An unexpected error occurred while rendering this module.',
    };
  }

  componentDidUpdate(prevProps: { resetKey: string }) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false, message: '' });
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="my-6 max-w-xl mx-auto bg-white border border-red-200 rounded-lg p-6 shadow-xs">
          <div className="flex items-start gap-3">
            <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
            <div className="min-w-0 flex-1">
              <h2 className="text-base font-semibold text-slate-900">
                Could not display {this.props.moduleLabel}
              </h2>
              <p className="mt-1 text-xs text-slate-600 break-words">{this.state.message}</p>
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => this.setState({ hasError: false, message: '' })}
                  className="px-3 py-1.5 text-xs font-semibold text-white bg-[#0B4EA2] hover:bg-[#093E82] rounded-md transition-colors"
                >
                  Reload Module
                </button>
                <button
                  type="button"
                  onClick={() => {
                    this.setState({ hasError: false, message: '' });
                    this.props.onReturnDashboard();
                  }}
                  className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors"
                >
                  Return to Dashboard
                </button>
              </div>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function PageLoadingFallback() {
  return (
    <div className="min-h-screen bg-[#F8FAFC] flex flex-col items-center justify-center px-6">
      <CompanyBrandLockup variant="loading" />
      <div className="mt-6 flex items-center gap-2 text-xs text-slate-500">
        <Loader2 className="w-4 h-4 animate-spin text-[#0B4EA2]" />
        <span>Loading workspace...</span>
      </div>
    </div>
  );
}

function ModuleLoadingFallback() {
  return (
    <div className="py-16 flex flex-col items-center justify-center gap-3 text-slate-500">
      <Loader2 className="w-6 h-6 animate-spin text-[#0B4EA2]" />
      <span className="text-xs font-medium">Loading module...</span>
    </div>
  );
}

export default function App() {
  const [booting, setBooting] = useState<boolean>(() =>
    typeof window !== 'undefined' ? isLoginRoute(window.location.pathname) : false
  );
  const [needsAdminSetup, setNeedsAdminSetup] = useState(false);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [activeModule, setActiveModule] = useState('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [passwordModalOpen, setPasswordModalOpen] = useState(false);
  const [ownerModalOpen, setOwnerModalOpen] = useState(false);
  const [alertCount, setAlertCount] = useState(0);
  const [pendingAttApprovalCount, setPendingAttApprovalCount] = useState(0);
  const [pendingLeaveCount, setPendingLeaveCount] = useState(0);
  const [cloudStatus, setCloudStatus] = useState<CloudSyncStatus>(() => getCloudSyncStatus());
  const [pcFolderStatus, setPcFolderStatus] = useState<PcFolderBackupState>(() => getPcFolderState());
  const [drDirectStatus, setDrDirectStatus] = useState<DrDirectFolderState>(() => getDrDirectFolderState());
  const [signedOutNotice, setSignedOutNotice] = useState('');
  const [portalRecentWork, setPortalRecentWork] = useState<{
    last_module: string | null;
    last_visited_at?: string | null;
    recent_work: Array<{
      id: number;
      details: string;
      action: string;
      entity: string;
      entity_id?: string;
      user_email?: string;
      user_role?: string;
      created_at: string;
      module_id: string;
      module_label: string;
    }>;
    storage_status?: {
      wal_checkpointed_at?: string | null;
      db_size_bytes?: number;
      wal_size_bytes?: number;
      total_verified_backups?: number;
      latest_backup_at?: string | null;
      local_status?: string;
      latest_backup?: {
        filename?: string;
        created_at?: string;
        local_status?: string;
        remote_status?: string;
      } | null;
    };
  } | null>(null);
  const [bootstrapAlerts, setBootstrapAlerts] = useState<Array<{
    id: string;
    category: string;
    severity: 'critical' | 'warning' | 'info';
    title: string;
    detail: string;
    module: string;
  }> | null>(null);
  const [dismissedPortalWorkCard, setDismissedPortalWorkCard] = useState(false);
  const [dataRefreshVersion, setDataRefreshVersion] = useState(0);
  const [pendingOfficeDocId, setPendingOfficeDocId] = useState<number | null>(null);
  const userIdRef = React.useRef<number | null>(null);
  userIdRef.current = user?.id ?? null;
  const [currentPathname, setCurrentPathname] = useState<string>(() =>
    typeof window !== 'undefined' ? window.location.pathname || '/' : '/'
  );

  function navigatePublicPath(targetPath: string) {
    setSignedOutNotice('');
    setCurrentPathname(targetPath);
    try {
      if (window.location.pathname !== targetPath) {
        window.history.pushState(null, '', targetPath);
      }
    } catch {
      // Ignore history API restrictions in sandboxed iframes
    }
  }

  useEffect(() => {
    const onPopState = () => {
      setCurrentPathname(window.location.pathname || '/');
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const authCheckInFlightRef = React.useRef<Promise<void> | null>(null);

  async function checkAuthStatus() {
    if (authCheckInFlightRef.current) {
      return authCheckInFlightRef.current;
    }
    const run = (async () => {
      try {
        const statusRes = await apiFetch<{
          needsAdminSetup: boolean;
          authenticated?: boolean;
          user?: AuthUser | null;
        }>('/api/auth/status?include_user=1', { timeoutMs: 8000 });
        setNeedsAdminSetup(Boolean(statusRes.needsAdminSetup));
        if (statusRes.user) {
          setUser((prev) => prev || statusRes.user!);
        }
      } catch {
        // Fallback handled on retry
      } finally {
        setBooting(false);
        authCheckInFlightRef.current = null;
      }
    })();
    authCheckInFlightRef.current = run;
    return run;
  }

  useEffect(() => {
    const isAdmin = user?.role === 'admin';
    setCloudSyncAdminSessionActive(isAdmin);
    if (isAdmin) {
      const stopPc = startPcFolderRealtimeObserver();
      const stopDrDirect = startDrDirectFolderRealtimeObserver();
      const stopOfflineDrive = startOfflineDriveBufferObserver();
      return () => {
        stopPc();
        stopDrDirect();
        stopOfflineDrive();
      };
    }
    stopPcFolderRealtimeObserver();
    stopDrDirectFolderRealtimeObserver();
    stopOfflineDriveBufferObserver();
    return undefined;
  }, [user?.role]);

  useEffect(() => {
    const unsubscribe = subscribeCloudSyncStatus(setCloudStatus);
    const unsubscribePcFolder = subscribePcFolderState(setPcFolderStatus);
    const unsubscribeDrDirect = subscribeDrDirectFolderState(setDrDirectStatus);
    void initPcFolderBackupState();
    void initDrDirectFolderState();
    const cleanupOffline = initOfflineQueueSync(getAuthToken);
    let checkingExpiry = false;
    const unsubscribeExpired = subscribeSessionExpired(() => {
      if (!userIdRef.current || checkingExpiry) return;
      checkingExpiry = true;
      void apiFetch<{ user?: AuthUser }>('/api/auth/me', { timeoutMs: 6000 })
        .catch((err: unknown) => {
          const status = (err as { status?: number })?.status;
          if (status === 401 || status === 403) {
            setAuthToken(null);
            setCloudSyncAdminSessionActive(false);
            setUser(null);
            setSignedOutNotice('Your session expired. Please sign in again to continue.');
          }
        })
        .finally(() => {
          checkingExpiry = false;
        });
    });
    initCloudPersistenceObserver((mergedCount) => {
      if (mergedCount > 0) {
        if (!userIdRef.current) {
          void checkAuthStatus();
        }
        setDataRefreshVersion((v) => v + 1);
      }
    });
    consumeBridgeHashFromLocation();
    void checkAuthStatus();
    // Quietly preload Dashboard chunk so login-to-dashboard transition renders immediately
    const preloadTimer = window.setTimeout(() => {
      void import('./components/DashboardReports').catch(() => {});
    }, 350);
    return () => {
      window.clearTimeout(preloadTimer);
      unsubscribe();
      unsubscribePcFolder();
      unsubscribeDrDirect();
      unsubscribeExpired();
      cleanupOffline();
    };
  }, []);

  const [adminDuplicatePrompt, setAdminDuplicatePrompt] = useState<{
    payload: AdminDuplicatePromptPayload;
    resolve: (decision: AdminDuplicatePromptDecision) => void;
  } | null>(null);
  const [dupMergeTargetId, setDupMergeTargetId] = useState<number>(0);
  const [dupDecisionNotes, setDupDecisionNotes] = useState<string>('');

  useEffect(() => {
    if (!user || (user.role !== 'admin' && user.role !== 'manager')) {
      return registerAdminDuplicatePromptHandler(null);
    }
    return registerAdminDuplicatePromptHandler(
      (payload) =>
        new Promise<AdminDuplicatePromptDecision>((resolve) => {
          const firstNumericId = Number(payload.existing_matches?.[0]?.id) || 0;
          setDupMergeTargetId(firstNumericId);
          setDupDecisionNotes('');
          setAdminDuplicatePrompt((prev) => {
            if (prev) prev.resolve({ action: 'skip' });
            return { payload, resolve };
          });
        })
    );
  }, [user]);

  // Dynamically enforce search-engine indexing boundaries & per-page public SEO metadata:
  // Private/authenticated views, /login & /gk-admin-access -> noindex, nofollow, noarchive
  // Public company website pages (/, /about, /services, /projects, /contact, /privacy-policy, /terms) -> index, follow + canonical URL
  useEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    const pathname = currentPathname || window.location.pathname || '/';
    const lowerPath = pathname.toLowerCase();
    const isPrivatePath =
      Boolean(user) ||
      isLoginRoute(pathname) ||
      lowerPath.startsWith('/gk-admin-access') ||
      lowerPath.startsWith('/admin') ||
      lowerPath.startsWith('/dashboard') ||
      lowerPath.startsWith('/portal') ||
      lowerPath.startsWith('/staff') ||
      lowerPath.startsWith('/worker');

    const upsertMeta = (attr: 'name' | 'property', key: string, content: string) => {
      let el = document.querySelector(`meta[${attr}="${key}"]`) as HTMLMetaElement | null;
      if (!el) {
        el = document.createElement('meta');
        el.setAttribute(attr, key);
        document.head.appendChild(el);
      }
      el.content = content;
    };

    upsertMeta('name', 'robots', isPrivatePath ? 'noindex, nofollow, noarchive' : 'index, follow');

    let canonicalLink = document.querySelector('link[rel="canonical"]') as HTMLLinkElement | null;
    if (isPrivatePath) {
      canonicalLink?.remove();
      document.title = user
        ? `${COMPANY_BRAND.companyName} — ${COMPANY_BRAND.appTitle}`
        : `Portal Login | ${COMPANY_BRAND.companyName}`;
    } else {
      const publicPageId: PublicPageId = resolvePublicPageFromPathname(pathname) || 'home';
      const meta = PUBLIC_PAGES[publicPageId];
      const canonicalUrl = `${window.location.origin}${meta.path}`;
      document.title = meta.title;
      upsertMeta('name', 'description', meta.description);
      upsertMeta('property', 'og:title', meta.title);
      upsertMeta('property', 'og:description', meta.description);
      upsertMeta('property', 'og:url', canonicalUrl);
      upsertMeta('name', 'twitter:title', meta.title);
      upsertMeta('name', 'twitter:description', meta.description);

      if (!canonicalLink) {
        canonicalLink = document.createElement('link');
        canonicalLink.rel = 'canonical';
        document.head.appendChild(canonicalLink);
      }
      canonicalLink.href = canonicalUrl;
    }
  }, [user, activeModule, currentPathname]);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    void flushOfflineQueue(getAuthToken).then((res) => {
      if (!cancelled && res.synced > 0) {
        setDataRefreshVersion((v) => v + 1);
      }
    });
    if (user.role === 'staff') {
      setActiveModule('staff-portal');
    } else if (isSupervisorUser(user)) {
      setActiveModule('supervisor-dashboard');
    } else if (isHrUser(user)) {
      setActiveModule('hr-documents');
    } else {
      setActiveModule('dashboard');
    }
    setDismissedPortalWorkCard(false);
    setPortalRecentWork(null);
    setBootstrapAlerts(null);

    // Single consolidated post-login bootstrap request (replaces 5 separate startup requests)
    let syncPollTimer: number | null = null;
    const applyBootstrapPayload = (boot: {
      alerts?: Array<{
        id: string;
        category: string;
        severity: 'critical' | 'warning' | 'info';
        title: string;
        detail: string;
        module: string;
      }>;
      alert_count?: number;
      recent_work?: {
        last_module: string | null;
        last_visited_at?: string | null;
        recent_work: Array<{
          id: number;
          details: string;
          action: string;
          entity: string;
          entity_id?: string;
          user_email?: string;
          user_role?: string;
          created_at: string;
          module_id: string;
          module_label: string;
        }>;
        storage_status?: {
          wal_checkpointed_at?: string | null;
          db_size_bytes?: number;
          wal_size_bytes?: number;
          total_verified_backups?: number;
          latest_backup_at?: string | null;
          local_status?: string;
          latest_backup?: {
            filename?: string;
            created_at?: string;
            local_status?: string;
            remote_status?: string;
          } | null;
        };
      };
      pending_attendance_approval_count?: number;
      pending_leave_count?: number;
      statutory_config?: {
        company_name?: string;
        company_address?: string;
        contractor_pf_code?: string;
        contractor_esic_code?: string;
        labour_license_no?: string;
        iocl_vendor_code?: string;
      } | null;
      hydration?: {
        done: boolean;
        pending: boolean;
        status: string;
        revision: string;
        restored_tables: number;
        restored_files: number;
      };
    }) => {
      if (cancelled) return;
      if (boot.recent_work) setPortalRecentWork(boot.recent_work);
      if (Array.isArray(boot.alerts)) setBootstrapAlerts(boot.alerts);
      setAlertCount(boot.alert_count || 0);
      setPendingAttApprovalCount(user.role === 'admin' ? boot.pending_attendance_approval_count || 0 : 0);
      setPendingLeaveCount(user.role === 'admin' || user.role === 'manager' ? boot.pending_leave_count || 0 : 0);
      if (boot.statutory_config) setReportCompanyHeader(boot.statutory_config);
    };

    apiFetch<Parameters<typeof applyBootstrapPayload>[0]>('/api/auth/bootstrap')
      .then((boot) => {
        if (cancelled) return;
        applyBootstrapPayload(boot);

        // If the server just restarted and is finishing background hydration of the last saved snapshot,
        // wait briefly and seamlessly refresh the workspace as soon as restoration finishes.
        if (boot.hydration?.pending) {
          const initialRev = boot.hydration.revision || '';
          let attempts = 0;
          const pollHydration = () => {
            if (cancelled || attempts >= 12) return;
            attempts += 1;
            syncPollTimer = window.setTimeout(() => {
              if (cancelled) return;
              apiFetch<{
                hydration?: {
                  done: boolean;
                  pending: boolean;
                  revision: string;
                  restored_tables: number;
                };
              }>('/api/auth/sync-state', { timeoutMs: 5000 })
                .then((st) => {
                  if (cancelled) return;
                  const h = st.hydration;
                  if (h && !h.pending) {
                    if (h.restored_tables > 0 || (h.revision && h.revision !== initialRev)) {
                      setDataRefreshVersion((v) => v + 1);
                      apiFetch<Parameters<typeof applyBootstrapPayload>[0]>('/api/auth/bootstrap')
                        .then((freshBoot) => applyBootstrapPayload(freshBoot))
                        .catch(() => {});
                    }
                    return;
                  }
                  pollHydration();
                })
                .catch(() => {
                  pollHydration();
                });
            }, 800);
          };
          pollHydration();
        }
      })
      .catch(() => {});

    // Defer background Firestore check so initial Admin login and dashboard render stay instant
    let hydrateTimer: number | null = null;
    if (user.role === 'admin') {
      hydrateTimer = window.setTimeout(() => {
        if (cancelled) return;
        void hydrateServerFromCloud().then((res) => {
          if (cancelled) return;
          if (res.mergedCount > 0 || res.restoredFilesCount > 0) {
            setDataRefreshVersion((v) => v + 1);
            apiFetch<typeof portalRecentWork>('/api/work/recent')
              .then((w) => {
                if (!cancelled && w) setPortalRecentWork(w);
              })
              .catch(() => {});
          }
        });
      }, 1500);
    }

    return () => {
      cancelled = true;
      if (hydrateTimer !== null) window.clearTimeout(hydrateTimer);
      if (syncPollTimer !== null) window.clearTimeout(syncPollTimer);
    };
  }, [user?.id, user?.role]);

  async function handleLogout() {
    const signedOutName = user?.full_name || '';
    try {
      await apiFetch('/api/auth/logout', { method: 'POST', timeoutMs: 8000 });
    } catch {
      // Proceed with client logout regardless
    }
    setAuthToken(null);
    setCloudSyncAdminSessionActive(false);
    clearGoogleDriveAccessToken();
    setUser(null);
    setPortalRecentWork(null);
    setBootstrapAlerts(null);
    setDismissedPortalWorkCard(false);
    setAlertCount(0);
    setPendingAttApprovalCount(0);
    setPendingLeaveCount(0);
    setMobileMenuOpen(false);
    const nextPath = isAdminLoginRoute(currentPathname) ? '/gk-admin-access' : '/login';
    setCurrentPathname(nextPath);
    try {
      window.history.replaceState(null, '', nextPath);
    } catch {
      // Ignore history API restrictions in sandboxed iframes
    }
    setSignedOutNotice(
      signedOutName
        ? `${signedOutName}, you have been safely signed out of ${COMPANY_BRAND.companyName} — ${COMPANY_BRAND.appTitle}.`
        : `You have been safely signed out of ${COMPANY_BRAND.companyName} — ${COMPANY_BRAND.appTitle}.`
    );
  }

  if (booting) {
    return <PageLoadingFallback />;
  }

  if (!user) {
    const showAuthPortal =
      needsAdminSetup ||
      Boolean(signedOutNotice) ||
      isLoginRoute(currentPathname);

    if (showAuthPortal) {
      return (
        <Suspense fallback={<PageLoadingFallback />}>
          <AuthScreen
            needsAdminSetup={needsAdminSetup}
            currentPathname={currentPathname}
            signedOutNotice={signedOutNotice}
            onClearSignedOutNotice={() => setSignedOutNotice('')}
            onBackToWebsite={() => navigatePublicPath('/')}
            onAuthenticated={(u) => {
              setSignedOutNotice('');
              setUser(u);
            }}
            onAdminSetupComplete={() => setNeedsAdminSetup(false)}
          />
        </Suspense>
      );
    }

    const publicPageId: PublicPageId = resolvePublicPageFromPathname(currentPathname) || 'home';
    return (
      <Suspense fallback={<PageLoadingFallback />}>
        <PublicCompanyWebsite
          currentPage={publicPageId}
          onNavigatePage={(pageId) => navigatePublicPath(PUBLIC_PAGES[pageId].path)}
          onOpenPortalLogin={() => navigatePublicPath('/login')}
        />
      </Suspense>
    );
  }

  const userIsHr = isHrUser(user);
  const userIsSupervisor = isSupervisorUser(user);
  const hasCustomGranular = user.role === 'manager' && Boolean(user.use_custom_permissions) && Boolean(user.granular_permissions);
  const allowedNav = NAV_ITEMS.filter((item) => {
    if (!item.roles.includes(user.role)) return false;
    if (user.role === 'admin' || user.role === 'staff') return true;

    if (hasCustomGranular) {
      if (item.id === 'notifications' || item.id === 'android-app' || item.id === 'windows-app') return true;
      if (item.id === 'supervisor-dashboard') return userIsSupervisor && hasGranularPermission(user, 'dashboard_view');
      if (item.id === 'dashboard') return !userIsSupervisor && hasGranularPermission(user, 'dashboard_view');
      if (item.id === 'reports') return hasGranularPermission(user, 'reports_view') || hasGranularPermission(user, 'reports_export');
      if (item.id === 'locations') return hasGranularPermission(user, 'locations_view');
      if (item.id === 'contracts') return hasGranularPermission(user, 'work_orders_view');
      if (item.id === 'painting' || item.id === 'scaffolding') return hasGranularPermission(user, 'work_orders_view') || hasGranularPermission(user, 'attendance_manage');
      if (item.id === 'materials') return hasGranularPermission(user, 'materials_view') || hasGranularPermission(user, 'materials_manage');
      if (item.id === 'manpower' || item.id === 'staff-registrations') {
        return hasGranularPermission(user, 'workers_view') || hasGranularPermission(user, 'workers_add') || hasGranularPermission(user, 'workers_edit');
      }
      if (item.id === 'bank-accounts') return hasGranularPermission(user, 'payroll_view') || hasGranularPermission(user, 'bank_view') || hasGranularPermission(user, 'workers_view');
      if (item.id === 'attendance' || item.id === 'selfie-punch' || item.id === 'leave-management') return hasGranularPermission(user, 'attendance_view') || hasGranularPermission(user, 'attendance_manage');
      if (item.id === 'labour-payments' || item.id === 'payroll') return hasGranularPermission(user, 'payroll_view') || hasGranularPermission(user, 'payroll_manage');
      if (item.id === 'site-financials') return hasGranularPermission(user, 'reports_view') || hasGranularPermission(user, 'expenses_view') || hasGranularPermission(user, 'credits_view');
      if (item.id === 'ration-rent') return hasGranularPermission(user, 'expenses_view') || hasGranularPermission(user, 'expenses_add');
      if (item.id === 'expenses') {
        return (
          hasGranularPermission(user, 'expenses_view') ||
          hasGranularPermission(user, 'expenses_add') ||
          hasGranularPermission(user, 'credits_view') ||
          hasGranularPermission(user, 'credits_add')
        );
      }
      if (item.id === 'bank-statements') return hasGranularPermission(user, 'bank_view');
      if (item.id === 'ra-bills') return hasGranularPermission(user, 'ra_bills_view') || hasGranularPermission(user, 'reports_view') || hasGranularPermission(user, 'bank_view') || hasGranularPermission(user, 'credits_view');
      if (item.id === 'online-documents') {
        return (
          hasGranularPermission(user, 'documents_view') ||
          hasGranularPermission(user, 'documents_upload') ||
          hasGranularPermission(user, 'expenses_view') ||
          hasGranularPermission(user, 'expenses_add')
        );
      }
      if (item.id === 'iocl-forms' || item.id === 'hr-documents' || item.id === 'worker-documents' || item.id === 'measurements') {
        return hasGranularPermission(user, 'documents_view') || hasGranularPermission(user, 'documents_upload');
      }
      if (item.id === 'pdf-tools' || item.id === 'email-center') {
        return hasGranularPermission(user, 'documents_view') || hasGranularPermission(user, 'reports_view');
      }
      if (item.id.startsWith('acc-')) {
        return (
          hasGranularPermission(user, 'accommodation_view') ||
          hasGranularPermission(user, 'accommodation_manage') ||
          hasGranularPermission(user, 'rent_manage') ||
          hasGranularPermission(user, 'kitchen_manage') ||
          hasGranularPermission(user, 'cylinder_manage')
        );
      }
      return false;
    }

    if (userIsSupervisor) {
      if (item.id === 'supervisor-dashboard' || item.id === 'notifications' || item.id === 'android-app' || item.id === 'windows-app') return true;
      if (item.id === 'attendance' || item.id === 'selfie-punch') return Boolean(user.permissions?.can_submit_attendance);
      if (item.id === 'manpower') return Boolean(user.permissions?.can_view_workers);
      if (item.id === 'materials') return Boolean(user.permissions?.can_view_materials);
      if (item.id === 'painting' || item.id === 'scaffolding') return Boolean(user.permissions?.can_submit_work_progress);
      if (item.id === 'worker-documents' || item.id === 'measurements') return Boolean(user.permissions?.can_upload_site_docs);
      if (item.id.startsWith('acc-')) {
        return (
          hasGranularPermission(user, 'accommodation_view') ||
          hasGranularPermission(user, 'accommodation_manage') ||
          hasGranularPermission(user, 'rent_manage') ||
          hasGranularPermission(user, 'kitchen_manage') ||
          hasGranularPermission(user, 'cylinder_manage')
        );
      }
      return false;
    }
    if (item.id === 'supervisor-dashboard') return false;
    if (userIsHr && !HR_ALLOWED_MODULE_IDS.has(item.id)) return false;
    return true;
  });
  const groups = Array.from(new Set(allowedNav.map((i) => i.group)));
  const currentNav = allowedNav.find((i) => i.id === activeModule) || allowedNav[0];

  function navigateTo(moduleId: string) {
    if (allowedNav.some((n) => n.id === moduleId)) {
      setActiveModule(moduleId);
      setMobileMenuOpen(false);
      if (moduleId !== 'dashboard' && moduleId !== 'notifications') {
        void apiFetch('/api/work/state', {
          method: 'POST',
          body: { last_module: moduleId },
        }).catch(() => {});
      }
    }
  }

  function renderActiveView() {
    switch (currentNav.id) {
      case 'dashboard':
        return (
          <DashboardReports
            user={user!}
            mode="dashboard"
            onNavigate={navigateTo}
            initialAlerts={bootstrapAlerts}
            initialRecentWork={portalRecentWork}
          />
        );
      case 'supervisor-dashboard':
        return <SupervisorDashboardModule user={user!} onNavigate={navigateTo} />;
      case 'reports':
        return (
          <DashboardReports
            user={user!}
            mode="reports"
            onNavigate={navigateTo}
            initialAlerts={bootstrapAlerts}
          />
        );
      case 'locations':
        return <LocationsModule user={user!} />;
      case 'contracts':
        return <ContractsModule user={user!} onNavigate={navigateTo} />;
      case 'painting':
        return <PaintingModule isAdmin={user!.role === 'admin'} />;
      case 'scaffolding':
        return <ScaffoldingModule isAdmin={user!.role === 'admin'} />;
      case 'materials':
        return <MaterialsModule isAdmin={user!.role === 'admin'} user={user!} />;
      case 'manpower':
        return <ManpowerModule user={user!} />;
      case 'supervisors':
        return user!.role === 'admin' ? <SupervisorManagementModule /> : null;
      case 'bank-accounts':
        return !userIsSupervisor && (user!.role === 'admin' || user!.role === 'manager') ? (
          <WorkerBankAccountsModule user={user!} />
        ) : null;
      case 'staff-registrations':
        return <StaffRegistrationsModule user={user!} />;
      case 'attendance':
        return <AttendanceModule user={user!} onNavigate={navigateTo} />;
      case 'attendance-approval':
        return user!.role === 'admin' ? (
          <AttendanceApprovalModule
            user={user!}
            onNavigate={navigateTo}
            onCountsChanged={setPendingAttApprovalCount}
          />
        ) : null;
      case 'attendance-suite':
        return user!.role === 'admin' ? <AttendanceSuiteModule user={user!} onNavigate={navigateTo} /> : null;
      case 'selfie-punch':
        return <SelfiePunchModule user={user!} />;
      case 'biometric-attendance':
        return user!.role === 'admin' ? <BiometricAttendanceModule onNavigate={navigateTo} /> : null;
      case 'wo-attendance-assignment':
        return user!.role === 'admin' ? <WorkOrderAttendanceAssignmentModule onNavigate={navigateTo} /> : null;
      case 'leave-management':
        return user!.role === 'admin' || user!.role === 'manager' ? (
          <LeaveManagementModule user={user!} onPendingCountChanged={setPendingLeaveCount} />
        ) : null;
      case 'labour-payments':
        return <LabourPaymentsModule />;
      case 'payroll':
        return <PayrollModule user={user!} onNavigate={navigateTo} />;
      case 'site-financials':
        return <SiteFinancialsModule user={user!} />;
      case 'ration-rent':
        return <ExpensesModule user={user!} onlyRationRent />;
      case 'expenses':
        return (
          <ExpensesModule
            user={user!}
            onlyRationRent={false}
            onOpenOfficeDocument={(docId) => {
              setPendingOfficeDocId(docId);
              navigateTo('online-documents');
            }}
          />
        );
      case 'bank-statements':
        return <BankStatementsModule user={user!} />;
      case 'ra-bills':
        return <RaBillsModule user={user!} />;
      case 'acc-rooms':
      case 'acc-rent':
      case 'acc-kitchen':
      case 'acc-cylinders':
      case 'acc-reports':
        return user!.role === 'admin' || user!.role === 'manager' ? (
          <AccommodationKitchenModule
            user={user!}
            initialTab={currentNav.id.replace('acc-', '') as 'rooms' | 'rent' | 'kitchen' | 'cylinders' | 'reports'}
            onTabChange={(tab) => navigateTo(`acc-${tab}`)}
          />
        ) : null;
      case 'online-documents':
        return user!.role === 'admin' || user!.role === 'manager' ? (
          <OnlineDocumentWorkspaceModule
            user={user!}
            initialDocumentId={pendingOfficeDocId}
            onClearInitialDocument={() => setPendingOfficeDocId(null)}
          />
        ) : null;
      case 'document-folders':
        return user!.role === 'admin' ? <DocumentFolderManagerModule /> : null;
      case 'iocl-forms':
        return <IoclFormsModule user={user!} />;
      case 'hr-documents':
        return <HrDocumentsModule user={user!} />;
      case 'worker-documents':
        return <WorkerDocumentsModule user={user!} />;
      case 'measurements':
        return <MeasurementsModule user={user!} />;
      case 'pdf-tools':
        return <PdfToolsModule />;
      case 'email-center':
        return <EmailSystemModule user={user!} />;
      case 'users':
        return user!.role === 'admin' ? <UsersModule /> : null;
      case 'permissions-assignments':
        return user!.role === 'admin' ? <PermissionsAssignmentsModule user={user!} /> : null;
      case 'duplicate-control':
        return user!.role === 'admin' ? <DuplicateControlCenterModule /> : null;
      case 'archived-files':
        return user!.role === 'admin' ? <ArchivedFilesModule /> : null;
      case 'audit-backup':
        return user!.role === 'admin' ? <AuditBackupModule /> : null;
      case 'system-health':
        return user!.role === 'admin' ? <SystemHealthModule /> : null;
      case 'staff-portal':
        return <StaffPortalModule user={user!} />;
      case 'notifications':
        return <NotificationsModule onNavigate={navigateTo} />;
      case 'android-app':
        return <AndroidAppApkModule user={user!} />;
      case 'windows-app':
        return (
          <WindowsAppExeModule
            user={user!}
            onOpenBackupBridge={user!.role === 'admin' ? () => navigateTo('audit-backup') : undefined}
          />
        );
      default:
        return null;
    }
  }

  const roleTitle = getRoleLabel(user.role, user.sub_role);

  return (
    <WorkOrderProvider user={user}>
    <div className="min-h-screen bg-[#F8FAFC] flex">
      {/* Mobile Sidebar Backdrop */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-900/40 lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Left Enterprise Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 w-64 bg-white border-r border-slate-200 flex flex-col transition-transform duration-200 lg:translate-x-0 lg:static lg:z-auto ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="h-1 flex shrink-0">
          <div className="w-2/3 bg-[#0B4EA2]" />
          <div className="w-1/3 bg-[#D32F2F]" />
        </div>
        <div className="px-4 py-3.5 border-b border-slate-200 flex items-center justify-between gap-2 shrink-0 bg-white">
          <CompanyBrandLockup variant="sidebar" />
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="lg:hidden p-1 text-slate-500 hover:text-slate-900 shrink-0"
            aria-label="Close navigation"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
          {groups.map((grp) => (
            <div key={grp}>
              <div className="px-2.5 mb-1.5 text-[11px] font-semibold text-slate-400 tracking-wide">
                {grp}
              </div>
              <div className="space-y-0.5">
                {allowedNav
                  .filter((item) => item.group === grp)
                  .map((item) => {
                    const active = currentNav.id === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => navigateTo(item.id)}
                        className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 text-sm rounded-md transition-colors whitespace-nowrap ${
                          active
                            ? 'bg-[#0B4EA2] text-white font-medium shadow-xs'
                            : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
                        }`}
                      >
                        <span className="flex items-center gap-2.5 truncate">
                          {item.icon}
                          <span className="truncate">
                            {item.id === 'android-app' && user.role === 'admin' ? 'Admin App Installer' : item.label}
                          </span>
                        </span>
                        {item.id === 'notifications' && alertCount > 0 && (
                          <span
                            className={`text-xs font-mono tabular-nums ${
                              active ? 'text-white/90' : 'text-amber-700 font-semibold'
                            }`}
                          >
                            {alertCount}
                          </span>
                        )}
                        {item.id === 'attendance-approval' && pendingAttApprovalCount > 0 && (
                          <span
                            className={`text-xs font-mono tabular-nums ${
                              active ? 'text-white/90' : 'text-[#D32F2F] font-semibold'
                            }`}
                          >
                            {pendingAttApprovalCount}
                          </span>
                        )}
                        {item.id === 'leave-management' && pendingLeaveCount > 0 && (
                          <span
                            className={`text-xs font-mono tabular-nums ${
                              active ? 'text-white/90' : 'text-amber-700 font-semibold'
                            }`}
                          >
                            {pendingLeaveCount}
                          </span>
                        )}
                      </button>
                    );
                  })}
              </div>
            </div>
          ))}
        </nav>

        <div className="p-4 border-t border-slate-200 bg-slate-50/70 shrink-0">
          <div className="text-sm font-semibold text-slate-900 truncate">{user.full_name}</div>
          <div className="text-xs text-slate-500 truncate mt-0.5">
            {roleTitle} · {user.email}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 pt-2.5 border-t border-slate-200 text-xs">
            {user.role === 'admin' && (
              <>
                <button
                  type="button"
                  onClick={() => setOwnerModalOpen(true)}
                  className="inline-flex items-center gap-1 text-[#0B4EA2] hover:text-[#083B7D] font-medium whitespace-nowrap"
                >
                  <UserCog className="w-3.5 h-3.5" />
                  Owner &amp; Gmail
                </button>
                <span className="text-slate-300" aria-hidden="true">
                  ·
                </span>
              </>
            )}
            <button
              type="button"
              onClick={() => setPasswordModalOpen(true)}
              className="inline-flex items-center gap-1 text-slate-600 hover:text-slate-900 font-medium whitespace-nowrap"
            >
              <KeyRound className="w-3.5 h-3.5" />
              Password
            </button>
            <span className="text-slate-300" aria-hidden="true">
              ·
            </span>
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1 text-red-700 hover:text-red-800 font-medium whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Clean top bar */}
        <header className="min-h-14 safe-area-top bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-4 sticky top-0 z-30 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-1.5 -ml-1 text-slate-600 hover:text-slate-900 rounded"
              aria-label="Open menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="lg:hidden min-w-0">
              <CompanyBrandLockup variant="header-mobile" showTagline={false} />
            </div>
            <div className="hidden lg:flex items-center gap-2 text-sm text-slate-500 truncate">
              <span className="font-semibold text-[#0B4EA2]">{COMPANY_BRAND.companyName}</span>
              <span className="text-slate-300" aria-hidden="true">
                ·
              </span>
              <span>{currentNav.group}</span>
              <span aria-hidden="true">/</span>
              <span className="font-semibold text-slate-900 truncate">{currentNav.label}</span>
            </div>
          </div>

          <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
            <HeaderWorkOrderSelector user={user} />
            {/* Clean Auto-Save Status Indicator (Saving, Saved, Offline, Sync Pending, Save Failed) */}
            <div className="flex items-center gap-2 text-xs">
              {!cloudStatus.isOnline || cloudStatus.saveState === 'offline' ? (
                <span
                  title="You are offline. Eligible changes are safely queued for automatic sync when connection returns."
                  className="inline-flex items-center gap-1.5 text-amber-700 font-medium whitespace-nowrap"
                >
                  <WifiOff className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">
                    {cloudStatus.pendingOfflineCount > 0
                      ? `Offline · ${cloudStatus.pendingOfflineCount} Pending`
                      : 'Offline'}
                  </span>
                </span>
              ) : cloudStatus.saveState === 'saving' || cloudStatus.hydrating || cloudStatus.syncing ? (
                <span className="inline-flex items-center gap-1.5 text-[#0B4EA2] font-medium whitespace-nowrap">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span className="hidden sm:inline">{cloudStatus.saveLabel || 'Saving...'}</span>
                </span>
              ) : cloudStatus.saveState === 'pending' || cloudStatus.pendingOfflineCount > 0 ? (
                <button
                  type="button"
                  onClick={() => void flushOfflineQueue(getAuthToken)}
                  title="Auto-syncs every 30 seconds on a stable connection, or click to sync queued changes now"
                  className="inline-flex items-center gap-1.5 text-amber-700 hover:text-amber-800 font-medium whitespace-nowrap"
                >
                  <Clock className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">
                    Sync Pending{cloudStatus.pendingOfflineCount > 0 ? ` (${cloudStatus.pendingOfflineCount})` : ''}
                  </span>
                </button>
              ) : cloudStatus.saveState === 'failed' ? (
                <button
                  type="button"
                  onClick={() => void retryLastFailedSave()}
                  title={cloudStatus.lastError || 'Retry failed database save'}
                  className="inline-flex items-center gap-1.5 text-red-700 hover:text-red-800 font-medium whitespace-nowrap"
                >
                  <AlertCircle className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Save Failed · Retry</span>
                </button>
              ) : cloudStatus.saveState === 'saved' ? (
                <span
                  title={
                    cloudStatus.lastSavedAt
                      ? `Last database commit confirmed at ${cloudStatus.lastSavedAt}`
                      : 'Database save confirmed'
                  }
                  className="inline-flex items-center gap-1.5 text-emerald-700 font-medium whitespace-nowrap"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span className="hidden md:inline">
                    {cloudStatus.lastSavedAt ? `Saved Successfully · ${cloudStatus.lastSavedAt}` : cloudStatus.saveLabel || 'Saved Successfully'}
                  </span>
                </span>
              ) : null}

              {user.role === 'admin' && drDirectStatus.linked && drDirectStatus.autoSyncEnabled && (
                <button
                  type="button"
                  onClick={() => {
                    if (drDirectStatus.permissionState === 'prompt') {
                      void resumeDrDirectFolderPermission().catch(() => {});
                    } else {
                      navigateTo('backup');
                    }
                  }}
                  title={
                    drDirectStatus.permissionState === 'prompt'
                      ? `Click once to resume real-time DR auto-save to "${drDirectStatus.folderName}"`
                      : drDirectStatus.lastVerifiedAt
                      ? `DR Office Folder "${drDirectStatus.folderName}" · Seq #${drDirectStatus.lastVerifiedSeq} · Last verified ${new Date(drDirectStatus.lastVerifiedAt).toLocaleString('en-IN')}`
                      : `DR Office Folder "${drDirectStatus.folderName}" connected`
                  }
                  className={`hidden xl:inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-medium whitespace-nowrap ${
                    drDirectStatus.permissionState === 'prompt'
                      ? 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100'
                      : drDirectStatus.syncing
                      ? 'bg-blue-50 text-[#0B4EA2] border-blue-200'
                      : 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
                  }`}
                >
                  <HardDrive className="w-3 h-3" />
                  <span>
                    {drDirectStatus.permissionState === 'prompt'
                      ? 'Resume PC Auto-Save'
                      : drDirectStatus.syncing
                      ? 'PC DR Saving...'
                      : drDirectStatus.realtimeStreamConnected
                      ? 'PC DR Sync · Live'
                      : 'PC DR Sync'}
                  </span>
                </button>
              )}

              {user.role === 'admin' && !drDirectStatus.linked && pcFolderStatus.linked && pcFolderStatus.autoSyncEnabled && (
                <button
                  type="button"
                  onClick={() => {
                    if (pcFolderStatus.permissionState === 'prompt') {
                      void reauthorizePcBackupFolder().catch(() => {});
                    } else {
                      navigateTo('backup');
                    }
                  }}
                  title={
                    pcFolderStatus.permissionState === 'prompt'
                      ? `Click once to resume real-time auto-save to "${pcFolderStatus.folderName}"`
                      : pcFolderStatus.lastBackupAt
                      ? `Hard Disk Folder "${pcFolderStatus.folderName}" · Last saved ${new Date(pcFolderStatus.lastBackupAt).toLocaleString('en-IN')}`
                      : `Hard Disk Folder "${pcFolderStatus.folderName}" connected`
                  }
                  className={`hidden xl:inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-medium whitespace-nowrap ${
                    pcFolderStatus.permissionState === 'prompt'
                      ? 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100'
                      : pcFolderStatus.syncing
                      ? 'bg-blue-50 text-[#0B4EA2] border-blue-200'
                      : 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
                  }`}
                >
                  <HardDrive className="w-3 h-3" />
                  <span>
                    {pcFolderStatus.permissionState === 'prompt'
                      ? 'Resume HD Auto-Save'
                      : pcFolderStatus.syncing
                      ? 'HD Saving...'
                      : pcFolderStatus.realtimeStreamConnected
                      ? 'HD Auto-Save · Live'
                      : 'HD Auto-Save'}
                  </span>
                </button>
              )}
            </div>

            <PWAInstallButton
              variant="header"
              isAdmin={user.role === 'admin'}
              onOpenApkPage={() => navigateTo('android-app')}
            />
            <button
              type="button"
              onClick={() => navigateTo('notifications')}
              className="text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap shrink-0"
            >
              Alerts ({alertCount})
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 hover:border-[#D32F2F]/40 hover:text-[#D32F2F] rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              Logout
            </button>
          </div>
        </header>

        <main key={user.id} className="flex-1 p-4 sm:p-6 lg:p-8 pb-20 lg:pb-8 max-w-[1440px] w-full mx-auto">
          {cloudStatus.lastRecoveryBanner && (
            <div className="mb-4 px-4 py-3 bg-emerald-50 border border-emerald-200 rounded-lg flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-900">
              <div className="flex items-center gap-2 font-medium">
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                <span>{cloudStatus.lastRecoveryBanner}</span>
              </div>
              <button
                type="button"
                onClick={() => clearRecoveryBanner()}
                className="text-emerald-700 hover:text-emerald-900 font-semibold"
              >
                Dismiss
              </button>
            </div>
          )}

          {user.role === 'admin' &&
            drDirectStatus.linked &&
            drDirectStatus.autoSyncEnabled &&
            drDirectStatus.permissionState === 'prompt' && (
              <div className="mb-4 px-4 py-2.5 bg-emerald-50 border border-emerald-200 rounded-lg flex flex-wrap items-center justify-between gap-2 text-xs text-slate-800">
                <div className="flex items-center gap-2 font-medium">
                  <HardDrive className="w-4 h-4 text-emerald-700 shrink-0" />
                  <span>
                    Permanently Linked Office PC Folder (<strong>{drDirectStatus.folderName}</strong>) is ready — click once to resume real-time DR auto-save after browser restart.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void resumeDrDirectFolderPermission().catch(() => {})}
                  className="px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white font-semibold rounded text-xs"
                >
                  Resume Real-Time PC Auto-Save
                </button>
              </div>
            )}

          {user.role === 'admin' &&
            pcFolderStatus.linked &&
            pcFolderStatus.autoSyncEnabled &&
            pcFolderStatus.permissionState === 'prompt' && (
              <div className="mb-4 px-4 py-2.5 bg-blue-50 border border-blue-200 rounded-lg flex flex-wrap items-center justify-between gap-2 text-xs text-slate-800">
                <div className="flex items-center gap-2 font-medium">
                  <HardDrive className="w-4 h-4 text-[#0B4EA2] shrink-0" />
                  <span>
                    PC Hard Disk Auto-Save folder (<strong>{pcFolderStatus.folderName}</strong>) is ready — click once to resume automatic saving after browser restart.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void reauthorizePcBackupFolder().catch(() => {})}
                  className="px-3 py-1.5 bg-[#0B4EA2] hover:bg-[#093d80] text-white font-semibold rounded text-xs"
                >
                  Resume Hard Disk Auto-Save
                </button>
              </div>
            )}

          {currentNav.id !== 'dashboard' &&
            !dismissedPortalWorkCard &&
            portalRecentWork &&
            (portalRecentWork.recent_work.length > 0 ||
              (portalRecentWork.last_module &&
                portalRecentWork.last_module !== currentNav.id &&
                allowedNav.some((n) => n.id === portalRecentWork.last_module))) &&
            (currentNav.id === 'staff-portal' ||
              currentNav.id === 'supervisor-dashboard' ||
              (userIsHr && currentNav.id === 'hr-documents')) && (
              <div className="mb-6 bg-white border border-slate-200 rounded-lg overflow-hidden shadow-xs">
                <div className="px-4 py-3 bg-slate-50/80 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <History className="w-4 h-4 text-[#0B4EA2]" />
                    <span className="text-xs font-semibold text-slate-900">Your Last Saved Work</span>
                    <span className="text-[11px] font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded">
                      Auto-Saved · {portalRecentWork.storage_status?.total_verified_backups ?? 0} Verified Backups
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    {portalRecentWork.last_module &&
                      portalRecentWork.last_module !== currentNav.id &&
                      allowedNav.some((n) => n.id === portalRecentWork.last_module) && (
                        <button
                          type="button"
                          onClick={() => navigateTo(portalRecentWork.last_module!)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-white bg-[#0B4EA2] hover:bg-[#093E82] rounded"
                        >
                          Resume:{' '}
                          {allowedNav.find((n) => n.id === portalRecentWork.last_module)?.label ||
                            portalRecentWork.last_module}
                          <ArrowRight className="w-3 h-3" />
                        </button>
                      )}
                    <button
                      type="button"
                      onClick={() => setDismissedPortalWorkCard(true)}
                      className="text-xs text-slate-500 hover:text-slate-800 px-1.5 py-0.5"
                      aria-label="Hide recent work"
                    >
                      Hide
                    </button>
                  </div>
                </div>
                {portalRecentWork.recent_work.length > 0 && (
                  <div className="divide-y divide-slate-100">
                    {portalRecentWork.recent_work.slice(0, 4).map((item) => {
                      const canOpen = allowedNav.some((n) => n.id === item.module_id);
                      return (
                        <div
                          key={item.id}
                          className="px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0 flex items-center gap-2">
                            <span className="font-semibold text-[#0B4EA2] bg-[#0B4EA2]/8 px-2 py-0.5 rounded text-[11px] shrink-0">
                              {item.module_label}
                            </span>
                            <span className="text-slate-700 truncate">
                              {item.details || `${item.action} · ${item.entity}`}
                            </span>
                          </div>
                          {canOpen && item.module_id !== currentNav.id && (
                            <button
                              type="button"
                              onClick={() => navigateTo(item.module_id)}
                              className="inline-flex items-center gap-1 text-[#0B4EA2] hover:text-[#093E82] font-medium shrink-0"
                            >
                              Open <ArrowRight className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          <ActiveWorkOrderStrip user={user} onNavigate={navigateTo} />
          <UniversalImportExportBar
            user={user}
            moduleId={currentNav.id}
            moduleLabel={currentNav.label}
            onImported={() => setDataRefreshVersion((v) => v + 1)}
          />
          <WorkOrderScopedView refreshVersion={dataRefreshVersion}>
            <PortalModuleErrorBoundary
              resetKey={`${currentNav.id}-${dataRefreshVersion}`}
              moduleLabel={currentNav.label}
              onReturnDashboard={() => navigateTo('dashboard')}
            >
              <Suspense fallback={<ModuleLoadingFallback />}>{renderActiveView()}</Suspense>
            </PortalModuleErrorBoundary>
          </WorkOrderScopedView>
        </main>

        <footer className="border-t border-slate-200 bg-white px-4 sm:px-6 py-3 pb-20 lg:pb-3 shrink-0">
          <div className="max-w-[1440px] mx-auto flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-slate-500">
            <div className="flex items-center gap-2">
              <CompanyLogoMark size={20} />
              <span className="font-semibold text-slate-800">{COMPANY_BRAND.companyName}</span>
              <span className="text-slate-300" aria-hidden="true">
                ·
              </span>
              <span>{COMPANY_BRAND.appTitle}</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="font-medium text-[#D32F2F]">{COMPANY_BRAND.tagline}</span>
              <span className="text-slate-300 hidden sm:inline" aria-hidden="true">
                ·
              </span>
              <span className="hidden sm:inline">IOCL Contracting &amp; Compliance Operations</span>
            </div>
          </div>
        </footer>
      </div>

      {/* Android / Mobile App Bottom Navigation Bar */}
      <nav
        aria-label="Mobile quick navigation"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-white border-t border-slate-200 shadow-[0_-2px_10px_rgba(15,23,42,0.06)] safe-area-bottom"
      >
        <div className="grid grid-cols-5 h-14">
          {allowedNav.slice(0, 4).map((item) => {
            const active = currentNav.id === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => navigateTo(item.id)}
                className={`flex flex-col items-center justify-center gap-0.5 px-1 text-[10px] font-medium transition-colors ${
                  active ? 'text-[#0B4EA2] font-semibold' : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                <span className={active ? 'text-[#0B4EA2]' : 'text-slate-400'}>{item.icon}</span>
                <span className="truncate max-w-full leading-tight">
                  {item.label.split(' ')[0]}
                </span>
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            className="flex flex-col items-center justify-center gap-0.5 px-1 text-[10px] font-medium text-slate-500 hover:text-slate-800"
          >
            <Menu className="w-4 h-4 text-slate-400" />
            <span className="leading-tight">More</span>
          </button>
        </div>
      </nav>

      <OfflineIndicator />

      {passwordModalOpen && (
        <Suspense fallback={null}>
          <ChangePasswordModal open={passwordModalOpen} onClose={() => setPasswordModalOpen(false)} />
        </Suspense>
      )}
      {user.role === 'admin' && ownerModalOpen && (
        <Suspense fallback={null}>
          <OwnerProfileModal
            open={ownerModalOpen}
            user={user}
            onClose={() => setOwnerModalOpen(false)}
            onUserUpdated={(updated) => setUser(updated)}
          />
        </Suspense>
      )}
      {(user.role === 'admin' || user.role === 'manager') && adminDuplicatePrompt && (
        <div
          className="fixed inset-0 z-[100] bg-slate-900/60 backdrop-blur-[1px] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="admin-dup-modal-title"
        >
          <div className="bg-white border border-slate-200 rounded-xl shadow-2xl max-w-xl w-full overflow-hidden">
            <div className="px-5 py-4 bg-amber-50 border-b border-amber-200 flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-lg bg-amber-100 border border-amber-300 flex items-center justify-center shrink-0 mt-0.5">
                  <Shield className="w-5 h-5 text-amber-800" />
                </div>
                <div>
                  <h3 id="admin-dup-modal-title" className="text-sm font-bold text-slate-900">
                    Duplicate {adminDuplicatePrompt.payload.entity_label || 'Record'} Detected
                  </h3>
                  <p className="text-xs text-amber-900 mt-0.5">
                    Choose whether to Merge with Existing, Skip, Mark Ignored &amp; Save, or Allow Duplicate Entry.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  const cur = adminDuplicatePrompt;
                  setAdminDuplicatePrompt(null);
                  cur.resolve({ action: 'skip' });
                }}
                className="p-1 text-slate-400 hover:text-slate-700 rounded"
                aria-label="Close duplicate warning"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div className="text-xs text-slate-700 leading-relaxed bg-slate-50 border border-slate-200 rounded-lg p-3">
                <span className="font-semibold text-slate-900">
                  {adminDuplicatePrompt.payload.field_label || 'Value'}:
                </span>{' '}
                <span className="font-mono text-slate-900">
                  {adminDuplicatePrompt.payload.attempted_value || '—'}
                </span>
                <p className="mt-1.5 text-slate-600">{adminDuplicatePrompt.payload.error}</p>
              </div>

              {adminDuplicatePrompt.payload.existing_matches &&
                adminDuplicatePrompt.payload.existing_matches.length > 0 && (
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-1.5">
                      Existing Matching Record(s)
                      {user.role === 'admin' && adminDuplicatePrompt.payload.can_merge_incoming
                        ? ' — Select target to Merge'
                        : ''}
                    </div>
                    <div className="max-h-44 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100">
                      {adminDuplicatePrompt.payload.existing_matches.map((m) => {
                        const numId = Number(m.id) || 0;
                        const selected = dupMergeTargetId === numId && numId > 0;
                        return (
                          <label
                            key={`${m.id}-${m.label}`}
                            className={`px-3 py-2 text-xs flex items-center justify-between gap-2 cursor-pointer ${
                              selected ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                            }`}
                          >
                            <div className="flex items-start gap-2 min-w-0">
                              {user.role === 'admin' && adminDuplicatePrompt.payload.can_merge_incoming && numId > 0 && (
                                <input
                                  type="radio"
                                  name="global-dup-merge-target"
                                  checked={selected}
                                  onChange={() => setDupMergeTargetId(numId)}
                                  className="mt-0.5 text-[#0B4EA2]"
                                />
                              )}
                              <div className="min-w-0">
                                <div className="font-semibold text-slate-900 truncate">{m.label}</div>
                                {m.details && <div className="text-slate-500 truncate mt-0.5">{m.details}</div>}
                              </div>
                            </div>
                            <span className="text-[11px] font-mono text-slate-500 shrink-0">#{m.id}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}

              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">
                  Optional Remark / Audit Note
                </label>
                <input
                  type="text"
                  value={dupDecisionNotes}
                  onChange={(e) => setDupDecisionNotes(e.target.value)}
                  placeholder="e.g. Same person updated / Intentional second record"
                  className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-[#0B4EA2]/30"
                />
              </div>

              <div className="text-[11px] text-slate-500 flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-[#0B4EA2] shrink-0" />
                <span>
                  Every Merge, Ignore, or Allow Duplicate action is marked in Duplicate Control &amp; recorded in the Audit Trail.
                </span>
              </div>
            </div>

            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  const cur = adminDuplicatePrompt;
                  setAdminDuplicatePrompt(null);
                  cur.resolve({ action: 'skip' });
                }}
                className="px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-md transition-colors"
              >
                Skip (Do Not Save)
              </button>
              {user.role === 'admin' &&
                adminDuplicatePrompt.payload.can_merge_incoming &&
                dupMergeTargetId > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const cur = adminDuplicatePrompt;
                      const targetId = dupMergeTargetId;
                      const notes = dupDecisionNotes.trim();
                      setAdminDuplicatePrompt(null);
                      cur.resolve({ action: 'merge', targetId, notes });
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-md shadow-xs transition-colors"
                  >
                    <GitMerge className="w-3.5 h-3.5" />
                    Merge with Existing (#{dupMergeTargetId})
                  </button>
                )}
              <button
                type="button"
                onClick={() => {
                  const cur = adminDuplicatePrompt;
                  const notes = dupDecisionNotes.trim();
                  setAdminDuplicatePrompt(null);
                  cur.resolve({ action: 'ignore', notes });
                }}
                className="px-3 py-2 text-xs font-semibold text-amber-900 bg-amber-100 border border-amber-300 hover:bg-amber-200 rounded-md transition-colors"
              >
                Ignore &amp; Save
              </button>
              <button
                type="button"
                onClick={() => {
                  const cur = adminDuplicatePrompt;
                  const notes = dupDecisionNotes.trim();
                  setAdminDuplicatePrompt(null);
                  cur.resolve({ action: 'allow', notes });
                }}
                className="px-3.5 py-2 text-xs font-semibold text-white bg-[#0B4EA2] hover:bg-[#083B7D] rounded-md shadow-xs transition-colors"
              >
                Allow Duplicate &amp; Save
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
    </WorkOrderProvider>
  );
}
