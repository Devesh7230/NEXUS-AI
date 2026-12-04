import {loadConfig} from './config.mjs';
import {createProviderRegistry, storedProviderSettings} from './providers.mjs';
import {openDatabase} from './database.mjs';
import {connectionDiagnostics} from './connection-diagnostics.mjs';

const mode = process.argv[2] ?? 'development';
if (!['development', 'production'].includes(mode)) {
  console.error('Choose development or production as the configuration mode.');
  process.exitCode = 1;
} else {
  let db;
  try {
    const config = loadConfig(mode);
    db = openDatabase(config.databasePath);
    const diagnostics = connectionDiagnostics(createProviderRegistry(config, fetch, storedProviderSettings(config, db)), db);
    const result = await diagnostics.test(config.provider.id);
    const {lastSuccessfulVerification} = diagnostics.status(config.provider.id);
    console.log(JSON.stringify({result, lastSuccessfulVerification}, null, 2));
    if (Object.values(result.checks).some(state => state !== 'Verified')) process.exitCode = 1;
  } catch {
    console.error('Unable to run diagnostics. Check server configuration and the local database.');
    process.exitCode = 1;
  } finally {
    db?.close();
  }
}
