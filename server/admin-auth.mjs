import {createHash, randomBytes, scrypt as derive, timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';

const scrypt = promisify(derive);
const hashOptions = {N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024};
const sessionLifetime = 8 * 60 * 60 * 1000;
const attemptWindow = 15 * 60 * 1000;
const cookieName = 'nexus_admin';
const hashToken = token => createHash('sha256').update(token).digest('hex');
const validPassword = value => typeof value === 'string' && value.length >= 12 && value.length <= 256;

export function localRequest(req, res, next) {
  const host = req.headers.host ?? '';
  const address = req.socket.remoteAddress;
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address) ||
      !/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) {
    return res.status(403).json({error: 'Administrator access requires a local connection.'});
  }
  const origin = req.headers.origin;
  const expected = `${req.socket.encrypted ? 'https' : 'http'}://${host}`;
  if ((origin && origin !== expected) || (req.method !== 'GET' && origin !== expected)) {
    return res.status(403).json({error: 'Administrator requests require the NEXUS AI origin.'});
  }
  res.set('Cache-Control', 'no-store');
  next();
}

export function administratorAuth(db, audit, now = Date.now, review) {
  const account = db.prepare('SELECT salt, password_hash FROM administrator WHERE id = 1');
  const addAccount = db.prepare('INSERT OR IGNORE INTO administrator VALUES (1, ?, ?)');
  const session = db.prepare('SELECT expires_at FROM administrator_sessions WHERE token_hash = ?');
  const addSession = db.prepare('INSERT INTO administrator_sessions VALUES (?, ?)');
  const deleteSession = db.prepare('DELETE FROM administrator_sessions WHERE token_hash = ?');
  const pruneSessions = db.prepare('DELETE FROM administrator_sessions WHERE expires_at <= ?');
  const clearAttempts = db.prepare('DELETE FROM administrator_rate_limits WHERE scope = ?');
  const reserveAttempt = db.prepare(`INSERT INTO administrator_rate_limits VALUES (?, ?, 1)
    ON CONFLICT(scope) DO UPDATE SET
      attempts = CASE WHEN expires_at <= ? THEN 1 ELSE attempts + 1 END,
      expires_at = CASE WHEN expires_at <= ? THEN excluded.expires_at ELSE expires_at END
    WHERE expires_at <= ? OR attempts < 5 RETURNING expires_at`);
  const readAttempt = db.prepare('SELECT expires_at FROM administrator_rate_limits WHERE scope = ?');

  async function passwordMatches(password) {
    const record = account.get();
    if (!record || !validPassword(password)) return false;
    const hash = await scrypt(password, Buffer.from(record.salt, 'hex'), 64, hashOptions);
    return timingSafeEqual(hash, Buffer.from(record.password_hash, 'hex'));
  }

  function allowAttempt(scope, res) {
    const timestamp = now();
    if (reserveAttempt.get(scope, timestamp + attemptWindow, timestamp, timestamp, timestamp)) return true;
    res.set('Retry-After', String(Math.max(1, Math.ceil((readAttempt.get(scope).expires_at - timestamp) / 1000))));
    res.status(429).json({error: 'Too many attempts. Try again after the rate limit resets.'});
    return false;
  }

  function tokenHash(req) {
    const cookie = req.headers.cookie?.match(/(?:^|;\s*)nexus_admin=([a-f0-9]{64})(?:;|$)/);
    return cookie ? hashToken(cookie[1]) : null;
  }

  function authenticated(req) {
    return (session.get(tokenHash(req))?.expires_at ?? 0) > now();
  }

  function startSession(req, res) {
    pruneSessions.run(now());
    deleteSession.run(tokenHash(req));
    const token = randomBytes(32).toString('hex');
    addSession.run(hashToken(token), now() + sessionLifetime);
    res.cookie(cookieName, token, {...cookieOptions(req), maxAge: sessionLifetime});
  }

  function cookieOptions(req) {
    return {httpOnly: true, sameSite: 'strict', secure: Boolean(req.socket.encrypted), path: '/api/admin'};
  }

  return {
    sessionBinding(req) {
      const id = tokenHash(req);
      const expiresAt = session.get(id)?.expires_at;
      return expiresAt > now() ? {id, expiresAt} : null;
    },
    status(req, res) {
      res.json({setupRequired: !account.get(), authenticated: authenticated(req)});
    },
    async setup(req, res) {
      if (account.get()) return res.status(409).json({error: 'Administrator already configured.'});
      if (!allowAttempt('setup', res)) return;
      const {password} = req.body ?? {};
      if (!validPassword(password)) return res.status(400).json({error: 'Use a password with 12 to 256 characters.'});
      const salt = randomBytes(16);
      const hash = await scrypt(password, salt, 64, hashOptions);
      review?.check();
      db.exec('BEGIN IMMEDIATE');
      let created;
      try {
        created = addAccount.run(salt.toString('hex'), hash.toString('hex')).changes;
        if (created) {
          clearAttempts.run('setup');
          audit('administrator-created');
          review?.approveFields(['administrator']);
          startSession(req, res);
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      if (!created) {
        return res.status(409).json({error: 'Administrator already configured.'});
      }
      res.status(201).json({authenticated: true});
    },
    async login(req, res) {
      if (!allowAttempt('login', res)) return;
      if (!await passwordMatches(req.body?.password)) {
        audit('login-failed');
        return res.status(401).json({error: 'Invalid administrator password.'});
      }
      clearAttempts.run('login');
      startSession(req, res);
      audit('login-succeeded');
      res.json({authenticated: true});
    },
    requireAdmin(req, res, next) {
      if (!authenticated(req)) return res.status(401).json({error: 'Administrator sign-in required.'});
      next();
    },
    async confirmPassword(req, res, next) {
      if (!allowAttempt('confirm-password', res)) return;
      if (!await passwordMatches(req.body?.password)) {
        audit('password-confirmation-failed');
        return res.status(403).json({error: 'Administrator password confirmation failed.'});
      }
      if (!authenticated(req)) return res.status(401).json({error: 'Administrator sign-in required.'});
      clearAttempts.run('confirm-password');
      next();
    },
    logout(req, res) {
      deleteSession.run(tokenHash(req));
      res.clearCookie(cookieName, cookieOptions(req));
      audit('logout');
      res.sendStatus(204);
    },
  };
}
