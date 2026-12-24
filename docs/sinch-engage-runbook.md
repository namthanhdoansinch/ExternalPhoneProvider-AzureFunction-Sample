# Sinch Engage SMS support runbook and pilot checklist

Use this runbook to triage errors from the `sinch-engage` Azure Function and to verify readiness for a production pilot.

For customer escalations, direct customers to open a **Sinch Support ticket** (never GitHub Issues). Never collect or paste API keys, API secrets, phone numbers, OTP passcodes, or raw encrypted payloads into tickets or logs.

---

## HTTP status triage

| Function HTTP status | Likely cause | What to check and fix |
| --- | --- | --- |
| `401` (no Function invocation) | Easy Auth blocked an unauthenticated or unauthorized caller. | Expected for missing-token tests. If Microsoft Entra calls fail with `401`, check **Function App > Settings > Authentication** issuer, audience (`applicationId`), and allowed Microsoft caller app IDs. |
| `400` (`provider_http_error`) | Sinch Engage returned HTTP `400`, `401`, `403`, or `404` (most often an invalid API key/secret or wrong account region). | Check `providerHttpStatus` in Application Insights. For `401`/`403`, confirm the raw API key and secret in Key Vault (`sinch-engage-api-key`, `sinch-engage-api-secret`) match a Basic Auth key on a verified production account in `SINCH_ENGAGE_REGION`. |
| `429` (`provider_http_error`) | Sinch Engage rate-limited the account. | Check account traffic volume and rate limits with Sinch Support. Do not retry aggressively inside the Function; Microsoft Entra handles user retries. |
| `502` (`credential_unavailable`) | Missing, empty, disabled, or expired Key Vault secret, or missing Key Vault RBAC role. | Open **Key Vault > Secrets** and confirm both `sinch-engage-api-key` and `sinch-engage-api-secret` have an **Enabled** current version. Confirm the Function's system-assigned managed identity has **Key Vault Secrets User**. |
| `502` (`request_build_failed`) | Invalid or missing `SINCH_ENGAGE_REGION`, invalid `SINCH_ENGAGE_SOURCE_NUMBER`, unsupported channel, or mismatched endpoint. | Confirm `SINCH_ENGAGE_REGION` is lowercase `us`, `eu`, or `au`, and `SINCH_ENGAGE_SOURCE_NUMBER` is empty or valid E.164. |
| `502` (`provider_http_error` / `provider_network_error` / `unrecognized_provider_status`) | Sinch Engage returned `5xx`, an unrecognized/rejected status, invalid JSON, or a network error. | Check `providerHttpStatus`, `providerStatus`, and `failureReason` in Application Insights, and check Sinch status page or open a Sinch Support ticket with UTC time and `correlationId`. |
| `504` (`provider_timeout`) | Sinch Engage did not respond within the 2000 ms timeout (`EPP_PROVIDER_TIMEOUT_MS`). | Check `providerElapsedMs` in Application Insights and verify the Azure Function region is geographically close to the Sinch Engage region (for example, Australia East for `au`). Check Engage delivery logs before retrying because the SMS may still have been accepted. |

---

## Safe Application Insights queries

Run these KQL queries in the Log Analytics workspace linked to the Function App. All logged fields exclude phone numbers, OTPs, and credentials.

### Recent requests, latency, and Engage message IDs

```kusto
traces
| where timestamp > ago(1h)
| where message has "provider_response_processed" or message has "request_failed"
| extend parsed = parse_json(message)
| project
    timestamp,
    eventName = tostring(parsed.eventName),
    httpStatus = toint(parsed.httpStatus),
    providerHttpStatus = toint(parsed.providerHttpStatus),
    providerStatus = tostring(parsed.providerStatus),
    providerMessageId = tostring(parsed.providerMessageId),
    providerElapsedMs = toint(parsed.providerElapsedMs),
    failureReason = tostring(parsed.failureReason),
    correlationId = tostring(parsed.correlationId)
| order by timestamp desc
```

### Latency percentile check (target p95 under 2500 ms)

```kusto
traces
| where timestamp > ago(24h)
| where message has "provider_response_processed"
| extend parsed = parse_json(message)
| summarize
    requests = count(),
    p50_ms = percentile(toint(parsed.providerElapsedMs), 50),
    p95_ms = percentile(toint(parsed.providerElapsedMs), 95),
    max_ms = max(toint(parsed.providerElapsedMs))
```

---

## Emergency rollback

1. In [Microsoft Graph Explorer](https://developer.microsoft.com/graph/graph-explorer) as **Authentication Policy Administrator**, run **GET** on `https://graph.microsoft.com/beta/policies/authenticationMethodsPolicy/authenticationMethodConfigurations/sms`.
2. Run **PATCH** with `"migrationPercentage": 0` (or restore the saved pre-migration `telecomProviderSettings`), keeping existing `includeTargets` unchanged.
3. Run **GET** again to verify the change and test sign-in with a test user.

---

## Production pilot checklist

Complete every item before moving pilot traffic to live SMS:

- **Release provenance**: Deploy the signed-off, tagged `sinch-engage` release ZIP (`released-package.zip`) and verify its SHA-256 checksum matches `SHA256SUMS.txt`.
- **Region alignment**: Confirm `SINCH_ENGAGE_REGION` matches your Engage account (`us`, `eu`, or `au`) and host the Azure Function App in a nearby Azure region (for example, `australiaeast` for `au`) to keep p95 latency under 2.5 seconds.
- **Sender number**: Confirm `SINCH_ENGAGE_SOURCE_NUMBER` is set to a registered E.164 sender number where local network termination requires an explicit sender (or leave unset to use the account default).
- **Key Vault hygiene**: Confirm `sinch-engage-api-key` and `sinch-engage-api-secret` use enabled production versions and the disabled placeholders remain disabled. Confirm Key Vault certificate renewal contact and reminder are configured (certificates expire after 12 months).
- **Easy Auth check**: Confirm unauthenticated `POST /api/SendOtp` returns HTTP `401`.
- **Evaluation mode check**: Run Entra SMS evaluation (`isEvaluationModeEnabled: true`) and confirm HTTP `200` in Function Invocations and `DeliveryMethod: TelephonyProviderEvaluation` in Entra Audit Logs.
- **Live SMS pilot check**: Switch `isEvaluationModeEnabled` to `false` for the pilot scope, complete a real sign-in, verify the exact OTP (including leading zeros) arrives from the expected AU sender, verify `DeliveryMethod: TelephonyProvider`, and verify p95 latency stays under 2.5 seconds.
- **Log hygiene check**: Inspect Application Insights traces from the pilot test and confirm zero phone numbers, zero OTP codes, and zero API keys appear.
- **Support and rollback readiness**: Confirm the previous Entra SMS policy JSON is backed up, rollback steps are tested, and the customer support team has the Sinch Support ticket escalation path.
