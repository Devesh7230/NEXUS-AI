import {resolve} from 'node:path';
import {loadEnv} from 'vite';

export function loadConfig(mode, root = process.cwd()) {
  const env = loadEnv(mode, root, ['NVIDIA_', 'NEXUS_DIAGNOSTIC_WORKER_SHA256']);
  const apiKey = env.NVIDIA_API_KEY ?? '';
  const maxTokens = Number(env.NVIDIA_MAX_TOKENS ?? 4096);
  const thinking = env.NVIDIA_ENABLE_THINKING ?? 'true';

  if (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > 32768) {
    throw new Error('NVIDIA_MAX_TOKENS must be an integer between 1 and 32768.');
  }
  if (!['true', 'false'].includes(thinking)) {
    throw new Error('NVIDIA_ENABLE_THINKING must be true or false.');
  }
  if (apiKey && !/^[!-~]+$/.test(apiKey)) {
    throw new Error('NVIDIA_API_KEY must contain only printable non-space ASCII characters.');
  }

  return Object.freeze({
    databasePath: resolve(root, '.nexus', 'nexus.sqlite'),
    diagnosticWorkerHash: env.NEXUS_DIAGNOSTIC_WORKER_SHA256?.toLowerCase(),
    provider: Object.freeze({
      id: 'nvidia-build',
      name: 'NVIDIA Build',
      baseUrl: 'https://integrate.api.nvidia.com/v1',
      timeoutMs: 180_000,
    }),
    model: Object.freeze({
      id: 'nvidia/nemotron-3-ultra-550b-a55b',
      capability: 'chat',
      maxTokens,
      enableThinking: thinking === 'true',
    }),
    getNvidiaApiKey: () => apiKey,
  });
}
