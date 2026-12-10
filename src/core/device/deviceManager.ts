import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CredentialStorageBackend } from '../freeFinder/vault';

export type ResourceScope = 'account' | 'device' | 'project' | 'session';

export interface DeviceIdentity {
  deviceId: string;
  deviceName: string;
  osPlatform: NodeJS.Platform;
  osArch: string;
  osRelease: string;
  osUserProfile: string;
  createdAt: string;
}

export interface DeviceSummary extends DeviceIdentity {
  credentialStorageBackend: CredentialStorageBackend;
  scopeArchitecture: {
    accountScoped: string[];
    deviceScoped: string[];
    projectScoped: string[];
    sessionScoped: string[];
  };
}

/**
 * Scope isolation helpers for CredentialVault.
 * Device-scoped secrets are keyed strictly by OS user profile, never by ShreyX account ID,
 * ensuring device connections survive ShreyX logout, account switching, and account deletion.
 */
export function getOsUserProfile(): string {
  try {
    const info = os.userInfo();
    if (info.username && info.username.trim()) {
      return info.username.trim();
    }
  } catch {
    // Container or restricted runtime fallback
  }
  return process.env.USER || process.env.USERNAME || 'local-os-user';
}

export function deviceVaultUserKey(osUserProfile = getOsUserProfile()): string {
  return `device::${osUserProfile}`;
}

export function accountVaultUserKey(accountId: string): string {
  return `account::${accountId}`;
}

export function projectVaultUserKey(projectId: string): string {
  return `project::${projectId}`;
}

export class DeviceManager {
  private identityPath: string;
  private memoryOnly: boolean;
  private cachedIdentity: DeviceIdentity | null = null;
  private osUserProfileOverride?: string;

  constructor(options?: { dataDir?: string; memoryOnly?: boolean; osUserProfile?: string }) {
    this.memoryOnly = Boolean(options?.memoryOnly);
    this.osUserProfileOverride = options?.osUserProfile;
    const dataDir = options?.dataDir ?? path.resolve(process.cwd(), 'data');
    this.identityPath = path.join(dataDir, 'device-identity.json');
  }

  getOsUserProfile(): string {
    return this.osUserProfileOverride ?? getOsUserProfile();
  }

  getIdentity(): DeviceIdentity {
    if (this.cachedIdentity) {
      return this.cachedIdentity;
    }

    const osUserProfile = this.getOsUserProfile();

    if (!this.memoryOnly && fs.existsSync(this.identityPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.identityPath, 'utf8')) as Partial<DeviceIdentity>;
        if (parsed.deviceId && parsed.createdAt) {
          this.cachedIdentity = {
            deviceId: parsed.deviceId,
            deviceName: parsed.deviceName || os.hostname() || 'ShreyX Workstation',
            osPlatform: process.platform,
            osArch: process.arch,
            osRelease: os.release(),
            osUserProfile,
            createdAt: parsed.createdAt,
          };
          return this.cachedIdentity;
        }
      } catch {
        // Regenerate identity cleanly if file is malformed
      }
    }

    const identity: DeviceIdentity = {
      deviceId: `dev_${crypto.randomBytes(8).toString('hex')}`,
      deviceName: os.hostname() || 'ShreyX Workstation',
      osPlatform: process.platform,
      osArch: process.arch,
      osRelease: os.release(),
      osUserProfile,
      createdAt: new Date().toISOString(),
    };

    if (!this.memoryOnly) {
      fs.mkdirSync(path.dirname(this.identityPath), { recursive: true });
      fs.writeFileSync(this.identityPath, JSON.stringify(identity, null, 2), { encoding: 'utf8', mode: 0o600 });
    }

    this.cachedIdentity = identity;
    return identity;
  }

  renameDevice(nextName: string): DeviceIdentity {
    const trimmed = nextName.trim();
    if (!trimmed) {
      throw new Error('Device name cannot be empty.');
    }
    const current = this.getIdentity();
    const updated: DeviceIdentity = { ...current, deviceName: trimmed.slice(0, 80) };
    this.cachedIdentity = updated;
    if (!this.memoryOnly) {
      fs.mkdirSync(path.dirname(this.identityPath), { recursive: true });
      fs.writeFileSync(this.identityPath, JSON.stringify(updated, null, 2), { encoding: 'utf8', mode: 0o600 });
    }
    return updated;
  }

  getSummary(storageBackend: CredentialStorageBackend): DeviceSummary {
    return {
      ...this.getIdentity(),
      credentialStorageBackend: storageBackend,
      scopeArchitecture: {
        accountScoped: [
          'ShreyX account identity, email & verification status',
          'ShreyX account sessions & refresh tokens',
          'Account-scoped preferences & account-scoped MCP/model credentials',
        ],
        deviceScoped: [
          'GitHub account connections & tokens (isolated by OS user profile)',
          'Device-scoped MCP server connections & local CLI credentials',
          'Installed plugins, local repositories & device runtime settings',
        ],
        projectScoped: [
          'Repository permissions, sandbox policy & workspace files',
          'Project-scoped MCP configs & environment settings',
        ],
        sessionScoped: [
          'Active conversation threads, live plans & file activity timeline',
          'Approval decisions, subagents & rollback snapshots',
        ],
      },
    };
  }
}
