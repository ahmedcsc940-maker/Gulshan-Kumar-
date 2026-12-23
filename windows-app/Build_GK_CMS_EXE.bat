@echo off
setlocal enabledelayedexpansion

rem Support optional --no-launch flag when called from Install_Windows_Startup_DR.bat
set "NO_LAUNCH=0"
if /I "%~1"=="--no-launch" set "NO_LAUNCH=1"

rem Resolve builder script's own directory (works regardless of current working directory or Admin elevation)
set "SCRIPT_DIR=%~dp0"
if "!SCRIPT_DIR:~-1!"=="\" set "SCRIPT_DIR=!SCRIPT_DIR:~0,-1!"
pushd "!SCRIPT_DIR!" >nul 2>&1

echo ============================================================================
echo   M/s Gulshan Kumar CMS - Windows Desktop App (.exe) Builder
echo ============================================================================
echo Builder Directory : "!SCRIPT_DIR!"
echo Working Directory : "!CD!"
echo.

rem 1. Locate Windows C# Compiler (explicitly checking C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe first)
set "CSC_EXE="
if exist "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe" (
  set "CSC_EXE=C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
) else if exist "%SystemRoot%\Microsoft.NET\Framework64\v4.0.30319\csc.exe" (
  set "CSC_EXE=%SystemRoot%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
) else if exist "C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe" (
  set "CSC_EXE=C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe"
) else if exist "%SystemRoot%\Microsoft.NET\Framework\v4.0.30319\csc.exe" (
  set "CSC_EXE=%SystemRoot%\Microsoft.NET\Framework\v4.0.30319\csc.exe"
) else (
  for /f "delims=" %%C in ('where csc.exe 2^>nul') do (
    if "!CSC_EXE!"=="" set "CSC_EXE=%%C"
  )
)

if "!CSC_EXE!"=="" (
  echo [ERROR] Microsoft .NET Framework 4.x C# compiler ^(csc.exe^) was not found.
  echo Checked paths:
  echo   - C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe
  echo   - %SystemRoot%\Microsoft.NET\Framework64\v4.0.30319\csc.exe
  echo   - C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe
  echo   - %SystemRoot%\Microsoft.NET\Framework\v4.0.30319\csc.exe
  echo.
  echo Please enable .NET Framework 4.8 in Windows Features and try again.
  popd >nul 2>&1
  if "!NO_LAUNCH!"=="0" pause
  exit /b 1
)

rem 2. Resolve source file relative to builder directory (with safe fallback subfolders)
set "SRC_FILE=!SCRIPT_DIR!\GK_CMS_Desktop.cs"
if not exist "!SRC_FILE!" (
  if exist "!SCRIPT_DIR!\GK-CMS-Windows-App-Kit\GK_CMS_Desktop.cs" (
    set "SCRIPT_DIR=!SCRIPT_DIR!\GK-CMS-Windows-App-Kit"
    set "SRC_FILE=!SCRIPT_DIR!\GK_CMS_Desktop.cs"
  ) else if exist "!SCRIPT_DIR!\windows-app\GK_CMS_Desktop.cs" (
    set "SCRIPT_DIR=!SCRIPT_DIR!\windows-app"
    set "SRC_FILE=!SCRIPT_DIR!\GK_CMS_Desktop.cs"
  )
)

if not exist "!SRC_FILE!" (
  echo [ERROR] Required C# source file could not be found:
  echo   "!SRC_FILE!"
  echo.
  echo Common causes:
  echo   1. You ran Build_GK_CMS_EXE.bat directly inside Windows Explorer's .zip preview.
  echo      FIX: Right-click GK-CMS-Windows-App-EXE-Kit.zip -^> "Extract All..." first,
  echo      then open the extracted folder and run Build_GK_CMS_EXE.bat.
  echo   2. GK_CMS_Desktop.cs was moved or deleted from "!SCRIPT_DIR!".
  echo.
  popd >nul 2>&1
  if "!NO_LAUNCH!"=="0" pause
  exit /b 1
)

set "OUT_EXE=!SCRIPT_DIR!\GK_CMS_Desktop.exe"
set "ICON_FILE=!SCRIPT_DIR!\gk_cms.ico"
set "CSC_REFS=/r:System.dll /r:System.Core.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.Web.Extensions.dll /r:System.Security.dll"

echo Compiler          : "!CSC_EXE!"
echo Source File       : "!SRC_FILE!"
echo Output Executable : "!OUT_EXE!"

set "BUILD_OK=0"
if exist "!ICON_FILE!" (
  echo Application Icon  : "!ICON_FILE!"
  echo.
  echo Compiling GK_CMS_Desktop.exe ...
  "!CSC_EXE!" /nologo /target:winexe /optimize+ /win32icon:"!ICON_FILE!" %CSC_REFS% /out:"!OUT_EXE!" "!SRC_FILE!"
  if not errorlevel 1 (
    set "BUILD_OK=1"
  ) else (
    echo.
    echo [WARNING] Icon resource compilation failed; retrying with default Windows icon...
    "!CSC_EXE!" /nologo /target:winexe /optimize+ %CSC_REFS% /out:"!OUT_EXE!" "!SRC_FILE!"
    if not errorlevel 1 set "BUILD_OK=1"
  )
) else (
  echo [WARNING] Icon file not found at "!ICON_FILE!". Compiling with default Windows icon.
  echo.
  echo Compiling GK_CMS_Desktop.exe ...
  "!CSC_EXE!" /nologo /target:winexe /optimize+ %CSC_REFS% /out:"!OUT_EXE!" "!SRC_FILE!"
  if not errorlevel 1 set "BUILD_OK=1"
)

if "!BUILD_OK!"=="0" (
  echo.
  echo [ERROR] C# compilation failed. No EXE was produced.
  popd >nul 2>&1
  if "!NO_LAUNCH!"=="0" pause
  exit /b 1
)

if not exist "!OUT_EXE!" (
  echo.
  echo [ERROR] Compiler exited without errors, but "!OUT_EXE!" does not exist on disk.
  popd >nul 2>&1
  if "!NO_LAUNCH!"=="0" pause
  exit /b 1
)

set "EXE_SIZE=0"
for %%F in ("!OUT_EXE!") do set "EXE_SIZE=%%~zF"
if "!EXE_SIZE!"=="0" (
  echo.
  echo [ERROR] Generated executable "!OUT_EXE!" is empty ^(0 bytes^).
  popd >nul 2>&1
  if "!NO_LAUNCH!"=="0" pause
  exit /b 1
)

echo.
echo [SUCCESS] Built and verified standalone Windows EXE:
echo   Path : "!OUT_EXE!"
echo   Size : !EXE_SIZE! bytes
echo.

if "!NO_LAUNCH!"=="0" (
  echo Starting GK_CMS_Desktop.exe ...
  start "" "!OUT_EXE!"
  echo Tip: Click "Create Desktop Shortcut (.lnk)" inside the app for 1-click launch!
  popd >nul 2>&1
  ping -n 3 127.0.0.1 >nul
) else (
  popd >nul 2>&1
)
exit /b 0
