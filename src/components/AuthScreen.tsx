import React, { useEffect, useRef, useState } from 'react';
import {
  ShieldCheck,
  Building2,
  HardHat,
  Lock,
  Eye,
  EyeOff,
  UserPlus,
  Smartphone,
  CheckCircle2,
  Search,
  ArrowLeft,
  RotateCcw,
  FolderCheck,
} from 'lucide-react';
import { apiFetch, getRoleLabel, setAuthToken, type AuthUser, type LoginPortal, type UserRole } from '../lib/api';
import { signInAdminWithGoogleToken } from '../lib/firebase';
import { isAdminLoginRoute } from '../lib/publicSiteConfig';
import { InlineAlert, inputCls, labelCls, primaryBtnCls, secondaryBtnCls, StatusText } from './ui';
import { COMPANY_BRAND, CompanyLogoMark } from './CompanyBrand';
import { PWAInstallButton } from './PWAInstallBanner';
import loginHeroImage from '../assets/images/industrial_painting_blasting_bg_1796167423198.jpg';

const LOGIN_HERO_IMAGE = loginHeroImage;

interface AuthScreenProps {
  needsAdminSetup: boolean;
  currentPathname?: string;
  signedOutNotice?: string;
  onClearSignedOutNotice?: () => void;
  onBackToWebsite?: () => void;
  onAuthenticated: (user: AuthUser) => void;
  onAdminSetupComplete: () => void;
}

interface PublicLocation {
  id: number;
  name: string;
  work_type: string;
}

interface PublicContract {
  id: number;
  location_id: number;
  work_order_number: string;
  client_name: string;
}

interface RegStatusResult {
  id: number;
  full_name: string;
  mobile: string;
  date_of_birth: string;
  email: string;
  address: string;
  work_type: string;
  pan_number: string;
  bank_account_number: string;
  bank_ifsc: string;
  bank_name: string;
  uan_number: string;
  esic_ip_number: string;
  gate_pass_number: string;
  gate_pass_company: string;
  gate_pass_expiry: string;
  status: string;
  correction_notes: string;
  aadhaar_verification_status: string;
  gate_pass_status: string;
  approved_staff_code: string | null;
  manager_remarks: string;
  admin_remarks: string;
  created_at: string;
  location_name: string;
}

const PORTAL_META: Record<LoginPortal, { title: string; subtitle: string; scope: string; icon: React.ReactNode }> = {
  admin: {
    title: 'Admin Control Login',
    subtitle: 'Restricted administrator portal for company governance, financials, user management, and database backup & restore.',
    scope: 'All Sites · Financials · User Accounts · Cloud & SQLite Backup Controls',
    icon: <ShieldCheck className="w-4 h-4" />,
  },
  manager: {
    title: 'Staff Login',
    subtitle: 'Site-scoped operations for assigned locations, work orders, painting, scaffolding, expenses, RA bills, and bank uploads.',
    scope: 'Assigned Locations Only · Site Operations, Billing & Expenses',
    icon: <Building2 className="w-4 h-4" />,
  },
  hr: {
    title: 'HR Login',
    subtitle: 'Dedicated HR & compliance workspace for manpower, worker onboarding, attendance, payroll, statutory forms, and HR documents.',
    scope: 'Manpower & Registrations · Attendance & Payroll · HR & Worker Documents',
    icon: <FolderCheck className="w-4 h-4" />,
  },
  staff: {
    title: 'Worker Login',
    subtitle: 'Personal worker portal for Worker ID, attendance, salary history, work order assignment, and KYC status.',
    scope: 'Personal Profile & Worker ID · Own Attendance & Salary · Aadhaar & Gate Pass Status',
    icon: <HardHat className="w-4 h-4" />,
  },
};

function isAdminPath(pathname?: string): boolean {
  if (typeof pathname === 'string' && pathname.length > 0) {
    return isAdminLoginRoute(pathname);
  }
  if (typeof window === 'undefined') return false;
  return isAdminLoginRoute(window.location.pathname);
}

export function AuthScreen({
  needsAdminSetup,
  currentPathname,
  signedOutNotice,
  onClearSignedOutNotice,
  onBackToWebsite,
  onAuthenticated,
  onAdminSetupComplete,
}: AuthScreenProps) {
  const [viewMode, setViewMode] = useState<'login' | 'register' | 'status' | 'recover'>('login');
  const [isAdminPortal, setIsAdminPortal] = useState<boolean>(() => isAdminPath(currentPathname));
  const [portal, setPortal] = useState<LoginPortal>(() => (isAdminPath(currentPathname) ? 'admin' : 'manager'));
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mfaChallengeToken, setMfaChallengeToken] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [fullName, setFullName] = useState('');
  const [mobile, setMobile] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [error, setError] = useState('');
  const [suggestedPortal, setSuggestedPortal] = useState<LoginPortal | null>(null);
  const [success, setSuccess] = useState('');
  const [imgFailed, setImgFailed] = useState(false);

  const logoTapCountRef = useRef(0);
  const logoTapTimerRef = useRef<number | null>(null);
  const submittingRef = useRef(false);

  function openHiddenAdminLogin() {
    if (needsAdminSetup) return;
    setIsAdminPortal(true);
    setPortal('admin');
    setMfaChallengeToken('');
    setMfaCode('');
    setViewMode('login');
    setError('');
    setSuggestedPortal(null);
    setSuccess('');
  }

  function openTeamLogin(targetPortal: 'manager' | 'hr' | 'staff' = 'manager') {
    setIsAdminPortal(false);
    setPortal(targetPortal);
    setMfaChallengeToken('');
    setMfaCode('');
    setViewMode('login');
    setError('');
    setSuggestedPortal(null);
    setSuccess('');
    try {
      if (isAdminLoginRoute(window.location.pathname)) {
        window.history.replaceState(null, '', '/login');
      }
    } catch {
      // Ignore history restriction in embedded frames
    }
  }

  useEffect(() => {
    if (needsAdminSetup) return;
    if (isAdminPath(currentPathname)) {
      setIsAdminPortal(true);
      setPortal('admin');
      setViewMode('login');
    }
  }, [currentPathname, needsAdminSetup]);

  function handleHiddenAdminTap() {
    if (needsAdminSetup) return;
    if (logoTapTimerRef.current !== null) {
      window.clearTimeout(logoTapTimerRef.current);
    }
    logoTapCountRef.current += 1;
    if (logoTapCountRef.current >= 5) {
      logoTapCountRef.current = 0;
      logoTapTimerRef.current = null;
      if (isAdminPortal) {
        openTeamLogin('manager');
      } else {
        openHiddenAdminLogin();
      }
      return;
    }
    logoTapTimerRef.current = window.setTimeout(() => {
      logoTapCountRef.current = 0;
      logoTapTimerRef.current = null;
    }, 3000);
  }

  useEffect(() => {
    if (needsAdminSetup) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      const isHiddenAdminCombo =
        key === 'a' &&
        ((e.altKey && e.shiftKey) ||
          (e.ctrlKey && e.altKey) ||
          ((e.ctrlKey || e.metaKey) && e.shiftKey));
      if (isHiddenAdminCombo) {
        e.preventDefault();
        if (isAdminPortal) {
          openTeamLogin('manager');
        } else {
          openHiddenAdminLogin();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [needsAdminSetup, isAdminPortal]);

  useEffect(() => {
    return () => {
      if (logoTapTimerRef.current !== null) {
        window.clearTimeout(logoTapTimerRef.current);
      }
    };
  }, []);

  // Worker Self-Registration state
  const [pubLocations, setPubLocations] = useState<PublicLocation[]>([]);
  const [pubContracts, setPubContracts] = useState<PublicContract[]>([]);
  const [regForm, setRegForm] = useState({
    full_name: '',
    father_name: '',
    designation: '',
    skill_category: 'Unskilled',
    mobile: '',
    date_of_birth: '',
    email: '',
    password: '',
    confirm_password: '',
    address: '',
    work_type: 'Painting',
    requested_location_id: '',
    requested_contract_id: '',
    aadhaar_number: '',
    pan_number: '',
    bank_account_number: '',
    bank_ifsc: '',
    bank_name: '',
    uan_number: '',
    esic_ip_number: '',
    pmjjby_enrolled: false,
    pmsby_enrolled: false,
    gate_pass_number: '',
    gate_pass_company: '',
    gate_pass_expiry: '',
  });
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [aadhaarFile, setAadhaarFile] = useState<File | null>(null);
  const [gatePassFile, setGatePassFile] = useState<File | null>(null);
  const [panFile, setPanFile] = useState<File | null>(null);
  const [bankProofFile, setBankProofFile] = useState<File | null>(null);
  const [pmjjbyFile, setPmjjbyFile] = useState<File | null>(null);
  const [pmsbyFile, setPmsbyFile] = useState<File | null>(null);

  // Mobile OTP state (for Worker Registration)
  const [otpSent, setOtpSent] = useState(false);
  const [otpCode, setOtpCode] = useState('');
  const [previewOtp, setPreviewOtp] = useState('');
  const [otpVerifiedToken, setOtpVerifiedToken] = useState('');
  const [otpBusy, setOtpBusy] = useState(false);

  // Status check & correction resubmission state
  const [statusDob, setStatusDob] = useState('');
  const [statusEmail, setStatusEmail] = useState('');
  const [statusMobile, setStatusMobile] = useState('');
  const [statusResult, setStatusResult] = useState<RegStatusResult | null>(null);
  const [resubmitForm, setResubmitForm] = useState({
    address: '',
    pan_number: '',
    bank_account_number: '',
    bank_ifsc: '',
    bank_name: '',
    uan_number: '',
    esic_ip_number: '',
    gate_pass_number: '',
    gate_pass_company: '',
    gate_pass_expiry: '',
  });

  // Old Account Recovery state
  const [recEmail, setRecEmail] = useState('');
  const [recMobile, setRecMobile] = useState('');
  const [recOtpSent, setRecOtpSent] = useState(false);
  const [recOtpCode, setRecOtpCode] = useState('');
  const [recPreviewOtp, setRecPreviewOtp] = useState('');
  const [recAccountInfo, setRecAccountInfo] = useState<{
    fullName: string;
    role: UserRole;
    isDeactivated: boolean;
  } | null>(null);
  const [recNewPassword, setRecNewPassword] = useState('');
  const [recConfirmPassword, setRecConfirmPassword] = useState('');

  useEffect(() => {
    if (viewMode === 'register' && !needsAdminSetup) {
      apiFetch<{ locations: PublicLocation[]; contracts: PublicContract[] }>('/api/public/registration-options')
        .then((res) => {
          setPubLocations(res.locations || []);
          setPubContracts(res.contracts || []);
          if (!regForm.requested_location_id && res.locations?.[0]) {
            setRegForm((prev) => ({ ...prev, requested_location_id: String(res.locations[0].id) }));
          }
        })
        .catch(() => {});
    }
  }, [viewMode, needsAdminSetup]);

  async function handleFirstAdminSetup(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    if (password.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setLoading(true);
    try {
      const res = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/setup-admin', {
        method: 'POST',
        body: { full_name: fullName, email, mobile, password },
      });
      setAuthToken(res.token);
      onAdminSetupComplete();
      onAuthenticated(res.user);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Setup failed');
    } finally {
      setLoading(false);
    }
  }

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    if (submittingRef.current) return;
    const cleanIdentifier = email
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/\u00A0/g, ' ')
      .trim();
    if (!cleanIdentifier || !password) {
      setError('Please enter your email or mobile number and password.');
      return;
    }
    submittingRef.current = true;
    setError('');
    setSuggestedPortal(null);
    setSuccess('');
    setLoading(true);
    try {
      const res = await apiFetch<{
        token?: string;
        user?: AuthUser;
        mfa_required?: boolean;
        mfa_challenge_token?: string;
      }>('/api/auth/login', {
        method: 'POST',
        body: { email: cleanIdentifier, password, portal },
        timeoutMs: 15000,
      });
      if (res.mfa_required && res.mfa_challenge_token) {
        setMfaChallengeToken(res.mfa_challenge_token);
        setMfaCode('');
        setSuccess('Password verified. Enter the 6-digit code from your Authenticator App or a recovery code.');
        return;
      }
      if (res.token && res.user) {
        setAuthToken(res.token);
        onAuthenticated(res.user);
      } else {
        setError('Sign in did not return a valid session. Please try again.');
      }
    } catch (err: unknown) {
      const errWithMeta = err as Error & {
        status?: number;
        code?: string;
        payload?: { expected_portal?: LoginPortal };
      };
      const expected = errWithMeta?.payload?.expected_portal;
      if (!isAdminPortal && expected && (expected === 'manager' || expected === 'hr' || expected === 'staff')) {
        setSuggestedPortal(expected);
      }
      if (errWithMeta?.code === 'DB_UNAVAILABLE' || errWithMeta?.status === 503) {
        setError(
          errWithMeta.message ||
            'Database is temporarily busy or unavailable. Please wait a moment and try again.'
        );
      } else if (errWithMeta?.code === 'SERVER_ERROR' || (errWithMeta?.status && errWithMeta.status >= 500)) {
        setError(
          errWithMeta.message ||
            'Authentication service encountered a temporary server error. Please try again.'
        );
      } else {
        setError(err instanceof Error && err.message ? err.message : 'Sign in failed. Please try again.');
      }
    } finally {
      submittingRef.current = false;
      setLoading(false);
    }
  }

  async function handleVerifyAdminMfa(e: React.FormEvent) {
    e.preventDefault();
    if (submittingRef.current) return;
    submittingRef.current = true;
    setError('');
    setSuccess('');
    setLoading(true);
    try {
      const res = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/mfa/login-verify', {
        method: 'POST',
        body: { mfa_challenge_token: mfaChallengeToken, code: mfaCode.trim() },
        timeoutMs: 15000,
      });
      setMfaChallengeToken('');
      setMfaCode('');
      setAuthToken(res.token);
      onAuthenticated(res.user);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Verification failed');
    } finally {
      submittingRef.current = false;
      setLoading(false);
    }
  }

  async function handleAdminGoogleLogin() {
    if (!isAdminPortal || submittingRef.current) return;
    submittingRef.current = true;
    setError('');
    setSuggestedPortal(null);
    setSuccess('');
    setGoogleLoading(true);
    try {
      const googleAuth = await signInAdminWithGoogleToken();
      const res = await apiFetch<{
        token?: string;
        user?: AuthUser;
        mfa_required?: boolean;
        mfa_challenge_token?: string;
      }>('/api/auth/google-admin-login', {
        method: 'POST',
        body: { id_token: googleAuth.idToken },
        timeoutMs: 15000,
      });
      if (res.mfa_required && res.mfa_challenge_token) {
        setMfaChallengeToken(res.mfa_challenge_token);
        setMfaCode('');
        setSuccess('Google Admin identity verified. Enter the 6-digit code from your Authenticator App or a recovery code.');
        return;
      }
      if (res.token && res.user) {
        setAuthToken(res.token);
        onAuthenticated(res.user);
      } else {
        setError('Google Admin sign-in did not return a valid session. Please try again.');
      }
    } catch (err: unknown) {
      const fbErr = err as { code?: string; status?: number; message?: string };
      if (fbErr?.code === 'auth/popup-closed-by-user' || fbErr?.code === 'auth/cancelled-popup-request') {
        setError('Google sign-in popup was closed before completing verification.');
      } else if (fbErr?.code === 'auth/popup-blocked') {
        setError('Browser blocked the Google sign-in popup. Please allow popups for this site and try again.');
      } else if (fbErr?.code === 'DB_UNAVAILABLE' || fbErr?.status === 503) {
        setError(
          fbErr.message ||
            'Database is temporarily busy or unavailable. Please wait a moment and try again.'
        );
      } else if (fbErr?.code === 'SERVER_ERROR' || (fbErr?.status && fbErr.status >= 500)) {
        setError(
          fbErr.message ||
            'Authentication service encountered a temporary server error. Please try again.'
        );
      } else {
        setError(err instanceof Error && err.message ? err.message : 'Google Admin sign-in failed. Please try again.');
      }
    } finally {
      submittingRef.current = false;
      setGoogleLoading(false);
    }
  }

  async function handleSendOtp() {
    setError('');
    setSuccess('');
    if (!regForm.mobile.trim()) {
      setError('Enter your 10-digit mobile number first.');
      return;
    }
    setOtpBusy(true);
    try {
      const res = await apiFetch<{ ok: boolean; deliveryMode: string; previewOtp?: string }>('/api/public/otp/send', {
        method: 'POST',
        body: { mobile: regForm.mobile.trim() },
      });
      setOtpSent(true);
      setOtpVerifiedToken('');
      setPreviewOtp(res.previewOtp || '');
      setSuccess(
        res.previewOtp
          ? `OTP generated for ${regForm.mobile.trim()}. Preview OTP: ${res.previewOtp}`
          : `6-digit OTP sent via SMS to ${regForm.mobile.trim()}.`
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not send OTP');
    } finally {
      setOtpBusy(false);
    }
  }

  async function handleVerifyOtp() {
    setError('');
    setSuccess('');
    setOtpBusy(true);
    try {
      const res = await apiFetch<{ ok: boolean; verifiedToken: string }>('/api/public/otp/verify', {
        method: 'POST',
        body: { mobile: regForm.mobile.trim(), code: otpCode.trim() },
      });
      setOtpVerifiedToken(res.verifiedToken);
      setSuccess('Mobile number verified via OTP. You may now complete your Worker Registration.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'OTP verification failed');
    } finally {
      setOtpBusy(false);
    }
  }

  async function handleWorkerRegister(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSuccess('');
    if (!regForm.date_of_birth) {
      setError('Date of Birth is required for Worker registration.');
      return;
    }
    if (regForm.password.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }
    if (regForm.password !== regForm.confirm_password) {
      setError('Passwords do not match.');
      return;
    }

    setLoading(true);
    try {
      const fd = new FormData();
      fd.append('full_name', regForm.full_name.trim());
      fd.append('father_name', regForm.father_name.trim());
      fd.append('designation', regForm.designation.trim());
      fd.append('skill_category', regForm.skill_category);
      fd.append('mobile', regForm.mobile.trim());
      fd.append('date_of_birth', regForm.date_of_birth);
      if (otpVerifiedToken) fd.append('otp_verified_token', otpVerifiedToken);
      if (regForm.email.trim()) fd.append('email', regForm.email.trim());
      fd.append('password', regForm.password);
      fd.append('address', regForm.address.trim());
      fd.append('work_type', regForm.work_type);
      fd.append('requested_location_id', regForm.requested_location_id);
      if (regForm.requested_contract_id) fd.append('requested_contract_id', regForm.requested_contract_id);
      fd.append('aadhaar_number', regForm.aadhaar_number.trim());
      fd.append('pan_number', regForm.pan_number.trim().toUpperCase());
      fd.append('bank_account_number', regForm.bank_account_number.trim());
      fd.append('bank_ifsc', regForm.bank_ifsc.trim().toUpperCase());
      fd.append('bank_name', regForm.bank_name.trim());
      fd.append('uan_number', regForm.uan_number.trim());
      fd.append('esic_ip_number', regForm.esic_ip_number.trim());
      fd.append('pmjjby_enrolled', regForm.pmjjby_enrolled ? '1' : '0');
      fd.append('pmsby_enrolled', regForm.pmsby_enrolled ? '1' : '0');
      fd.append('gate_pass_number', regForm.gate_pass_number.trim());
      fd.append('gate_pass_company', regForm.gate_pass_company.trim());
      fd.append('gate_pass_expiry', regForm.gate_pass_expiry);
      if (photoFile) fd.append('photo', photoFile);
      if (aadhaarFile) fd.append('aadhaar_doc', aadhaarFile);
      if (gatePassFile) fd.append('gate_pass_doc', gatePassFile);
      if (panFile) fd.append('pan_doc', panFile);
      if (bankProofFile) fd.append('bank_proof_doc', bankProofFile);
      if (pmjjbyFile) fd.append('pmjjby_doc', pmjjbyFile);
      if (pmsbyFile) fd.append('pmsby_doc', pmsbyFile);

      const res = await apiFetch<{ message: string }>('/api/public/staff-register', {
        method: 'POST',
        body: fd,
        isFormData: true,
      });
      setSuccess(res.message);
      setStatusDob(regForm.date_of_birth);
      setStatusEmail(regForm.email.trim());
      setStatusMobile(regForm.mobile.trim());
      setOtpSent(false);
      setOtpCode('');
      setPreviewOtp('');
      setOtpVerifiedToken('');
      setRegForm({
        full_name: '',
        father_name: '',
        designation: '',
        skill_category: 'Unskilled',
        mobile: '',
        date_of_birth: '',
        email: '',
        password: '',
        confirm_password: '',
        address: '',
        work_type: 'Painting',
        requested_location_id: pubLocations[0] ? String(pubLocations[0].id) : '',
        requested_contract_id: '',
        aadhaar_number: '',
        pan_number: '',
        bank_account_number: '',
        bank_ifsc: '',
        bank_name: '',
        uan_number: '',
        esic_ip_number: '',
        pmjjby_enrolled: false,
        pmsby_enrolled: false,
        gate_pass_number: '',
        gate_pass_company: '',
        gate_pass_expiry: '',
      });
      setPhotoFile(null);
      setAadhaarFile(null);
      setGatePassFile(null);
      setPanFile(null);
      setBankProofFile(null);
      setPmjjbyFile(null);
      setPmsbyFile(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Worker registration failed');
    } finally {
      setLoading(false);
    }
  }

  async function handleCheckStatus(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSuccess('');
    setStatusResult(null);
    setLoading(true);
    try {
      const res = await apiFetch<{ registration: RegStatusResult }>('/api/public/staff-registration-status', {
        method: 'POST',
        body: {
          mobile: statusMobile.trim(),
          date_of_birth: statusDob.trim() || undefined,
          email: statusEmail.trim() || undefined,
        },
      });
      setStatusResult(res.registration);
      setResubmitForm({
        address: res.registration.address || '',
        pan_number: res.registration.pan_number || '',
        bank_account_number: res.registration.bank_account_number || '',
        bank_ifsc: res.registration.bank_ifsc || '',
        bank_name: res.registration.bank_name || '',
        uan_number: res.registration.uan_number || '',
        esic_ip_number: res.registration.esic_ip_number || '',
        gate_pass_number: res.registration.gate_pass_number || '',
        gate_pass_company: res.registration.gate_pass_company || '',
        gate_pass_expiry: res.registration.gate_pass_expiry || '',
      });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Registration status lookup failed');
    } finally {
      setLoading(false);
    }
  }

  async function handleResubmitCorrection(e: React.FormEvent) {
    e.preventDefault();
    if (!statusResult) return;
    setError('');
    setSuccess('');
    setLoading(true);
    try {
      await apiFetch('/api/public/staff-registration-resubmit', {
        method: 'POST',
        body: {
          registration_id: statusResult.id,
          mobile: statusResult.mobile || statusMobile.trim(),
          date_of_birth: statusResult.date_of_birth || statusDob.trim(),
          ...resubmitForm,
        },
      });
      setSuccess('Corrected KYC details submitted. Your application is back in the Staff & Admin review queue.');
      setStatusResult({ ...statusResult, status: 'Pending Manager Review', correction_notes: '' });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Correction resubmission failed');
    } finally {
      setLoading(false);
    }
  }

  async function handleSendRecoveryOtp(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSuccess('');
    setLoading(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        message?: string;
      }>('/api/public/account-recovery/send-otp', {
        method: 'POST',
        body: { email: recEmail.trim(), mobile: recMobile.trim() },
      });
      setRecOtpSent(true);
      setRecPreviewOtp('');
      setRecAccountInfo(null);
      setSuccess(
        res.message || `If a matching account exists, a recovery OTP has been sent to ${recMobile.trim()}.`
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not initiate account recovery');
    } finally {
      setLoading(false);
    }
  }

  async function handleConfirmAccountRecovery(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSuccess('');
    if (recNewPassword.length < 8) {
      setError('New password must be at least 8 characters long.');
      return;
    }
    if (recNewPassword !== recConfirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiFetch<{ ok: boolean; isDeactivated: boolean; role: UserRole; subRole?: string; message: string }>(
        '/api/public/account-recovery/reset',
        {
          method: 'POST',
          body: {
            email: recEmail.trim(),
            mobile: recMobile.trim(),
            code: recOtpCode.trim(),
            new_password: recNewPassword,
          },
        }
      );
      setSuccess(res.message);
      setEmail(recEmail.trim());
      if (res.role === 'manager' && /\bhr\b/i.test(res.subRole || '')) {
        openTeamLogin('hr');
      } else {
        openTeamLogin(res.role === 'staff' ? 'staff' : 'manager');
      }
      setRecOtpSent(false);
      setRecOtpCode('');
      setRecPreviewOtp('');
      setRecNewPassword('');
      setRecConfirmPassword('');
      setRecAccountInfo(null);
      if (!res.isDeactivated) {
        setViewMode('login');
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Account recovery failed');
    } finally {
      setLoading(false);
    }
  }

  const meta = PORTAL_META[portal];
  const filteredPubContracts = pubContracts.filter(
    (c) => !regForm.requested_location_id || c.location_id === Number(regForm.requested_location_id)
  );

  return (
    <div className="min-h-screen relative overflow-hidden bg-[#061B3A] grid grid-cols-1 lg:grid-cols-12 items-stretch">
      {/* Full-bleed responsive industrial painting & blasting refinery background */}
      <div className="fixed inset-0 lg:absolute lg:inset-0 pointer-events-none select-none z-0">
        {!imgFailed ? (
          <img
            src={LOGIN_HERO_IMAGE}
            alt="Industrial painting and blasting operations at refinery plant"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="w-full h-full object-cover object-center"
          />
        ) : (
          <div className="w-full h-full bg-gradient-to-br from-[#061B3A] via-[#0B3B8C] to-[#0A2540]" />
        )}
        {/* Measured navy, royal blue, and subtle warm orange corporate gradient scrim */}
        <div className="absolute inset-0 bg-gradient-to-br from-[#061B3A]/85 via-[#0A2E6E]/70 to-[#061B3A]/82" />
        <div className="absolute inset-0 bg-gradient-to-tr from-[#061B3A]/75 via-transparent to-[#F97316]/18" />

        {/* Subtle corporate blue-orange flowing curves */}
        <svg
          className="absolute inset-0 w-full h-full opacity-90"
          viewBox="0 0 1440 900"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id="gkBlueCurve" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#1D4ED8" stopOpacity="0.34" />
              <stop offset="55%" stopColor="#0B4EA2" stopOpacity="0.16" />
              <stop offset="100%" stopColor="#061B3A" stopOpacity="0" />
            </linearGradient>
            <linearGradient id="gkOrangeRibbon" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#F97316" stopOpacity="0.55" />
              <stop offset="50%" stopColor="#FB923C" stopOpacity="0.28" />
              <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0.12" />
            </linearGradient>
            <linearGradient id="gkBottomBlueWave" x1="0%" y1="100%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#061B3A" stopOpacity="0.72" />
              <stop offset="60%" stopColor="#1D4ED8" stopOpacity="0.22" />
              <stop offset="100%" stopColor="#F97316" stopOpacity="0.18" />
            </linearGradient>
          </defs>
          <path
            d="M0,0 L760,0 C620,180 420,270 210,330 C115,357 45,380 0,410 Z"
            fill="url(#gkBlueCurve)"
          />
          <path
            d="M0,695 C270,620 510,775 820,735 C1085,700 1275,585 1440,515 L1440,900 L0,900 Z"
            fill="url(#gkBottomBlueWave)"
          />
          <path
            d="M0,735 C295,665 525,805 855,760 C1120,724 1295,620 1440,555"
            fill="none"
            stroke="url(#gkOrangeRibbon)"
            strokeWidth="3"
          />
          <path
            d="M0,752 C305,685 540,822 870,778 C1130,744 1300,645 1440,582"
            fill="none"
            stroke="#FFFFFF"
            strokeOpacity="0.14"
            strokeWidth="1.5"
          />
        </svg>
      </div>

      {/* Top corporate navy-royal-orange stripe */}
      <div className="fixed top-0 inset-x-0 h-1.5 flex z-20 lg:absolute">
        <div className="w-2/3 bg-gradient-to-r from-[#0A2540] via-[#1D4ED8] to-[#0B4EA2]" />
        <div className="w-1/3 bg-gradient-to-r from-[#F97316] to-[#EA580C]" />
      </div>

      {/* Left architectural brand panel */}
      <div className="hidden lg:flex lg:col-span-5 relative z-10 overflow-hidden text-white flex-col justify-between p-10 bg-gradient-to-r from-[#061B3A]/72 via-[#082552]/54 to-transparent border-r border-white/10">
        <div className="relative z-10">
          <div className="flex items-center gap-3.5">
            <div
              onClick={handleHiddenAdminTap}
              className="bg-white rounded-xl p-1.5 shadow-md ring-1 ring-white/30 select-none"
            >
              <CompanyLogoMark size={50} />
            </div>
            <div className="min-w-0">
              <div className="text-xl font-bold tracking-tight text-white leading-tight">
                M/S Gulshan Kumar
              </div>
              <div className="text-xs font-semibold text-blue-100 mt-0.5">
                {COMPANY_BRAND.appTitle}
              </div>
              <div className="text-[11px] font-medium text-orange-300 mt-0.5 tracking-wide">
                {COMPANY_BRAND.tagline}
              </div>
            </div>
          </div>
        </div>

        <div className="relative z-10 max-w-md">
          <div className="inline-flex items-center gap-2 text-xs font-semibold tracking-wide text-orange-300 mb-3">
            <ShieldCheck className="w-4 h-4 text-[#F97316]" />
            <span>Safety First... Always</span>
          </div>
          <h2 className="text-3xl font-bold leading-tight tracking-tight text-white">
            Industrial Painting, Blasting &amp; Workforce Control.
          </h2>
          <p className="mt-4 text-sm leading-relaxed text-blue-50/90">
            Unified contractor management for M/S Gulshan Kumar — covering industrial painting, abrasive blasting,
            site-wise expenses, materials, bank transactions, receipts, workforce attendance, payroll &amp; payslips,
            RA bills, measurements, and statutory compliance (Annexure IV, Form A, Form C, Form D &amp; PF/ESIC).
          </p>
          <div className="mt-6 pt-5 border-t border-white/20 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-blue-100">
            <span>Industrial Coating &amp; Blasting</span>
            <span aria-hidden="true">·</span>
            <span>INR Financial Control</span>
            <span aria-hidden="true">·</span>
            <span>Role-Based Portals</span>
          </div>
        </div>
      </div>

      {/* Right login / first-run setup / worker registration / account recovery panel */}
      <div className="lg:col-span-7 relative z-10 flex items-center justify-center p-5 sm:p-8 overflow-y-auto">
        <div
          className={`w-full ${
            viewMode === 'register' ? 'max-w-2xl' : 'max-w-lg'
          } bg-white/95 backdrop-blur-sm border border-white/80 rounded-lg overflow-hidden shadow-2xl`}
        >
          <div className="h-1.5 flex">
            <div className="w-2/3 bg-gradient-to-r from-[#0A2540] via-[#1D4ED8] to-[#0B4EA2]" />
            <div className="w-1/3 bg-gradient-to-r from-[#F97316] to-[#EA580C]" />
          </div>
          <div className="p-6 sm:p-8">
          <div className="lg:hidden mb-5 pb-4 border-b border-slate-200 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div
                onClick={handleHiddenAdminTap}
                className="bg-white rounded-lg p-1 border border-slate-200 shadow-2xs shrink-0 select-none"
              >
                <CompanyLogoMark size={42} />
              </div>
              <div className="min-w-0">
                <div className="text-base font-bold text-[#0A2540] leading-tight truncate">
                  M/S Gulshan Kumar
                </div>
                <div className="text-xs font-semibold text-[#1D4ED8] leading-tight mt-0.5 truncate">
                  {COMPANY_BRAND.appTitle}
                </div>
                <div className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#EA580C] mt-0.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-[#F97316] shrink-0" />
                  <span>Safety First... Always</span>
                </div>
              </div>
            </div>
            <PWAInstallButton variant="login" />
          </div>

          <div className="hidden lg:flex items-center justify-between gap-3 mb-3">
            {onBackToWebsite ? (
              <button
                type="button"
                onClick={onBackToWebsite}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-[#0B4EA2] transition-colors"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Company Website</span>
              </button>
            ) : (
              <span />
            )}
            <PWAInstallButton variant="login" />
          </div>

          {onBackToWebsite && (
            <div className="lg:hidden mb-3">
              <button
                type="button"
                onClick={onBackToWebsite}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-[#0B4EA2] transition-colors"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back to Company Website</span>
              </button>
            </div>
          )}

          {signedOutNotice && (
            <div className="mb-4">
              <InlineAlert type="info" message={signedOutNotice} onDismiss={onClearSignedOutNotice} />
            </div>
          )}

          {needsAdminSetup ? (
            <div>
              <div className="text-xs font-medium text-[#0B4EA2]">First-Time Workspace Setup</div>
              <h1 className="mt-1 text-2xl font-bold text-slate-900">Create Boss Admin Account</h1>
              <p className="mt-2 text-sm text-slate-600">
                Configure your primary Administrator account for M/S Gulshan Kumar to manage locations, staff,
                contracts, workers, payroll, and statutory compliance.
              </p>

              <form onSubmit={handleFirstAdminSetup} className="mt-6 space-y-4">
                {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}

                <div>
                  <label className={labelCls}>Administrator Full Name</label>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="e.g. Rajesh Kulkarni"
                    className={inputCls}
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className={labelCls}>Admin Email Address</label>
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="admin@company.in"
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Mobile Number</label>
                    <input
                      type="tel"
                      value={mobile}
                      onChange={(e) => setMobile(e.target.value)}
                      placeholder="+91 98XXXXXXXX"
                      className={inputCls}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className={labelCls}>Password (min 8 chars)</label>
                    <input
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={8}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Create strong password"
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Confirm Password</label>
                    <input
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={8}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Re-enter password"
                      className={inputCls}
                    />
                  </div>
                </div>

                <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showPassword}
                    onChange={(e) => setShowPassword(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Show passwords
                </label>

                <button type="submit" disabled={loading} className={`${primaryBtnCls} w-full py-2.5 mt-2`}>
                  <Lock className="w-4 h-4" />
                  {loading ? 'Securing Admin Account...' : 'Create Admin Account & Sign In'}
                </button>
              </form>
            </div>
          ) : viewMode === 'login' ? (
            <div>
              {isAdminPortal ? (
                <div className="pb-4 border-b border-slate-200 flex items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-2.5 text-xs font-semibold text-slate-900">
                    <span className="w-8 h-8 rounded-md bg-slate-900 text-orange-300 inline-flex items-center justify-center shrink-0">
                      <ShieldCheck className="w-4 h-4" />
                    </span>
                    <div>
                      <div className="text-slate-900 font-semibold">Administrator Access</div>
                      <div className="text-[11px] font-normal text-slate-500">
                        Restricted Admin Control Portal
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => openTeamLogin('manager')}
                    className="inline-flex items-center gap-1 text-xs font-medium text-[#0B4EA2] hover:underline whitespace-nowrap"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    Staff / HR / Worker Login
                  </button>
                </div>
              ) : (
                <div>
                  <div className="text-xs font-medium text-slate-500">Select Login Portal</div>
                  <div className="mt-2 grid grid-cols-3 gap-1 p-1 bg-slate-100 rounded-md" role="tablist">
                    {(['manager', 'hr', 'staff'] as const).map((r) => {
                      const active = portal === r;
                      return (
                        <button
                          key={r}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => {
                            setPortal(r);
                            setError('');
                            setSuggestedPortal(null);
                            setSuccess('');
                          }}
                          className={`flex items-center justify-center gap-1.5 py-2 px-2 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                            active ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {PORTAL_META[r].icon}
                          <span>{getRoleLabel(r)}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="mt-5">
                <h1 className="text-2xl font-bold text-slate-900">{meta.title}</h1>
                <p className="mt-1.5 text-sm text-slate-600">{meta.subtitle}</p>
                <div className="mt-2 text-xs text-slate-500">{meta.scope}</div>
              </div>

              {mfaChallengeToken ? (
                <form onSubmit={handleVerifyAdminMfa} className="mt-6 space-y-4">
                  {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
                  {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

                  <div>
                    <label className={labelCls}>Authenticator Code (6 digits) or Recovery Code</label>
                    <input
                      type="text"
                      required
                      autoFocus
                      autoComplete="one-time-code"
                      value={mfaCode}
                      onChange={(e) => setMfaCode(e.target.value)}
                      placeholder="123456 or XXXXX-XXXXX"
                      className={`${inputCls} font-mono tracking-wider`}
                    />
                  </div>

                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setMfaChallengeToken('');
                        setMfaCode('');
                        setError('');
                        setSuccess('');
                      }}
                      className={secondaryBtnCls}
                    >
                      <ArrowLeft className="w-4 h-4" />
                      Back
                    </button>
                    <button
                      type="submit"
                      disabled={loading}
                      className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors disabled:opacity-50"
                    >
                      <ShieldCheck className="w-4 h-4" />
                      {loading ? 'Verifying 2FA...' : 'Verify & Sign In'}
                    </button>
                  </div>
                </form>
              ) : (
                <form onSubmit={handleLogin} className="mt-6 space-y-4">
                  {error && (
                    <div className="space-y-2">
                      <InlineAlert
                        type="error"
                        message={error}
                        onDismiss={() => {
                          setError('');
                          setSuggestedPortal(null);
                        }}
                      />
                      {suggestedPortal && suggestedPortal !== 'admin' && (
                        <button
                          type="button"
                          onClick={() => openTeamLogin(suggestedPortal)}
                          className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-semibold text-white bg-[#0B4EA2] hover:bg-[#093D82] rounded-md transition-colors"
                        >
                          {PORTAL_META[suggestedPortal].icon}
                          <span>Switch to {PORTAL_META[suggestedPortal].title}</span>
                        </button>
                      )}
                    </div>
                  )}
                  {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

                  <div>
                    <label className={labelCls}>
                      {portal === 'admin'
                        ? 'Admin Email or Mobile Number'
                        : portal === 'staff'
                        ? 'Worker ID, Mobile Number, or Email'
                        : 'Email or Mobile Number'}
                    </label>
                    <input
                      type="text"
                      required
                      autoComplete="username"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder={
                        portal === 'admin'
                          ? 'admin@company.in or 98XXXXXXXX'
                          : portal === 'hr'
                          ? 'hr@company.in or 98XXXXXXXX'
                          : portal === 'manager'
                          ? 'staff@company.in or 98XXXXXXXX'
                          : 'SL-2026-0001, 9876543210, or email'
                      }
                      className={inputCls}
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between">
                      <label className={labelCls}>Password</label>
                      {!isAdminPortal && (
                        <button
                          type="button"
                          onClick={() => {
                            setError('');
                            setSuccess('');
                            setRecEmail(email);
                            setRecOtpSent(false);
                            setRecAccountInfo(null);
                            setViewMode('recover');
                          }}
                          className="text-xs font-medium text-[#0B4EA2] hover:underline mb-1"
                        >
                          Recover Old Account?
                        </button>
                      )}
                    </div>
                    <div className="relative">
                      <input
                        type={showPassword ? 'text' : 'password'}
                        required
                        autoComplete="current-password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="Enter your password"
                        className={`${inputCls} pr-10`}
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-1"
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                      >
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={loading || googleLoading}
                    className={`${
                      isAdminPortal
                        ? 'inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors disabled:opacity-50'
                        : `${primaryBtnCls} py-2.5`
                    } w-full mt-2`}
                  >
                    <Lock className="w-4 h-4" />
                    {loading ? 'Verifying Credentials...' : `Sign In to ${meta.title}`}
                  </button>

                  {isAdminPortal && (
                    <div className="pt-2 space-y-2.5">
                      <div className="relative flex items-center py-1">
                        <div className="flex-grow border-t border-slate-200" />
                        <span className="mx-3 shrink-0 text-[11px] font-medium uppercase tracking-wider text-slate-400">
                          Or Authorized Admin Google Account
                        </span>
                        <div className="flex-grow border-t border-slate-200" />
                      </div>
                      <button
                        type="button"
                        disabled={loading || googleLoading}
                        onClick={handleAdminGoogleLogin}
                        className="inline-flex w-full items-center justify-center gap-2.5 rounded-md border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-800 shadow-xs transition-colors hover:bg-slate-50 hover:border-slate-400 disabled:opacity-50"
                      >
                        <ShieldCheck className="w-4 h-4 text-[#0B4EA2]" />
                        {googleLoading ? 'Verifying Admin Google Account...' : 'Sign in with Authorized Admin Google Account'}
                      </button>
                    </div>
                  )}
                </form>
              )}

              {!isAdminPortal ? (
                <div className="mt-6 pt-5 border-t border-slate-200 space-y-3 text-xs">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setError('');
                        setSuggestedPortal(null);
                        setSuccess('');
                        setViewMode('register');
                      }}
                      className="inline-flex items-center gap-1.5 font-medium text-[#0B4EA2] hover:underline"
                    >
                      <UserPlus className="w-3.5 h-3.5" />
                      New Worker? Self-Register with OTP &amp; Gate Pass
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setError('');
                        setSuggestedPortal(null);
                        setSuccess('');
                        setViewMode('status');
                      }}
                      className="inline-flex items-center gap-1.5 text-slate-600 hover:text-slate-900 font-medium"
                    >
                      <Search className="w-3.5 h-3.5" />
                      Check Application Status
                    </button>
                  </div>
                </div>
              ) : (
                <div className="mt-6 pt-4 border-t border-slate-200 text-xs text-slate-500 flex items-center justify-between gap-2">
                  <span>Restricted Administrator Access · Protected with rate-limiting &amp; optional Authenticator 2FA.</span>
                </div>
              )}
            </div>
          ) : viewMode === 'recover' ? (
            <div>
              <div className="flex items-center justify-between gap-2 pb-4 border-b border-slate-200">
                <div>
                  <h1 className="text-xl font-bold text-slate-900">Recover Old User Account</h1>
                  <p className="text-xs text-slate-600 mt-0.5">
                    Verify your registered email and mobile number via OTP to reset your password and check account status.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setError('');
                    setSuccess('');
                    setRecOtpSent(false);
                    setViewMode('login');
                  }}
                  className={`${secondaryBtnCls} text-xs py-1.5`}
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  Back to Login
                </button>
              </div>

              <div className="mt-5 space-y-4">
                {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
                {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

                {!recOtpSent ? (
                  <form onSubmit={handleSendRecoveryOtp} className="space-y-4">
                    <div>
                      <label className={labelCls}>Registered Email Address</label>
                      <input
                        type="email"
                        required
                        value={recEmail}
                        onChange={(e) => setRecEmail(e.target.value)}
                        placeholder="your.email@company.in"
                        className={inputCls}
                      />
                    </div>
                    <div>
                      <label className={labelCls}>Registered Mobile Number</label>
                      <input
                        type="tel"
                        required
                        value={recMobile}
                        onChange={(e) => setRecMobile(e.target.value)}
                        placeholder="e.g. 9876543210"
                        className={inputCls}
                      />
                    </div>
                    <button type="submit" disabled={loading} className={`${primaryBtnCls} w-full py-2.5`}>
                      <Smartphone className="w-4 h-4" />
                      {loading ? 'Searching Account...' : 'Find Old Account & Send Recovery OTP'}
                    </button>
                  </form>
                ) : (
                  <form onSubmit={handleConfirmAccountRecovery} className="space-y-4">
                    {recAccountInfo && (
                      <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-md text-xs space-y-1">
                        <div className="font-semibold text-slate-900">
                          {recAccountInfo.fullName} ({getRoleLabel(recAccountInfo.role)} Portal)
                        </div>
                        <div className="text-slate-600">
                          Account Status:{' '}
                          <span className={recAccountInfo.isDeactivated ? 'text-amber-700 font-semibold' : 'text-emerald-700 font-semibold'}>
                            {recAccountInfo.isDeactivated ? 'Deactivated (Admin reactivation also needed)' : 'Active'}
                          </span>
                        </div>
                        {recPreviewOtp && (
                          <div className="font-mono text-slate-700 pt-1">
                            Preview Recovery OTP: <strong>{recPreviewOtp}</strong>
                          </div>
                        )}
                      </div>
                    )}

                    <div>
                      <label className={labelCls}>6-Digit Recovery OTP</label>
                      <input
                        type="text"
                        required
                        maxLength={6}
                        value={recOtpCode}
                        onChange={(e) => setRecOtpCode(e.target.value.replace(/\D/g, ''))}
                        placeholder="Enter 6-digit OTP"
                        className={`${inputCls} font-mono`}
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className={labelCls}>New Password (min 8 chars)</label>
                        <input
                          type="password"
                          required
                          minLength={8}
                          value={recNewPassword}
                          onChange={(e) => setRecNewPassword(e.target.value)}
                          className={inputCls}
                        />
                      </div>
                      <div>
                        <label className={labelCls}>Confirm New Password</label>
                        <input
                          type="password"
                          required
                          minLength={8}
                          value={recConfirmPassword}
                          onChange={(e) => setRecConfirmPassword(e.target.value)}
                          className={inputCls}
                        />
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setRecOtpSent(false);
                          setRecOtpCode('');
                        }}
                        className={secondaryBtnCls}
                      >
                        Change Details
                      </button>
                      <button
                        type="submit"
                        disabled={loading || recOtpCode.length !== 6}
                        className={`${primaryBtnCls} flex-1 py-2.5`}
                      >
                        <RotateCcw className="w-4 h-4" />
                        {loading ? 'Recovering...' : 'Verify OTP & Reset Password'}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            </div>
          ) : viewMode === 'register' ? (
            <div>
              <div className="flex items-center justify-between gap-2 pb-4 border-b border-slate-200">
                <div>
                  <h1 className="text-xl font-bold text-slate-900">Worker Self-Registration</h1>
                  <p className="text-xs text-slate-600 mt-0.5">
                    Register from outside the site. Requires Mobile OTP, Staff review, and Admin approval.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setError('');
                    setSuccess('');
                    setViewMode('login');
                  }}
                  className={`${secondaryBtnCls} text-xs py-1.5`}
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  Back to Login
                </button>
              </div>

              <form onSubmit={handleWorkerRegister} className="mt-5 space-y-4">
                {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
                {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

                {/* Step 1: Mobile OTP Verification */}
                <div className="p-4 bg-slate-50 border border-slate-200 rounded-md space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5">
                      <Smartphone className="w-3.5 h-3.5 text-[#0B4EA2]" />
                      Step 1: Mobile Number &amp; OTP Verification (Required when SMS Gateway is Configured)
                    </span>
                    {otpVerifiedToken && (
                      <span className="text-xs font-medium text-emerald-700 inline-flex items-center gap-1">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Mobile Verified
                      </span>
                    )}
                  </div>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="tel"
                      required
                      disabled={Boolean(otpVerifiedToken)}
                      value={regForm.mobile}
                      onChange={(e) => setRegForm({ ...regForm, mobile: e.target.value })}
                      placeholder="10-digit mobile number (used for Worker Login)"
                      className={`${inputCls} flex-1`}
                    />
                    {!otpVerifiedToken && (
                      <button
                        type="button"
                        disabled={otpBusy}
                        onClick={handleSendOtp}
                        className={`${secondaryBtnCls} shrink-0`}
                      >
                        {otpSent ? 'Resend OTP' : 'Send OTP'}
                      </button>
                    )}
                  </div>

                  {otpSent && !otpVerifiedToken && (
                    <div className="flex flex-col sm:flex-row gap-2 pt-1">
                      <input
                        type="text"
                        maxLength={6}
                        value={otpCode}
                        onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, ''))}
                        placeholder="Enter 6-digit OTP"
                        className={`${inputCls} flex-1 font-mono`}
                      />
                      <button
                        type="button"
                        disabled={otpBusy || otpCode.length !== 6}
                        onClick={handleVerifyOtp}
                        className={`${primaryBtnCls} shrink-0`}
                      >
                        Verify OTP
                      </button>
                    </div>
                  )}
                  {previewOtp && !otpVerifiedToken && (
                    <div className="text-xs text-slate-600 font-mono">
                      Preview OTP (no live SMS gateway configured): <strong>{previewOtp}</strong>
                    </div>
                  )}
                </div>

                {/* Step 2: Personal, DOB & Login Details */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className={labelCls}>Full Name *</label>
                    <input
                      type="text"
                      required
                      value={regForm.full_name}
                      onChange={(e) => setRegForm({ ...regForm, full_name: e.target.value })}
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Father&apos;s Name</label>
                    <input
                      type="text"
                      value={regForm.father_name}
                      onChange={(e) => setRegForm({ ...regForm, father_name: e.target.value })}
                      placeholder="Required for Form A / Annexure IV"
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Date of Birth *</label>
                    <input
                      type="date"
                      required
                      value={regForm.date_of_birth}
                      onChange={(e) => setRegForm({ ...regForm, date_of_birth: e.target.value })}
                      className={inputCls}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className={labelCls}>Email (Optional)</label>
                    <input
                      type="email"
                      value={regForm.email}
                      onChange={(e) => setRegForm({ ...regForm, email: e.target.value })}
                      placeholder="Optional — Mobile/Worker ID login works"
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Designation</label>
                    <input
                      type="text"
                      value={regForm.designation}
                      onChange={(e) => setRegForm({ ...regForm, designation: e.target.value })}
                      placeholder="e.g. Painter / Scaffolder / Helper"
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Skill Category</label>
                    <select
                      value={regForm.skill_category}
                      onChange={(e) => setRegForm({ ...regForm, skill_category: e.target.value })}
                      className={inputCls}
                    >
                      <option value="Unskilled">Unskilled</option>
                      <option value="Semi-Skilled">Semi-Skilled</option>
                      <option value="Skilled">Skilled</option>
                      <option value="Highly Skilled">Highly Skilled</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className={labelCls}>Create Password (min 8 chars)</label>
                    <input
                      type="password"
                      required
                      minLength={8}
                      value={regForm.password}
                      onChange={(e) => setRegForm({ ...regForm, password: e.target.value })}
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Confirm Password</label>
                    <input
                      type="password"
                      required
                      minLength={8}
                      value={regForm.confirm_password}
                      onChange={(e) => setRegForm({ ...regForm, confirm_password: e.target.value })}
                      className={inputCls}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className={labelCls}>Home / Local Address</label>
                    <input
                      type="text"
                      required
                      value={regForm.address}
                      onChange={(e) => setRegForm({ ...regForm, address: e.target.value })}
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Work Type / Trade</label>
                    <select
                      value={regForm.work_type}
                      onChange={(e) => setRegForm({ ...regForm, work_type: e.target.value })}
                      className={inputCls}
                    >
                      <option value="Painting">Painting</option>
                      <option value="Scaffolding">Scaffolding</option>
                      <option value="Manpower">Manpower</option>
                      <option value="Helper">Helper</option>
                      <option value="Rigger">Rigger</option>
                      <option value="Sandblaster">Sandblaster</option>
                      <option value="Supervisor">Supervisor</option>
                    </select>
                  </div>
                </div>

                {/* Step 3: Requested Site & Work Order */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className={labelCls}>Requested Site / Location</label>
                    <select
                      required
                      value={regForm.requested_location_id}
                      onChange={(e) =>
                        setRegForm({ ...regForm, requested_location_id: e.target.value, requested_contract_id: '' })
                      }
                      className={inputCls}
                    >
                      <option value="">-- Select Site --</option>
                      {pubLocations.map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.name} ({l.work_type})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className={labelCls}>Requested Contract / Work Order</label>
                    <select
                      value={regForm.requested_contract_id}
                      onChange={(e) => setRegForm({ ...regForm, requested_contract_id: e.target.value })}
                      className={inputCls}
                    >
                      <option value="">-- Optional / General Site --</option>
                      {filteredPubContracts.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.work_order_number} ({c.client_name})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Step 4: Masked Aadhaar & Gate Pass */}
                <div className="p-4 bg-slate-50 border border-slate-200 rounded-md space-y-3">
                  <div className="text-xs font-semibold text-slate-800">
                    Aadhaar &amp; Gate Pass Verification Details
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className={labelCls}>Aadhaar Number (stored strictly masked)</label>
                      <input
                        type="text"
                        value={regForm.aadhaar_number}
                        onChange={(e) => setRegForm({ ...regForm, aadhaar_number: e.target.value })}
                        placeholder="12-digit or last 4 digits"
                        className={`${inputCls} font-mono`}
                      />
                    </div>
                    <div>
                      <label className={labelCls}>Gate Pass Number</label>
                      <input
                        type="text"
                        value={regForm.gate_pass_number}
                        onChange={(e) => setRegForm({ ...regForm, gate_pass_number: e.target.value })}
                        placeholder="e.g. GP-2026-4412"
                        className={`${inputCls} font-mono`}
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className={labelCls}>Gate Pass Issuing Company</label>
                      <input
                        type="text"
                        value={regForm.gate_pass_company}
                        onChange={(e) => setRegForm({ ...regForm, gate_pass_company: e.target.value })}
                        placeholder="e.g. Refinery / Plant / Client Authority"
                        className={inputCls}
                      />
                    </div>
                    <div>
                      <label className={labelCls}>Gate Pass Expiry Date</label>
                      <input
                        type="date"
                        value={regForm.gate_pass_expiry}
                        onChange={(e) => setRegForm({ ...regForm, gate_pass_expiry: e.target.value })}
                        className={inputCls}
                      />
                    </div>
                  </div>
                  <p className="text-[11px] text-slate-500">
                    Privacy &amp; Compliance Notice: Full Aadhaar numbers are immediately masked to XXXX-XXXX-last4.
                    Uploading an Aadhaar image alone does not constitute official Aadhaar authentication; Staff manual
                    review and Admin approval are required before activation.
                  </p>
                </div>

                {/* Step 4B: Statutory KYC, Bank & Compliance Identifiers */}
                <div className="p-4 bg-slate-50 border border-slate-200 rounded-md space-y-3">
                  <div className="text-xs font-semibold text-slate-800">
                    KYC, Bank Account, PF UAN, ESIC &amp; Social Security Enrolment
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className={labelCls}>PAN Number</label>
                      <input
                        type="text"
                        value={regForm.pan_number}
                        onChange={(e) => setRegForm({ ...regForm, pan_number: e.target.value.toUpperCase() })}
                        placeholder="ABCDE1234F"
                        className={`${inputCls} font-mono uppercase`}
                      />
                    </div>
                    <div>
                      <label className={labelCls}>PF UAN Number</label>
                      <input
                        type="text"
                        value={regForm.uan_number}
                        onChange={(e) => setRegForm({ ...regForm, uan_number: e.target.value })}
                        placeholder="12-digit UAN"
                        className={`${inputCls} font-mono`}
                      />
                    </div>
                    <div>
                      <label className={labelCls}>ESIC IP Number</label>
                      <input
                        type="text"
                        value={regForm.esic_ip_number}
                        onChange={(e) => setRegForm({ ...regForm, esic_ip_number: e.target.value })}
                        placeholder="10-digit ESIC IP"
                        className={`${inputCls} font-mono`}
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className={labelCls}>Bank Account Number</label>
                      <input
                        type="text"
                        value={regForm.bank_account_number}
                        onChange={(e) => setRegForm({ ...regForm, bank_account_number: e.target.value })}
                        className={`${inputCls} font-mono`}
                      />
                    </div>
                    <div>
                      <label className={labelCls}>IFSC Code</label>
                      <input
                        type="text"
                        value={regForm.bank_ifsc}
                        onChange={(e) => setRegForm({ ...regForm, bank_ifsc: e.target.value.toUpperCase() })}
                        placeholder="SBIN0001234"
                        className={`${inputCls} font-mono uppercase`}
                      />
                    </div>
                    <div>
                      <label className={labelCls}>Bank Name</label>
                      <input
                        type="text"
                        value={regForm.bank_name}
                        onChange={(e) => setRegForm({ ...regForm, bank_name: e.target.value })}
                        placeholder="e.g. State Bank of India"
                        className={inputCls}
                      />
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-5 pt-1 text-xs text-slate-700">
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={regForm.pmjjby_enrolled}
                        onChange={(e) => setRegForm({ ...regForm, pmjjby_enrolled: e.target.checked })}
                        className="rounded border-slate-300"
                      />
                      PMJJBY Enrolled (Life Insurance)
                    </label>
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={regForm.pmsby_enrolled}
                        onChange={(e) => setRegForm({ ...regForm, pmsby_enrolled: e.target.checked })}
                        className="rounded border-slate-300"
                      />
                      PMSBY Enrolled (Accident Insurance)
                    </label>
                  </div>
                </div>

                {/* Step 5: Document Uploads */}
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-slate-700">KYC &amp; Enrolment Document Uploads (Private Vault)</div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className={labelCls}>Photograph (JPG/PNG)</label>
                      <input
                        type="file"
                        accept=".jpg,.jpeg,.png,.webp"
                        onChange={(e) => setPhotoFile(e.target.files?.[0] || null)}
                        className={inputCls}
                      />
                    </div>
                    <div>
                      <label className={labelCls}>Aadhaar Copy (PDF/IMG)</label>
                      <input
                        type="file"
                        accept=".pdf,.jpg,.jpeg,.png,.webp"
                        onChange={(e) => setAadhaarFile(e.target.files?.[0] || null)}
                        className={inputCls}
                      />
                    </div>
                    <div>
                      <label className={labelCls}>Gate Pass Copy (PDF/IMG)</label>
                      <input
                        type="file"
                        accept=".pdf,.jpg,.jpeg,.png,.webp"
                        onChange={(e) => setGatePassFile(e.target.files?.[0] || null)}
                        className={inputCls}
                      />
                    </div>
                    <div>
                      <label className={labelCls}>PAN Card Copy</label>
                      <input
                        type="file"
                        accept=".pdf,.jpg,.jpeg,.png,.webp"
                        onChange={(e) => setPanFile(e.target.files?.[0] || null)}
                        className={inputCls}
                      />
                    </div>
                    <div>
                      <label className={labelCls}>Passbook / Cancelled Cheque</label>
                      <input
                        type="file"
                        accept=".pdf,.jpg,.jpeg,.png,.webp"
                        onChange={(e) => setBankProofFile(e.target.files?.[0] || null)}
                        className={inputCls}
                      />
                    </div>
                    <div>
                      <label className={labelCls}>PMJJBY / PMSBY Certificate</label>
                      <div className="space-y-1.5">
                        <input
                          type="file"
                          accept=".pdf,.jpg,.jpeg,.png,.webp"
                          title="PMJJBY Enrolment Document"
                          onChange={(e) => setPmjjbyFile(e.target.files?.[0] || null)}
                          className={inputCls}
                        />
                        <input
                          type="file"
                          accept=".pdf,.jpg,.jpeg,.png,.webp"
                          title="PMSBY Enrolment Document"
                          onChange={(e) => setPmsbyFile(e.target.files?.[0] || null)}
                          className={inputCls}
                        />
                      </div>
                    </div>
                  </div>
                </div>

                <button type="submit" disabled={loading} className={`${primaryBtnCls} w-full py-2.5`}>
                  <UserPlus className="w-4 h-4" />
                  {loading ? 'Submitting Registration...' : 'Submit Worker KYC Registration for Verification'}
                </button>
              </form>
            </div>
          ) : (
            <div>
              <div className="flex items-center justify-between gap-2 pb-4 border-b border-slate-200">
                <div>
                  <h1 className="text-xl font-bold text-slate-900">Check Worker Registration Status</h1>
                  <p className="text-xs text-slate-600 mt-0.5">
                    Track Staff review, respond to Correction Requests, and view your approved Worker ID.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setError('');
                    setSuccess('');
                    setStatusResult(null);
                    setViewMode('login');
                  }}
                  className={`${secondaryBtnCls} text-xs py-1.5`}
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  Back to Login
                </button>
              </div>

              <form onSubmit={handleCheckStatus} className="mt-5 space-y-4">
                {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
                {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className={labelCls}>Registered Mobile Number *</label>
                    <input
                      type="tel"
                      required
                      value={statusMobile}
                      onChange={(e) => setStatusMobile(e.target.value)}
                      placeholder="10-digit mobile"
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Date of Birth</label>
                    <input
                      type="date"
                      value={statusDob}
                      onChange={(e) => setStatusDob(e.target.value)}
                      className={inputCls}
                    />
                  </div>
                </div>
                <div>
                  <label className={labelCls}>Or Registered Email (if DOB not entered)</label>
                  <input
                    type="email"
                    value={statusEmail}
                    onChange={(e) => setStatusEmail(e.target.value)}
                    placeholder="Optional if Date of Birth is provided"
                    className={inputCls}
                  />
                </div>
                <button type="submit" disabled={loading} className={`${primaryBtnCls} w-full py-2.5`}>
                  <Search className="w-4 h-4" />
                  {loading ? 'Checking...' : 'Check Status'}
                </button>
              </form>

              {statusResult && (
                <div className="mt-5 p-4 bg-slate-50 border border-slate-200 rounded-md space-y-3 text-sm">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-900">{statusResult.full_name}</span>
                    <StatusText status={statusResult.status} />
                  </div>
                  <div className="grid grid-cols-2 gap-y-1.5 text-xs text-slate-600">
                    <span>Requested Site:</span>
                    <span className="font-medium text-slate-800">{statusResult.location_name}</span>
                    <span>Aadhaar Verification:</span>
                    <span className="font-medium text-slate-800">{statusResult.aadhaar_verification_status}</span>
                    <span>Gate Pass Status:</span>
                    <span className="font-medium text-slate-800">{statusResult.gate_pass_status}</span>
                    {statusResult.approved_staff_code && (
                      <>
                        <span>Assigned Worker ID:</span>
                        <span className="font-mono font-bold text-[#0B4EA2]">{statusResult.approved_staff_code}</span>
                      </>
                    )}
                  </div>
                  {statusResult.correction_notes && (
                    <div className="p-2.5 bg-amber-50 border border-amber-200 rounded text-xs text-amber-900">
                      <span className="font-semibold">Correction Requested:</span> {statusResult.correction_notes}
                    </div>
                  )}
                  {statusResult.manager_remarks && (
                    <div className="text-xs text-slate-600 pt-1 border-t border-slate-200">
                      Staff Note: {statusResult.manager_remarks}
                    </div>
                  )}
                  {statusResult.admin_remarks && (
                    <div className="text-xs text-slate-600">Admin Note: {statusResult.admin_remarks}</div>
                  )}

                  {statusResult.status === 'Correction Requested' && (
                    <form onSubmit={handleResubmitCorrection} className="pt-3 border-t border-slate-200 space-y-3">
                      <div className="text-xs font-semibold text-slate-900">
                        Update &amp; Resubmit Corrected KYC Details
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div>
                          <label className={labelCls}>Address</label>
                          <input
                            type="text"
                            value={resubmitForm.address}
                            onChange={(e) => setResubmitForm({ ...resubmitForm, address: e.target.value })}
                            className={inputCls}
                          />
                        </div>
                        <div>
                          <label className={labelCls}>PAN Number</label>
                          <input
                            type="text"
                            value={resubmitForm.pan_number}
                            onChange={(e) => setResubmitForm({ ...resubmitForm, pan_number: e.target.value.toUpperCase() })}
                            className={`${inputCls} font-mono uppercase`}
                          />
                        </div>
                        <div>
                          <label className={labelCls}>Bank Account Number</label>
                          <input
                            type="text"
                            value={resubmitForm.bank_account_number}
                            onChange={(e) => setResubmitForm({ ...resubmitForm, bank_account_number: e.target.value })}
                            className={`${inputCls} font-mono`}
                          />
                        </div>
                        <div>
                          <label className={labelCls}>IFSC Code</label>
                          <input
                            type="text"
                            value={resubmitForm.bank_ifsc}
                            onChange={(e) => setResubmitForm({ ...resubmitForm, bank_ifsc: e.target.value.toUpperCase() })}
                            className={`${inputCls} font-mono uppercase`}
                          />
                        </div>
                        <div>
                          <label className={labelCls}>Bank Name</label>
                          <input
                            type="text"
                            value={resubmitForm.bank_name}
                            onChange={(e) => setResubmitForm({ ...resubmitForm, bank_name: e.target.value })}
                            className={inputCls}
                          />
                        </div>
                        <div>
                          <label className={labelCls}>PF UAN</label>
                          <input
                            type="text"
                            value={resubmitForm.uan_number}
                            onChange={(e) => setResubmitForm({ ...resubmitForm, uan_number: e.target.value })}
                            className={`${inputCls} font-mono`}
                          />
                        </div>
                        <div>
                          <label className={labelCls}>ESIC IP Number</label>
                          <input
                            type="text"
                            value={resubmitForm.esic_ip_number}
                            onChange={(e) => setResubmitForm({ ...resubmitForm, esic_ip_number: e.target.value })}
                            className={`${inputCls} font-mono`}
                          />
                        </div>
                        <div>
                          <label className={labelCls}>Gate Pass #</label>
                          <input
                            type="text"
                            value={resubmitForm.gate_pass_number}
                            onChange={(e) => setResubmitForm({ ...resubmitForm, gate_pass_number: e.target.value })}
                            className={`${inputCls} font-mono`}
                          />
                        </div>
                      </div>
                      <button type="submit" disabled={loading} className={`${primaryBtnCls} w-full py-2`}>
                        {loading ? 'Resubmitting...' : 'Resubmit Corrected KYC Details'}
                      </button>
                    </form>
                  )}
                </div>
              )}
            </div>
          )}
          </div>
          <div className="px-6 sm:px-8 py-3 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
            <span className="font-semibold text-[#0A2540]">M/S Gulshan Kumar</span>
            <span className="inline-flex items-center gap-1 font-semibold text-[#EA580C]">
              <ShieldCheck className="w-3.5 h-3.5 text-[#F97316]" />
              Safety First... Always
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
