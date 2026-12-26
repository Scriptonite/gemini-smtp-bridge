# Gemini SMTP Mail Connector

A lightweight, read-only (+ mark-as-read) Android Studio project that acts as a **headless connector between Gemini and up to 10 IMAP email accounts** (such as cPanel/Dovecot on port 993 SSL/TLS).

> **Protocol note:** SMTP is only for *sending* mail. Because this app is strictly read-only (plus marking messages as read, with no sending or replying), it connects over **IMAPS (port 993 SSL/TLS)** or **IMAP STARTTLS (port 143)**.

## What It Does
- **Account Management Only:** Add, edit, delete, and test up to **10 accounts**, stored locally in Android Keystore-backed `EncryptedSharedPreferences` (`android:allowBackup="false"`).
- **Never Displays Emails:** This app is not an email client—it only tests connectivity (reporting unread count) and exposes tools for Gemini.
- **Jetpack AppFunctions (`1.0.0`) for Gemini:**
  1. `listEmailAccounts()` — returns configured account labels, email addresses, and hosts (never passwords).
  2. `getUnreadEmails(accountLabel?, maxPerAccount?)` — fetches newest unread email summaries (`messageUid`, sender, subject, UTC timestamp, snippet) from one or all accounts using IMAP `PEEK` (so reading does **not** mark messages as read).
  3. `getEmailDetails(accountLabel, messageUid)` — fetches the full plain-text body of a specific email so Gemini can summarize an important message in detail.
  4. `markEmailAsRead(accountLabel, messageUid)` — sets the `\Seen` flag for that exact IMAP UID when you ask Gemini to mark an email read.

## Opening & Building in Android Studio
1. Open **Android Studio** and choose **Open** → select the `gemini-smtp-bridge` folder.
2. When prompted, let Android Studio download/install **Android SDK Platform 36** (Android 16) and sync Gradle (`9.1.0` / AGP `9.1.0`).
   - If Android Studio asks to generate Gradle wrapper files (`gradlew.bat` / `gradle-wrapper.jar`), accept—or run **File → Sync Project with Gradle Files**.
3. Run the app on your Android phone (USB or Wi-Fi debugging) or an emulator.
   - `minSdk = 26`: You can open the app, add up to 10 accounts, and test IMAP connections on Android 8.0+.
   - `AppFunctions` runtime requires **Android 16+ (API 36)**.

## Testing Your AppFunctions via ADB
Once the app is installed on an Android 16+ device/emulator, open Android Studio's **Terminal** tab and run:

```powershell
adb shell cmd app_function list-app-functions --package com.geminismtp.connector
```

You should see `listEmailAccounts`, `getUnreadEmails`, `getEmailDetails`, and `markEmailAsRead` listed with their KDoc descriptions and parameter schemas.

## Note on Gemini Discovery
On-device third-party AppFunctions access in the Gemini Android app is gated behind Google's Connected Apps Platform developer preview. You can build, test IMAP connections, and verify your AppFunctions locally via `adb shell cmd app_function` immediately.
