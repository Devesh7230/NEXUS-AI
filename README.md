# NEXUS AI

NEXUS AI uses the existing browser composer with hosted NVIDIA Nemotron 3 Ultra inference. The Vite development and preview servers serve the page and a same-origin chat API on Windows loopback.

## Run locally

1. Run `npm install`.
2. Copy `.env.example` to `.env` and enter your NVIDIA Build API key. Restart the server after changing settings.
3. Run `npm run dev` and open `http://127.0.0.1:3000`.

Run `npm run lint` for the repository's TypeScript check and `npm run build` to build the frontend. Run `npm run preview` to try the built frontend with the local chat API. Static hosting alone cannot serve the API.

## Phase 1

The API uses `nvidia/nemotron-3-ultra-550b-a55b` and streams reply text from NVIDIA Build. The provider key stays on the server. The token limit and reasoning toggle are configured in `.env`. Chat context includes up to 20 completed exchanges within the request size limit and clears on reload. The transcript displays plain text.

The build and type check passed on Node 22.19.0. Local development and preview checks covered the chat route, origin checks, request validation and missing credentials. Simulated NVIDIA responses covered streaming, rate limits, rejected credentials and interrupted responses. A live completion requires a configured NVIDIA Build key.

The existing file picker inserts filenames. Authenticated users, persistent conversations, model settings, usage tracking and quota visibility are later phases.

## Phase 2 configuration and diagnostics

Use Node.js 22.19 or newer on Windows. The database uses the bundled `node:sqlite` module, which may print an experimental-feature warning on Node 22. No separate database service is required.

NVIDIA Build and the default Nemotron model are declared in `server/config.mjs`. The server loads `NVIDIA_API_KEY`, `NVIDIA_MAX_TOKENS` (an integer from 1 to 32768), and `NVIDIA_ENABLE_THINKING` (`true` or `false`). Vite's mode-specific environment files and existing environment variables can override `.env`. Keep secrets in an OS environment variable or a private, untracked local `.env` restricted to the Windows account running NEXUS AI. Use the `NVIDIA_` prefix. Restart after editing configuration. Settings can store a replacement key encrypted in SQLite.

Run `npm test` for backend tests. To make one live request and save its result, run `npm run test:connection` with the same credentials as `npm run dev`. For preview configuration, run `npm run test:connection -- production`. The command prints check states, provider metadata, and the last successful verification. It exits with a nonzero status if any check remains unverified. An absent provider model identifier is reported as **Unknown**.

The server or test command creates `.nexus/nexus.sqlite` on first use. It persists successful and failed diagnostics across restarts. The status service supplies up to 50 recent tests and the last fully verified result. The database is excluded from Git and blocked from Vite's development file serving. The server does not run background provider probes. [Product specification](PRODUCT_SPEC.md)

## Phase 3 Settings and administrator access

Open **Settings** in the local app to create the administrator password. Single-user chat remains available during setup and after sign-out. Settings endpoints require a valid administrator session, a direct loopback connection, and the application origin for writes. The cookie is HTTP-only and SameSite Strict. Sessions expire after eight hours, and five attempts within a 15-minute window are allowed per password operation. Loopback HTTP uses a cookie without the Secure attribute. Keep this deployment on loopback and avoid proxying administrator endpoints.

**AI Models & Providers** shows the active Nemotron primary model. The model identifier and primary status are protected. You can change its token limit and reasoning mode, and manage additional NVIDIA chat configurations. Active additional configurations are available in the backend registry. The chatbox continues to use the primary model. Specialist slots are unconfigured.

**Replace API key** requires the administrator password and stores the replacement encrypted in SQLite. The local AES key resides in `.nexus/provider.key`. Protect that file and the database with your Windows account's filesystem permissions and back them up together. A key saved in Settings takes precedence over `NVIDIA_API_KEY`. After verifying a successful connection, remove the superseded key from local environment files and restart the server. The environment fallback remains available for existing installations. Someone who can read both the local encryption key and database can recover the stored credentials.

If you lose the administrator password, stop NEXUS AI, back up `.nexus`, and run the following from the workspace as the local filesystem owner. It resets administrator setup, invalidates sessions, and preserves model settings and provider secrets.

```powershell
node --input-type=module -e "import {openDatabase} from './server/database.mjs'; const db=openDatabase('.nexus/nexus.sqlite'); db.exec('BEGIN IMMEDIATE; DELETE FROM administrator_sessions; DELETE FROM administrator_rate_limits; DELETE FROM administrator; COMMIT;'); db.close()"
```

Restart on loopback and create a new administrator from Settings.

## Phase 4 Usage & Infrastructure and Notifications

Sign in to the local administrator account to open **Usage & Infrastructure** and **Notifications**. Use **Test connection** for one live provider verification and **Refresh** to read the latest stored data. The command-line diagnostic uses the same service and configuration-review gate.

Usage includes chat and manual diagnostic requests observed since Phase 4. Totals include only provider-reported data. A missing token count is unavailable, and partial totals can undercount actual consumption. NVIDIA Build's inference endpoint has no verified account quota or reset metadata for this integration. Configure a local monthly token limit in **Settings → Notifications & Monitoring** if you want percentage alerts. That limit is used for notifications and does not cap requests. Usage periods use UTC.

Local monitoring defaults to one sample per minute. The dashboard reports the host CPU and RAM, volume containing SQLite, and application process uptime. If the process is stopped it cannot sample or send alerts. Alerts are stored in-app. Disabling monitoring stops sampling and optional automatic alerts. Telemetry, manual diagnostics and mandatory configuration-change alerts still work.

The first Phase 4 run records the effective configuration as the baseline. Subsequent changes outside Settings, including environment changes observed on restart, suspend new provider requests and tests until an administrator approves them in the dashboard. This works across restarts and also detects unexpected changes to the administrator record. The check covers the effective application configuration. It does not watch live edits to environment files or protect against someone who can rewrite both the application and its SQLite data. The notification list shows the most recent 100 entries. Clearing history deletes the notification records and retains deduplication state so an ongoing issue does not immediately recreate its alert.

## Phase 5 Projects

Sign in as the local administrator and open **Projects → Add project**. Paste an absolute folder path from Windows File Explorer, then register and explicitly select the project. Use the explorer to expand folders, preview text, or search by filename and optionally by contents. Registration and selection survive server restarts. Removing a registration leaves its files intact and clears the active selection if applicable.

The backend applies read-only containment checks against the selected project. It rejects traversal, link and junction redirection, Windows device or UNC paths, alternate data streams, protected folders, and common credential filenames. Environment files, Git metadata and common build/dependency directories are excluded. File reads also reject multiply linked files, binaries, unsupported encodings, and files above 1 MiB. Preview and search accept UTF-8 and BOM-marked UTF-16 files. The explorer limits each folder scan to 2,000 entries. Search stops at 3,000 examined entries, 100 results, or its five-second scan budget and limits text search to 256 KiB per file and 8 MiB in total. The UI indicates when a scan is limited. The backend evaluates supported root and nested `.gitignore` rules inside the active root, including directory exclusions, negation, and common glob patterns. Global Git configuration and Git index state are outside this read-only filter.

Root identity checks flag a replaced directory as changed. Re-register a deliberate move or replacement. These checks restrict NEXUS AI's web API. The Windows account and its filesystem permissions remain the underlying trust boundary. Only the project name and root are available to the local administrator's chat interface. Project files and paths are not added automatically to model requests.

## Saved conversations and project inspection

Sign in as administrator to use the conversation picker and **New conversation**. NEXUS AI saves accepted prompts and their replies to the local SQLite database and restores the selected conversation after refresh. Use **Load older messages** for earlier pages. Signed-out chat still lives in the current tab. Transcripts that already disappeared before this update have no saved copy.

Select an available project under **Projects**, type a question, then choose **Inspect project with NVIDIA**. This authorizes NVIDIA Build to receive the relative paths, counts, search matches and text excerpts selected by the read-only tools for that turn. Pressing Enter or using the normal send button uses ordinary chat. An inspection's visible prompt and reply remain in the local transcript, and later ordinary requests exclude them. Project scans and excerpts are bounded, and large or inaccessible trees can produce a partial count. The inspection reply is displayed once the model finishes the tool loop.

Chat shows the status of inspection tools as they run. If an authorized inspection receives a draft without evidence, NEXUS AI requests a second answer with a small, permission-checked root listing. A turn that cannot collect evidence reports an inspection error.

## Read-only Git inspection

Sign in locally as administrator, select a project registered at the repository root, and choose **Inspect Git** in Projects. The view reports the branch or detached commit, staged and working-tree changes, untracked files, and staged and unstaged diff counts. No Git output is sent to NVIDIA.

The server runs only fixed Git commands directly against a disposable snapshot under system temp. It uses system-installed Git, a fresh environment and repository metadata limited to HEAD, its branch reference, the index and supported object files. It does not copy or load repository configuration, hooks, alternate object stores or external diff drivers. Git receives the snapshot as its working tree. Phase 5 checks control which files enter the snapshot and which paths can appear in the result.

This is a bounded view of regular files in standard SHA-1 repositories. Linked worktrees, alternate stores, split indexes, global ignore rules, `.git/info/exclude`, and custom filter behavior are outside the supported scope. Git uses its ordinary built-in diff behavior and the copied attributes, with automatic CRLF conversion disabled. Unsupported or protected paths can be omitted. Files above 2 MiB are excluded from the worktree snapshot, and inspection also limits total bytes, paths, command time, and returned rows. A project edited during the scan can produce a mixed-time view. Detected HEAD or index changes invalidate the result. The snapshot limits Git's inputs. Git still runs under the server's Windows account.

## Windows Sandbox isolation test plan

This plan is for a future, separately approved manual test. The reported feature state is Windows Sandbox unchecked, Virtual Machine Platform checked, and Windows Hypervisor Platform unchecked. The host is Windows 10 Pro 22H2, 64-bit, on hardware with VT-x and EPT. Windows reported a running hypervisor. Microsoft lists 4 GB RAM, 1 GB free disk and two CPU cores as minimums. The read-only inventory measured approximately 16 GB RAM, 30 GiB free on C: and two physical cores. Use an administrator account to verify the optional feature and perform any approved enablement. Device policy or a feature payload unavailable on this installation can block startup. [Microsoft prerequisites](https://learn.microsoft.com/en-us/windows/security/application-security/application-isolation/windows-sandbox/windows-sandbox-install)

1. After permission, open **Turn Windows features on or off**, select **Windows Sandbox** only, and restart if Windows asks. Leave the other Windows features at their existing settings.
2. Create an empty `C:\NexusIsolationFixture\stage` and put only synthetic test files there. Put a unique, non-secret canary in `C:\NexusIsolationFixture\outside.txt`, outside the mapped folder. Record a file hash from the staged input on the host.
3. Save the following as `nexus-isolation-test.wsb` and open that file to launch the test. The plain Start-menu launch uses different defaults. Keep the credentials, browser profiles, workspace, host output folders and real projects outside all mappings. [Sandbox configuration](https://learn.microsoft.com/en-us/windows/security/application-security/application-isolation/windows-sandbox/windows-sandbox-configure-using-wsb-file)

```xml
<Configuration>
  <vGPU>Disable</vGPU>
  <Networking>Disable</Networking>
  <ClipboardRedirection>Disable</ClipboardRedirection>
  <AudioInput>Disable</AudioInput>
  <VideoInput>Disable</VideoInput>
  <PrinterRedirection>Disable</PrinterRedirection>
  <MappedFolders>
    <MappedFolder>
      <HostFolder>C:\NexusIsolationFixture\stage</HostFolder>
      <SandboxFolder>C:\NexusStage</SandboxFolder>
      <ReadOnly>true</ReadOnly>
    </MappedFolder>
  </MappedFolders>
</Configuration>
```

4. In the guest, verify that `C:\NexusStage` is readable, that writing a new file to it fails, and that `Test-Path 'C:\NexusIsolationFixture\outside.txt'` is false. Copy the fixture to a guest-only directory and verify that the copy is writable. Confirm the host input hash is unchanged.
5. In the guest, check `Get-NetAdapter` and `Get-NetRoute -DestinationPrefix 0.0.0.0/0`. Confirm there is no usable external adapter or default route. Use a non-secret clipboard test value to verify clipboard redirection is off. Keep any test output local.
6. Start a harmless parent and child process in the guest, then close Sandbox. Confirm the guest closes, rerun the configuration, and verify that the previous guest-only file and processes are gone. This verifies disposal, not the application's per-command cancellation. Before integrating a terminal, separately test exact command approvals, local stdout/stderr capture, and Job Object cancellation with child processes. The modern `wsb` CLI requires Windows 11 24H2 or later, so the manual test on this Windows 10 host does not establish a supported automation bridge. [Windows Sandbox CLI availability](https://learn.microsoft.com/en-us/windows/security/application-security/application-isolation/windows-sandbox/windows-sandbox-cli) · [Windows Job Objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects)

For step 2, run these commands on the host after permission. Pick a different, unused base path and update the configuration if the named fixture already exists.

```powershell
$fixture = 'C:\NexusIsolationFixture'
if (Test-Path -LiteralPath $fixture) { throw 'Choose an unused fixture path.' }
New-Item -ItemType Directory -Path "$fixture\stage" | Out-Null
Set-Content -LiteralPath "$fixture\stage\input.txt" -Value 'synthetic staged input'
Set-Content -LiteralPath "$fixture\outside.txt" -Value 'synthetic host-only canary'
Get-FileHash -LiteralPath "$fixture\stage\input.txt"
```

For steps 4–6, run these commands in the guest. Repeat the host hash afterward. Reopen the same configuration and check that `C:\NexusGuestOnly` is gone.

```powershell
Get-Content -LiteralPath 'C:\NexusStage\input.txt' -ErrorAction Stop
if (Test-Path -LiteralPath 'C:\NexusIsolationFixture\outside.txt') { throw 'Host canary is visible.' }
$blocked = $false
try { Set-Content -LiteralPath 'C:\NexusStage\must-fail.txt' -Value 'probe' -ErrorAction Stop }
catch { $blocked = $true }
if (-not $blocked) { throw 'The mapped input was writable.' }
New-Item -ItemType Directory -Path 'C:\NexusGuestOnly' | Out-Null
Copy-Item -LiteralPath 'C:\NexusStage\input.txt' -Destination 'C:\NexusGuestOnly\input.txt'
Add-Content -LiteralPath 'C:\NexusGuestOnly\input.txt' -Value 'guest-only edit'
$adapters = @(Get-NetAdapter -ErrorAction SilentlyContinue | Where-Object Status -eq 'Up')
$routes = @(Get-NetRoute -ErrorAction SilentlyContinue | Where-Object DestinationPrefix -in '0.0.0.0/0','::/0')
if ($adapters.Count -or $routes.Count) { throw 'Unexpected network adapter or default route.' }
$child = Start-Process powershell.exe -PassThru -ArgumentList '-NoProfile','-Command','"Start-Sleep -Seconds 300"'
[pscustomobject]@{ Parent = $PID; Child = $child.Id }
```

## Fixed Windows diagnostics

**Settings → Tools & Automation** lists two reviewed operations, Windows PowerShell version and edition. Select an active project, create a proposal, then review and explicitly approve it. In an authorized project inspection, Nemotron can queue one proposal by ID and an empty argument object. Diagnostic output stays in the current administrator response. SQLite retains the approved scope, outcome, duration and audit events.

The worker is disabled by default. To opt in, start NEXUS AI once to create its local `.nexus` directory. From a trusted checkout, build the production worker with the bundled Windows .NET Framework compiler.

```powershell
.\native\build-diagnostic-worker.ps1 -OutputPath "$PWD\.nexus\DiagnosticWorker.exe"
```

Put the SHA-256 printed by the script in `NEXUS_DIAGNOSTIC_WORKER_SHA256` in the server environment or local `.env`, then restart the server. Keep this directory, executable, application code and pin writable only by trusted local operators. Use a fresh build and review its new hash after any worker update. The backend checks the hash before it can start the worker.

The worker uses fixed PowerShell expressions, a system working directory, disabled profiles and interaction, a minimal environment, and a Job Object capped at one active process. It creates PowerShell suspended and sends a ready signal only after Job assignment. It resumes only after the backend rechecks the approval. The worker limits output to 8 KiB per stream. It confirms a job has stopped before reporting cancellation. If the supervisor fails and confirmation is missing, the app records the outcome as unconfirmed.

The Job Object is a process lifecycle control. The Windows account and trusted system PowerShell remain part of the security boundary. Only the compiled diagnostics are accepted. Expiry is checked before resuming and polled during execution, so termination has scheduling latency. Host filesystem writes, arbitrary commands, package installs, test and build execution, and network operations are unavailable through this feature.
