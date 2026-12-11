import { initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  deleteUser,
  getAuth,
  GoogleAuthProvider,
  setPersistence,
  signInWithPopup,
  signOut as firebaseSignOut,
  type User,
} from 'firebase/auth';
import {
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getFirestore,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import type { AccountWorkspacePreferences } from '../core/auth/types';

export const isFirebaseConfigured = Boolean(
  firebaseConfig?.projectId &&
    firebaseConfig.projectId !== 'remixed-project-id' &&
    firebaseConfig.apiKey
);

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

// Explicitly persist Firebase Auth state in IndexedDB/local browser storage across reloads & restarts
void setPersistence(auth, browserLocalPersistence).catch(() => {
  // Fallback to default persistence if browser storage is restricted
});

export const googleAuthProvider = new GoogleAuthProvider();
googleAuthProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection(): Promise<void> {
  if (!isFirebaseConfigured) return;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
void testConnection();

export interface FirestoreUserProfile {
  uid: string;
  email: string;
  displayName: string;
  bio: string;
  avatarColor: string;
  photoURL: string;
  onboardingCompleted: boolean;
  roleFocus: AccountWorkspacePreferences['roleFocus'];
  defaultRunMode: AccountWorkspacePreferences['defaultRunMode'];
  preferredTheme: NonNullable<AccountWorkspacePreferences['preferredTheme']>;
}

const VALID_ROLES = new Set<AccountWorkspacePreferences['roleFocus']>([
  'software_engineering',
  'fullstack_systems',
  'devops_automation',
  'research_prototyping',
]);
const VALID_MODES = new Set<AccountWorkspacePreferences['defaultRunMode']>(['autonomous', 'plan_only']);
const VALID_THEMES = new Set<NonNullable<AccountWorkspacePreferences['preferredTheme']>>([
  'graphite',
  'midnight',
  'charcoal',
  'porcelain',
]);
const AVATAR_HEX_RE = /^#[0-9a-fA-F]{6}$/;
const DEFAULT_COLORS = ['#3b82f6', '#10b981', '#8b5cf6', '#f59e0b', '#ec4899', '#06b6d4', '#6366f1'];

function clampString(val: unknown, maxLen: number, fallback = ''): string {
  const s = typeof val === 'string' ? val.trim() : fallback;
  return s.slice(0, maxLen);
}

function pickAvatarColor(uid: string): string {
  let hash = 0;
  for (let i = 0; i < uid.length; i++) {
    hash = (hash * 31 + uid.charCodeAt(i)) >>> 0;
  }
  return DEFAULT_COLORS[hash % DEFAULT_COLORS.length];
}

function sanitizeDisplayName(raw: string | null | undefined, email: string): string {
  const base = (raw || email.split('@')[0] || 'ShreyX User').trim().slice(0, 80);
  return base.length >= 2 ? base : 'ShreyX User';
}

export async function signInWithFirebaseGoogle(): Promise<User> {
  const result = await signInWithPopup(auth, googleAuthProvider);
  return result.user;
}

export async function signOutFirebase(): Promise<void> {
  if (auth.currentUser) {
    await firebaseSignOut(auth);
  }
}

/**
 * Cleans up the current user's Firestore profile and Firebase Auth user (best-effort)
 * and guarantees Firebase sign-out so a deleted account is never silently re-synced.
 */
export async function deleteFirebaseAccountData(): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;

  try {
    await deleteDoc(doc(db, 'users', user.uid));
  } catch {
    // Ignore if Firestore rules or offline state prevent deletion
  }

  try {
    await deleteUser(user);
  } catch {
    // If Firebase requires recent re-authentication, ensure clean sign-out so the session is terminated
    try {
      await firebaseSignOut(auth);
    } catch {
      // ignore sign-out error
    }
  }
}

/**
 * Loads the authenticated user's persistent profile from Firestore (`/users/{uid}`),
 * or creates it on first sign-in adhering strictly to `firebase-blueprint.json` constraints.
 */
export async function loadOrCreateFirestoreProfile(user: User): Promise<FirestoreUserProfile> {
  const uid = user.uid;
  const email = clampString(user.email, 254, 'user@shreyx.local').toLowerCase();
  const docPath = `users/${uid}`;
  const ref = doc(db, 'users', uid);

  const initial: FirestoreUserProfile = {
    uid,
    email,
    displayName: sanitizeDisplayName(user.displayName, email),
    bio: '',
    avatarColor: pickAvatarColor(uid),
    photoURL: clampString(user.photoURL, 512, ''),
    onboardingCompleted: false,
    roleFocus: 'software_engineering',
    defaultRunMode: 'autonomous',
    preferredTheme: 'graphite',
  };

  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const data = snap.data() as Record<string, unknown>;
      return {
        uid,
        email: clampString(data.email, 254, email),
        displayName: sanitizeDisplayName(typeof data.displayName === 'string' ? data.displayName : user.displayName, email),
        bio: clampString(data.bio, 240, ''),
        avatarColor:
          typeof data.avatarColor === 'string' && AVATAR_HEX_RE.test(data.avatarColor)
            ? data.avatarColor
            : pickAvatarColor(uid),
        photoURL: clampString(data.photoURL, 512, user.photoURL || ''),
        onboardingCompleted: Boolean(data.onboardingCompleted),
        roleFocus: VALID_ROLES.has(data.roleFocus as AccountWorkspacePreferences['roleFocus'])
          ? (data.roleFocus as AccountWorkspacePreferences['roleFocus'])
          : 'software_engineering',
        defaultRunMode: VALID_MODES.has(data.defaultRunMode as AccountWorkspacePreferences['defaultRunMode'])
          ? (data.defaultRunMode as AccountWorkspacePreferences['defaultRunMode'])
          : 'autonomous',
        preferredTheme: VALID_THEMES.has(data.preferredTheme as NonNullable<AccountWorkspacePreferences['preferredTheme']>)
          ? (data.preferredTheme as NonNullable<AccountWorkspacePreferences['preferredTheme']>)
          : 'graphite',
      };
    }

    await setDoc(ref, {
      ...initial,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    try {
      handleFirestoreError(error, OperationType.GET, docPath);
    } catch {
      // Diagnostic already logged; allow Google sign-in to proceed using server-verified session.
    }
  }

  return initial;
}

export async function saveFirestoreOnboarding(
  uid: string,
  input: {
    roleFocus?: AccountWorkspacePreferences['roleFocus'];
    defaultRunMode?: AccountWorkspacePreferences['defaultRunMode'];
    preferredTheme?: NonNullable<AccountWorkspacePreferences['preferredTheme']>;
    bio?: string;
  }
): Promise<void> {
  if (!auth.currentUser || auth.currentUser.uid !== uid) return;
  const docPath = `users/${uid}`;
  const ref = doc(db, 'users', uid);

  const patch: Record<string, unknown> = {
    onboardingCompleted: true,
    updatedAt: serverTimestamp(),
  };
  if (input.roleFocus && VALID_ROLES.has(input.roleFocus)) {
    patch.roleFocus = input.roleFocus;
  }
  if (input.defaultRunMode && VALID_MODES.has(input.defaultRunMode)) {
    patch.defaultRunMode = input.defaultRunMode;
  }
  if (input.preferredTheme && VALID_THEMES.has(input.preferredTheme)) {
    patch.preferredTheme = input.preferredTheme;
  }
  if (typeof input.bio === 'string') {
    patch.bio = clampString(input.bio, 240, '');
  }

  try {
    await updateDoc(ref, patch);
  } catch (error) {
    try {
      handleFirestoreError(error, OperationType.UPDATE, docPath);
    } catch {
      // Diagnostic logged; server session already stores onboarding preferences.
    }
  }
}

export async function saveFirestoreProfile(
  uid: string,
  input: { displayName?: string; bio?: string; avatarColor?: string }
): Promise<void> {
  if (!auth.currentUser || auth.currentUser.uid !== uid) return;
  const docPath = `users/${uid}`;
  const ref = doc(db, 'users', uid);

  const patch: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };
  if (typeof input.displayName === 'string') {
    const clean = clampString(input.displayName, 80);
    if (clean.length >= 2) patch.displayName = clean;
  }
  if (typeof input.bio === 'string') {
    patch.bio = clampString(input.bio, 240, '');
  }
  if (typeof input.avatarColor === 'string' && AVATAR_HEX_RE.test(input.avatarColor)) {
    patch.avatarColor = input.avatarColor;
  }

  try {
    await updateDoc(ref, patch);
  } catch (error) {
    try {
      handleFirestoreError(error, OperationType.UPDATE, docPath);
    } catch {
      // Diagnostic logged; server session already stores profile updates.
    }
  }
}
