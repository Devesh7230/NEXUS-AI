const errors = {
  credentials_missing: [503, 'Set NVIDIA_API_KEY in .env and restart NEXUS AI.'],
  fcc_credentials_missing: [503, 'Enable Proxy Authentication in Free Claude Code, set NEXUS_FCC_PROXY_TOKEN in .env, and restart NEXUS AI.'],
  access_denied: [502, 'The provider rejected the API key or model access.'],
  rate_limited: [429, 'Provider rate or quota limit reached. Try again later.'],
  unexpected_response: [502, 'The provider returned an unexpected response.'],
  invalid_stream: [502, 'The provider stream failed or ended early.'],
  output_limit: [502, 'The model reached its output limit before completing the reply.'],
  connection_failed: [502, 'The provider request failed.'],
  timed_out: [504, 'The provider request timed out.'],
  project_changed: [409, 'The project or administrator session is no longer available. Sign in or select the project again.'],
};

export class ProviderError extends Error {
  constructor(code, providerHttpStatus = null) {
    const [localHttpStatus, message] = errors[code];
    super(message);
    this.code = code;
    this.localHttpStatus = localHttpStatus;
    this.providerHttpStatus = providerHttpStatus;
  }
}

export function logProviderError(providerId, operation, error) {
  console.warn('[provider]', {
    providerId,
    operation,
    code: error.code,
    httpStatus: error.providerHttpStatus,
  });
}
