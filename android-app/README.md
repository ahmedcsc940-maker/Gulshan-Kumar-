# M/s Gulshan Kumar CMS — Standalone Android App (Full-Screen, No URL Bar)

This Android Studio project wraps your live **M/s Gulshan Kumar Contract Management System (GK CMS)** in a standalone native Android WebView container with **no browser address bar or URL bar** at the top.

## Why This Removes the URL Bar Permanently

- **No Browser Chrome:** Uses `Theme.MaterialComponents.Light.NoActionBar` + native `WebView`, so Chrome Custom Tabs / URL bar never appear.
- **Proper System Bars & Safe Areas:** Uses `#0B4EA2` status bar with light icons and white navigation bar with dark icons, respecting Android notches, camera cutouts, and gesture navigation bars.
- **Full GK CMS Feature Parity:** Preserves existing login accounts, roles, cookies, camera & GPS (Selfie Punch), file uploads (Aadhaar/PAN/Cashbook PDF), PDF/Excel/CSV report downloads, and hardware Back button navigation.

## How to Rebuild the Updated APK

### Option 1: Using Android Studio (Recommended)
1. Download the pre-configured project ZIP from **Admin → Android App (APK) → Remove Top URL Bar (Full-Screen APK Setup)** (it already has your live GK CMS URL filled in), or open this `android-app/` folder directly in **Android Studio**.
2. Open `app/build.gradle.kts` and verify `CMS_APP_URL` is set to your live HTTPS GK CMS URL (for example `"https://your-live-cms-domain.run.app/"`).
3. Wait for Gradle Sync to finish.
4. To build a signed release APK:
   - Click **Build → Generate Signed App Bundle / APK → APK**.
   - Select your keystore (or create a new `.jks` keystore and keep it backed up safely).
   - Choose the **release** build variant and click **Create**.
5. Copy the generated `app-release.apk` and upload it inside **GK CMS → Android App (APK) → Upload & Publish New Android APK**.

### Option 2: Using Command Line (Gradle)
From inside the `android-app/` folder (with JDK 17 and Android SDK installed):
```bash
# Build debug APK for quick device testing:
gradle assembleDebug
# Output: app/build/outputs/apk/debug/app-debug.apk

# Build release APK (configure signingConfigs in app/build.gradle.kts first):
gradle assembleRelease
# Output: app/build/outputs/apk/release/app-release.apk
```

### Option 3: If You Prefer a Trusted Web Activity (TWA / Bubblewrap / PWABuilder) APK
If your existing APK was built with **Bubblewrap** or **PWABuilder** (Trusted Web Activity):
1. Get your APK's **Package Name** and **SHA-256 certificate fingerprint** (from Play Console App Signing or `keytool -list -v -keystore your-release-key.jks`).
2. In **GK CMS → Android App (APK) → Remove Top URL Bar**, save the exact **Package Name** and **SHA-256 Fingerprint(s)**.
3. Verify that `https://<your-domain>/.well-known/assetlinks.json` returns your package name and SHA-256 fingerprint (not `[]`).
4. Reinstall/reopen the TWA APK on an Android phone — Chrome will verify Digital Asset Links and hide the top URL bar automatically.
