import {createHash, randomBytes, scryptSync, timingSafeEqual} from 'node:crypto';

const cookieName = 'nexus_admin';
const sessionLifetime = 8 * 60 * 60 * 1000;
const loginWindow = 15 * 60 * 1000;

const digest = value => createHash('sha256').update(value).digest('hex');

export function adminSession(env, db) {
  const findSession = db.prepare('SELECT 1 FROM nexus_admin_sessions WHERE token_hash = ? AND credential_id = ? AND expires_at > ?');
  const saveSession = db.prepare('INSERT INTO nexus_admin_sessions (token_hash, credential_id, expires_at) VALUES (?, ?, ?)');
  const removeSession = db.prepare('DELETE FROM nexus_admin_sessions WHERE token_hash = ?');
  const removeExpired = db.prepare('DELETE FROM nexus_admin_sessions WHERE expires_at <= ? OR credential_id <> ?');
  let attempts = 0;
  let retryAt = 0;
  const credential = /^([a-f0-9]{32}):([a-f0-9]{128})$/.exec(env.NEXUS_ADMIN_PASSWORD_HASH ?? '');
  const credentialId = credential && env.NEXUS_ADMIN_USERNAME
    ? digest(JSON.stringify([env.NEXUS_ADMIN_USERNAME, credential[0]])) : null;

  function token(req) {
    const value = /(?:^|;\s*)nexus_admin=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie ?? '')?.[1];
    return value ? digest(value) : null;
  }

  function signedIn(req) {
    return Boolean(credentialId && findSession.get(token(req), credentialId, Date.now()));
  }

  function verifyPassword(password, username = env.NEXUS_ADMIN_USERNAME) {
    const now = Date.now();
    if (retryAt <= now) {
      attempts = 0;
      retryAt = now + loginWindow;
    }
    if (attempts >= 5) return {status: 429, error: 'Too many attempts. Try again in 15 minutes.'};
    const valid = credential && typeof password === 'string' && password.length <= 256 &&
      timingSafeEqual(scryptSync(password, Buffer.from(credential[1], 'hex'), 64), Buffer.from(credential[2], 'hex'));
    if (!valid || username !== env.NEXUS_ADMIN_USERNAME) {
      attempts++;
      return {status: 401, error: 'Incorrect administrator credentials.'};
    }
    attempts = 0;
    return null;
  }

  return {
    signedIn,
    verifyPassword,
    requireAdmin(req, res, next) {
      if (!signedIn(req)) return res.status(401).json({error: 'Sign in to access saved chats and memory.'});
      next();
    },
    login(req, res) {
      if (!credential || !env.NEXUS_ADMIN_USERNAME) {
        return res.status(503).json({error: 'The local administrator credentials are unconfigured.'});
      }
      const {username, password} = req.body ?? {};
      const failure = verifyPassword(password, username ?? '');
      if (failure) return res.status(failure.status).json({error: failure.error});
      const now = Date.now();
      removeExpired.run(now, credentialId);
      removeSession.run(token(req));
      const session = randomBytes(32).toString('hex');
      saveSession.run(digest(session), credentialId, now + sessionLifetime);
      res.cookie(cookieName, session, {httpOnly: true, sameSite: 'strict', path: '/api/admin', maxAge: sessionLifetime});
      res.json({signedIn: true});
    },
    logout(req, res) {
      removeSession.run(token(req));
      res.clearCookie(cookieName, {httpOnly: true, sameSite: 'strict', path: '/api/admin'});
      res.json({signedIn: false});
    },
  };
}
