import {loadEnv} from 'vite';

export function loadConfig(mode, root = process.cwd()) {
  const env = loadEnv(mode, root, 'NVIDIA_');
  const fcc = loadEnv(mode, root, 'NEXUS_FCC_');
  const fccEnabled = fcc.NEXUS_FCC_ENABLED ?? 'false';
  if (!['true', 'false'].includes(fccEnabled)) {
    throw new Error('NEXUS_FCC_ENABLED must be true or false.');
  }
  const useFcc = fccEnabled === 'true';
  const apiKey = (useFcc ? fcc.NEXUS_FCC_PROXY_TOKEN : env.NVIDIA_API_KEY) ?? '';
  const maxTokens = Number(env.NVIDIA_MAX_TOKENS ?? 4096);
  const thinking = env.NVIDIA_ENABLE_THINKING ?? 'true';

  if (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > 32768) {
    throw new Error('NVIDIA_MAX_TOKENS must be an integer between 1 and 32768.');
  }
  if (!['true', 'false'].includes(thinking)) {
    throw new Error('NVIDIA_ENABLE_THINKING must be true or false.');
  }
  if (apiKey && !/^[!-~]+$/.test(apiKey)) {
    throw new Error('The configured chat credential must contain only printable non-space ASCII characters.');
  }

  return Object.freeze({
    provider: Object.freeze({
      id: useFcc ? 'fcc' : 'nvidia-build',
      baseUrl: useFcc ? 'http://127.0.0.1:8082/v1' : 'https://integrate.api.nvidia.com/v1',
      timeoutMs: 180_000,
    }),
    model: Object.freeze({
      id: useFcc ? (fcc.NEXUS_FCC_MODEL?.trim() || 'nvidia_nim/nvidia/nemotron-3-ultra-550b-a55b')
        : 'nvidia/nemotron-3-ultra-550b-a55b',
      maxTokens,
      enableThinking: thinking === 'true',
    }),
    getApiKey: () => apiKey,
  });
}
