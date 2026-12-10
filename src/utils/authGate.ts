import type { AuthStateResponse } from '../core/auth/types';
import type { NavSection } from '../components/CommandPalette';

export type AppAuthPhase = 'launching' | 'unauthenticated' | 'onboarding' | 'authenticated';

export interface ParsedAppRoute {
  kind: 'auth' | 'onboarding' | 'workspace';
  authMode?: 'signin' | 'signup';
  section?: NavSection;
  sessionId?: string | null;
}

export interface RouteResolution {
  targetPath: string;
  shouldRedirect: boolean;
  authMode?: 'signin' | 'signup';
  section?: NavSection;
  sessionId?: string | null;
}

export function resolveAppAuthPhase(
  checkingSession: boolean,
  authState: AuthStateResponse | null
): AppAuthPhase {
  if (checkingSession) return 'launching';
  if (!authState || !authState.authenticated || !authState.account) {
    return 'unauthenticated';
  }
  if (!authState.onboardingCompleted && !authState.account.onboardingCompleted) {
    return 'onboarding';
  }
  return 'authenticated';
}

export function normalizePathname(rawPathname: string): string {
  const clean = (rawPathname || '/').split('?')[0].split('#')[0].trim() || '/';
  if (clean.length > 1 && clean.endsWith('/')) {
    return clean.slice(0, -1);
  }
  return clean;
}

export function parseAppRoute(rawPathname: string): ParsedAppRoute {
  const path = normalizePathname(rawPathname);

  if (path === '/signin' || path === '/login' || path === '/auth') {
    return { kind: 'auth', authMode: 'signin' };
  }
  if (path === '/signup' || path === '/register') {
    return { kind: 'auth', authMode: 'signup' };
  }
  if (path === '/onboarding' || path === '/welcome') {
    return { kind: 'onboarding' };
  }
  if (path === '/' || path === '/workspace' || path === '/home') {
    return { kind: 'workspace', section: 'home', sessionId: null };
  }
  if (path === '/projects' || path === '/repositories') {
    return { kind: 'workspace', section: 'projects', sessionId: null };
  }
  if (path === '/sessions') {
    return { kind: 'workspace', section: 'session', sessionId: null };
  }
  if (path.startsWith('/sessions/')) {
    const id = decodeURIComponent(path.slice('/sessions/'.length)).trim();
    return { kind: 'workspace', section: 'session', sessionId: id || null };
  }
  if (path === '/schedules') {
    return { kind: 'workspace', section: 'schedules', sessionId: null };
  }
  if (path === '/agents') {
    return { kind: 'workspace', section: 'agents', sessionId: null };
  }
  if (path === '/models') {
    return { kind: 'workspace', section: 'models', sessionId: null };
  }
  if (path === '/connections') {
    return { kind: 'workspace', section: 'connections', sessionId: null };
  }
  if (path === '/settings') {
    return { kind: 'workspace', section: 'settings', sessionId: null };
  }

  return { kind: 'workspace', section: 'home', sessionId: null };
}

export function buildWorkspacePath(section: NavSection, sessionId?: string | null): string {
  switch (section) {
    case 'home':
      return '/';
    case 'projects':
      return '/projects';
    case 'session':
      return sessionId ? `/sessions/${encodeURIComponent(sessionId)}` : '/sessions';
    case 'schedules':
      return '/schedules';
    case 'agents':
      return '/agents';
    case 'models':
      return '/models';
    case 'connections':
      return '/connections';
    case 'settings':
      return '/settings';
    default:
      return '/';
  }
}

/**
 * Enforces route access based on the verified authentication phase.
 * Unauthenticated direct navigation to any workspace URL always redirects to /signin.
 */
export function resolveRouteForPhase(phase: AppAuthPhase, rawPathname: string): RouteResolution {
  const path = normalizePathname(rawPathname);
  const parsed = parseAppRoute(path);

  if (phase === 'launching') {
    return { targetPath: path, shouldRedirect: false };
  }

  if (phase === 'unauthenticated') {
    if (parsed.kind === 'auth') {
      return {
        targetPath: path,
        shouldRedirect: false,
        authMode: parsed.authMode ?? 'signin',
      };
    }
    return {
      targetPath: '/signin',
      shouldRedirect: path !== '/signin',
      authMode: 'signin',
    };
  }

  if (phase === 'onboarding') {
    return {
      targetPath: '/onboarding',
      shouldRedirect: path !== '/onboarding',
    };
  }

  // phase === 'authenticated'
  if (parsed.kind === 'auth' || parsed.kind === 'onboarding') {
    return {
      targetPath: '/',
      shouldRedirect: path !== '/',
      section: 'home',
      sessionId: null,
    };
  }

  return {
    targetPath: path,
    shouldRedirect: false,
    section: parsed.section ?? 'home',
    sessionId: parsed.sessionId ?? null,
  };
}
