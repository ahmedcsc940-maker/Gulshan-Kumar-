@echo off
setlocal enabledelayedexpansion

set "SCRIPT_DIR=%~dp0"
if "!SCRIPT_DIR:~-1!"=="\" set "SCRIPT_DIR=!SCRIPT_DIR:~0,-1!"
pushd "!SCRIPT_DIR!" >nul 2>&1

echo ============================================================================
echo   GK CMS - Permanent Windows Startup DR Auto-Sync ^& Desktop Installer
echo ============================================================================
echo Installer Directory: "!SCRIPT_DIR!"
echo.

set "BUILD_BAT=!SCRIPT_DIR!\Build_GK_CMS_EXE.bat"
set "EXE_PATH=!SCRIPT_DIR!\GK_CMS_Desktop.exe"

if not exist "!EXE_PATH!" (
  if not exist "!BUILD_BAT!" (
    if exist "!SCRIPT_DIR!\GK-CMS-Windows-App-Kit\Build_GK_CMS_EXE.bat" (
      set "SCRIPT_DIR=!SCRIPT_DIR!\GK-CMS-Windows-App-Kit"
      set "BUILD_BAT=!SCRIPT_DIR!\Build_GK_CMS_EXE.bat"
      set "EXE_PATH=!SCRIPT_DIR!\GK_CMS_Desktop.exe"
    )
  )
)

if not exist "!EXE_PATH!" (
  if not exist "!BUILD_BAT!" (
    echo [ERROR] Missing Build_GK_CMS_EXE.bat at "!BUILD_BAT!".
    echo.
    echo If you opened this inside Windows Explorer's ZIP preview:
    echo   Right-click the downloaded .zip file -^> "Extract All..." first!
    popd >nul 2>&1
    pause
    exit /b 1
  )
  echo GK_CMS_Desktop.exe not found yet. Building it now using Windows csc.exe...
  call "!BUILD_BAT!" --no-launch
  if errorlevel 1 (
    echo [ERROR] Build failed. Cannot register Startup DR Service.
    popd >nul 2>&1
    pause
    exit /b 1
  )
)

if not exist "!EXE_PATH!" (
  echo [ERROR] GK_CMS_Desktop.exe still missing at "!EXE_PATH!".
  popd >nul 2>&1
  pause
  exit /b 1
)

rem Install permanently into %LOCALAPPDATA%\GK_CMS_Desktop so Downloads cleanup never breaks Startup
set "INSTALL_DIR=%LOCALAPPDATA%\GK_CMS_Desktop"
if not exist "!INSTALL_DIR!" mkdir "!INSTALL_DIR!" >nul 2>&1
set "INSTALL_EXE=!INSTALL_DIR!\GK_CMS_Desktop.exe"

rem Stop any older running tray instance so new pre-linked config imports cleanly
taskkill /F /IM GK_CMS_Desktop.exe >nul 2>&1
ping -n 2 127.0.0.1 >nul

copy /Y "!EXE_PATH!" "!INSTALL_EXE!" >nul
if errorlevel 1 (
  set "INSTALL_EXE=!EXE_PATH!"
) else (
  if exist "!SCRIPT_DIR!\gk_cms.ico" copy /Y "!SCRIPT_DIR!\gk_cms.ico" "!INSTALL_DIR!\gk_cms.ico" >nul
  if exist "!SCRIPT_DIR!\gk_cms_autoconfig.json" copy /Y "!SCRIPT_DIR!\gk_cms_autoconfig.json" "!INSTALL_DIR!\gk_cms_autoconfig.json" >nul
  echo [OK] Installed permanently at: "!INSTALL_EXE!"
)

echo Registering Windows Startup auto-sync entry...
reg add "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v "GK_CMS_Desktop_DR" /t REG_SZ /d "\"!INSTALL_EXE!\" --dr-service --minimized" /f >nul

if errorlevel 1 (
  echo [WARNING] Could not add HKCU Run entry automatically.
  echo You can still enable "Start Automatically on Windows Login" inside GK_CMS_Desktop.exe.
) else (
  echo [OK] Registered permanent Windows Startup: "!INSTALL_EXE!" --dr-service --minimized
)

echo.
if exist "!INSTALL_DIR!\gk_cms_autoconfig.json" (
  echo [OK] Pre-linked DR Startup configuration detected ^(gk_cms_autoconfig.json^).
  echo      GK_CMS_Desktop.exe will permanently save ^& DPAPI-encrypt your token and start syncing immediately!
) else if exist "!SCRIPT_DIR!\gk_cms_autoconfig.json" (
  echo [OK] Pre-linked DR Startup configuration detected ^(gk_cms_autoconfig.json^).
) else (
  echo Tip: In GK CMS -^> Auto-Backup ^& DR Startup tab, paste your DR Sync Token if not pre-linked.
)

echo.
echo Starting permanent GK CMS Desktop + DR Sync Service...
start "" "!INSTALL_EXE!" --dr-service --tab=dr
popd >nul 2>&1
ping -n 3 127.0.0.1 >nul
exit /b 0
