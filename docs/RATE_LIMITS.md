# Request limits and deployment

Confirm DATABASE_URL, a stable SESSION_SECRET shared by every worker, ADMIN_CODE and GEMINI_API_KEY. The schema check installs 0002_request_limits.sql. If runtime DDL is restricted, run that migration before switching traffic. Protected operations return 503 without shared counters on Vercel or in production. Memory fallback is for local development and tests.

Confirm that one trusted proxy hop supplies the real client address. IPs and user IDs are HMACed before storage. Expired counters stop counting at their window boundary and are pruned in batches. Fixed windows can allow two bursts near a boundary.

| Scope | Maximum | Window |
| --- | ---: | --- |
| Login and registration combined per IP | 20 | 10 minutes |
| Guest creation per IP | 30 | hour |
| Messages per account | 60 | 10 minutes |
| Uploads, analysis, suggestions, summaries and topics combined per account | 60 | 10 minutes |
| Gemini attempts across the deployment | 1,000 by default | UTC calendar day |

Set GEMINI_DAILY_REQUEST_LIMIT to a nonnegative integer on every instance. Zero pauses AI requests. Failed upstream attempts and retries consume capacity. Cached responses use no Gemini capacity. The cap covers this app only and does not limit token charges.

Monitor logs for gemini_daily_usage at 80%, 100% and first denial. Configure notifications in the log provider for these events and request_limit_unavailable. Review the project monthly spend cap and rate limits in Google AI Studio separately. Quota denials return 429 and Retry-After in seconds. A failed counter returns 503.

Run npm test and repeat with TEST_DATABASE_URL pointing to a fresh disposable Postgres database. Tests create records and need no provider credentials. Verify login, upload, chat and quota handling on preview before rollout. To roll back, redeploy the previous build and leave the additive table in place. The old build has no shared protection.
