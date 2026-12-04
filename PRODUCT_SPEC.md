# NEXUS AI product specification update

## Subscription & Usage

Place Connection Diagnostics permanently inside the Subscription & Usage dashboard. For NVIDIA Build, show these four checks.

| Check | Backend evidence |
| --- | --- |
| NVIDIA API Reachability | An HTTP response from the configured NVIDIA endpoint. |
| Authentication | The provider accepted or explicitly rejected access to the configured operation. |
| Model Identifier | The reported model identifier matches the configured model. |
| Streaming Completion | Valid streamed completion data arrives with the required completion marker. |

Each check shows **Verified**, **Failed**, **Pending**, or **Unknown**. Use **Unknown** when the provider supplies insufficient evidence. Display the configured provider and model, the latest verification timestamp, the provider HTTP status, and sanitized errors when available. Show the latest known connection status separately from the last successful verification.

Provide a manual **Test Connection** action. Use a single backend probe to gather all supported evidence and avoid automatic requests on dashboard load. Persist successful and failed tests in connection history. Derive every result from server-side network and protocol evidence. AI-generated statements are outside the verification criteria. Secrets and authorization headers stay on the server and out of results, history, and logs.

Support the same four checks for future specialist providers through their provider adapters, with provider-specific reachability labels and **Unknown** for evidence a provider cannot supply.

Phase 2 established the shared backend service and persistence. Phase 4 surfaces it in Usage & Infrastructure, the Subscription & Usage dashboard.

## Phase 4

- Show the active provider, model, endpoint, configured credential status, last observed request outcomes and sanitized errors. The loopback administrator session protects all monitoring, usage and notification endpoints.
- Store provider-reported tokens, response status and latency from chat and manual diagnostic requests. Show daily and monthly totals in UTC and distinguish missing usage from zero. Surface rate limits and quotas only where the provider supplies reliable information.
- Sample local CPU, RAM and the database volume on a configurable interval. Display process uptime, sample health, latency and failures. Disabling monitoring stops local sampling and automated usage, provider and infrastructure alerts. Request telemetry, manual tests and security review remain available.
- Notify on configured high resource usage, provider connection and authentication failures, model unavailability and failed connection verifications. Evaluate usage thresholds against confirmed monthly usage only when a local limit is configured. Deduplicate thresholds by UTC month and alert once per continuous failure or threshold episode. Preserve notification read state and require confirmation before clearing history.
- Establish a local configuration baseline on first startup. Audit authenticated changes through Settings. An unexpected change to the effective provider, endpoint, model, credential or administrator record triggers a high-severity notification and an audit entry. Block chat and manual provider tests until the local administrator reviews the current configuration and re-enters their password. Keep secret values and fingerprints out of the API, audit trail and notifications.

## Phase 5 Projects and filesystem access

- The local administrator registers projects by entering an absolute Windows folder path. The backend validates the directory and stores its canonical path and filesystem identity. Projects displays the name, root, registration timestamp, availability and active status. The administrator can rename, explicitly select and unregister projects. Removing a registration requires confirmation and leaves the directory intact.
- One active project persists in the local application context. Explorer, filename and optional text search, and text preview use the selected project. The local chat interface displays the active project name and has access to its identity and registered path through the authenticated backend. Chat requests continue without project files or paths added automatically.
- Protect all project APIs with the existing loopback administrator session and origin checks. Resolve paths on the backend, reject traversal and protected directories, exclude symlinks, junctions and multiply linked files, and revalidate directory and file identity. Serve plain text and never execute project files.
- Load explorer branches on demand. Apply a central list of protected and generated paths and supported root and nested `.gitignore` patterns. Bound scanning, text decoding and content search, and report unavailable projects and incomplete results.
- Phase 5 is read-only for project directories. Coding-agent actions, terminal access, and project memory belong to later phases.

## Saved conversations and Phase 6 read-only inspection

- Signed-in administrators can create and switch between conversations. Store prompts and replies in the existing local SQLite database and restore the selected conversation after refresh. Keep ordinary model context bounded and isolated by conversation. Signed-out chat remains temporary.
- Provide a separate **Inspect project with NVIDIA** action. It authorizes only that turn to use the backend-resolved active project. Offer read-only directory listing, recursive counting, search, and bounded text excerpts through the existing Phase 5 filesystem service. A count is exact only when the permitted scan completes.
- Send tool results to NVIDIA only during that authorized inspection. Preserve the inspection prompt and visible reply in the selected conversation while keeping inspection turns out of ordinary model context. Filesystem writes, command execution, and long-term memory are outside this increment.
