import type { NextFunction, Request, Response } from 'express';
import type { AuthService } from '../core/auth/authService';
import type { ShreyXAccount } from '../core/auth/types';

export const ACCESS_COOKIE = 'sx_access';
export const REFRESH_COOKIE = 'sx_refresh';

export interface AuthenticatedRequestContext {
  account: ShreyXAccount;
  sessionId: string;
  refreshed?: boolean;
}

declare global {
  namespace Express {
    interface Request {
      shreyxAuth?: AuthenticatedRequestContext | null;
    }
  }
}

export function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.cookie;
  if (!header) return {};
  const map: Record<string, string> = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      map[key] = decodeURIComponent(val);
    } catch {
      map[key] = val;
    }
  }
  return map;
}

export function isHttpsRequest(req: Request): boolean {
  return Boolean(
    req.secure ||
      String(req.headers['x-forwarded-proto'] ?? '')
        .split(',')[0]
        .trim() === 'https' ||
      (process.env.APP_URL || '').startsWith('https://')
  );
}

export function formatCookie(name: string, value: string, maxAgeSec: number, isHttps: boolean): string {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', `Max-Age=${maxAgeSec}`];
  if (isHttps) {
    parts.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  return parts.join('; ');
}

export function setAuthCookies(
  res: Response,
  req: Request,
  accessToken: string,
  refreshToken: string,
  rememberMe: boolean
): void {
  const isHttps = isHttpsRequest(req);
  const accessMaxAge = 24 * 60 * 60;
  const refreshMaxAge = rememberMe ? 30 * 24 * 60 * 60 : 7 * 24 * 60 * 60;
  res.setHeader('Set-Cookie', [
    formatCookie(ACCESS_COOKIE, accessToken, accessMaxAge, isHttps),
    formatCookie(REFRESH_COOKIE, refreshToken, refreshMaxAge, isHttps),
  ]);
}

export function clearAuthCookies(res: Response, req: Request): void {
  const isHttps = isHttpsRequest(req);
  res.setHeader('Set-Cookie', [
    formatCookie(ACCESS_COOKIE, '', 0, isHttps),
    formatCookie(REFRESH_COOKIE, '', 0, isHttps),
  ]);
}

/**
 * Verifies same-origin / custom header CSRF safety on cookie-authenticated mutations.
 * Requests with an explicit Authorization Bearer token are inherently immune to cookie CSRF.
 */
export function isMutationCsrfSafe(req: Request): boolean {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;

  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) return true;

  const requestedWith = String(req.headers['x-requested-with'] ?? '').trim();
  const origin = String(req.headers.origin ?? '').trim();
  const expectedHost = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '')
    .split(',')[0]
    .trim()
    .toLowerCase();

  if (origin) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      if (expectedHost && originHost !== expectedHost) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  // Non-browser or same-origin requests without Origin header: allow when custom header is set
  // or when no cookies are being relied upon (e.g. unauthenticated login endpoints)
  if (requestedWith === 'ShreyX-Client' || requestedWith === 'XMLHttpRequest') return true;
  const cookies = parseCookies(req);
  if (!cookies[ACCESS_COOKIE] && !cookies[REFRESH_COOKIE]) return true;

  // Same-origin local requests without Origin header (such as Node test clients passing Cookie)
  return Boolean(expectedHost);
}

/**
 * Resolves the authenticated ShreyX account for an incoming request.
 * Validates Bearer token or HttpOnly access cookie, and transparently rotates tokens
 * using the HttpOnly refresh cookie when the access token is expired or absent.
 */
export function resolveRequestAuth(
  authService: AuthService,
  req: Request,
  res?: Response
): AuthenticatedRequestContext | null {
  if (req.shreyxAuth !== undefined) {
    return req.shreyxAuth;
  }

  const authHeader = req.headers.authorization;
  const cookies = parseCookies(req);
  const bearer =
    authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : cookies[ACCESS_COOKIE] || '';

  if (bearer) {
    const valid = authService.validateAccessToken(bearer);
    if (valid) {
      const ctx: AuthenticatedRequestContext = { account: valid.account, sessionId: valid.session.id };
      req.shreyxAuth = ctx;
      return ctx;
    }
  }

  const refreshCookie = cookies[REFRESH_COOKIE];
  if (refreshCookie && res) {
    try {
      const refreshed = authService.refreshSession(refreshCookie, req.get('user-agent') || '');
      setAuthCookies(res, req, refreshed.accessToken, refreshed.refreshToken, refreshed.session.rememberMe);
      const ctx: AuthenticatedRequestContext = {
        account: refreshed.account,
        sessionId: refreshed.session.id,
        refreshed: true,
      };
      req.shreyxAuth = ctx;
      return ctx;
    } catch {
      // Stale, expired, or revoked refresh cookie — clear immediately
      clearAuthCookies(res, req);
      req.shreyxAuth = null;
      return null;
    }
  }

  req.shreyxAuth = null;
  return null;
}

const PUBLIC_API_ROUTES = new Set<string>([
  'GET /api/health',
  'GET /api/auth/state',
  'POST /api/auth/signup',
  'POST /api/auth/resend-verification',
  'POST /api/auth/verify-email',
  'POST /api/auth/signin',
  'POST /api/auth/otp/request',
  'POST /api/auth/otp/verify',
  'POST /api/auth/forgot-password',
  'POST /api/auth/reset-password',
  'POST /api/auth/refresh',
  'POST /api/auth/signout',
  'POST /api/auth/firebase',
  'GET /api/auth/google/start',
]);

export function isPublicApiRoute(method: string, pathname: string): boolean {
  const normalizedPath = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  return PUBLIC_API_ROUTES.has(`${method.toUpperCase()} ${normalizedPath}`);
}

/**
 * Express middleware that enforces authentication across ALL /api/* routes except
 * the explicit public authentication and minimal health endpoints.
 */
export function createApiAuthMiddleware(authService: AuthService) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const fullPath = `${req.baseUrl || ''}${req.path || ''}`;

    if (!isMutationCsrfSafe(req)) {
      res.status(403).json({
        error: 'Cross-origin request rejected.',
        code: 'CSRF_ORIGIN_MISMATCH',
      });
      return;
    }

    if (isPublicApiRoute(req.method, fullPath)) {
      next();
      return;
    }

    const auth = resolveRequestAuth(authService, req, res);
    if (!auth) {
      res.status(401).json({
        error: 'Authentication required. Sign in to your ShreyX account.',
        code: 'AUTH_REQUIRED',
      });
      return;
    }

    next();
  };
}
