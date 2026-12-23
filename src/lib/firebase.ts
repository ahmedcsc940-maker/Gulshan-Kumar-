import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signOut } from 'firebase/auth';
import {
  disableNetwork,
  doc,
  enableNetwork,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  type Firestore,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

interface FirebaseAppletConfigExtended {
  projectId?: string;
  appId?: string;
  apiKey?: string;
  authDomain?: string;
  firestoreDatabaseId?: string;
  oAuthClientId?: string;
}

const typedFirebaseConfig = firebaseConfig as FirebaseAppletConfigExtended;

const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);

// CRITICAL: Target the provisioned named Firestore database even when OAuth config rewrites firebase-applet-config.json
const NAMED_FIRESTORE_DB_ID =
  typedFirebaseConfig.firestoreDatabaseId ||
  'ai-studio-siteledgercontra-639718c2-cca6-46b3-a8f3-cab73915639e';

function createFirestoreInstance(): Firestore {
  if (typeof window !== 'undefined') {
    try {
      // Auto-detect long-polling only when streaming WebChannel is blocked by an iframe/proxy
      return initializeFirestore(
        app,
        {
          experimentalAutoDetectLongPolling: true,
        },
        NAMED_FIRESTORE_DB_ID
      );
    } catch {
      // Already initialized (e.g., module reload) — return existing instance
    }
  }
  return getFirestore(app, NAMED_FIRESTORE_DB_ID);
}

export const firestoreDb = createFirestoreInstance();
export const firebaseAuth = getAuth(app);
export const googleAuthProvider = new GoogleAuthProvider();
googleAuthProvider.setCustomParameters({ prompt: 'select_account' });

// Restricted Google Drive OAuth provider — only accesses files created/managed by this app
export const GOOGLE_DRIVE_BACKUP_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const googleDriveAuthProvider = new GoogleAuthProvider();
googleDriveAuthProvider.addScope(GOOGLE_DRIVE_BACKUP_SCOPE);
googleDriveAuthProvider.setCustomParameters({ prompt: 'select_account' });

// Keep Google Drive OAuth access token strictly in JS memory (NEVER localStorage/sessionStorage)
let cachedDriveAccessToken: string | null = null;
let cachedDriveEmail: string | null = null;
let cachedDriveExpiresAt = 0;
let isSigningInDrive = false;

onAuthStateChanged(firebaseAuth, (u) => {
  // Guard prevents auth-state churn during signInWithPopup from clearing a newly acquired token
  if (isSigningInDrive) return;
  if (!u) {
    cachedDriveAccessToken = null;
    cachedDriveEmail = null;
    cachedDriveExpiresAt = 0;
  }
});

export interface DriveClientEnvironment {
  origin: string;
  isInIframe: boolean;
  isAiStudioPreview: boolean;
  isLocalhost: boolean;
  firebaseAuthConfigured: boolean;
  oauthClientIdConfigured: boolean;
  gisScriptReady: boolean;
}

export function getDriveClientEnvironment(): DriveClientEnvironment {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  let isInIframe = false;
  try {
    isInIframe = typeof window !== 'undefined' && window.self !== window.top;
  } catch {
    isInIframe = true;
  }
  const isAiStudioPreview = /ais-(dev|pre)-[a-z0-9-]+\.([a-z0-9-]+\.)?run\.app/i.test(origin);
  const isLocalhost = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
  const g = typeof window !== 'undefined' ? (window as unknown as { google?: { accounts?: { oauth2?: { initTokenClient?: unknown } } } }).google : undefined;

  return {
    origin,
    isInIframe,
    isAiStudioPreview,
    isLocalhost,
    firebaseAuthConfigured: Boolean(
      typedFirebaseConfig.apiKey && typedFirebaseConfig.authDomain && typedFirebaseConfig.projectId
    ),
    oauthClientIdConfigured: Boolean(typedFirebaseConfig.oAuthClientId?.trim()),
    gisScriptReady: Boolean(g?.accounts?.oauth2?.initTokenClient),
  };
}

export function getGoogleDriveAccessToken(): string | null {
  if (!cachedDriveAccessToken) return null;
  if (cachedDriveExpiresAt > 0 && Date.now() >= cachedDriveExpiresAt) {
    cachedDriveAccessToken = null;
    cachedDriveEmail = null;
    cachedDriveExpiresAt = 0;
    return null;
  }
  return cachedDriveAccessToken;
}

export function getGoogleDriveConnectedEmail(): string | null {
  return cachedDriveEmail;
}

export function clearGoogleDriveAccessToken(): void {
  cachedDriveAccessToken = null;
  cachedDriveEmail = null;
  cachedDriveExpiresAt = 0;
}

function formatGoogleAuthError(err: unknown, env: DriveClientEnvironment): string {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code)
      : '';
  const rawMsg = err instanceof Error ? err.message : String(err || 'Unknown Google sign-in error');

  if (code === 'auth/popup-blocked' || rawMsg.includes('popup_failed_to_open')) {
    return env.isInIframe
      ? `Browser blocked the Google sign-in popup inside the Google AI Studio Preview iframe (${env.origin}). Allow popups for this site, or open the Preview URL directly in a full browser tab and click "Sign in with Google" again.`
      : 'Browser blocked the Google sign-in popup. Please allow popups for this site and try again.';
  }
  if (code === 'auth/popup-closed-by-user' || rawMsg.includes('popup_closed')) {
    return 'Google sign-in popup was closed before completing authorization. Click "Sign in with Google" again and approve Google Drive file access.';
  }
  if (code === 'auth/cancelled-popup-request') {
    return 'A previous Google sign-in popup request was cancelled. Please click "Sign in with Google" once and complete the popup.';
  }
  if (code === 'auth/unauthorized-domain') {
    return env.isAiStudioPreview
      ? `Google AI Studio Preview origin "${env.origin}" is not authorized in Firebase Authentication Authorized Domains (project: ${typedFirebaseConfig.projectId || 'configured project'}). Add this origin to Firebase Console -> Authentication -> Settings -> Authorized domains, or deploy to a stable custom domain and authorize it there. You can also try "Direct Google Identity Sign-In" if this origin is authorized on your OAuth Client ID.`
      : `Origin "${env.origin}" is not listed in Firebase Authentication Authorized Domains. Add "${new URL(env.origin).hostname}" in Firebase Console -> Authentication -> Settings -> Authorized domains.`;
  }
  if (code === 'auth/operation-not-allowed') {
    return 'Google Sign-In provider is not enabled in Firebase Authentication. Enable Google Sign-In in Firebase Console -> Authentication -> Sign-in method, or use "Direct Google Identity Sign-In".';
  }
  if (code === 'auth/network-request-failed') {
    return 'Network error while reaching Google Authentication servers. Check internet connectivity and browser third-party cookie/tracker settings.';
  }
  if (rawMsg.includes('access_denied')) {
    return 'Google Drive permission was denied on the consent screen. To enable Drive backups, sign in again and allow the requested drive.file permission.';
  }
  return code ? `Google Sign-In error (${code}): ${rawMsg}` : rawMsg;
}

function withTimeout<T>(promise: Promise<T>, ms: number, timeoutMessage: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(timeoutMessage)), ms);
    promise.then(
      (val) => {
        window.clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export async function connectGoogleDriveBackupAccess(): Promise<{
  email: string;
  displayName: string;
  accessToken: string;
  expiresIn: number;
  hasToken: boolean;
  method: 'firebase_popup';
}> {
  const env = getDriveClientEnvironment();
  if (!env.firebaseAuthConfigured) {
    throw new Error(
      'Firebase OAuth configuration (apiKey, authDomain, projectId) is missing in firebase-applet-config.json.'
    );
  }

  isSigningInDrive = true;
  try {
    const timeoutMsg = env.isInIframe
      ? `Google sign-in popup did not respond within 90 seconds inside the Preview iframe (${env.origin}). Your browser may have blocked or suppressed the popup — open this Preview URL in a separate tab or allow popups, then try again.`
      : 'Google sign-in popup timed out after 90 seconds. Please check whether a popup window was blocked or minimized.';

    const result = await withTimeout(
      signInWithPopup(firebaseAuth, googleDriveAuthProvider),
      90_000,
      timeoutMsg
    );
    const credential = GoogleAuthProvider.credentialFromResult(result);
    const accessToken = credential?.accessToken || null;
    if (!accessToken) {
      throw new Error(
        'Google sign-in completed, but Google did not return a Drive OAuth access token. Please ensure you allow Google Drive file access on the consent prompt.'
      );
    }

    const expiresIn = 3300;
    cachedDriveAccessToken = accessToken;
    cachedDriveEmail = result.user.email || '';
    cachedDriveExpiresAt = Date.now() + expiresIn * 1000;

    return {
      email: cachedDriveEmail,
      displayName: result.user.displayName || cachedDriveEmail || 'Admin',
      accessToken,
      expiresIn,
      hasToken: true,
      method: 'firebase_popup',
    };
  } catch (err) {
    clearGoogleDriveAccessToken();
    throw new Error(formatGoogleAuthError(err, env));
  } finally {
    isSigningInDrive = false;
  }
}

interface GisTokenResponse {
  access_token?: string;
  expires_in?: number | string;
  error?: string;
  error_description?: string;
  scope?: string;
}

interface GisTokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: string }) => void;
}

interface GoogleGisWindow {
  google?: {
    accounts?: {
      oauth2?: {
        initTokenClient: (config: {
          client_id: string;
          scope: string;
          callback: (resp: GisTokenResponse) => void;
          error_callback?: (err: { type?: string; message?: string }) => void;
        }) => GisTokenClient;
      };
    };
  };
}

export async function connectGoogleDriveWithGis(): Promise<{
  email: string;
  displayName: string;
  accessToken: string;
  expiresIn: number;
  hasToken: boolean;
  method: 'gis_oauth';
}> {
  const env = getDriveClientEnvironment();
  const clientId = typedFirebaseConfig.oAuthClientId?.trim();
  if (!clientId) {
    throw new Error(
      'Google OAuth Client ID (oAuthClientId) is not configured in firebase-applet-config.json.'
    );
  }

  const gWindow = window as unknown as GoogleGisWindow;
  const initTokenClient = gWindow.google?.accounts?.oauth2?.initTokenClient;
  if (!initTokenClient) {
    throw new Error(
      'Google Identity Services script (accounts.google.com/gsi/client) is not loaded yet. Wait a second or disable script blockers and retry.'
    );
  }

  isSigningInDrive = true;
  try {
    const resp = await withTimeout(
      new Promise<GisTokenResponse>((resolve, reject) => {
        const client = initTokenClient({
          client_id: clientId,
          scope: GOOGLE_DRIVE_BACKUP_SCOPE,
          callback: (tokenResp) => {
            if (tokenResp.error) {
              reject(new Error(`${tokenResp.error}: ${tokenResp.error_description || 'Google OAuth consent failed'}`));
              return;
            }
            resolve(tokenResp);
          },
          error_callback: (err) => {
            reject(new Error(err?.type || err?.message || 'Google Identity Services popup failed'));
          },
        });
        client.requestAccessToken({ prompt: 'consent' });
      }),
      90_000,
      env.isInIframe
        ? `Google Identity sign-in popup timed out inside the Preview iframe (${env.origin}). Open the Preview URL in a separate tab and ensure "${env.origin}" is listed in Google Cloud OAuth Authorized JavaScript Origins.`
        : 'Google Identity sign-in popup timed out after 90 seconds.'
    );

    const accessToken = resp.access_token || '';
    if (!accessToken) {
      throw new Error('Google Identity sign-in did not return an OAuth access token.');
    }

    const expiresIn = Math.max(300, Math.min(3500, Number(resp.expires_in || 3300)));
    cachedDriveAccessToken = accessToken;
    cachedDriveExpiresAt = Date.now() + expiresIn * 1000;
    cachedDriveEmail = '';

    return {
      email: '',
      displayName: 'Google Account',
      accessToken,
      expiresIn,
      hasToken: true,
      method: 'gis_oauth',
    };
  } catch (err) {
    clearGoogleDriveAccessToken();
    throw new Error(formatGoogleAuthError(err, env));
  } finally {
    isSigningInDrive = false;
  }
}

export const BOOTSTRAP_ADMIN_EMAILS = [
  'siddiquealiahmed123@gmail.com',
  'ahmedcsc940@gmail.com',
];

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: firebaseAuth.currentUser?.uid,
      email: firebaseAuth.currentUser?.email,
      emailVerified: firebaseAuth.currentUser?.emailVerified,
      isAnonymous: firebaseAuth.currentUser?.isAnonymous,
      tenantId: firebaseAuth.currentUser?.tenantId,
      providerInfo:
        firebaseAuth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function enableFirestoreNetwork(): Promise<void> {
  try {
    await enableNetwork(firestoreDb);
  } catch {
    // Non-fatal
  }
}

export async function disableFirestoreNetwork(): Promise<void> {
  try {
    await disableNetwork(firestoreDb);
  } catch {
    // Non-fatal
  }
}

export async function testFirestoreConnection(opts?: { force?: boolean }): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return false;
  }
  // Never probe Firestore on startup when no verified Google/Firebase user is signed in
  // (app runs on Admin User ID & Password + SQLite + Browser Safety Vault by default).
  const currentUser = firebaseAuth.currentUser;
  if (!opts?.force && (!currentUser || !currentUser.emailVerified)) {
    return true;
  }
  try {
    await enableFirestoreNetwork();
    await getDocFromServer(doc(firestoreDb, 'test', 'connection'));
    return true;
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code?: unknown }).code).toLowerCase()
        : '';
    const msg = (error instanceof Error ? error.message : String(error || '')).toLowerCase();
    if (
      code.includes('unavailable') ||
      code.includes('resource-exhausted') ||
      msg.includes('the client is offline') ||
      msg.includes('could not reach cloud firestore') ||
      msg.includes('quota')
    ) {
      await disableFirestoreNetwork();
      return false;
    }
    // Permission-denied while connected still confirms online reachability to Firestore
    return true;
  }
}

export async function signInWithGoogleCloud(): Promise<{
  uid: string;
  email: string;
  displayName: string;
}> {
  const cred = await signInWithPopup(firebaseAuth, googleAuthProvider);
  return {
    uid: cred.user.uid,
    email: cred.user.email || '',
    displayName: cred.user.displayName || cred.user.email || 'Admin',
  };
}

export async function signOutGoogleCloud(): Promise<void> {
  clearGoogleDriveAccessToken();
  await signOut(firebaseAuth);
}
