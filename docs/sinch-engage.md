# Customer guide: Set up Sinch Engage SMS for Microsoft Entra ID (BYOT)

Use this guide to deploy the **Sinch Engage** (`sinch-engage`) Azure Function package in your Azure subscription and connect Microsoft Entra ID to Sinch Engage for SMS one-time passcode (OTP) delivery.

This release targets **SMS** for production use. Text-to-speech **Voice (`TTS`)** support remains available in the adapter for proof-of-concept testing until dedicated Voice onboarding and support are delivered.

For help with Sinch Engage accounts, API keys, sender numbers, or delivery issues, open a **Sinch Support ticket** through your Sinch support portal. Do not open GitHub Issues for account or support requests, and never share API keys, secrets, phone numbers, or OTP codes in tickets.

## How it works

Microsoft Entra ID sends an authenticated, encrypted SMS OTP request to an Azure Function (`SendOtp`) running in your Azure subscription. Easy Auth verifies that Microsoft is the caller. The Function decrypts the payload with a private key stored in Azure Key Vault, reads your Sinch Engage Basic Auth credentials from Key Vault via Managed Identity, and sends the unchanged SMS passcode to the Sinch Engage Messages API (`POST https://{us|eu|au}.app.api.sinch.com/v1/messages`).

## Prerequisites

Prepare these items before you deploy:

- **Sinch Engage account**: A verified production Sinch Engage account with SMS enabled and Account Administrator permissions to create API keys.
- **Azure subscription**: A subscription with **Owner**, or **Contributor** plus **Role Based Access Control Administrator** at subscription scope, and quota for Linux Azure Functions (`FC1` Flex Consumption or `EP1` Premium). If your organization uses Privileged Identity Management (PIM), activate your eligible subscription role before running setup.
- **Microsoft Entra ID tenant**: A workforce tenant where your user login has these active roles (activate in PIM first if eligible):
  - **Application Administrator** (or **Cloud Application Administrator**) to create the single-tenant endpoint app registration.
  - **Privileged Role Administrator** so setup can grant Microsoft Graph `Application.Read.All` to Microsoft's phone-provider service principal.
  - **Authentication Policy Administrator** to enable and update the SMS authentication method policy in Microsoft Graph Explorer.
- **Tools**: Azure Cloud Shell in PowerShell mode, or PowerShell 7+ (`pwsh`) with Azure CLI 2.61+ (`az`) and Bicep (`az bicep install`).
- **Test user**: A user in your Entra tenant with a mobile phone number in an enabled Sinch Engage destination country.

## Step 1: Create your Sinch Engage Basic Auth credentials

1. Sign in to [Sinch Engage](https://app.sinch.com) as an Account Administrator.
2. Open **Settings > API Settings > API & Webhooks** and check your **API Base URI** to determine your required region value (`SINCH_ENGAGE_REGION`):
   - `https://us.app.api.sinch.com` -> `us`
   - `https://eu.app.api.sinch.com` -> `eu`
   - `https://au.app.api.sinch.com` -> `au`
3. In **Settings > API Settings**, scroll to **Basic Authentication** and select **Create new key**. Do not use HMAC Authentication or Legacy API Credentials.
4. Enter a clear name (for example `entra-byot-sms`) and select **Create Key**.
5. Copy the raw **API Key** and raw **API Secret** immediately. Sinch Engage shows the API Secret only once.
6. Verify your credentials and region without sending an SMS:

```bash
curl -i "https://<us|eu|au>.app.api.sinch.com/v1/delivery_reports" \
  -u "<API_KEY>:<API_SECRET>" \
  -H "Accept: application/json"
```

Expect `200 OK`. A `401` response means either the key/secret is wrong or the region does not match your account.

## Step 2: Deploy the Sinch Engage package to Azure

Sign in to Azure CLI in your target tenant and subscription:

```bash
az login --tenant '<tenant-id>'
az account set --subscription '<subscription-id>'
```

### Standard deployment from the public Sinch GitHub release

Run these commands in Azure Cloud Shell (PowerShell mode) or PowerShell 7+. Replace `<repo-name>`, `<commit-sha>`, and `<release-tag>` with the pinned values from the `engage-v*` Sinch GitHub release notes (do not use a `build-v*` release with `-Provider sinch-engage`):

```powershell
$repository = 'sinch/<repo-name>'
$revision   = '<40-character-commit-sha>'
$releaseTag = '<engage-vX.Y.Z>'
$zipUrl     = "https://github.com/$repository/releases/download/$releaseTag/released-package.zip"

# 1. Download and verify the ZIP checksum against SHA256SUMS.txt on the same GitHub Release.
Invoke-WebRequest -Uri $zipUrl -OutFile .\released-package.zip
(Get-FileHash .\released-package.zip -Algorithm SHA256).Hash.ToLowerInvariant()

# 2. Download, review, and run Setup-Epp.ps1 using the verified ZIP.
Invoke-WebRequest `
    -Uri "https://raw.githubusercontent.com/$repository/$revision/setup/Setup-Epp.ps1" `
    -OutFile .\Setup-Epp.ps1

.\Setup-Epp.ps1 `
    -SourceRepository $repository `
    -SourceRef $revision `
    -Provider sinch-engage `
    -Language javascript `
    -PackagePath .\released-package.zip
```

### Pre-release or local package deployment (when deploying from a local clone)

If you are deploying a locally built `released-package.zip` before a public GitHub release, verify its SHA-256 checksum against `SHA256SUMS.txt` and invoke the local setup module from the repository root:

```powershell
pwsh -NoProfile -Command '
  Import-Module ./setup/support/Epp.Setup.psm1 -Force
  $sha = (git rev-parse HEAD).Trim()
  Invoke-EppSetup `
    -TenantId "<tenant-id>" `
    -SubscriptionId "<subscription-id>" `
    -AssetDirectory (Resolve-Path ./setup).Path `
    -SourceBaseUri "https://raw.githubusercontent.com/Azure-Samples/ExternalPhoneProvider-AzureFunction-Sample/$sha/setup" `
    -PackagePath (Resolve-Path ./artifacts/sinch-engage/released-package.zip).Path `
    -Provider sinch-engage `
    -Language javascript `
    -OutputDirectory (Join-Path (Get-Location) "epp-output")
'
```

### Interactive prompt choices

- **Tenant and subscription**: Confirm your target Microsoft Entra tenant and Azure subscription.
- **Application**: Press **Enter** at the numbered list to choose **Create a new application**, then enter a display name (for example `Sinch Engage BYOT`) at the next prompt. On reruns, select your existing application client ID.
- **Azure region**: Choose a region close to your Microsoft Entra tenant and Sinch Engage region (for example `australiaeast` for `au`).
- **Provider**: Confirm `sinch-engage`.
- **`SINCH_ENGAGE_REGION`**: Enter `us`, `eu`, or `au`. There is no default; it must match your Sinch Engage account region.
- **`SINCH_ENGAGE_SOURCE_NUMBER`**: Optionally enter a registered E.164 sender number (for example `+61400000000`), such as an AU sender required for AU network termination. Leave blank to use your account's default sender.
- **Service plan**: Choose **`1` (`FC1` Flex Consumption)** for pay-per-use scaling with a free grant, or **`2` (`EP1` Premium)** for a warm instance without cold starts.
- **Resource prefix**: Enter 2–8 lowercase letters or digits starting with a letter (for example `contoso`).
- **Approval**: Review the deployment plan and enter **`Yes`** to deploy.

Save `epp-output/deployment-*.json` in restricted storage. You need **`endpointUrl`**, **`applicationId`**, **`resources.keyVault`**, and **`resources.functionApp`** for the next steps. Do not commit `epp-output/` to source control.

## Step 3: Upload your Sinch Engage credentials to Key Vault

Setup never asks for credentials. It creates two **disabled placeholder secrets** in your new Key Vault. Replace them with enabled versions before testing live SMS:

1. Open the [Azure portal](https://portal.azure.com) and go to the Key Vault named in `deployment-*.json`.
2. Open **Objects > Secrets**.
3. Select **`sinch-engage-api-key`** -> **+ New Version** -> paste your raw **API Key** -> set **Enabled = Yes** -> select **Create**.
4. Select **`sinch-engage-api-secret`** -> **+ New Version** -> paste your raw **API Secret** -> set **Enabled = Yes** -> select **Create**.
5. Leave the two original disabled placeholder versions disabled.

Do not Base64-encode the credentials yourself. The Function encodes `key:secret` automatically.

### Optional: Add or change `SINCH_ENGAGE_SOURCE_NUMBER` after deployment

If you left `SINCH_ENGAGE_SOURCE_NUMBER` blank during setup and want to add or change it later:

1. Open your **Function App** -> **Settings > Environment variables > App settings**.
2. Click **`+ Add`** (or edit the existing entry):
   - **Name**: `SINCH_ENGAGE_SOURCE_NUMBER`
   - **Value**: your registered E.164 sender number (for example `+61400000000`)
3. Click **Apply** -> **Confirm**.

## Step 4: Verify Easy Auth before enabling Entra policy

Confirm unauthenticated requests return HTTP `401` (sends no SMS):

```bash
curl -i -X POST "<endpointUrl>" -H "Content-Type: application/json" -d '{}'
```

Expect `HTTP 401` and zero Function invocations.

## Step 5: Configure Microsoft Entra SMS policy (Evaluation first, then Live)

### Optional pilot isolation (recommended for initial testing)

If your tenant does not currently use SMS MFA (for example, users sign in with Microsoft Authenticator), isolate your test to a dedicated security group:

1. In [Microsoft Entra admin center](https://entra.microsoft.com) -> **Groups > New group**, create an **Assigned** **Security** group (for example `BYOT-SMS-Test`) containing only your test user(s) and copy the group's **Object ID**.
2. Keep a non-SMS fallback MFA method (such as Microsoft Authenticator) registered on your admin account so you never lock yourself out during testing.

### Back up the current SMS policy in Graph Explorer

1. Open [Microsoft Graph Explorer](https://developer.microsoft.com/graph/graph-explorer) signed in to your tenant as **Authentication Policy Administrator**.
2. Click your **profile icon** in the top-right corner -> **Consent to permissions** -> search for **`Policy.ReadWrite.AuthenticationMethod`** -> click **Consent**.
3. Set method to **GET**, API version to **beta**, and URL to:
   `https://graph.microsoft.com/beta/policies/authenticationMethodsPolicy/authenticationMethodConfigurations/sms`
4. Click **Run query** and save the full `200 OK` JSON response as your rollback backup.

### Test Evaluation Mode (verifies Easy Auth and JWE decryption without calling Sinch)

1. Switch the method to **PATCH** on the same SMS URL and confirm **Request headers** includes `Content-Type: application/json`.
2. Paste the JSON below (for production tenants with existing SMS users, preserve your saved `includeTargets`; for an isolated pilot, use your pilot group's Object ID):

```json
{
  "@odata.type": "#microsoft.graph.smsAuthenticationMethodConfiguration",
  "state": "enabled",
  "includeTargets": [
    {
      "targetType": "group",
      "id": "<pilot-group-object-id>",
      "isRegistrationRequired": false,
      "isUsableForSignIn": true
    }
  ],
  "telecomProviderSettings": {
    "url": "<endpointUrl>",
    "appId": "<applicationId>",
    "isEvaluationModeEnabled": true,
    "migrationPercentage": 100
  }
}
```

3. Click **Run query** and expect **`204 No Content`**. Run **GET** again to verify the saved settings.
4. Register your test user's mobile phone number at [Security info](https://mysignins.microsoft.com/security-info) (**+ Add sign-in method > Phone > Text me a code**).
5. In an **InPrivate browser window**, sign in to [My Account](https://myaccount.microsoft.com) as the test user. If prompted for Authenticator first, select **I can't use my Microsoft Authenticator app right now** and choose **Text** (SMS).
6. In Evaluation Mode, Microsoft still delivers the SMS using Microsoft's default sender while sending a shadow evaluation call to your Function. Confirm:
   - **Function App > Functions > SendOtp > Invocations** (or Application Insights `AppTraces`) shows **`HTTP 200`** with `eventName: "evaluation_completed"` and `result: "evaluated"`.
   - **Entra Admin Center > Monitoring & health > Audit logs** (`Azure MFA`) shows **`DeliveryMethod: TelephonyProviderEvaluation`**.

### Switch to Live Sinch Engage SMS delivery

1. In Graph Explorer, run **PATCH** on the same SMS URL with `"isEvaluationModeEnabled": false` (use your agreed initial `migrationPercentage` in production, or `100` in an isolated pilot).
2. In a fresh **InPrivate browser window**, sign in to [My Account](https://myaccount.microsoft.com) as the test user and choose **Text** (SMS).
3. Confirm:
   - The SMS OTP arrives on the handset via Sinch Engage with all digits (including leading zeros) intact, and entering the code completes sign-in.
   - **SendOtp > Invocations** / Application Insights shows **`HTTP 200`**, `providerName: "sinch-engage"`, `providerHttpStatus: 202`, `providerStatus: "QUEUED"`, a valid `providerMessageId`, and end-to-end latency under **2.5 seconds**.
   - **Entra Audit logs** (`Azure MFA`) shows **`DeliveryMethod: TelephonyProvider`**.
   - Application Insights logs contain zero phone numbers, OTP codes, or API keys.

## Roll back

To pause or undo Sinch Engage SMS routing, run **PATCH** on `https://graph.microsoft.com/beta/policies/authenticationMethodsPolicy/authenticationMethodConfigurations/sms` restoring your saved pre-migration JSON (or setting `"migrationPercentage": 0` / `"state": "disabled"` if SMS was originally disabled). Verify with **GET**.

## Support

Open a **Sinch Support ticket** and include only UTC timestamps, HTTP status codes, Function latency, Entra correlation IDs, and the Sinch Engage `providerMessageId`. Never include API keys, secrets, phone numbers, OTP codes, or encrypted request bodies.
