import {loadConfig} from './config.mjs';
import {createProviderRegistry, storedProviderSettings} from './providers.mjs';
import {openDatabase} from './database.mjs';
import {providerOperations} from './monitoring.mjs';
import {ProviderError} from './provider-errors.mjs';

const mode = process.argv[2] ?? 'development';
if (!['development', 'production'].includes(mode)) {
  console.error('Choose development or production as the configuration mode.');
  process.exitCode = 1;
} else {
  let db;
  try {
    const config = loadConfig(mode);
    db = openDatabase(config.databasePath);
    const settings = storedProviderSettings(config, db);
    const {diagnostics} = providerOperations(db, config, settings, createProviderRegistry(config, fetch, settings));
    const result = await diagnostics.test(config.provider.id);
    const {lastSuccessfulVerification} = diagnostics.status(config.provider.id);
    console.log(JSON.stringify({result, lastSuccessfulVerification}, null, 2));
    if (Object.values(result.checks).some(state => state !== 'Verified')) process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof ProviderError ? error.message
      : 'Unable to run diagnostics. Check server configuration and the local database.');
    process.exitCode = 1;
  } finally {
    db?.close();
  }
}
