# GK CMS Windows Desktop App & Startup Disaster Recovery (DR) Service

## Overview
`GK_CMS_Desktop.exe` runs natively on Windows (10 / 11 / Server) using the built-in Microsoft .NET Framework 4.x runtime (zero paid licenses, zero external runtime fees). It combines:
1. **Desktop App Launcher & System Tray Window**
2. **Safe Loopback Local PC Hard Disk Bridge** (`127.0.0.1:47890`)
3. **Automatic Windows Startup Disaster Recovery (DR) Sync Service** (`--dr-service`) with:
   - Windows DPAPI per-user encrypted storage of your revocable `GK_DR_...` Sync Token
   - Versioned immutable (`ReadOnly`) SQLite backups + SHA-256 verification
   - Complete `uploaded_documents/` mirror (deduplicated & SHA-256 verified)
   - Sanitized `permissions_and_config.json` export (roles/permissions/schedules without exposing passwords or secrets)
   - Optional **Independent Physical Drive #2** mirror (e.g., external USB hard drive or second HDD)
   - Free disk space safety checks before writing (never overwrites valid backups with partial writes)
   - Automatic reconnect catch-up + exponential retry backoff (`5s -> 15s -> 30s -> 60s -> 180s`)

---

## Quick Windows Installation Instructions

### Step 1 — 1-Click Auto-Link & Build on Your Office Windows PC
1. **Easiest (1-Click):** In GK CMS -> **System & Audit -> Cloud & SQLite Backup / Restore -> Zero-Cost Disaster Recovery**, enter a PC name and click **1-Click Link PC & Download Kit (.zip)** (`GK-CMS-Windows-DR-Linked-Kit.zip`).
2. **Extract All:** Right-click the downloaded ZIP -> **Extract All...** into a permanent folder (e.g. `C:\GK_CMS_Desktop\`). *(Do not run `.bat` files inside Windows Explorer's `.zip` preview.)*
3. **Install & Build:** Double-click **`Install_Windows_Startup_DR.bat`** (or **`Build_GK_CMS_EXE.bat`** if only running Desktop App + Bridge).
   - The builder compiles `GK_CMS_Desktop.cs` using:
     `C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe`
   - Exact manual compile command (inside the extracted folder):
     ```cmd
     C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe /nologo /target:winexe /optimize+ /win32icon:gk_cms.ico /r:System.dll /r:System.Core.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.Web.Extensions.dll /r:System.Security.dll /out:GK_CMS_Desktop.exe GK_CMS_Desktop.cs
     ```
4. **Automatic Startup & Token Encryption:** If you downloaded the **1-Click Pre-Linked Kit**, `GK_CMS_Desktop.exe` automatically imports your `GK_DR_...` token, encrypts it with Windows DPAPI, deletes `gk_cms_autoconfig.json`, registers Windows Startup (`HKCU\...\Run\GK_CMS_Desktop_DR`), and starts syncing immediately!

### Step 2 — Manual Token / Custom Drives (If Needed)
Open `GK_CMS_Desktop.exe` -> **Auto-Backup & DR Startup** tab:
- Verify **GK CMS Server URL**.
- Paste a `GK_DR_...` token if you downloaded the standard unlinked kit.
- Choose **Primary Hard Disk Backup Folder** (e.g., `D:\GK_CMS_DR_Backups`).
- *(Recommended)* Choose **Independent Drive #2 Mirror** (e.g., `E:\GK_CMS_Mirror` on a second physical/USB disk).
- Click **Save & Sync Verified Backup Now**.

---

## What Gets Saved on Your Hard Disk
Inside your Primary Backup Folder (and mirrored to Drive #2 if configured):
- `live\GK_CMS_Live_Database.db` — latest verified full SQLite database
- `versions\GK_CMS_v<seq>_<timestamp>.db` — immutable `ReadOnly` versioned DB snapshots
- `daily\GK_CMS_Daily_<YYYY-MM-DD>.db` — immutable `ReadOnly` daily archives
- `config\permissions_and_config.json` — sanitized user roles, granular permissions, shifts, policies, and non-secret config
- `uploaded_documents\*` — SHA-256 verified copies of uploaded files & attachments (`ReadOnly`)
- `checkpoints\checkpoint_seq<seq>.json` — recovery checkpoint verification receipt

---

## Actual Recovery Limits (RPO & RTO) — Honest Documentation
- **Primary Online Storage (RPO ~ 0 seconds on confirmed HTTP 2xx):** Every write commits to primary SQLite WAL with `synchronous=FULL` and inserts a durable `dr_backup_queue` record *before* returning HTTP `2xx` to the browser/app, then mirrors asynchronously to Cloud SQL PostgreSQL (when configured).
- **PC Hard Disk Backup (Asynchronous RPO):** Because your Windows PC receives copies over HTTPS, if the PC is powered off or internet drops, new changes remain safely queued in primary storage (`dr_backup_queue`) and automatically download/verify as soon as the PC comes back online.
- **No False Zero-Loss Claim:** Zero-cost local hardware backups cannot protect against simultaneous failure of the online server *and* all unsynced hard drives before sync completes. Keep **Independent Drive #2** connected and periodically download a **Complete DR Package (.zip)** for off-site storage.
- **Estimated RTO (Recovery Time):** Restoring a Complete DR Package (`.zip` containing database + all `uploaded_documents/*`) through the Admin **Complete DB & Files Restore** wizard takes ~10–60 seconds depending on file count.
