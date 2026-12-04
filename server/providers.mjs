import {createNvidiaProvider} from './nvidia.mjs';

export function createProviderRegistry(config, request = fetch) {
  const nvidia = createNvidiaProvider(config, request);
  return new Map([[nvidia.provider.id, nvidia]]);
}
