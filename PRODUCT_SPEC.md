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

Phase 2 implements the shared backend service and persistence. Build the dashboard section in the existing Subscription & Usage UI phase.
