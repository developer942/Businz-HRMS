# BUSINZ HRMS — Call Tracking Privacy Policy & Google Play Console Declaration (Draft for Review)

> **Status:** Draft prepared for owner/legal review before publishing on `hrms.businz.com` or submitting to Google Play Console. Nothing has been uploaded to the Play Store.

---

## PART 1: Privacy Policy Section — Call Tracking Module (Website & App)

*(Add this section to the BUSINZ HRMS Privacy Policy and link it from the app's Call Tracking consent screen and Play Store listing.)*

### Call Tracking Feature (Optional, Consent-Based — Android Only)

BUSINZ HRMS includes an optional **Call Tracking** module designed for businesses whose employees make and receive customer or sales calls on an **Office SIM** using their Android phone.

1. **Optional by Company and by Employee**
   - Call Tracking is turned **OFF by default** for every company on BUSINZ HRMS.
   - Even when enabled by an organization's administrator, the app **never** requests Call Log or Phone permissions until an employee opens Call Tracking, reads the prominent in-app disclosure, and explicitly taps **I Agree & Continue**.
   - If an employee taps **Not Now (Decline)**, no call data is accessed or collected, and every other HRMS feature (attendance, leave, payslips, tasks, etc.) continues working normally.

2. **Exact Information Collected (Only After Consent)**
   When an employee gives explicit consent and selects their **Office SIM**, BUSINZ HRMS collects only the following call metadata for calls made or received **after** the consent timestamp on that Office SIM:
   - Phone number called or received from
   - Saved contact name (if available on the device)
   - Call direction/type (`incoming`, `outgoing`, `missed`, or `rejected`)
   - Call start date and time (stored in UTC, displayed in IST)
   - Call duration in seconds
   - Selected Office SIM slot label (e.g., `SIM 1`)
   - Basic device sync metadata (phone model, Android OS version, BUSINZ app version, last sync timestamp)
   - Optional call notes, call results, and follow-up dates manually entered by the employee

3. **What We Strictly Do NOT Collect**
   - **No call audio or call recording** — the app does not record phone calls and does not hold the `RECORD_AUDIO` permission.
   - **No Accessibility Service or hidden background tracking** — the app does not use Android's Accessibility API.
   - **No personal SIM calls** — only calls matching the employee's explicitly chosen Office SIM are uploaded. If Android cannot unambiguously identify which SIM handled a call, the app automatically skips that call.
   - **No historical call logs** — calls made before consent was accepted, or during any period after an employee tapped **Stop Tracking** and before re-enabling, are strictly excluded and rejected by the server.

4. **Purpose of Collection & Who Can Access the Data**
   - Call logs are used strictly by the employee's employer for customer follow-up, CRM lead matching (matched within the same company only), sales/support call reporting, and missed-call follow-up tracking.
   - Access is strictly enforced on the server by company tenant isolation (PostgreSQL Row-Level Security) and role:
     - **Employee:** Own call logs and own notes only.
     - **Reporting Manager / Team Lead:** Own calls and direct team members' calls only.
     - **HR & Company CEO:** Call logs and reports for their own company only.
     - **Platform Super Admin (BUSINZ):** High-level usage counts only (such as active device count and synced call count); Super Admins **never** see phone numbers, contact names, or call details.
   - Every report export (Excel, PDF, CSV) is logged with the exporter's identity, role, filters, and timestamp.
   - We never sell call log data or share it with third-party advertisers.

5. **Data Retention & Deletion**
   - Call tracking data is retained according to the employer's configured retention policy (default: **180 days**).
   - Employees can withdraw consent at any time by tapping **Stop Tracking** inside the app. Stopping tracking first attempts to upload calls made before the stop, then withdraws consent on the server, stops background sync, and clears all pending offline calls from the device.
   - Logging out of BUSINZ HRMS immediately stops background sync and wipes local pending call data so no call can ever be associated with another user's account.

6. **Contact & Grievance Officer**
   - *[Insert your company legal name, support email e.g. `support@businz.com`, grievance contact name, and registered address before publishing.]*

---

## PART 2: Google Play Console — Call Log Permission Declaration Draft

*(Use this text ONLY when you decide to submit an Android release containing `READ_CALL_LOG` to Google Play Console. Note: Google Play enforces strict policies on `READ_CALL_LOG` — see Compliance Note at the bottom.)*

### 1. Permissions Declared
- `android.permission.READ_CALL_LOG`
- `android.permission.READ_PHONE_STATE` (used solely to let the employee choose their Office SIM slot and ignore personal SIM calls)

### 2. Core Functionality Summary (Paste into Play Console Form)
> **BUSINZ HRMS** is an enterprise workforce and CRM management application used by businesses to manage field sales, customer support, attendance, and CRM leads. When an organization explicitly enables the optional Call Tracking module and an employee provides explicit in-app consent and selects their designated Office SIM, the app syncs post-consent Office SIM call metadata (number, direction, timestamp, duration) into the company's private CRM and call-reporting dashboard. This allows employees to log call outcomes and follow-up reminders against CRM leads, and allows managers to track missed customer calls that have not been called back. The app does not record call audio (`RECORD_AUDIO` is removed), does not use the Accessibility API, does not upload personal SIM calls, and never reads call history predating employee consent.

### 3. Prominent Disclosure & Consent Flow (How Reviewers Can Verify)
1. Call Tracking is **OFF by default** and hidden until enabled by a company administrator.
2. When an employee opens **More → Call Tracking**, a dedicated **Call Tracking Consent** screen appears **before** any runtime permission prompt.
3. The screen clearly explains:
   - What is collected (phone number, contact name, call type, timestamp, duration, Office SIM slot)
   - What is NOT collected (no recording, no personal SIM calls, no pre-consent history, no Accessibility service)
   - Who can view the data (employee, manager for team, HR/CEO of the same company)
   - That tapping **Not Now (Decline)** leaves the entire rest of BUSINZ HRMS working normally
4. Only after tapping **I Agree & Continue** does the app request `READ_CALL_LOG` and `READ_PHONE_STATE`.
5. Immediately after permission grant, the employee selects their **Office SIM** (`SIM 1` or `SIM 2`). Calls with an unidentified SIM or on the non-office SIM are skipped automatically.
6. Employees can tap **Stop Tracking** at any time to withdraw consent, stop background sync, and clear local pending data.

### 4. Unlisted YouTube Review Video Script (Required by Google Play)
Record a 60–90 second screen recording on a real Android phone showing:
1. Logging into BUSINZ HRMS with a demo reviewer account (`[provide dedicated demo credentials]`).
2. Navigating to **More → Call Tracking**.
3. Pausing 5 seconds on the **Call Tracking Consent** screen so reviewers can read the disclosure, then tapping **Not Now (Decline)** to show the app continues working without requesting permissions.
4. Re-opening **Call Tracking**, tapping **I Agree & Continue**, and approving the Android system prompts for Call Log and Phone State.
5. Selecting **SIM 1** on the **Select Your Office SIM** screen and tapping **Start Tracking Office SIM**.
6. Showing **Today's Summary**, **My Calls**, adding a call note/follow-up on a synced call, and tapping **Stop Tracking** to demonstrate instant consent withdrawal.

### 5. Important Google Play Policy Note (For Owner Decision Before Play Store Upload)
- Google Play restricts `READ_CALL_LOG` on public Play Store apps to very narrow permitted use cases (primarily Default Phone/Dialer, Caller ID/Spam, and selected Enterprise CRM/device management exceptions).
- Public Play Store reviewers sometimes reject `READ_CALL_LOG` for general multi-module HRMS apps unless the app is distributed via **Direct APK** (your current plan for initial rollout) or **Managed Google Play (Private Enterprise App)** for corporate customers.
- Your single-APK setup (`com.businz.hrms`) is ready for direct APK distribution now. Before any future public Play Store submission, we will review whether Google Play approves the `READ_CALL_LOG` declaration or whether a Play Store release should keep Call Tracking on direct/enterprise distribution.
