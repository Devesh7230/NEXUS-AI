const privateKey = /-----BEGIN [A-Z ]*PRIVATE KEY-----/i;
const credentialAssignment = /\b(?:password|passwd|api[_-]?key|client[_-]?secret|access[_-]?token|private[_-]?key|nexus_fcc_proxy_token)["']?\s*[:=]\s*["']?[^\s"'\x60,;}{]{4,}/i;
const providerToken = /\b(?:nvapi-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|(?:AKIA|ASIA)[A-Z0-9]{16})\b/;
const credentialUrl = /\b[a-z][a-z0-9+.-]*:\/\/[^\s/@:]+:[^\s/@]+@/i;

export function containsProjectSecret(text) {
  return privateKey.test(text) || credentialAssignment.test(text) || providerToken.test(text) || credentialUrl.test(text);
}
