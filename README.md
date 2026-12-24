# Sinch Engage SMS for Microsoft Entra ID (BYOT)

Deploy a Bring Your Own Telephony (BYOT) Azure Function in your Azure subscription to connect Microsoft Entra ID to **Sinch Engage** (`app.sinch.com`) for SMS one-time passcode (OTP) delivery.

Built on Microsoft's External Phone Provider (EPP) Azure Functions framework (JavaScript runtime). This repository publishes provider-isolated release packages (`engage-v*`) with matching `SHA256SUMS.txt` checksums.

> **Need help?** Open a **Sinch Support ticket** through your Sinch support portal. Do not open GitHub Issues for account, onboarding, or delivery support. Never share API keys, secrets, phone numbers, OTP codes, or encrypted payloads in tickets.

---

## Provider overview (`sinch-engage`)

| Item | Value |
| --- | --- |
| Portal URL | [`app.sinch.com`](https://app.sinch.com) (formerly MessageMedia Hub) |
| API Base URI / Region (`SINCH_ENGAGE_REGION`) | `us`, `eu`, or `au` (`{region}.app.api.sinch.com`) |
| Credentials (Azure Key Vault) | Basic Auth **API Key** (`sinch-engage-api-key`) + **API Secret** (`sinch-engage-api-secret`) from **Settings > API Settings** |
| Optional sender override | `SINCH_ENGAGE_SOURCE_NUMBER` (registered E.164 number; leave empty to use the account default) |
| Supported channels | Production **SMS** (Voice `TTS` retained for POC testing only) |
| GitHub Release tag | `engage-v*` |

---

## Architecture

![Single-region architecture showing Easy Auth, SendOtp, the Key Vault encryption certificate, monitoring, and phone delivery](docs/images/single-region-architecture.png)

1. Microsoft Entra ID sends an authenticated, JWE-encrypted OTP request to `POST /api/SendOtp` in your Azure subscription.
2. Easy Auth verifies Microsoft's caller identity and rejects unauthenticated requests with `HTTP 401`.
3. The Function decrypts the delivery payload using your Key Vault encryption certificate, reads your Sinch Engage credentials from Key Vault via Managed Identity, and sends the unchanged OTP to your chosen Sinch Engage regional API within a 2-second outbound timeout.
4. A `200` response confirms **Sinch accepted the message**; confirm handset receipt separately.

---

## Quick start

1. Follow the **[Sinch Engage customer setup guide](docs/sinch-engage.md)**.
2. Download `released-package.zip` from the target `engage-v*` GitHub Release and verify its SHA-256 checksum against `SHA256SUMS.txt` on the same release:
   ```powershell
   Invoke-WebRequest -Uri '<release-zip-url>' -OutFile .\released-package.zip
   (Get-FileHash .\released-package.zip -Algorithm SHA256).Hash.ToLowerInvariant()
   ```
3. Run the pinned `Setup-Epp.ps1` command from the release notes with `-Provider sinch-engage -Language javascript -PackagePath .\released-package.zip`.
4. Complete the five mandatory post-deployment checks below before enabling live traffic.

---

## Key setup reminders

- **Upload real credentials in Azure Key Vault after setup**: Setup creates **disabled placeholder secrets** (`sinch-engage-api-key`, `sinch-engage-api-secret`). Create an **Enabled New Version** with your raw credentials (never Base64-encode them yourself) and leave the placeholders disabled.
- **Match your exact Sinch Engage region**: Pick `us`, `eu`, or `au`. A region mismatch causes `401`/`502` even with valid keys.
- **Verify Easy Auth first**: Confirm an unauthenticated `POST` to `/api/SendOtp` returns `HTTP 401`.
- **Test Evaluation Mode with a pilot group before live rollout**: Configure `/beta/policies/authenticationMethodsPolicy/authenticationMethodConfigurations/sms` with `isEvaluationModeEnabled: true` targeting a small pilot security group first (keep a fallback MFA method such as Microsoft Authenticator on your admin account), confirm `HTTP 200` in Function Invocations, then switch `isEvaluationModeEnabled` to `false`.
- **Monitor latency and log hygiene**: Host the Azure Function in a region close to your Entra tenant and Sinch Engage region so p95 latency stays under 2.5 seconds. Confirm Application Insights logs contain zero phone numbers, OTPs, or secrets.

---

## Documentation

| Topic | Guide |
| --- | --- |
| Sinch Engage SMS setup | [Sinch Engage customer guide](docs/sinch-engage.md) |
| Error triage & pilot checklist | [Sinch Engage support runbook](docs/sinch-engage-runbook.md) |
| Setup script reference & permissions | [Setup reference](setup/docs/README.md) |
| Troubleshooting Azure & Entra setup | [Troubleshooting](setup/docs/Troubleshooting.md) |
| Send OTP API contract & monitoring | [Send OTP API](docs/CONTRACT.md) · [Monitoring](docs/MONITORING.md) · [Technical reference](TECHNICAL.md) |
