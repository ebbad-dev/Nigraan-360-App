import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import type Database from 'better-sqlite3';

export type UserRole = 'administrator' | 'examiner' | 'candidate';

export interface AuthUser {
  id: string;
  email: string;
  full_name: string;
  role: UserRole;
  department: string | null;
  roll_number: string | null;
  is_active: number;
}

export interface AuthedRequest extends Request {
  user?: AuthUser;
  sessionTokenHash?: string;
}

export const SESSION_COOKIE_NAME = 'nigran360_session';
const SESSION_TTL_HOURS = 24;

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function generateOpaqueToken(): { rawToken: string; tokenHash: string } {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashToken(rawToken);
  return { rawToken, tokenHash };
}

export function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function createSession(db: Database.Database, userId: string, userAgent?: string, ip?: string): { rawToken: string; expiresAt: string } {
  const { rawToken, tokenHash } = generateOpaqueToken();
  const expiresAt = new Date(Date.now() + SESSION_TTL_HOURS * 3600 * 1000).toISOString();
  const id = crypto.randomUUID();
  db.prepare(`
    INSERT INTO user_sessions (id, user_id, token_hash, expires_at, user_agent, ip_address, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(id, userId, tokenHash, expiresAt, userAgent ?? null, ip ?? null, new Date().toISOString());
  return { rawToken, expiresAt };
}

export function revokeSession(db: Database.Database, tokenHash: string): void {
  db.prepare(`UPDATE user_sessions SET revoked_at = ? WHERE token_hash = ?`).run(new Date().toISOString(), tokenHash);
}

export function parseCookieHeader(cookieHeader?: string): Record<string, string> {
  if (!cookieHeader) return {};
  const result: Record<string, string> = {};
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) result[key] = decodeURIComponent(val);
  }
  return result;
}

export function setSessionCookie(req: Request, res: Response, rawToken: string): void {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${SESSION_TTL_HOURS * 3600}`,
  ];
  if (isHttps) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req: Request, res: Response): void {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
  ];
  if (isHttps) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function extractTokenFromRequest(req: Request): { token: string | null; viaCookie: boolean } {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return { token, viaCookie: false };
  }
  const cookies = parseCookieHeader(req.headers.cookie);
  if (cookies[SESSION_COOKIE_NAME]) {
    return { token: cookies[SESSION_COOKIE_NAME], viaCookie: true };
  }
  return { token: null, viaCookie: false };
}

export function createAuthMiddleware(db: Database.Database) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    const { token, viaCookie } = extractTokenFromRequest(req);
    if (!token) {
      res.status(401).json({ error: 'AUTHENTICATION_REQUIRED', message: 'Please sign in to access this resource.' });
      return;
    }

    // CSRF protection for cookie-authenticated state-changing requests
    if (viaCookie && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method.toUpperCase())) {
      const requestedWith = req.headers['x-requested-with'];
      const origin = req.headers.origin;
      const host = (req.headers['x-forwarded-host'] as string) || req.headers.host || '';
      const originValid = origin ? origin.includes(host) : false;
      if (requestedWith !== 'Nigran360' && !originValid) {
        res.status(403).json({ error: 'CSRF_CHECK_FAILED', message: 'Invalid request origin or missing security header.' });
        return;
      }
    }

    const tokenHash = hashToken(token);
    const row = db.prepare(`
      SELECT
        u.id, u.email, u.full_name, u.role, u.department, u.roll_number, u.is_active,
        s.expires_at, s.revoked_at
      FROM user_sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?
    `).get(tokenHash) as (AuthUser & { expires_at: string; revoked_at: string | null }) | undefined;

    if (!row || row.revoked_at || new Date(row.expires_at).getTime() <= Date.now()) {
      res.status(401).json({ error: 'SESSION_EXPIRED', message: 'Your session has expired. Please sign in again.' });
      return;
    }
    if (!row.is_active) {
      res.status(403).json({ error: 'ACCOUNT_DISABLED', message: 'This account has been deactivated by an administrator.' });
      return;
    }

    req.user = {
      id: row.id,
      email: row.email,
      full_name: row.full_name,
      role: row.role,
      department: row.department,
      roll_number: row.roll_number,
      is_active: row.is_active,
    };
    req.sessionTokenHash = tokenHash;
    next();
  };
}

export function requireRole(...allowedRoles: UserRole[]) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      res.status(401).json({ error: 'AUTHENTICATION_REQUIRED', message: 'Authentication required.' });
      return;
    }
    if (!allowedRoles.includes(req.user.role)) {
      res.status(403).json({
        error: 'FORBIDDEN_ROLE',
        message: `Role '${req.user.role}' is not authorized for this action.`,
      });
      return;
    }
    next();
  };
}

export function logAudit(
  db: Database.Database,
  params: {
    actorId: string | null;
    actorRole: string | null;
    action: string;
    entityType: string;
    entityId?: string | null;
    metadata?: Record<string, unknown>;
  }
): void {
  db.prepare(`
    INSERT INTO audit_logs (id, actor_id, actor_role, action, entity_type, entity_id, metadata_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    crypto.randomUUID(),
    params.actorId,
    params.actorRole,
    params.action,
    params.entityType,
    params.entityId ?? null,
    JSON.stringify(params.metadata ?? {}),
    new Date().toISOString()
  );
}

export function generateVerificationCode(): string {
  const bytes = crypto.randomBytes(6).toString('hex').toUpperCase();
  return `NGR-${bytes.slice(0, 4)}-${bytes.slice(4, 8)}-${bytes.slice(8, 12)}`;
}

export function computeSubmissionReceiptHash(payload: {
  attemptId: string;
  candidateId: string;
  examId: string;
  submittedAt: string;
  confirmedAnswersCount: number;
}): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(payload))
    .digest('hex')
    .slice(0, 24)
    .toUpperCase();
}
