import {createNvidiaProvider} from './nvidia.mjs';
import {modelSettings} from './model-settings.mjs';
import {providerSecrets} from './provider-secrets.mjs';

export function storedProviderSettings(config, db) {
  return {
    models: modelSettings(db, config.model),
    secrets: providerSecrets(db, config.databasePath, id =>
      id === config.provider.id ? config.getNvidiaApiKey() : ''),
  };
}

export function createProviderRegistry(config, request = fetch, settings) {
  return {
    get(providerId, modelId = config.model.id) {
      if (providerId !== config.provider.id) return undefined;
      const model = settings ? settings.models.get(modelId) : modelId === config.model.id ? config.model : undefined;
      if (!model || model.active === false) return undefined;
      return createNvidiaProvider({
        ...config,
        model,
        getNvidiaApiKey: settings ? () => settings.secrets.get(providerId) : config.getNvidiaApiKey,
      }, request);
    },
    list() {
      const {id, name, baseUrl} = config.provider;
      return [{id, name, baseUrl, models: settings?.models.list() ?? [config.model]}];
    },
  };
}
