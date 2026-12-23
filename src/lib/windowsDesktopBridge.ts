export interface DesktopBridgeConfig {
  port: number;
  token: string;
}

export interface BridgeHealthInfo {
  ok: boolean;
  app: string;
  version: string;
  machineName: string;
  rootFolderName: string;
  port: number;
  drEnabled?: boolean;
  drLinked?: boolean;
  drLastVerifiedSeq?: number;
  blockedExtensions: string[];
}

export interface BridgeEntryItem {
  name: string;
  relativePath: string;
  kind: 'directory' | 'file';
  extension: string;
  sizeBytes: number;
  lastModifiedIso: string;
  isTextEditable: boolean;
  isPreviewableImage: boolean;
  isPdf: boolean;
}

export interface BridgeDirectoryResponse {
  ok: boolean;
  currentPath: string;
  parentPath: string | null;
  rootFolderName: string;
  entries: BridgeEntryItem[];
}

export interface BridgeReadFileResponse {
  ok: boolean;
  relativePath: string;
  name: string;
  extension: string;
  mimeType: string;
  sizeBytes: number;
  lastModifiedIso: string;
  sha256: string;
  encoding: 'utf8' | 'base64';
  textContent?: string;
  base64Content?: string;
}

export interface BridgeWriteFileResponse {
  ok: boolean;
  relativePath: string;
  sizeBytes: number;
  sha256: string;
  backupCreated: boolean;
  backupPath?: string;
  lastModifiedIso: string;
}

const SESSION_CONFIG_KEY = 'gk_cms_windows_bridge_cfg_v1';
export const DEFAULT_BRIDGE_PORT = 47890;

export function generateClientPairingToken(): string {
  const bytes = new Uint8Array(24);
  if (typeof window !== 'undefined' && window.crypto && window.crypto.getRandomValues) {
    window.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let raw = '';
  for (let i = 0; i < bytes.length; i++) {
    raw += String.fromCharCode(bytes[i]);
  }
  return btoa(raw).replace(/[+/=]/g, '');
}

export function consumeBridgeHashFromLocation(): DesktopBridgeConfig | null {
  try {
    if (typeof window === 'undefined') return null;
    const rawHash = window.location.hash || '';
    if (!rawHash || !rawHash.includes('bridge_token=')) return null;

    const fragment = rawHash.startsWith('#') ? rawHash.slice(1) : rawHash;
    const params = new URLSearchParams(fragment);
    const rawToken = (params.get('bridge_token') || '').trim();
    if (!rawToken) return null;

    const parsedPort = Number(params.get('bridge_port') || '');
    const cleanPort =
      Number.isInteger(parsedPort) && parsedPort >= 1024 && parsedPort <= 65535
        ? parsedPort
        : DEFAULT_BRIDGE_PORT;

    const cfg: DesktopBridgeConfig = { port: cleanPort, token: rawToken };
    saveBridgeConfig(cfg);

    params.delete('bridge_token');
    params.delete('bridge_port');
    const remaining = params.toString();
    const cleanUrl =
      window.location.pathname +
      window.location.search +
      (remaining ? `#${remaining}` : '');
    window.history.replaceState(null, '', cleanUrl);
    return cfg;
  } catch {
    return null;
  }
}

export function loadBridgeConfig(): DesktopBridgeConfig {
  const fromHash = consumeBridgeHashFromLocation();
  if (fromHash && fromHash.token) {
    return fromHash;
  }
  try {
    if (typeof window !== 'undefined') {
      const raw =
        window.localStorage?.getItem(SESSION_CONFIG_KEY) ||
        window.sessionStorage?.getItem(SESSION_CONFIG_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<DesktopBridgeConfig>;
        const port = Number(parsed.port);
        return {
          port: Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : DEFAULT_BRIDGE_PORT,
          token: typeof parsed.token === 'string' ? parsed.token.trim() : '',
        };
      }
    }
  } catch {
    // ignore storage restriction
  }
  return { port: DEFAULT_BRIDGE_PORT, token: '' };
}

export function saveBridgeConfig(cfg: DesktopBridgeConfig): void {
  const cleanPort =
    Number.isInteger(cfg.port) && cfg.port >= 1024 && cfg.port <= 65535
      ? cfg.port
      : DEFAULT_BRIDGE_PORT;
  const clean: DesktopBridgeConfig = {
    port: cleanPort,
    token: (cfg.token || '').trim(),
  };
  try {
    if (typeof window !== 'undefined') {
      const serialized = JSON.stringify(clean);
      window.sessionStorage?.setItem(SESSION_CONFIG_KEY, serialized);
      window.localStorage?.setItem(SESSION_CONFIG_KEY, serialized);
    }
  } catch {
    // ignore storage restriction
  }
}

export function clearBridgeConfig(): void {
  try {
    if (typeof window !== 'undefined') {
      window.sessionStorage?.removeItem(SESSION_CONFIG_KEY);
      window.localStorage?.removeItem(SESSION_CONFIG_KEY);
    }
  } catch {
    // ignore storage restriction
  }
}

function getBridgeBaseUrls(port: number): string[] {
  const cleanPort = Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : DEFAULT_BRIDGE_PORT;
  return [`http://127.0.0.1:${cleanPort}`, `http://localhost:${cleanPort}`];
}

async function fetchBridgeWithFallback(
  port: number,
  endpoint: string,
  init: RequestInit
): Promise<Response> {
  const baseUrls = getBridgeBaseUrls(port);
  let lastErr: unknown = null;
  for (let i = 0; i < baseUrls.length; i++) {
    try {
      return await fetch(`${baseUrls[i]}${endpoint}`, init);
    } catch (err: unknown) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err || '');
      // Retry localhost only on network-level connection errors, not user aborts
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw err;
      }
      if (!/failed to fetch|networkerror|load failed/i.test(msg)) {
        throw err;
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Failed to fetch');
}

async function bridgeFetch<T>(
  cfg: DesktopBridgeConfig,
  endpoint: string,
  options: { method?: 'GET' | 'POST'; body?: unknown; timeoutMs?: number } = {}
): Promise<T> {
  if (!cfg.token.trim()) {
    throw new Error('Pairing Token is required to connect to the Windows Desktop Bridge.');
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  try {
    const reqInit: RequestInit = {
      method: options.method || 'GET',
      mode: 'cors',
      cache: 'no-store',
      headers: {
        'X-Bridge-Token': cfg.token.trim(),
        ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      ...(controller ? { signal: controller.signal } : {}),
    };

    const res = await fetchBridgeWithFallback(cfg.port, endpoint, reqInit);

    const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
    if (!res.ok) {
      throw new Error(data.error || `Windows Desktop Bridge error (HTTP ${res.status})`);
    }
    return data;
  } catch (err: unknown) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('Windows Desktop Bridge timed out. Make sure GK_CMS_Easy_Bridge_Start.cmd or GK_CMS_Desktop.exe is running on your Windows PC.');
    }
    const msg = err instanceof Error ? err.message : String(err || '');
    if (/failed to fetch|networkerror|load failed/i.test(msg)) {
      const inIframe = typeof window !== 'undefined' && window.self !== window.top;
      throw new Error(
        inIframe
          ? `Browser preview iframe blocked local PC access (http://127.0.0.1:${cfg.port}) OR the bridge is not running on Windows yet. Click "Open App in Full Browser Tab" below, or run GK_CMS_Easy_Bridge_Start.cmd / GK_CMS_Desktop.exe on your PC.`
          : `Could not reach Windows Desktop Bridge at http://127.0.0.1:${cfg.port}. Double-click GK_CMS_Easy_Bridge_Start.cmd (or GK_CMS_Desktop.exe) on your Windows PC first.`
      );
    }
    throw err instanceof Error ? err : new Error(msg || 'Windows Desktop Bridge request failed');
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function pingDesktopBridge(cfg: DesktopBridgeConfig): Promise<BridgeHealthInfo> {
  return bridgeFetch<BridgeHealthInfo>(cfg, '/health', { method: 'GET', timeoutMs: 6000 });
}

export async function listBridgeDirectory(
  cfg: DesktopBridgeConfig,
  relativePath = ''
): Promise<BridgeDirectoryResponse> {
  const qs = relativePath ? `?path=${encodeURIComponent(relativePath)}` : '';
  return bridgeFetch<BridgeDirectoryResponse>(cfg, `/fs/list${qs}`, { method: 'GET' });
}

export async function readBridgeFile(
  cfg: DesktopBridgeConfig,
  relativePath: string
): Promise<BridgeReadFileResponse> {
  return bridgeFetch<BridgeReadFileResponse>(
    cfg,
    `/fs/read?path=${encodeURIComponent(relativePath)}`,
    { method: 'GET', timeoutMs: 30_000 }
  );
}

export async function writeBridgeFile(
  cfg: DesktopBridgeConfig,
  params: {
    relativePath: string;
    encoding: 'utf8' | 'base64';
    textContent?: string;
    base64Content?: string;
    createBackup?: boolean;
  }
): Promise<BridgeWriteFileResponse> {
  return bridgeFetch<BridgeWriteFileResponse>(cfg, '/fs/write', {
    method: 'POST',
    body: {
      path: params.relativePath,
      encoding: params.encoding,
      textContent: params.textContent,
      base64Content: params.base64Content,
      createBackup: params.createBackup !== false,
    },
    timeoutMs: 30_000,
  });
}

export async function createBridgeFolder(
  cfg: DesktopBridgeConfig,
  relativePath: string
): Promise<{ ok: boolean; relativePath: string }> {
  return bridgeFetch<{ ok: boolean; relativePath: string }>(cfg, '/fs/mkdir', {
    method: 'POST',
    body: { path: relativePath },
  });
}

export async function moveBridgeFileToTrash(
  cfg: DesktopBridgeConfig,
  relativePath: string
): Promise<{ ok: boolean; trashedTo: string }> {
  return bridgeFetch<{ ok: boolean; trashedTo: string }>(cfg, '/fs/trash', {
    method: 'POST',
    body: { path: relativePath },
  });
}

export async function openBridgeFileInWindows(
  cfg: DesktopBridgeConfig,
  relativePath: string
): Promise<{ ok: boolean; opened: string }> {
  return bridgeFetch<{ ok: boolean; opened: string }>(cfg, '/fs/open-app', {
    method: 'POST',
    body: { path: relativePath },
  });
}

export async function autoLinkDrOverBridge(
  cfg: DesktopBridgeConfig,
  payload: {
    drToken: string;
    appUrl: string;
    drPrimaryFolder?: string;
    startWithWindows?: boolean;
    agentPs1Base64?: string;
  }
): Promise<{
  ok: boolean;
  pcHostname: string;
  drPrimaryFolder: string;
  drEnabled: boolean;
  drStartWithWindows: boolean;
}> {
  return bridgeFetch(cfg, '/dr/auto-link', {
    method: 'POST',
    body: {
      drToken: payload.drToken,
      appUrl: payload.appUrl,
      drPrimaryFolder: payload.drPrimaryFolder || '',
      startWithWindows: payload.startWithWindows !== false,
      agentPs1Base64: payload.agentPs1Base64 || '',
    },
    timeoutMs: 20_000,
  });
}

function buildAllowedOriginsList(currentOrigin: string): string[] {
  const set = new Set<string>();
  const clean = (currentOrigin || '').trim().replace(/\/+$/, '');
  if (clean && /^https?:\/\//i.test(clean)) {
    set.add(clean);
    if (clean.includes('://ais-dev-')) set.add(clean.replace('://ais-dev-', '://ais-pre-'));
    if (clean.includes('://ais-pre-')) set.add(clean.replace('://ais-pre-', '://ais-dev-'));
  }
  set.add('http://localhost:3000');
  set.add('http://127.0.0.1:3000');
  return Array.from(set);
}

export function buildWindowsDesktopBridgePs1Content(
  appOrigin?: string,
  presetToken?: string,
  defaultPort = DEFAULT_BRIDGE_PORT
): string {
  const origin = appOrigin || (typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000');
  const origins = buildAllowedOriginsList(origin);
  const originsPsArray = origins.map((o) => `  "${o.replace(/"/g, '')}"`).join(',\r\n');
  const cleanPrimaryOrigin = (origin || 'http://localhost:3000').trim().replace(/\/+$/, '').replace(/"/g, '');
  const cleanPresetToken = (presetToken || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
  const cleanPort = Number.isInteger(defaultPort) && defaultPort >= 1024 && defaultPort <= 65535 ? defaultPort : DEFAULT_BRIDGE_PORT;

  const script = [
    '# ============================================================================',
    '# M/s Gulshan Kumar Contract Management System — Safe Windows Desktop Bridge',
    '#',
    '# Allows your GK CMS browser app to safely open, edit, and save files directly',
    '# inside ONE chosen folder on your Windows PC Hard Disk.',
    '#',
    '# Security Safeguards Built In:',
    '#   1. Listens ONLY on loopback http://127.0.0.1:47890 (never accessible on LAN).',
    '#   2. Requires a locally generated random Pairing Token (X-Bridge-Token).',
    '#   3. Restricts CORS to your exact GK CMS app origin(s) only (never wildcard *).',
    '#   4. Confines all reads/writes strictly inside your selected Root Folder.',
    '#   5. Blocks executable/script extensions (.exe, .bat, .ps1, .dll, .msi, etc.).',
    '#   6. Uses atomic temp-file writes + optional .bak safety copy before overwrite.',
    '#',
    '# How to Run on Windows 10/11:',
    '#   Right-click -> "Run with PowerShell" (or run in PowerShell):',
    '#   powershell -ExecutionPolicy Bypass -File .\\GK_CMS_Windows_Desktop_Bridge.ps1',
    '# ============================================================================',
    '',
    'param(',
    `  [int]$Port = ${cleanPort},`,
    `  [string]$PresetToken = "${cleanPresetToken}",`,
    `  [string]$PrimaryOrigin = "${cleanPrimaryOrigin}",`,
    '  [switch]$OpenBrowser,',
    '  [switch]$ResetFolder,',
    '  [switch]$RegenerateToken',
    ')',
    '',
    '$ErrorActionPreference = "Stop"',
    'Add-Type -AssemblyName System.Windows.Forms',
    '',
    '$AllowedOrigins = @(',
    originsPsArray,
    ')',
    '',
    '$BlockedExtensions = @(',
    '  ".exe", ".dll", ".bat", ".cmd", ".ps1", ".psm1", ".psd1", ".vbs", ".vbe",',
    '  ".js", ".jse", ".wsf", ".wsh", ".msi", ".msp", ".scr", ".com", ".sys",',
    '  ".reg", ".hta", ".lnk", ".pif", ".cpl", ".inf", ".scf"',
    ')',
    '',
    '$TextExtensions = @(',
    '  ".txt", ".csv", ".json", ".md", ".xml", ".log", ".ini", ".cfg", ".conf",',
    '  ".yaml", ".yml", ".tsv", ".sql", ".html", ".htm", ".css", ".svg", ".env"',
    ')',
    '',
    '$ImageExtensions = @(".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp")',
    '',
    '$MaxFileBytes = 26214400 # 25 MB limit per browser read/write',
    '',
    '$ConfigDir = Join-Path $env:LOCALAPPDATA "GK_CMS_DesktopBridge"',
    'if (-not (Test-Path $ConfigDir)) {',
    '  New-Item -ItemType Directory -Path $ConfigDir -Force | Out-Null',
    '}',
    '$ConfigFile = Join-Path $ConfigDir "config.json"',
    '',
    'function New-RandomPairingToken {',
    '  $bytes = New-Object byte[] 24',
    '  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()',
    '  $rng.GetBytes($bytes)',
    '  return ([Convert]::ToBase64String($bytes) -replace "[+/=]", "")',
    '}',
    '',
    'function Open-LinkedBrowser([string]$ActiveToken) {',
    '  if ([string]::IsNullOrWhiteSpace($PrimaryOrigin)) { return }',
    '  $base = $PrimaryOrigin.TrimEnd("/")',
    '  $tokEnc = [Uri]::EscapeDataString($ActiveToken)',
    '  $targetUrl = "${base}/#bridge_token=${tokEnc}&bridge_port=${Port}"',
    '  try {',
    '    Start-Process $targetUrl | Out-Null',
    '  } catch {}',
    '}',
    '',
    'function Test-RunningBridgeHealth([string]$Tok) {',
    '  if ([string]::IsNullOrWhiteSpace($Tok)) { return $null }',
    '  try {',
    '    return Invoke-RestMethod -Uri "http://127.0.0.1:$Port/health" -Headers @{ "X-Bridge-Token" = $Tok } -TimeoutSec 2',
    '  } catch { return $null }',
    '}',
    '',
    'function Select-RootFolderDialog {',
    '  $top = New-Object System.Windows.Forms.Form',
    '  $top.TopMost = $true',
    '  $top.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen',
    '  $dlg = New-Object System.Windows.Forms.FolderBrowserDialog',
    '  $dlg.Description = "Select the ONE PC Hard Disk folder GK CMS Desktop Bridge is allowed to access"',
    '  $dlg.ShowNewFolderButton = $true',
    '  $result = $dlg.ShowDialog($top)',
    '  $top.Dispose()',
    '  if ($result -ne [System.Windows.Forms.DialogResult]::OK -or [string]::IsNullOrWhiteSpace($dlg.SelectedPath)) {',
    '    throw "Folder selection cancelled. Bridge stopped safely."',
    '  }',
    '  return $dlg.SelectedPath',
    '}',
    '',
    '$cfg = $null',
    'if (Test-Path $ConfigFile) {',
    '  try {',
    '    $cfg = Get-Content -Path $ConfigFile -Raw -Encoding UTF8 | ConvertFrom-Json',
    '  } catch { $cfg = $null }',
    '}',
    '',
    '# If GK_CMS_Desktop.exe or another bridge instance is already active on this port, link cleanly without conflict',
    '$ExistingToken = if ($cfg -and $cfg.token) { [string]$cfg.token } else { "" }',
    '$ExistingHealth = Test-RunningBridgeHealth $ExistingToken',
    'if ($null -eq $ExistingHealth -and -not [string]::IsNullOrWhiteSpace($PresetToken)) {',
    '  $ExistingHealth = Test-RunningBridgeHealth $PresetToken.Trim()',
    '  if ($null -ne $ExistingHealth) { $ExistingToken = $PresetToken.Trim() }',
    '}',
    'if ($null -ne $ExistingHealth -and $ExistingHealth.ok) {',
    '  try { Set-Clipboard -Value $ExistingToken } catch {}',
    '  Clear-Host',
    '  Write-Host "========================================================================" -ForegroundColor Cyan',
    '  Write-Host " GK CMS Desktop Bridge / App is ALREADY RUNNING!" -ForegroundColor Green',
    '  Write-Host "========================================================================" -ForegroundColor Cyan',
    '  Write-Host " Active Address : http://127.0.0.1:$Port/"',
    '  Write-Host " Linked Folder  : $($ExistingHealth.rootFolderName)"',
    '  Write-Host " Pairing Token  : $ExistingToken  (Copied to Clipboard!)" -ForegroundColor Yellow',
    '  Write-Host " Opening GK CMS in your browser with automatic Pairing Token link..." -ForegroundColor Green',
    '  Open-LinkedBrowser $ExistingToken',
    '  Start-Sleep -Seconds 3',
    '  exit 0',
    '}',
    '',
    '$RootFolder = if ($cfg -and $cfg.rootFolder -and (Test-Path $cfg.rootFolder)) { [string]$cfg.rootFolder } else { "" }',
    '$PairingToken = if (-not [string]::IsNullOrWhiteSpace($PresetToken)) { $PresetToken.Trim() } elseif ($cfg -and $cfg.token) { [string]$cfg.token } else { "" }',
    '',
    'if ($ResetFolder -or [string]::IsNullOrWhiteSpace($RootFolder)) {',
    '  $RootFolder = Select-RootFolderDialog',
    '}',
    'if ($RegenerateToken -or [string]::IsNullOrWhiteSpace($PairingToken)) {',
    '  $PairingToken = New-RandomPairingToken',
    '}',
    '',
    '$RootFull = [System.IO.Path]::GetFullPath($RootFolder).TrimEnd("\\", "/")',
    '$RootWithSep = $RootFull + [System.IO.Path]::DirectorySeparatorChar',
    '$RootName = [System.IO.Path]::GetFileName($RootFull)',
    'if ([string]::IsNullOrWhiteSpace($RootName)) { $RootName = $RootFull }',
    '',
    '# Preserve all existing Disaster Recovery & Windows App settings inside config.json',
    '$SavedMap = [ordered]@{}',
    'if ($cfg) {',
    '  foreach ($prop in $cfg.PSObject.Properties) {',
    '    $SavedMap[$prop.Name] = $prop.Value',
    '  }',
    '}',
    '$SavedMap["rootFolder"] = $RootFull',
    '$SavedMap["token"] = $PairingToken',
    '$SavedMap["port"] = $Port',
    '$SavedMap["updatedAt"] = (Get-Date).ToString("o")',
    '$SavedCfg = $SavedMap | ConvertTo-Json -Depth 10',
    'Set-Content -Path $ConfigFile -Value $SavedCfg -Encoding UTF8',
    '',
    'try { Set-Clipboard -Value $PairingToken } catch {}',
    '',
    'function Resolve-ConfinedPath([string]$RelPath, [bool]$AllowRoot = $false) {',
    '  $clean = if ($null -eq $RelPath) { "" } else { $RelPath.Trim() }',
    '  $clean = $clean.Replace("/", "\\").TrimStart("\\")',
    '  if ($clean -match "^[A-Za-z]:" -or $clean.StartsWith("\\\\") -or $clean.Contains("..")) {',
    '    throw "Unsafe path rejected: path traversal or absolute paths are not allowed."',
    '  }',
    '  if ([string]::IsNullOrWhiteSpace($clean)) {',
    '    if (-not $AllowRoot) { throw "Target file path is required." }',
    '    return @{ fullPath = $RootFull; relativePath = "" }',
    '  }',
    '  $combined = [System.IO.Path]::Combine($RootWithSep, $clean)',
    '  $resolved = [System.IO.Path]::GetFullPath($combined)',
    '  if (-not ($resolved.StartsWith($RootWithSep, [System.StringComparison]::OrdinalIgnoreCase))) {',
    '    throw "Access denied: path resolves outside the approved root folder."',
    '  }',
    '  # Reject symbolic links / directory junctions inside the sandbox',
    '  $cursor = $resolved',
    '  while ($cursor.Length -gt $RootFull.Length) {',
    '    if (Test-Path -LiteralPath $cursor) {',
    '      $attr = (Get-Item -LiteralPath $cursor -Force).Attributes',
    '      if (($attr -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {',
    '        throw "Access denied: symbolic links/junctions are blocked for safety."',
    '      }',
    '    }',
    '    $cursor = [System.IO.Path]::GetDirectoryName($cursor)',
    '  }',
    '  $relOut = $resolved.Substring($RootWithSep.Length).Replace("\\", "/")',
    '  return @{ fullPath = $resolved; relativePath = $relOut }',
    '}',
    '',
    'function Assert-SafeExtension([string]$FilePath) {',
    '  $ext = [System.IO.Path]::GetExtension($FilePath).ToLowerInvariant()',
    '  if ($BlockedExtensions -contains $ext) {',
    '    throw "Blocked file extension ($ext): executable/script files cannot be accessed by the bridge."',
    '  }',
    '  return $ext',
    '}',
    '',
    'function Get-MimeType([string]$Ext) {',
    '  switch ($Ext.ToLowerInvariant()) {',
    '    ".pdf"  { return "application/pdf" }',
    '    ".png"  { return "image/png" }',
    '    ".jpg"  { return "image/jpeg" }',
    '    ".jpeg" { return "image/jpeg" }',
    '    ".webp" { return "image/webp" }',
    '    ".gif"  { return "image/gif" }',
    '    ".svg"  { return "image/svg+xml" }',
    '    ".json" { return "application/json" }',
    '    ".csv"  { return "text/csv" }',
    '    ".html" { return "text/html" }',
    '    ".htm"  { return "text/html" }',
    '    ".xml"  { return "application/xml" }',
    '    ".txt"  { return "text/plain" }',
    '    ".md"   { return "text/markdown" }',
    '    default { return "application/octet-stream" }',
    '  }',
    '}',
    '',
    'function Get-Sha256Hex([byte[]]$Bytes) {',
    '  $sha = [System.Security.Cryptography.SHA256]::Create()',
    '  $hash = $sha.ComputeHash($Bytes)',
    '  return ([BitConverter]::ToString($hash) -replace "-", "").ToLowerInvariant()',
    '}',
    '',
    'function Send-JsonResponse($Response, [int]$StatusCode, $Payload, [string]$Origin) {',
    '  $Response.StatusCode = $StatusCode',
    '  $Response.ContentType = "application/json; charset=utf-8"',
    '  if ($Origin -and ($AllowedOrigins -contains $Origin)) {',
    '    $Response.Headers["Access-Control-Allow-Origin"] = $Origin',
    '    $Response.Headers["Vary"] = "Origin"',
    '    $Response.Headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"',
    '    $Response.Headers["Access-Control-Allow-Headers"] = "Content-Type, X-Bridge-Token"',
    '    $Response.Headers["Access-Control-Allow-Private-Network"] = "true"',
    '  }',
    '  $json = $Payload | ConvertTo-Json -Depth 10 -Compress',
    '  $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)',
    '  $Response.ContentLength64 = $bytes.Length',
    '  $Response.OutputStream.Write($bytes, 0, $bytes.Length)',
    '  $Response.Close()',
    '}',
    '',
    'function Read-JsonBody($Request) {',
    '  $reader = New-Object System.IO.StreamReader($Request.InputStream, [System.Text.Encoding]::UTF8)',
    '  $raw = $reader.ReadToEnd()',
    '  $reader.Close()',
    '  if ([string]::IsNullOrWhiteSpace($raw)) { return @{} }',
    '  return $raw | ConvertFrom-Json',
    '}',
    '',
    '$Listener = New-Object System.Net.HttpListener',
    '$Prefix = "http://127.0.0.1:$Port/"',
    '$PrefixHost = "http://localhost:$Port/"',
    '$Listener.Prefixes.Add($Prefix)',
    'try {',
    '  $Listener.Prefixes.Add($PrefixHost)',
    '  $Listener.Start()',
    '} catch {',
    '  try { $Listener.Close() } catch {}',
    '  $Listener = New-Object System.Net.HttpListener',
    '  $Listener.Prefixes.Add($Prefix)',
    '  $Listener.Start()',
    '}',
    '',
    'Clear-Host',
    'Write-Host "========================================================================" -ForegroundColor Cyan',
    'Write-Host " GK CMS Safe Windows Desktop Bridge is RUNNING" -ForegroundColor Green',
    'Write-Host "========================================================================" -ForegroundColor Cyan',
    'Write-Host " Local Address : $Prefix (Loopback Only)"',
    'Write-Host " Allowed Root  : $RootFull"',
    'Write-Host " Pairing Token : $PairingToken  (Auto-copied to Clipboard!)" -ForegroundColor Yellow',
    'Write-Host " Allowed Origins:"',
    'foreach ($o in $AllowedOrigins) { Write-Host "   - $o" }',
    'Write-Host "========================================================================" -ForegroundColor Cyan',
    'Write-Host " Paste the Pairing Token into GK CMS -> Backup & Audit -> Windows Bridge."',
    'Write-Host " Keep this window open while editing PC files. Press Ctrl+C to stop." -ForegroundColor Gray',
    '',
    'if ($OpenBrowser) {',
    '  Open-LinkedBrowser $PairingToken',
    '}',
    '',
    'try {',
    '  while ($Listener.IsListening) {',
    '    $ctx = $Listener.GetContext()',
    '    $req = $ctx.Request',
    '    $res = $ctx.Response',
    '    $origin = [string]$req.Headers["Origin"]',
    '',
    '    try {',
    '      if ($origin -and -not ($AllowedOrigins -contains $origin)) {',
    '        Send-JsonResponse $res 403 @{ error = "Origin not allowed by Windows Desktop Bridge: $origin" } ""',
    '        continue',
    '      }',
    '',
    '      if ($req.HttpMethod -eq "OPTIONS") {',
    '        if ($origin -and ($AllowedOrigins -contains $origin)) {',
    '          $res.Headers["Access-Control-Allow-Origin"] = $origin',
    '          $res.Headers["Vary"] = "Origin"',
    '          $res.Headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"',
    '          $res.Headers["Access-Control-Allow-Headers"] = "Content-Type, X-Bridge-Token"',
    '          $res.Headers["Access-Control-Allow-Private-Network"] = "true"',
    '        }',
    '        $res.StatusCode = 204',
    '        $res.Close()',
    '        continue',
    '      }',
    '',
    '      $hdrToken = [string]$req.Headers["X-Bridge-Token"]',
    '      if ([string]::IsNullOrWhiteSpace($hdrToken) -or ($hdrToken -cne $PairingToken)) {',
    '        Send-JsonResponse $res 401 @{ error = "Invalid or missing Pairing Token (X-Bridge-Token)." } $origin',
    '        continue',
    '      }',
    '',
    '      $pathOnly = $req.Url.AbsolutePath',
    '',
    '      if ($req.HttpMethod -eq "GET" -and $pathOnly -eq "/health") {',
    '        $curCfg = $null',
    '        if (Test-Path -LiteralPath $ConfigFile) {',
    '          try { $curCfg = Get-Content -LiteralPath $ConfigFile -Raw -Encoding UTF8 | ConvertFrom-Json } catch {}',
    '        }',
    '        $isDrLinked = [bool]($curCfg -and $curCfg.drEnabled -and $curCfg.drTokenDpapi)',
    '        Send-JsonResponse $res 200 @{',
    '          ok = $true',
    '          app = "GK CMS Safe Windows Desktop Bridge"',
    '          version = "1.1.0"',
    '          machineName = $env:COMPUTERNAME',
    '          rootFolderName = $RootName',
    '          port = $Port',
    '          drEnabled = $isDrLinked',
    '          drLinked = $isDrLinked',
    '          blockedExtensions = $BlockedExtensions',
    '        } $origin',
    '        continue',
    '      }',
    '',
    '      if ($req.HttpMethod -eq "GET" -and $pathOnly -eq "/fs/list") {',
    '        $rel = [string]$req.QueryString["path"]',
    '        $target = Resolve-ConfinedPath $rel $true',
    '        $dirPath = $target.fullPath',
    '        if (-not (Test-Path -LiteralPath $dirPath -PathType Container)) {',
    '          Send-JsonResponse $res 404 @{ error = "Folder not found." } $origin',
    '          continue',
    '        }',
    '        $items = Get-ChildItem -LiteralPath $dirPath -Force | Sort-Object @{Expression={-not $_.PSIsContainer}}, Name',
    '        $outEntries = @()',
    '        foreach ($it in $items) {',
    '          if (($it.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { continue }',
    '          if ($it.Name -eq "_trash") { continue }',
    '          $relItem = if ([string]::IsNullOrEmpty($target.relativePath)) { $it.Name } else { "$($target.relativePath)/$($it.Name)" }',
    '          if ($it.PSIsContainer) {',
    '            $outEntries += @{',
    '              name = $it.Name',
    '              relativePath = $relItem',
    '              kind = "directory"',
    '              extension = ""',
    '              sizeBytes = 0',
    '              lastModifiedIso = $it.LastWriteTimeUtc.ToString("o")',
    '              isTextEditable = $false',
    '              isPreviewableImage = $false',
    '              isPdf = $false',
    '            }',
    '          } else {',
    '            $ext = $it.Extension.ToLowerInvariant()',
    '            if ($BlockedExtensions -contains $ext) { continue }',
    '            $outEntries += @{',
    '              name = $it.Name',
    '              relativePath = $relItem',
    '              kind = "file"',
    '              extension = $ext',
    '              sizeBytes = [int64]$it.Length',
    '              lastModifiedIso = $it.LastWriteTimeUtc.ToString("o")',
    '              isTextEditable = ($TextExtensions -contains $ext)',
    '              isPreviewableImage = ($ImageExtensions -contains $ext)',
    '              isPdf = ($ext -eq ".pdf")',
    '            }',
    '          }',
    '        }',
    '        $parentPath = $null',
    '        if (-not [string]::IsNullOrEmpty($target.relativePath)) {',
    '          $parts = $target.relativePath.Split("/")',
    '          if ($parts.Length -le 1) { $parentPath = "" }',
    '          else { $parentPath = ($parts[0..($parts.Length - 2)] -join "/") }',
    '        }',
    '        Send-JsonResponse $res 200 @{',
    '          ok = $true',
    '          currentPath = $target.relativePath',
    '          parentPath = $parentPath',
    '          rootFolderName = $RootName',
    '          entries = @($outEntries)',
    '        } $origin',
    '        continue',
    '      }',
    '',
    '      if ($req.HttpMethod -eq "GET" -and $pathOnly -eq "/fs/read") {',
    '        $rel = [string]$req.QueryString["path"]',
    '        $target = Resolve-ConfinedPath $rel $false',
    '        $filePath = $target.fullPath',
    '        $ext = Assert-SafeExtension $filePath',
    '        if (-not (Test-Path -LiteralPath $filePath -PathType Leaf)) {',
    '          Send-JsonResponse $res 404 @{ error = "File not found." } $origin',
    '          continue',
    '        }',
    '        $fi = Get-Item -LiteralPath $filePath',
    '        if ($fi.Length -gt $MaxFileBytes) {',
    '          Send-JsonResponse $res 413 @{ error = "File exceeds 25 MB browser transfer limit. Use Open in Windows App instead." } $origin',
    '          continue',
    '        }',
    '        $bytes = [System.IO.File]::ReadAllBytes($filePath)',
    '        $sha = Get-Sha256Hex $bytes',
    '        $mime = Get-MimeType $ext',
    '        if ($TextExtensions -contains $ext) {',
    '          $text = [System.Text.Encoding]::UTF8.GetString($bytes)',
    '          Send-JsonResponse $res 200 @{',
    '            ok = $true',
    '            relativePath = $target.relativePath',
    '            name = $fi.Name',
    '            extension = $ext',
    '            mimeType = $mime',
    '            sizeBytes = $bytes.Length',
    '            lastModifiedIso = $fi.LastWriteTimeUtc.ToString("o")',
    '            sha256 = $sha',
    '            encoding = "utf8"',
    '            textContent = $text',
    '          } $origin',
    '        } else {',
    '          $b64 = [Convert]::ToBase64String($bytes)',
    '          Send-JsonResponse $res 200 @{',
    '            ok = $true',
    '            relativePath = $target.relativePath',
    '            name = $fi.Name',
    '            extension = $ext',
    '            mimeType = $mime',
    '            sizeBytes = $bytes.Length',
    '            lastModifiedIso = $fi.LastWriteTimeUtc.ToString("o")',
    '            sha256 = $sha',
    '            encoding = "base64"',
    '            base64Content = $b64',
    '          } $origin',
    '        }',
    '        continue',
    '      }',
    '',
    '      if ($req.HttpMethod -eq "POST" -and $pathOnly -eq "/fs/write") {',
    '        $body = Read-JsonBody $req',
    '        $target = Resolve-ConfinedPath ([string]$body.path) $false',
    '        $filePath = $target.fullPath',
    '        $null = Assert-SafeExtension $filePath',
    '        $parentDir = [System.IO.Path]::GetDirectoryName($filePath)',
    '        if (-not (Test-Path -LiteralPath $parentDir)) {',
    '          New-Item -ItemType Directory -Path $parentDir -Force | Out-Null',
    '        }',
    '        $bytes = if ([string]$body.encoding -eq "base64") {',
    '          [Convert]::FromBase64String([string]$body.base64Content)',
    '        } else {',
    '          [System.Text.Encoding]::UTF8.GetBytes([string]$body.textContent)',
    '        }',
    '        if ($bytes.Length -gt $MaxFileBytes) {',
    '          Send-JsonResponse $res 413 @{ error = "Payload exceeds 25 MB bridge write limit." } $origin',
    '          continue',
    '        }',
    '        $backupCreated = $false',
    '        $backupRel = $null',
    '        if (($body.createBackup -ne $false) -and (Test-Path -LiteralPath $filePath -PathType Leaf)) {',
    '          $bakPath = "$filePath.bak"',
    '          [System.IO.File]::Copy($filePath, $bakPath, $true)',
    '          $backupCreated = $true',
    '          $backupRel = "$($target.relativePath).bak"',
    '        }',
    '        $tmpPath = "$filePath.gk_tmp_$([Guid]::NewGuid().ToString("N"))"',
    '        try {',
    '          [System.IO.File]::WriteAllBytes($tmpPath, $bytes)',
    '          if (Test-Path -LiteralPath $filePath -PathType Leaf) {',
    '            [System.IO.File]::Copy($tmpPath, $filePath, $true)',
    '            Remove-Item -LiteralPath $tmpPath -Force',
    '          } else {',
    '            [System.IO.File]::Move($tmpPath, $filePath)',
    '          }',
    '        } finally {',
    '          if (Test-Path -LiteralPath $tmpPath) { Remove-Item -LiteralPath $tmpPath -Force -ErrorAction SilentlyContinue }',
    '        }',
    '        $fi = Get-Item -LiteralPath $filePath',
    '        $sha = Get-Sha256Hex $bytes',
    '        Send-JsonResponse $res 200 @{',
    '          ok = $true',
    '          relativePath = $target.relativePath',
    '          sizeBytes = $bytes.Length',
    '          sha256 = $sha',
    '          backupCreated = $backupCreated',
    '          backupPath = $backupRel',
    '          lastModifiedIso = $fi.LastWriteTimeUtc.ToString("o")',
    '        } $origin',
    '        continue',
    '      }',
    '',
    '      if ($req.HttpMethod -eq "POST" -and $pathOnly -eq "/fs/mkdir") {',
    '        $body = Read-JsonBody $req',
    '        $target = Resolve-ConfinedPath ([string]$body.path) $false',
    '        New-Item -ItemType Directory -Path $target.fullPath -Force | Out-Null',
    '        Send-JsonResponse $res 200 @{ ok = $true; relativePath = $target.relativePath } $origin',
    '        continue',
    '      }',
    '',
    '      if ($req.HttpMethod -eq "POST" -and $pathOnly -eq "/fs/trash") {',
    '        $body = Read-JsonBody $req',
    '        $target = Resolve-ConfinedPath ([string]$body.path) $false',
    '        $null = Assert-SafeExtension $target.fullPath',
    '        if (-not (Test-Path -LiteralPath $target.fullPath -PathType Leaf)) {',
    '          Send-JsonResponse $res 404 @{ error = "Only files can be moved to _trash." } $origin',
    '          continue',
    '        }',
    '        $trashDir = Join-Path $RootFull "_trash"',
    '        if (-not (Test-Path -LiteralPath $trashDir)) { New-Item -ItemType Directory -Path $trashDir -Force | Out-Null }',
    '        $stamp = (Get-Date).ToString("yyyyMMdd_HHmmss")',
    '        $leaf = [System.IO.Path]::GetFileName($target.fullPath)',
    '        $dest = Join-Path $trashDir "${stamp}__${leaf}"',
    '        [System.IO.File]::Move($target.fullPath, $dest)',
    '        Send-JsonResponse $res 200 @{ ok = $true; trashedTo = "_trash/${stamp}__${leaf}" } $origin',
    '        continue',
    '      }',
    '',
    '      if ($req.HttpMethod -eq "POST" -and $pathOnly -eq "/fs/open-app") {',
    '        $body = Read-JsonBody $req',
    '        $target = Resolve-ConfinedPath ([string]$body.path) $false',
    '        $null = Assert-SafeExtension $target.fullPath',
    '        if (-not (Test-Path -LiteralPath $target.fullPath -PathType Leaf)) {',
    '          Send-JsonResponse $res 404 @{ error = "File not found." } $origin',
    '          continue',
    '        }',
    '        $psi = New-Object System.Diagnostics.ProcessStartInfo',
    '        $psi.FileName = $target.fullPath',
    '        $psi.UseShellExecute = $true',
    '        [System.Diagnostics.Process]::Start($psi) | Out-Null',
    '        Send-JsonResponse $res 200 @{ ok = $true; opened = $target.relativePath } $origin',
    '        continue',
    '      }',
    '',
    '      if ($req.HttpMethod -eq "POST" -and $pathOnly -eq "/dr/auto-link") {',
    '        $body = Read-JsonBody $req',
    '        $incomingTok = [string]$body.drToken',
    '        if ([string]::IsNullOrWhiteSpace($incomingTok) -or (-not $incomingTok.Trim().StartsWith("GK_DR_")) -or $incomingTok.Trim().Length -lt 24) {',
    '          Send-JsonResponse $res 400 @{ error = "Valid scoped DR token (GK_DR_...) is required." } $origin',
    '          continue',
    '        }',
    '        Add-Type -AssemblyName System.Security',
    '        $tokBytes = [System.Text.Encoding]::UTF8.GetBytes($incomingTok.Trim())',
    '        $dpapiBytes = [System.Security.Cryptography.ProtectedData]::Protect($tokBytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '        $dpapiB64 = [Convert]::ToBase64String($dpapiBytes)',
    '        $curMap = [ordered]@{}',
    '        if (Test-Path -LiteralPath $ConfigFile) {',
    '          try {',
    '            $curObj = Get-Content -LiteralPath $ConfigFile -Raw -Encoding UTF8 | ConvertFrom-Json',
    '            if ($curObj) { foreach ($p in $curObj.PSObject.Properties) { $curMap[$p.Name] = $p.Value } }',
    '          } catch {}',
    '        }',
    '        $defaultDrDir = Join-Path ([Environment]::GetFolderPath("MyDocuments")) "GK_CMS_Permanent_Backups"',
    '        try {',
    '          $dDrive = [System.IO.DriveInfo]::GetDrives() | Where-Object { $_.Name -ieq "D:\\" -and $_.IsReady -and $_.DriveType -eq [System.IO.DriveType]::Fixed } | Select-Object -First 1',
    '          if ($null -ne $dDrive -and $dDrive.AvailableFreeSpace -gt 104857600) { $defaultDrDir = "D:\\GK_CMS_Backups" }',
    '        } catch {}',
    '        $drDir = if (-not [string]::IsNullOrWhiteSpace([string]$body.drPrimaryFolder)) { [string]$body.drPrimaryFolder } elseif ($curMap.Contains("drPrimaryFolder") -and -not [string]::IsNullOrWhiteSpace([string]$curMap["drPrimaryFolder"])) { [string]$curMap["drPrimaryFolder"] } else { $defaultDrDir }',
    '        $drDir = [System.IO.Path]::GetFullPath($drDir).TrimEnd("\\", "/")',
    '        if (-not (Test-Path -LiteralPath $drDir)) { New-Item -ItemType Directory -Path $drDir -Force | Out-Null }',
    '        $appUrlVal = if (-not [string]::IsNullOrWhiteSpace([string]$body.appUrl)) { [string]$body.appUrl } else { $PrimaryOrigin }',
    '        $curMap["appUrl"] = $appUrlVal.Trim().TrimEnd("/") + "/"',
    '        $curMap["drEnabled"] = $true',
    '        $curMap["drStartWithWindows"] = $true',
    '        $curMap["drPrimaryFolder"] = $drDir',
    '        $curMap["drIntervalSec"] = 10',
    '        $curMap["drTokenDpapi"] = $dpapiB64',
    '        $curMap["rootFolder"] = $RootFull',
    '        $curMap["token"] = $PairingToken',
    '        $curMap["port"] = $Port',
    '        $curMap["updatedAt"] = (Get-Date).ToString("o")',
    '        Set-Content -LiteralPath $ConfigFile -Value ($curMap | ConvertTo-Json -Depth 10) -Encoding UTF8',
    '        $agentPs1B64 = [string]$body.agentPs1Base64',
    '        if (-not [string]::IsNullOrWhiteSpace($agentPs1B64)) {',
    '          $agentPs1 = Join-Path $ConfigDir "GK_CMS_Permanent_Sync_Agent.ps1"',
    '          $vbsPath = Join-Path $ConfigDir "Launch_Permanent_DR_Sync.vbs"',
    '          [System.IO.File]::WriteAllBytes($agentPs1, [Convert]::FromBase64String($agentPs1B64))',
    '          Unblock-File -Path $agentPs1 -ErrorAction SilentlyContinue',
    '          $vbsBody = "Set sh = CreateObject(""WScript.Shell"")`r`nsh.Run ""powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File """"$agentPs1"""""", 0, False"',
    '          Set-Content -LiteralPath $vbsPath -Value $vbsBody -Encoding ASCII',
    '          $runReg = "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run"',
    '          if (-not (Test-Path $runReg)) { New-Item -Path $runReg -Force | Out-Null }',
    '          Set-ItemProperty -Path $runReg -Name "GK_CMS_Permanent_DR_Link" -Value ("wscript.exe `"" + $vbsPath + "`"")',
    '          Start-Process "wscript.exe" -ArgumentList ("`"" + $vbsPath + "`"") | Out-Null',
    '        }',
    '        Send-JsonResponse $res 200 @{ ok = $true; pcHostname = $env:COMPUTERNAME; drPrimaryFolder = $drDir; drEnabled = $true; drStartWithWindows = $true } $origin',
    '        continue',
    '      }',
    '',
    '      Send-JsonResponse $res 404 @{ error = "Unknown desktop bridge endpoint." } $origin',
    '    } catch {',
    '      $errMsg = $_.Exception.Message',
    '      Send-JsonResponse $res 400 @{ error = $errMsg } $origin',
    '    }',
    '  }',
    '} finally {',
    '  if ($Listener.IsListening) { $Listener.Stop() }',
    '  $Listener.Close()',
    '}',
  ];
  return script.join('\r\n');
}

export function downloadWindowsDesktopBridgeScript(appOrigin?: string): void {
  const script = buildWindowsDesktopBridgePs1Content(appOrigin);
  const blob = new Blob([script], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'GK_CMS_Windows_Desktop_Bridge.ps1';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function downloadEasyBridgeCmdScript(
  appOrigin: string | undefined,
  pairingToken: string,
  port = DEFAULT_BRIDGE_PORT
): void {
  const cleanPort = Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : DEFAULT_BRIDGE_PORT;
  const cleanToken = (pairingToken || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
  const ps1Body = buildWindowsDesktopBridgePs1Content(appOrigin, cleanToken, cleanPort);
  const ps1Utf8 = new TextEncoder().encode(ps1Body);
  let binary = '';
  for (let i = 0; i < ps1Utf8.length; i++) {
    binary += String.fromCharCode(ps1Utf8[i]);
  }
  const ps1Base64 = btoa(binary);
  const wrappedLines = ps1Base64.match(/.{1,120}/g) || [ps1Base64];

  const inIframe = typeof window !== 'undefined' && window.self !== window.top;
  const openFlag = inIframe ? ' -OpenBrowser' : '';

  const cmdLines = [
    '@echo off',
    'title GK CMS Easy Windows Desktop Bridge',
    'echo ============================================================================',
    'echo   M/s Gulshan Kumar CMS - 1-Click Easy PC Hard Disk Bridge',
    'echo ============================================================================',
    'echo Starting safe local bridge with your pre-paired browser token...',
    'echo.',
    'set "BRIDGE_DIR=%LOCALAPPDATA%\\GK_CMS_DesktopBridge"',
    'if not exist "%BRIDGE_DIR%" mkdir "%BRIDGE_DIR%"',
    'set "PS1_FILE=%BRIDGE_DIR%\\GK_CMS_Easy_Bridge.ps1"',
    'set "GK_SELF=%~f0"',
    'set "GK_PS1=%PS1_FILE%"',
    'powershell -NoProfile -ExecutionPolicy Bypass -Command "$raw = [IO.File]::ReadAllText($env:GK_SELF); $m = \'::PS1_\' + \'BASE64_START::\'; $i = $raw.LastIndexOf($m); if ($i -lt 0) { throw \'Payload marker not found\' }; $b = ($raw.Substring($i + $m.Length) -replace \'\\s+\', \'\'); [IO.File]::WriteAllBytes($env:GK_PS1, [Convert]::FromBase64String($b)); Unblock-File -Path $env:GK_PS1 -ErrorAction SilentlyContinue"',
    'if errorlevel 1 (',
    '  echo [ERROR] Could not extract "%PS1_FILE%". Please check Windows permissions.',
    '  pause',
    '  exit /b 1',
    ')',
    'if not exist "%PS1_FILE%" (',
    '  echo [ERROR] Could not find extracted "%PS1_FILE%".',
    '  pause',
    '  exit /b 1',
    ')',
    `powershell -NoProfile -ExecutionPolicy Bypass -STA -File "%PS1_FILE%" -Port ${cleanPort} -PresetToken "${cleanToken}"${openFlag}`,
    'if errorlevel 1 (',
    '  echo.',
    '  echo [INFO] Bridge stopped. If port 47890 is already used by GK_CMS_Desktop.exe, copy the Pairing Token shown in GK_CMS_Desktop.exe.',
    '  pause',
    ')',
    'exit /b 0',
    '::PS1_BASE64_START::',
    ...wrappedLines,
  ].join('\r\n');

  const blob = new Blob([cmdLines + '\r\n'], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'GK_CMS_Easy_Bridge_Start.cmd';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
