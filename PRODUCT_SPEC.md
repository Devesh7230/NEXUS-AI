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

## Phase 6 Increment 2 file proposal review

- **Draft file change with NVIDIA** authorizes one review-only proposal for the active project during that turn. Apply the existing project-root, path, protected-file and ignore policies. Only bounded UTF-8 creates and modifications in existing directories are supported.
- Freeze the proposed bytes and expected destination state, bind approval to their SHA-256 proposal digest, and show the diff and text metadata to the originating administrator session. Rejecting a proposal leaves project files unchanged.
- Keep pending proposals in server memory for at most five minutes. Reject stale, expired and consumed proposals. A server restart invalidates pending proposals. Persist proposal and review events without storing file contents in the audit log.

## Saved chat project access

- Choosing a folder through the composer links its registered project to that saved chat. New chats start without a link and show project information only after a folder is chosen in that chat.
- Messages in a linked chat can use read-only project tools against that registration. Recheck the registration and filesystem policy on each turn. Keep project turns and their context scoped to the same chat and project. Changing the globally selected project does not change an existing chat link.
- Linked chats can draft file changes under their project policy. Each draft still requires its own review. Reviewed diagnostics keep their explicit proposal and approval workflow. Unregistering a project removes its chat links.

## Project AI permissions

- Linking a project to a chat makes file reads, review-only drafts, and aggregate local Git change counts available by default. Explicitly saved project permissions override these defaults. The explicit draft workflow remains available when file access is allowed.
- Check the administrator session and project policy revision before using tools or forwarding results. Changes revoke the previous revision and exclude its turns from future model context. Existing transcripts stay visible to the administrator. Audit permission changes without storing file contents or credentials.
- File proposals remain immutable. Changing permissions invalidates outstanding proposals. Existing-file changes are review-only. Git summaries run through the read-only snapshot inspector. Remote Git, account authentication, and arbitrary command execution remain disabled.
- Proposals created through chat open an administrator review popup. It fetches the exact pending request using the existing authenticated API. The chat stream carries the proposal ID only. Approval uses the existing digest-bound endpoint. Later leaves the request pending and available from that chat while the page is open.

## Approved creation of a new text file

- **Approve and create** applies one new UTF-8 `.txt` file up to 16 KiB on supported Windows x64 local NTFS. The destination must have an existing parent directory and share the application's local staging volume. The approval does not authorize overwriting or modifying an existing file.
- A fixed native Windows helper stages the reviewed bytes in trusted application data, verifies their SHA-256, pins destination directory identities, and publishes through a handle-relative rename with replacement disabled. Revalidate session, project, permissions and expiry before staging and before publication. Audit the actual outcome. A failed or unconfirmed attempt requires a fresh proposal.
