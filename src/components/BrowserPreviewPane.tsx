import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  Camera,
  ChevronDown,
  ChevronUp,
  Globe,
  Loader2,
  Monitor,
  MoreHorizontal,
  RefreshCw,
  Smartphone,
  Square,
  Tablet,
  Terminal,
} from 'lucide-react';
import type { BrowserPreviewEvent } from '../api/ecosystemClient';
import { ActionMenu, Button, SegmentedTabs } from './ui/Controls';

interface BrowserPreviewPaneProps {
  previewState?: BrowserPreviewEvent | null;
  onStopPreview?: () => Promise<void> | void;
  onLogVerificationNote: (note: string) => void;
}

type ViewportPreset = 'desktop' | 'tablet' | 'mobile';

const VIEWPORT_WIDTHS: Record<ViewportPreset, string> = {
  desktop: '100%',
  tablet: '768px',
  mobile: '390px',
};

const BLOCKED_PORT = 3000;

/**
 * Safely converts user-entered URLs for the embedded browser preview.
 * - Blocks unsafe schemes (`javascript:`, `data:`, `vbscript:`, `file:`)
 * - Converts `http://localhost:<port>/...` or `http://127.0.0.1:<port>/...` (ports 1024..65535 except 3000)
 *   into same-origin `/api/preview-proxy/<port>/...` so dev servers render reliably inside the sandbox iframe.
 */
export function resolveSafePreviewUrl(rawInput: string): {
  ok: boolean;
  iframeSrc?: string;
  displayUrl?: string;
  error?: string;
} {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { ok: false, error: 'Enter a URL or localhost port to preview.' };
  }

  // Block dangerous URI schemes immediately
  if (/^(javascript|data|vbscript|file|blob):/i.test(trimmed)) {
    return { ok: false, error: 'Blocked unsafe URL scheme. Use http://, https://, or a relative preview path.' };
  }

  // Allow relative same-origin paths (e.g. /api/preview-proxy/5173/ or /api/health)
  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//')) {
      return { ok: false, error: 'Protocol-relative URLs are not allowed.' };
    }
    return { ok: true, iframeSrc: trimmed, displayUrl: trimmed };
  }

  // Allow shorthand `:5173` or `localhost:5173`
  let candidate = trimmed;
  if (/^:\d{4,5}(\/.*)?$/.test(candidate)) {
    candidate = `http://localhost${candidate}`;
  } else if (!/^https?:\/\//i.test(candidate)) {
    candidate = `http://${candidate}`;
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, error: 'Only http:// and https:// URLs are supported.' };
    }

    const host = parsed.hostname.toLowerCase();
    const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === '[::1]';
    if (isLoopback) {
      const portNum = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80;
      if (!Number.isInteger(portNum) || portNum < 1024 || portNum > 65535) {
        return {
          ok: false,
          error: `Localhost preview requires an unprivileged port between 1024 and 65535 (got ${portNum}).`,
        };
      }
      if (portNum === BLOCKED_PORT) {
        // Port 3000 is ShreyX Code itself; allow non-proxy direct path like /api/health if explicitly entered
        const directPath = `${parsed.pathname || '/'}${parsed.search || ''}${parsed.hash || ''}`;
        return {
          ok: true,
          iframeSrc: directPath,
          displayUrl: parsed.toString(),
        };
      }
      const subPath = parsed.pathname.startsWith('/') ? parsed.pathname : `/${parsed.pathname}`;
      const proxySrc = `/api/preview-proxy/${portNum}${subPath}${parsed.search}${parsed.hash}`;
      return {
        ok: true,
        iframeSrc: proxySrc,
        displayUrl: `http://localhost:${portNum}${subPath}${parsed.search}${parsed.hash}`,
      };
    }

    return {
      ok: true,
      iframeSrc: parsed.toString(),
      displayUrl: parsed.toString(),
    };
  } catch {
    return { ok: false, error: 'Invalid URL format. Example: http://localhost:5173 or https://example.com' };
  }
}

export const BrowserPreviewPane: React.FC<BrowserPreviewPaneProps> = ({
  previewState = null,
  onStopPreview,
  onLogVerificationNote,
}) => {
  const [urlInput, setUrlInput] = useState(
    previewState?.displayUrl || previewState?.url || ''
  );
  const [activeUrl, setActiveUrl] = useState<string | null>(
    previewState?.url || null
  );
  const [urlError, setUrlError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [viewport, setViewport] = useState<ViewportPreset>('desktop');
  const [showLogs, setShowLogs] = useState(false);
  const [stopping, setStopping] = useState(false);

  // Sync automatically whenever the agent launches or updates a managed preview server
  useEffect(() => {
    if (!previewState) return;
    if (previewState.status === 'running' && previewState.url) {
      setUrlInput(previewState.displayUrl || previewState.url);
      setActiveUrl(previewState.url);
      setUrlError(null);
      setReloadNonce((n) => n + 1);
    } else if (previewState.status === 'error' && previewState.error) {
      setUrlError(previewState.error);
    }
  }, [
    previewState?.status,
    previewState?.url,
    previewState?.displayUrl,
    previewState?.startedAt,
    previewState?.error,
  ]);

  const handleNavigate = (e: React.FormEvent) => {
    e.preventDefault();
    const resolved = resolveSafePreviewUrl(urlInput);
    if (!resolved.ok || !resolved.iframeSrc) {
      setUrlError(resolved.error || 'Unable to open URL.');
      return;
    }
    setUrlError(null);
    setUrlInput(resolved.displayUrl || urlInput.trim());
    setActiveUrl(resolved.iframeSrc);
    setReloadNonce((n) => n + 1);
  };

  const handleStop = async () => {
    if (!onStopPreview || stopping) return;
    setStopping(true);
    try {
      await onStopPreview();
    } finally {
      setStopping(false);
    }
  };

  const isManagedRunning = previewState?.status === 'running';
  const isManagedStarting = previewState?.status === 'starting';

  return (
    <div className="flex h-full flex-col bg-[var(--sx-panel)]">
      {/* Browser Bar */}
      <div className="flex items-center gap-2 border-b border-[var(--sx-border-subtle)] px-3 py-2">
        <button
          type="button"
          onClick={() => activeUrl && setReloadNonce((n) => n + 1)}
          disabled={!activeUrl}
          aria-label="Reload preview"
          title="Reload preview"
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--sx-radius-sm)] text-[var(--sx-text-muted)] transition-colors hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)] disabled:opacity-40"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        <form onSubmit={handleNavigate} className="flex min-w-0 flex-1 items-center gap-1.5">
          <div className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-2.5 focus-within:border-[var(--sx-border-strong)]">
            {isManagedStarting ? (
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--sx-accent)]" aria-hidden="true" />
            ) : isManagedRunning ? (
              <span
                className="h-2 w-2 shrink-0 rounded-full bg-[var(--sx-success)]"
                title={`Preview server running${previewState?.port ? ` on port ${previewState.port}` : ''}`}
              />
            ) : (
              <Globe className="h-3.5 w-3.5 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
            )}
            <input
              type="text"
              aria-label="Preview URL"
              placeholder="http://localhost:5173 or enter URL..."
              value={urlInput}
              onChange={(e) => {
                setUrlInput(e.target.value);
                if (urlError) setUrlError(null);
              }}
              className="min-w-0 flex-1 bg-transparent font-mono text-[11.5px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] focus:outline-none"
            />
          </div>
        </form>

        <div className="flex shrink-0 items-center gap-1.5">
          <SegmentedTabs
            ariaLabel="Browser viewport size"
            size="xs"
            value={viewport}
            onChange={setViewport}
            items={[
              { id: 'desktop', label: 'Desktop', icon: Monitor, hideLabelOnCompact: true },
              { id: 'tablet', label: 'Tablet', icon: Tablet, hideLabelOnCompact: true },
              { id: 'mobile', label: 'Mobile', icon: Smartphone, hideLabelOnCompact: true },
            ]}
          />

          <ActionMenu
            trigger={<MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />}
            triggerLabel="Browser actions"
            triggerClassName="inline-flex h-7 w-7 items-center justify-center rounded-[var(--sx-radius-sm)] text-[var(--sx-text-muted)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
            sections={[
              {
                id: 'browser-ops',
                label: 'Preview',
                items: [
                  {
                    id: 'reload',
                    label: 'Reload page',
                    icon: RefreshCw,
                    onSelect: () => activeUrl && setReloadNonce((n) => n + 1),
                  },
                  {
                    id: 'capture-note',
                    label: 'Log verification note to prompt',
                    icon: Camera,
                    onSelect: () =>
                      onLogVerificationNote(
                        `Browser preview inspected at ${urlInput || activeUrl || 'preview'} (${viewport} viewport). Please verify rendered output and fix any layout or API discrepancies.`
                      ),
                  },
                ],
              },
            ]}
          />
        </div>
      </div>

      {/* Managed Live Preview Server Status Strip */}
      {previewState && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--sx-border-subtle)] bg-[var(--sx-sidebar)] px-3 py-1.5 text-[11.5px]">
          <div className="flex min-w-0 items-center gap-2">
            {isManagedStarting ? (
              <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[var(--sx-accent)]" aria-hidden="true" />
            ) : isManagedRunning ? (
              <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--sx-success)]" />
            ) : (
              <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--sx-text-muted)]" />
            )}
            <span className="truncate font-medium text-[var(--sx-text-primary)]">
              {previewState.title || 'App Preview'}
            </span>
            {previewState.port && (
              <span className="shrink-0 font-mono text-[10.5px] text-[var(--sx-text-muted)] tabular-nums">
                :{previewState.port}
              </span>
            )}
            <span className="shrink-0 text-[10.5px] text-[var(--sx-text-muted)]">
              · {isManagedStarting ? 'Starting...' : isManagedRunning ? 'Running' : previewState.status}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {previewState.logs && previewState.logs.length > 0 && (
              <button
                type="button"
                onClick={() => setShowLogs((v) => !v)}
                className="inline-flex h-6 items-center gap-1 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-2 text-[11px] text-[var(--sx-text-secondary)] hover:text-[var(--sx-text-primary)]"
              >
                <Terminal className="h-3 w-3" aria-hidden="true" />
                <span>Logs</span>
                {showLogs ? (
                  <ChevronUp className="h-3 w-3" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-3 w-3" aria-hidden="true" />
                )}
              </button>
            )}
            {(isManagedRunning || isManagedStarting) && onStopPreview && (
              <Button
                variant="secondary"
                size="sm"
                onClick={handleStop}
                disabled={stopping}
                className="h-6 px-2 text-[11px]"
              >
                <Square className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
                <span>{stopping ? 'Stopping...' : 'Stop'}</span>
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Collapsible Server Logs Drawer */}
      {showLogs && previewState?.logs && previewState.logs.length > 0 && (
        <div className="max-h-36 overflow-auto border-b border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-3 py-2 font-mono text-[11px] leading-[1.45] text-[var(--sx-text-secondary)]">
          <pre className="whitespace-pre-wrap break-words">{previewState.logs.join('\n')}</pre>
        </div>
      )}

      {/* Inline URL Validation Error Banner */}
      {urlError && (
        <div className="flex items-center gap-2 border-b border-[var(--sx-danger)]/30 bg-[var(--sx-danger-soft)] px-3 py-2 text-[12px] text-[var(--sx-danger)]">
          <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">{urlError}</span>
        </div>
      )}

      {/* Preview Frame Container */}
      <div className="flex min-h-0 flex-1 flex-col items-center overflow-auto bg-[var(--sx-canvas)] p-3">
        {activeUrl ? (
          <div
            style={{ width: VIEWPORT_WIDTHS[viewport], maxWidth: '100%' }}
            className="flex h-full min-h-[320px] flex-col overflow-hidden rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-white"
          >
            <iframe
              key={`${activeUrl}-${reloadNonce}`}
              src={activeUrl}
              title="In-app browser preview"
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals"
              className="h-full w-full flex-1 border-0"
            />
          </div>
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center px-6 text-center">
            <div className="flex h-10 w-10 items-center justify-center rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] text-[var(--sx-text-muted)]">
              <Globe className="h-5 w-5" aria-hidden="true" />
            </div>
            <p className="mt-3 text-[13px] font-medium text-[var(--sx-text-primary)]">
              Built-in Browser Preview
            </p>
            <p className="mt-1 max-w-xs text-[12px] leading-[1.5] text-[var(--sx-text-muted)]">
              Ask ShreyX Code to run or preview your project and it will launch here automatically, or enter any local port (e.g. <span className="font-mono text-[var(--sx-text-secondary)]">localhost:5173</span>) above.
            </p>
          </div>
        )}
      </div>
    </div>
  );
};
