import fs from 'node:fs';
import path from 'node:path';
import { getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

export interface VerifiedFirebaseClaims {
  uid: string;
  email: string;
  emailVerified: boolean;
  displayName: string;
  photoURL?: string;
}

interface AppletFirebaseConfig {
  projectId?: string;
  apiKey?: string;
}

let cachedProjectId: string | null | undefined;

function loadFirebaseProjectId(): string | null {
  if (cachedProjectId !== undefined) return cachedProjectId;
  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  if (!fs.existsSync(configPath)) {
    cachedProjectId = null;
    return null;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as AppletFirebaseConfig;
    const projectId = typeof raw.projectId === 'string' ? raw.projectId.trim() : '';
    if (!projectId || projectId === 'remixed-project-id') {
      cachedProjectId = null;
      return null;
    }
    cachedProjectId = projectId;
    return projectId;
  } catch {
    cachedProjectId = null;
    return null;
  }
}

function getVerifierApp(): App | null {
  const projectId = loadFirebaseProjectId();
  if (!projectId) return null;
  return getApps().length > 0 ? getApp() : initializeApp({ projectId });
}

export function isFirebaseAuthConfigured(): boolean {
  return Boolean(loadFirebaseProjectId());
}

/**
 * Cryptographically verifies a Firebase ID token using only the configured `projectId`
 * (no IAM role required; works on Google-hosted Starter Tier and user-owned projects alike).
 */
export async function verifyFirebaseIdToken(idToken: string): Promise<VerifiedFirebaseClaims | null> {
  const token = (idToken || '').trim();
  if (!token || token.split('.').length !== 3) return null;

  const app = getVerifierApp();
  if (!app) return null;

  try {
    const decoded = await getAuth(app).verifyIdToken(token);
    if (!decoded.uid || !decoded.email) return null;
    return {
      uid: decoded.uid,
      email: decoded.email.trim().toLowerCase(),
      emailVerified: Boolean(decoded.email_verified),
      displayName: (typeof decoded.name === 'string' && decoded.name.trim()) || decoded.email.split('@')[0] || 'ShreyX User',
      photoURL: typeof decoded.picture === 'string' ? decoded.picture : undefined,
    };
  } catch {
    return null;
  }
}
