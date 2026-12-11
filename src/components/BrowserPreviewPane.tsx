import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Bot,
  Camera,
  ChevronDown,
  ChevronUp,
  Globe,
  Hand,
  Loader2,
  Monitor,
  MoreHorizontal,
  RefreshCw,
  Smartphone,
  Square,
  Tablet,
  Terminal,
} from 'lucide-react';
import { api } from '../api/client';
import type { BrowserPreviewEvent } from '../api/ecosystemClient';
import { ActionMenu, Button, SegmentedTabs } from './ui/Controls';

interface BrowserPreviewPaneProps {
  sessionId?: string;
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

export function resolveSafePreviewUrl(rawInput: string): {
  ok: boolean;
  iframeSrc?: string;
  displayUrl?: string;
  isExternal?: boolean;
  error?: string;
} {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { ok: false, error: 'Enter a URL or localhost port to preview.' };
  }

  if (/^(javascript|data|vbscript|file|blob):/i.test(trimmed)) {
    return { ok: false, error: 'Blocked unsafe URL scheme. Use http://, https://, or a relative preview path.' };
  }

  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//')) {
      return { ok: false, error: 'Protocol-relative URLs are not allowed.' };
    }
    return { ok: true, iframeSrc: trimmed, displayUrl: trimmed, isExternal: false };
  }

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
        const directPath = `${parsed.pathname || '/'}${parsed.search || ''}${parsed.hash || ''}`;
        return {
          ok: true,
          iframeSrc: directPath,
          displayUrl: parsed.toString(),
          isExternal: false,
        };
      }
      const subPath = parsed.pathname.startsWith('/') ? parsed.pathname : `/${parsed.pathname}`;
      const proxySrc = `/api/preview-proxy/${portNum}${subPath}${parsed.search}${parsed.hash}`;
      return {
        ok: true,
        iframeSrc: proxySrc,
        displayUrl: `http://localhost:${portNum}${subPath}${parsed.search}${parsed.hash}`,
        isExternal: false,
      };
    }

    return {
      ok: true,
      iframeSrc: parsed.toString(),
      displayUrl: parsed.toString(),
      isExternal: true,
    };
  } catch {
    return { ok: false, error: 'Invalid URL format. Example: http://localhost:5173 or https://example.com' };
  }
}

export const BrowserPreviewPane: React.FC<BrowserPreviewPaneProps> = ({
  sessionId = 'default',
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
  const [engineMode, setEngineMode] = useState<'iframe' | 'chrome'>('iframe');
  const [controlMode, setControlMode] = useState<'manual' | 'auto'>('manual');
  const [chromeFrame, setChromeFrame] = useState<{
    alive: boolean;
    url: string;
    title: string;
    screenshotBase64: string | null;
  } | null>(null);
  const [chromeBusy, setChromeBusy] = useState(false);
  const [typeDraft, setTypeDraft] = useState('');
  const [urlError, setUrlError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [viewport, setViewport] = useState<ViewportPreset>('desktop');
  const [showLogs, setShowLogs] = useState(false);
  const [stopping, setStopping] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const lastViewportSentRef = useRef<{ w: number; h: number } | null>(null);

  const getDesiredChromeViewport = useCallback((): { width: number; height: number } => {
    const el = stageRef.current;
    const availW = el ? Math.max(360, el.clientWidth) : 1024;
    const availH = el ? Math.max(400, el.clientHeight) : 768;
    if (viewport === 'mobile') return { width: 390, height: Math.max(640, availH) };
    if (viewport === 'tablet') return { width: 768, height: Math.max(768, availH) };
    return { width: availW, height: availH };
  }, [viewport]);

  // Sync automatically whenever the agent launches or updates a managed preview server or browser automation
  useEffect(() => {
    if (!previewState) return;
    const isAgentBrowserEvt = previewState.logs?.some((l) => l.includes('[agent-browser]'));
    if (isAgentBrowserEvt) {
      setEngineMode('chrome');
      setControlMode('auto');
      if (previewState.displayUrl || previewState.url) {
        setUrlInput(previewState.displayUrl || previewState.url);
      }
      void api.getBrowserFrame(sessionId, false).then(({ frame }) => {
        setChromeFrame(frame);
        setControlMode(frame.controlMode);
        if (frame.url) setUrlInput(frame.url);
      }).catch(() => {});
      return;
    }

    if (previewState.status === 'running' && previewState.url) {
      setEngineMode('iframe');
      setUrlInput(previewState.displayUrl || previewState.url);
      setActiveUrl(previewState.url);
      setUrlError(null);
      setReloadNonce((n) => n + 1);
    } else if (previewState.status === 'error' && previewState.error) {
      setUrlError(previewState.error);
    }
  }, [
    sessionId,
    previewState?.status,
    previewState?.url,
    previewState?.displayUrl,
    previewState?.startedAt,
    previewState?.error,
    previewState?.logs?.length,
  ]);

  // Poll live frame while in agent-browser mode
  useEffect(() => {
    if (engineMode !== 'chrome') return;
    let active = true;
    const timer = setInterval(() => {
      void api
        .getBrowserFrame(sessionId, false)
        .then(({ frame }) => {
          if (!active) return;
          if (frame.alive || frame.screenshotBase64) {
            setChromeFrame(frame);
            setControlMode(frame.controlMode);
            if (frame.url && frame.controlMode === 'auto') {
              setUrlInput(frame.url);
            }
          }
        })
        .catch(() => {});
    }, 1500);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [engineMode, sessionId]);

  // Automatically match Chrome viewport to the Browser pane size or preset changes
  useEffect(() => {
    if (engineMode !== 'chrome' || !chromeFrame?.alive) return;
    let timer: number | null = null;
    const syncSize = () => {
      const target = getDesiredChromeViewport();
      const prev = lastViewportSentRef.current;
      if (prev && Math.abs(prev.w - target.width) < 24 && Math.abs(prev.h - target.height) < 24) {
        return;
      }
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        lastViewportSentRef.current = { w: target.width, h: target.height };
        void api
          .resizeBrowserViewport(sessionId, target.width, target.height)
          .then(({ frame }) => {
            if (frame.screenshotBase64) setChromeFrame(frame);
          })
          .catch(() => {});
      }, 280);
    };

    syncSize();
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === 'undefined') {
      return () => {
        if (timer !== null) window.clearTimeout(timer);
      };
    }
    const ro = new ResizeObserver(syncSize);
    ro.observe(el);
    return () => {
      ro.disconnect();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [engineMode, chromeFrame?.alive, viewport, sessionId, getDesiredChromeViewport]);

  const openInRealChrome = useCallback(
    async (targetUrl: string) => {
      setChromeBusy(true);
      setUrlError(null);
      setEngineMode('chrome');
      try {
        const vp = getDesiredChromeViewport();
        lastViewportSentRef.current = { w: vp.width, h: vp.height };
        const { frame } = await api.openBrowserUrl(sessionId, targetUrl, vp);
        setChromeFrame(frame);
        setControlMode(frame.controlMode);
        if (frame.url) setUrlInput(frame.url);
        if (frame.error && !frame.alive) setUrlError(frame.error);
      } catch (err) {
        setUrlError(err instanceof Error ? err.message : 'Unable to open URL in browser engine.');
      } finally {
        setChromeBusy(false);
      }
    },
    [sessionId, getDesiredChromeViewport]
  );

  const handleNavigate = (e: React.FormEvent) => {
    e.preventDefault();
    const resolved = resolveSafePreviewUrl(urlInput);
    if (!resolved.ok || !resolved.iframeSrc) {
      setUrlError(resolved.error || 'Unable to open URL.');
      return;
    }
    setUrlError(null);
    setUrlInput(resolved.displayUrl || urlInput.trim());

    // External sites (which block iframes via X-Frame-Options/CSP) automatically open in the real Chrome engine
    if (resolved.isExternal || engineMode === 'chrome') {
      void openInRealChrome(resolved.displayUrl || resolved.iframeSrc);
      return;
    }

    setEngineMode('iframe');
    setActiveUrl(resolved.iframeSrc);
    setReloadNonce((n) => n + 1);
  };

  const handleChromeAction = async (
    action: 'click_xy' | 'scroll' | 'type' | 'press' | 'back' | 'reload',
    extra?: { x?: number; y?: number; deltaY?: number; text?: string; key?: string }
  ) => {
    setChromeBusy(true);
    setControlMode('manual');
    try {
      const { frame } = await api.interactBrowser({ sessionId, action, ...extra });
      setChromeFrame(frame);
      if (frame.url) setUrlInput(frame.url);
    } catch (err) {
      setUrlError(err instanceof Error ? err.message : 'Browser action failed.');
    } finally {
      setChromeBusy(false);
    }
  };

  const handleStageClick = (e: React.MouseEvent<HTMLImageElement>) => {
    if (chromeBusy) return;
    const img = e.currentTarget;
    const rect = img.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const naturalW = img.naturalWidth || 1280;
    const naturalH = img.naturalHeight || 720;
    const x = Math.round(((e.clientX - rect.left) / rect.width) * naturalW);
    const y = Math.round(((e.clientY - rect.top) / rect.height) * naturalH);
    void handleChromeAction('click_xy', { x, y });
  };

  const handleTakeOver = async () => {
    const next = controlMode === 'auto' ? 'manual' : 'auto';
    setControlMode(next);
    await api.setBrowserControlMode(sessionId, next).catch(() => {});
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
      <div className="flex items-center gap-1.5 border-b border-[var(--sx-border-subtle)] px-3 py-2">
        {engineMode === 'chrome' && (
          <button
            type="button"
            onClick={() => void handleChromeAction('back')}
            disabled={chromeBusy}
            aria-label="Back"
            title="Back"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--sx-radius-sm)] text-[var(--sx-text-muted)] transition-colors hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)] disabled:opacity-40"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}

        <button
          type="button"
          onClick={() => {
            if (engineMode === 'chrome') {
              void handleChromeAction('reload');
            } else if (activeUrl) {
              setReloadNonce((n) => n + 1);
            }
          }}
          disabled={engineMode === 'chrome' ? chromeBusy : !activeUrl}
          aria-label="Reload preview"
          title="Reload preview"
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--sx-radius-sm)] text-[var(--sx-text-muted)] transition-colors hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)] disabled:opacity-40"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${chromeBusy ? 'animate-spin' : ''}`} aria-hidden="true" />
        </button>

        <form onSubmit={handleNavigate} className="flex min-w-0 flex-1 items-center gap-1.5">
          <div className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-2.5 focus-within:border-[var(--sx-border-strong)]">
            {isManagedStarting || chromeBusy ? (
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--sx-accent)]" aria-hidden="true" />
            ) : isManagedRunning || chromeFrame?.alive ? (
              <span
                className="h-2 w-2 shrink-0 rounded-full bg-[var(--sx-success)]"
                title={engineMode === 'chrome' ? 'Real Chrome engine active' : `Preview server running${previewState?.port ? ` on port ${previewState.port}` : ''}`}
              />
            ) : (
              <Globe className="h-3.5 w-3.5 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
            )}
            <input
              type="text"
              aria-label="Preview URL"
              placeholder="Enter any URL (https://...) or localhost:5173"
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
          {engineMode === 'chrome' && (
            <button
              type="button"
              onClick={() => void handleTakeOver()}
              title={controlMode === 'auto' ? 'Click to take manual control' : 'Manual control active'}
              className={`inline-flex h-7 items-center gap-1 rounded-[var(--sx-radius-sm)] border px-2 text-[11px] font-medium transition-colors ${
                controlMode === 'auto'
                  ? 'border-[var(--sx-border-strong)] bg-[var(--sx-hover)] text-[var(--sx-text-primary)]'
                  : 'border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] text-[var(--sx-text-secondary)] hover:text-[var(--sx-text-primary)]'
              }`}
            >
              {controlMode === 'auto' ? (
                <>
                  <Bot className="h-3 w-3 text-[var(--sx-accent)]" aria-hidden="true" />
                  <span>Take Over</span>
                </>
              ) : (
                <>
                  <Hand className="h-3 w-3" aria-hidden="true" />
                  <span>Manual</span>
                </>
              )}
            </button>
          )}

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
                label: 'Preview & Engine',
                items: [
                  {
                    id: 'open-chrome',
                    label: 'Open current URL in Chrome engine',
                    icon: Globe,
                    onSelect: () => {
                      if (urlInput.trim()) void openInRealChrome(urlInput.trim());
                    },
                  },
                  {
                    id: 'reload',
                    label: 'Reload page',
                    icon: RefreshCw,
                    onSelect: () => {
                      if (engineMode === 'chrome') void handleChromeAction('reload');
                      else if (activeUrl) setReloadNonce((n) => n + 1);
                    },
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

      {/* Quick Type / Scroll Strip when in Chrome Engine */}
      {engineMode === 'chrome' && chromeFrame?.alive && (
        <div className="flex items-center gap-1.5 border-b border-[var(--sx-border-subtle)] bg-[var(--sx-sidebar)] px-3 py-1.5 text-[11px]">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!typeDraft) return;
              const txt = typeDraft;
              setTypeDraft('');
              void handleChromeAction('type', { text: txt });
            }}
            className="flex min-w-0 flex-1 items-center gap-1.5"
          >
            <input
              type="text"
              value={typeDraft}
              onChange={(e) => setTypeDraft(e.target.value)}
              placeholder="Type into focused page field & press Enter..."
              className="h-6 min-w-0 flex-1 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-2 text-[11px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] focus:outline-none"
            />
          </form>
          <button
            type="button"
            onClick={() => void handleChromeAction('press', { key: 'Enter' })}
            className="rounded border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-2 py-0.5 text-[var(--sx-text-secondary)] hover:text-[var(--sx-text-primary)]"
          >
            Enter
          </button>
          <button
            type="button"
            onClick={() => void handleChromeAction('scroll', { deltaY: -400 })}
            className="rounded border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-1.5 py-0.5 text-[var(--sx-text-secondary)] hover:text-[var(--sx-text-primary)]"
            title="Scroll up"
          >
            ↑
          </button>
          <button
            type="button"
            onClick={() => void handleChromeAction('scroll', { deltaY: 400 })}
            className="rounded border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-1.5 py-0.5 text-[var(--sx-text-secondary)] hover:text-[var(--sx-text-primary)]"
            title="Scroll down"
          >
            ↓
          </button>
        </div>
      )}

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

      {/* Preview Frame Container (fills 100% of pane in Desktop mode) */}
      <div
        ref={stageRef}
        className={`flex min-h-0 flex-1 flex-col items-center overflow-hidden bg-[var(--sx-canvas)] ${
          viewport === 'desktop' ? 'p-0' : 'p-3 overflow-auto'
        }`}
      >
        {engineMode === 'chrome' && chromeFrame?.screenshotBase64 ? (
          <div
            style={{ width: VIEWPORT_WIDTHS[viewport], maxWidth: '100%' }}
            className={`flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-[var(--sx-surface)] ${
              viewport === 'desktop'
                ? ''
                : 'rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)]'
            }`}
          >
            <img
              src={chromeFrame.screenshotBase64}
              alt={chromeFrame.title || 'Live browser viewport'}
              onClick={handleStageClick}
              className="h-full w-full cursor-pointer object-fill select-none"
              title="Click anywhere on the page to interact manually"
            />
          </div>
        ) : activeUrl ? (
          <div
            style={{ width: VIEWPORT_WIDTHS[viewport], maxWidth: '100%' }}
            className={`flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-white ${
              viewport === 'desktop'
                ? ''
                : 'rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)]'
            }`}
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
              Built-in Browser &amp; Automation
            </p>
            <p className="mt-1 max-w-xs text-[12px] leading-[1.5] text-[var(--sx-text-muted)]">
              Enter any website (<span className="font-mono text-[var(--sx-text-secondary)]">https://...</span>) or local port (<span className="font-mono text-[var(--sx-text-secondary)]">localhost:5173</span>) to browse manually, or ask the chat agent to open &amp; test an app automatically.
            </p>
          </div>
        )}
      </div>
    </div>
  );
};
