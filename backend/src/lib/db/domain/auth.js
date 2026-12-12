import { notifyAuthRevoked } from '../../auth-revocations.js';
import db from '../connection.js';

export function createSession(tokenHash, expiresAt, accountId = null) {
  db.prepare("DELETE FROM sessions WHERE julianday(expires_at) <= julianday('now')").run();
  db.prepare('INSERT INTO sessions(token_hash, expires_at, account_id) VALUES(?, ?, ?)').run(tokenHash, expiresAt, accountId);
}

export function hasSession(tokenHash) {
  return !!db.prepare(
    "SELECT 1 FROM sessions WHERE token_hash = ? AND julianday(expires_at) > julianday('now')"
  ).get(tokenHash);
}

export function deleteSession(tokenHash) {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
  notifyAuthRevoked();
}

export function clearSessions() {
  db.prepare('DELETE FROM sessions').run();
  notifyAuthRevoked();
}
