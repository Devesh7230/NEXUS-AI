import {createCipheriv, createDecipheriv, randomBytes} from 'node:crypto';
import {linkSync, readFileSync, unlinkSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';

export function providerSecrets(db, databasePath, fallback) {
  const directory = dirname(databasePath);
  const keyPath = join(directory, 'provider.key');
  const read = db.prepare('SELECT ciphertext FROM provider_secrets WHERE provider_id = ?');
  const save = db.prepare('INSERT OR REPLACE INTO provider_secrets VALUES (?, ?)');

  function encryptionKey(create = false) {
    try {
      const key = readFileSync(keyPath);
      if (key.length !== 32) throw new Error('Invalid credential encryption key.');
      return key;
    } catch (error) {
      if (!create || error.code !== 'ENOENT') throw error;
      const temporary = join(directory, `key-${randomBytes(16).toString('hex')}.tmp`);
      writeFileSync(temporary, randomBytes(32), {flag: 'wx', mode: 0o600});
      try {
        linkSync(temporary, keyPath);
      } catch (failure) {
        if (failure.code !== 'EEXIST') throw failure;
      } finally {
        unlinkSync(temporary);
      }
      return encryptionKey();
    }
  }

  return {
    source(id) {
      return read.get(id) ? 'encrypted' : fallback(id) ? 'environment' : null;
    },
    get(id) {
      const record = read.get(id);
      if (!record) return fallback(id);
      const [iv, tag, ciphertext] = record.ciphertext.split('.').map(value => Buffer.from(value, 'base64'));
      const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), iv);
      decipher.setAAD(Buffer.from(id));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    },
    set(id, secret) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', encryptionKey(true), iv);
      cipher.setAAD(Buffer.from(id));
      const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
      save.run(id, [iv, cipher.getAuthTag(), ciphertext].map(value => value.toString('base64')).join('.'));
    },
  };
}
