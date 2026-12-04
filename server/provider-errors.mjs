const errors = {
  credentials_missing: [503, 'Set NVIDIA_API_KEY in .env and restart NEXUS AI.'],
  access_denied: [502, 'The provider rejected the API key or model access.'],
  rate_limited: [429, 'Provider rate or quota limit reached. Try again later.'],
  unexpected_response: [502, 'The provider returned an unexpected response.'],
  invalid_stream: [502, 'The provider stream failed or ended early.'],
  connection_failed: [502, 'The provider request failed.'],
  timed_out: [504, 'The provider request timed out.'],
  model_mismatch: [502, 'The provider reported a different model identifier.'],
  verification_incomplete: [502, 'The connection test did not verify every check.'],
  review_required: [503, 'Provider operations are paused pending administrator configuration review.'],
  project_changed: [409, 'The active project changed. Start another inspection turn.'],
  project_no_evidence: [422, 'Inspection could not collect project evidence. Check the active project and try again.'],
};

export class ProviderError extends Error {
  constructor(code, providerHttpStatus = null) {
    const [localHttpStatus, message] = errors[code];
    super(message);
    this.code = code;
    this.localHttpStatus = localHttpStatus;
    this.providerHttpStatus = providerHttpStatus;
  }

  details() {
    return {code: this.code, message: this.message};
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
