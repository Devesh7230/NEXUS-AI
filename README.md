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

NVIDIA Build and the default Nemotron model are declared in `server/config.mjs`. The server loads `NVIDIA_API_KEY`, `NVIDIA_MAX_TOKENS` (an integer from 1 to 32768), and `NVIDIA_ENABLE_THINKING` (`true` or `false`). Vite's mode-specific environment files and existing environment variables can override `.env`. Keep secrets in an OS environment variable or a private, untracked local `.env` restricted to the Windows account running NEXUS AI. Use the `NVIDIA_` prefix. Restart after editing configuration. The application stores no credentials in SQLite.

Run `npm test` for backend tests. To make one live request and save its result, run `npm run test:connection` with the same credentials as `npm run dev`. For preview configuration, run `npm run test:connection -- production`. The command prints check states, provider metadata, and the last successful verification. It exits with a nonzero status if any check remains unverified. An absent provider model identifier is reported as **Unknown**.

The test command creates `.nexus/nexus.sqlite` on first use. It persists successful and failed diagnostics across restarts. The status service supplies up to 50 recent tests and the last fully verified result. The database is excluded from Git and blocked from Vite's development file serving. The server does not run background probes. The backend service will power the future dashboard section described in [the product specification update](PRODUCT_SPEC.md).
