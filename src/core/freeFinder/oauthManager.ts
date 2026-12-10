import crypto from 'node:crypto';
import { redactSecrets } from '../sandbox';

export interface PendingPkceSession {
  state: string;
  providerId: string;
  codeVerifier: string;
  codeChallenge: string;
  redirectUri: string;
  createdAt: number;
  expiresAt: number;
}

export interface PkceStartResult {
  providerId: string;
  authorizationUrl: string;
  callbackUrl: string;
  state: string;
  expiresAt: string;
}

export interface OpenRouterKeyExchangeResult {
  key: string;
  userId?: string;
}

const PKCE_TTL_MS = 10 * 60 * 1000; // 10 minutes

export function generatePkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = crypto.randomBytes(48).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  return { codeVerifier, codeChallenge };
}

/**
 * Resolves the canonical public callback base URL using APP_URL when set (per AI Studio
 * iframe OAuth guidelines) or falls back cleanly to localhost for local development.
 */
export function resolveOAuthBaseUrl(port = 3000): string {
  const appUrl = process.env.APP_URL?.trim();
  if (appUrl && /^https?:\/\//i.test(appUrl)) {
    return appUrl.replace(/\/$/, '');
  }
  return `http://localhost:${port}`;
}

export class FreeOAuthManager {
  private pending = new Map<string, PendingPkceSession>();

  private pruneExpired(): void {
    const now = Date.now();
    for (const [k, v] of this.pending.entries()) {
      if (v.expiresAt <= now) {
        this.pending.delete(k);
      }
    }
  }

  /**
   * Starts an official OAuth Authorization Code with PKCE (S256) flow.
   * Currently supports:
   * - OpenRouter (`https://openrouter.ai/auth` -> `POST https://openrouter.ai/api/v1/auth/keys`)
   * - Hugging Face (`https://huggingface.co/oauth/authorize` when HUGGINGFACE_OAUTH_CLIENT_ID is configured)
   */
  startPkceFlow(providerId: string, baseOrigin?: string): PkceStartResult {
    this.pruneExpired();

    const origin = (baseOrigin && /^https?:\/\//i.test(baseOrigin) ? baseOrigin : resolveOAuthBaseUrl()).replace(
      /\/$/,
      ''
    );
    const { codeVerifier, codeChallenge } = generatePkcePair();
    const state = crypto.randomBytes(24).toString('base64url');
    const now = Date.now();

    if (providerId === 'openrouter') {
      const callbackUrl = `${origin}/auth/openrouter/callback?state=${encodeURIComponent(state)}`;
      const params = new URLSearchParams({
        callback_url: callbackUrl,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
      });
      const authorizationUrl = `https://openrouter.ai/auth?${params.toString()}`;

      this.pending.set(state, {
        state,
        providerId,
        codeVerifier,
        codeChallenge,
        redirectUri: callbackUrl,
        createdAt: now,
        expiresAt: now + PKCE_TTL_MS,
      });

      return {
        providerId,
        authorizationUrl,
        callbackUrl: `${origin}/auth/openrouter/callback`,
        state,
        expiresAt: new Date(now + PKCE_TTL_MS).toISOString(),
      };
    }

    if (providerId === 'huggingface') {
      const clientId = process.env.HUGGINGFACE_OAUTH_CLIENT_ID?.trim();
      if (!clientId) {
        throw new Error(
          'Hugging Face OAuth requires HUGGINGFACE_OAUTH_CLIENT_ID on the server. Use the guided token flow instead.'
        );
      }
      const callbackUrl = `${origin}/auth/huggingface/callback`;
      const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: callbackUrl,
        response_type: 'code',
        scope: 'inference-api',
        state,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
      });
      const authorizationUrl = `https://huggingface.co/oauth/authorize?${params.toString()}`;

      this.pending.set(state, {
        state,
        providerId,
        codeVerifier,
        codeChallenge,
        redirectUri: callbackUrl,
        createdAt: now,
        expiresAt: now + PKCE_TTL_MS,
      });

      return {
        providerId,
        authorizationUrl,
        callbackUrl,
        state,
        expiresAt: new Date(now + PKCE_TTL_MS).toISOString(),
      };
    }

    throw new Error(`Provider "${providerId}" does not support automatic OAuth PKCE key provisioning.`);
  }

  /**
   * Validates state (constant-time match + single-use + TTL) and consumes the pending PKCE session.
   */
  consumeSession(state: string, expectedProviderId: string): PendingPkceSession {
    this.pruneExpired();
    if (!state || typeof state !== 'string') {
      throw new Error('Missing OAuth state parameter.');
    }

    const session = this.pending.get(state);
    if (!session) {
      throw new Error('OAuth state is invalid, expired, or already used.');
    }

    const a = Buffer.from(session.state, 'utf8');
    const b = Buffer.from(state, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw new Error('OAuth state verification failed.');
    }
    if (session.providerId !== expectedProviderId) {
      throw new Error('OAuth state does not match target provider.');
    }

    this.pending.delete(state);
    return session;
  }

  /**
   * Exchanges an OpenRouter PKCE authorization code for a user-controlled OpenRouter API key.
   */
  async exchangeOpenRouterCode(code: string, session: PendingPkceSession): Promise<OpenRouterKeyExchangeResult> {
    if (!code || typeof code !== 'string' || !code.trim()) {
      throw new Error('Missing authorization code from OpenRouter callback.');
    }

    const res = await fetch('https://openrouter.ai/api/v1/auth/keys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: code.trim(),
        code_verifier: session.codeVerifier,
        code_challenge_method: 'S256',
      }),
      signal: AbortSignal.timeout(10000),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`OpenRouter PKCE exchange failed (HTTP ${res.status}): ${redactSecrets(errText.slice(0, 200))}`);
    }

    const data = (await res.json()) as { key?: string; user_id?: string };
    if (!data.key || typeof data.key !== 'string') {
      throw new Error('OpenRouter did not return an API key during PKCE exchange.');
    }

    return {
      key: data.key.trim(),
      userId: data.user_id,
    };
  }
}
