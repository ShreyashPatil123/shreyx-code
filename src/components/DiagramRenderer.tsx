import React, { useEffect, useId, useRef, useState } from 'react';
import {
  Check,
  Code2,
  Copy,
  Download,
  Image as ImageIcon,
  Maximize2,
  RotateCcw,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { sanitizeSvg } from '../core/artifacts/svgSanitizer';

interface DiagramRendererProps {
  title?: string;
  kind: 'mermaid' | 'svg';
  source: string;
  caption?: string;
}

let mermaidModulePromise: Promise<typeof import('mermaid')> | null = null;
function loadMermaid() {
  if (!mermaidModulePromise) {
    mermaidModulePromise = import('mermaid');
  }
  return mermaidModulePromise;
}

// Serialize mermaid.initialize + mermaid.render calls so multiple diagrams on screen never race on global config
let mermaidRenderQueue: Promise<void> = Promise.resolve();
function enqueueMermaidRender<T>(task: () => Promise<T>): Promise<T> {
  const next = mermaidRenderQueue.then(task, task);
  mermaidRenderQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function getComputedToken(name: string, fallback: string): string {
  if (typeof window === 'undefined') return fallback;
  const val = window.getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return val || fallback;
}

function isLightHexColor(color: string): boolean {
  const lower = color.trim().toLowerCase();
  return lower === '#ffffff' || lower === '#fff' || lower.startsWith('#f') || lower.startsWith('#e');
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/**
 * Renders Mermaid or native SVG diagrams with strict XSS sanitization, interactive zoom/pan,
 * source code inspection, and SVG / PNG export.
 */
export const DiagramRenderer: React.FC<DiagramRendererProps> = ({
  title,
  kind,
  source,
  caption,
}) => {
  const uniqueId = useId().replace(/[^a-zA-Z0-9]/g, '');
  const [renderedSvg, setRenderedSvg] = useState<string>('');
  const [renderError, setRenderError] = useState<string | null>(null);
  const [showSource, setShowSource] = useState(false);
  const [copied, setCopied] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [themeRevision, setThemeRevision] = useState(0);
  const dragStartRef = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);
  const svgContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(() => {
      setThemeRevision((n) => n + 1);
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'class'],
    });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let cancelled = false;
    setRenderError(null);

    if (kind === 'svg') {
      const safe = sanitizeSvg(source);
      if (!safe) {
        setRenderedSvg('');
        setRenderError('SVG diagram could not be rendered because it did not contain a valid <svg> root.');
      } else {
        setRenderedSvg(safe);
      }
      return;
    }

    (async () => {
      try {
        const mod = await loadMermaid();
        const mermaid = mod.default;

        const svg = await enqueueMermaidRender(async () => {
          const bg = getComputedToken('--sx-panel', '#151517');
          const surface = getComputedToken('--sx-raised', '#1c1c1f');
          const canvas = getComputedToken('--sx-canvas', '#111113');
          const border = getComputedToken('--sx-border-strong', '#37373e');
          const text = getComputedToken('--sx-text-primary', '#f3f3f5');
          const muted = getComputedToken('--sx-text-secondary', '#a6a6ae');
          const accent = getComputedToken('--sx-info', '#93c5fd');
          const darkMode = !isLightHexColor(bg);

          // Native SVG <text>/<tspan> labels (htmlLabels: false) survive strict XSS SVG sanitization
          // (which strips <foreignObject>) and export cleanly to both SVG and PNG without canvas tainting.
          mermaid.initialize({
            startOnLoad: false,
            securityLevel: 'strict',
            htmlLabels: false,
            secure: ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'maxEdges', 'htmlLabels'],
            theme: 'base',
            fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
            flowchart: {
              useMaxWidth: true,
              curve: 'basis',
              nodeSpacing: 36,
              rankSpacing: 44,
              padding: 14,
            },
            er: {
              useMaxWidth: true,
              layoutDirection: 'TB',
              minEntityWidth: 110,
              entityPadding: 14,
            },
            sequence: {
              useMaxWidth: true,
              actorMargin: 45,
              boxMargin: 10,
            },
            themeVariables: {
              darkMode,
              background: bg,
              mainBkg: surface,
              primaryColor: surface,
              primaryTextColor: text,
              primaryBorderColor: border,
              secondaryColor: canvas,
              secondaryTextColor: text,
              secondaryBorderColor: border,
              tertiaryColor: surface,
              tertiaryTextColor: text,
              tertiaryBorderColor: border,
              textColor: text,
              nodeTextColor: text,
              nodeBorder: border,
              titleColor: text,
              lineColor: muted,
              defaultLinkColor: muted,
              noteBkgColor: surface,
              noteTextColor: text,
              noteBorderColor: border,
              actorBkg: surface,
              actorBorder: border,
              actorTextColor: text,
              signalColor: muted,
              signalTextColor: text,
              edgeLabelBackground: bg,
              clusterBkg: canvas,
              clusterBorder: border,
              attributeBackgroundColorOdd: surface,
              attributeBackgroundColorEven: bg,
              fontSize: '13px',
              accentColor: accent,
            },
            themeCSS: `
              text, tspan {
                fill: ${text};
                font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
              }
              .nodeLabel, .label text, .label tspan, .cluster-label text, .cluster-label tspan,
              .edgeLabel text, .edgeLabel tspan, .entityLabel, .relationshipLabel,
              text.actor, text.actor > tspan, text.messageText, .titleText {
                fill: ${text} !important;
              }
              .cluster-label text, .cluster-label tspan {
                font-weight: 600;
              }
              .edgeLabel rect {
                fill: ${bg} !important;
                opacity: 0.92;
              }
            `,
          });

          const renderId = `sx_mmd_${uniqueId}_${Date.now()}`;
          const result = await mermaid.render(renderId, source.trim());
          return result.svg;
        });

        if (cancelled) return;
        const safe = sanitizeSvg(svg);
        if (!safe) {
          setRenderError('Diagram renderer returned empty SVG.');
          setRenderedSvg('');
        } else {
          setRenderedSvg(safe);
        }
      } catch (err) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        setRenderError(msg.slice(0, 220));
        setRenderedSvg('');
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [kind, source, uniqueId, themeRevision]);

  const safeFilenameBase = (title || 'diagram')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'diagram';

  const handleExportSvg = () => {
    if (!renderedSvg) return;
    const blob = new Blob([renderedSvg], { type: 'image/svg+xml;charset=utf-8' });
    triggerDownload(blob, `${safeFilenameBase}.svg`);
  };

  const handleExportPng = () => {
    if (!renderedSvg) return;
    const svgEl = svgContainerRef.current?.querySelector('svg');
    const vb = svgEl?.viewBox?.baseVal;
    const bbox = svgEl?.getBoundingClientRect();
    const intrinsicWidth = vb && vb.width > 0 ? vb.width : bbox?.width ?? 960;
    const intrinsicHeight = vb && vb.height > 0 ? vb.height : bbox?.height ?? 560;
    const scale = 2;
    const width = Math.max(640, Math.round(intrinsicWidth * scale));
    const height = Math.max(360, Math.round(intrinsicHeight * scale));

    // Ensure explicit pixel width/height on exported SVG root so Image rasterization never clips
    let exportSvg = renderedSvg;
    if (svgEl) {
      const cloned = svgEl.cloneNode(true) as SVGSVGElement;
      cloned.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      cloned.setAttribute('width', String(Math.round(intrinsicWidth)));
      cloned.setAttribute('height', String(Math.round(intrinsicHeight)));
      exportSvg = new XMLSerializer().serializeToString(cloned);
    }

    const svgBlob = new Blob([exportSvg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = getComputedToken('--sx-panel', '#151517');
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        canvas.toBlob((pngBlob) => {
          if (pngBlob) triggerDownload(pngBlob, `${safeFilenameBase}.png`);
          URL.revokeObjectURL(url);
        }, 'image/png');
      } else {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
    };
    img.src = url;
  };

  const handleCopySource = async () => {
    try {
      await navigator.clipboard.writeText(source);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      // Clipboard unavailable
    }
  };

  const handlePointerDown: React.PointerEventHandler<HTMLDivElement> = (e) => {
    if (showSource) return;
    setDragging(true);
    dragStartRef.current = { x: e.clientX, y: e.clientY, ox: pan.x, oy: pan.y };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove: React.PointerEventHandler<HTMLDivElement> = (e) => {
    if (!dragging || !dragStartRef.current) return;
    const dx = e.clientX - dragStartRef.current.x;
    const dy = e.clientY - dragStartRef.current.y;
    setPan({ x: dragStartRef.current.ox + dx, y: dragStartRef.current.oy + dy });
  };

  const handlePointerUp: React.PointerEventHandler<HTMLDivElement> = (e) => {
    if (!dragging) return;
    setDragging(false);
    dragStartRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
  };

  const resetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  return (
    <figure
      data-testid="diagram-renderer"
      className="my-3 overflow-hidden rounded-[var(--sx-radius-lg)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)]"
    >
      {/* Diagram toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--sx-border-subtle)] bg-[var(--sx-composer)] px-3 py-1.5 text-[11.5px]">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate font-medium text-[var(--sx-text-primary)]">
            {title || (kind === 'mermaid' ? 'Architecture Diagram' : 'Visual Diagram')}
          </span>
          <span aria-hidden="true" className="text-[var(--sx-text-muted)]">·</span>
          <span className="font-mono text-[10.5px] uppercase text-[var(--sx-text-muted)]">{kind}</span>
        </div>

        <div className="flex items-center gap-1">
          {!showSource && renderedSvg && (
            <>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.15).toFixed(2))))}
                title="Zoom out"
                aria-label="Zoom out"
                className="inline-flex h-6 w-6 items-center justify-center rounded-[var(--sx-radius-xs)] text-[var(--sx-text-muted)] transition-colors hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
              >
                <ZoomOut className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <span className="min-w-[36px] text-center font-mono text-[10.5px] text-[var(--sx-text-muted)] tabular-nums">
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(4, Number((z + 0.2).toFixed(2))))}
                title="Zoom in"
                aria-label="Zoom in"
                className="inline-flex h-6 w-6 items-center justify-center rounded-[var(--sx-radius-xs)] text-[var(--sx-text-muted)] transition-colors hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
              >
                <ZoomIn className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={resetView}
                title="Reset zoom and position"
                aria-label="Reset diagram view"
                className="inline-flex h-6 w-6 items-center justify-center rounded-[var(--sx-radius-xs)] text-[var(--sx-text-muted)] transition-colors hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
              >
                <RotateCcw className="h-3 w-3" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                title={expanded ? 'Compact height' : 'Expand height'}
                aria-label={expanded ? 'Compact diagram height' : 'Expand diagram height'}
                className="inline-flex h-6 w-6 items-center justify-center rounded-[var(--sx-radius-xs)] text-[var(--sx-text-muted)] transition-colors hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
              >
                <Maximize2 className="h-3 w-3" aria-hidden="true" />
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() => setShowSource((v) => !v)}
            className={`inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-[var(--sx-radius-xs)] px-2 text-[11px] font-medium transition-colors ${
              showSource
                ? 'bg-[var(--sx-active)] text-[var(--sx-text-primary)]'
                : 'text-[var(--sx-text-muted)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]'
            }`}
          >
            <Code2 className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span>{showSource ? 'Preview' : 'Source'}</span>
          </button>

          {renderedSvg && (
            <>
              <button
                type="button"
                onClick={handleExportSvg}
                title="Export SVG"
                className="inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-[var(--sx-radius-xs)] px-1.5 text-[11px] text-[var(--sx-text-muted)] transition-colors hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
              >
                <Download className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>SVG</span>
              </button>
              <button
                type="button"
                onClick={handleExportPng}
                title="Export PNG"
                className="inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-[var(--sx-radius-xs)] px-1.5 text-[11px] text-[var(--sx-text-muted)] transition-colors hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
              >
                <ImageIcon className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>PNG</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Rendered viewport or source view */}
      {showSource ? (
        <div className="relative bg-[var(--sx-code-bg)]">
          <button
            type="button"
            onClick={() => void handleCopySource()}
            className="absolute right-2.5 top-2 inline-flex items-center gap-1 rounded-[var(--sx-radius-xs)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-2 py-0.5 text-[11px] text-[var(--sx-text-secondary)] hover:text-[var(--sx-text-primary)]"
          >
            {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
          <pre className="max-h-[360px] overflow-auto p-3.5 font-mono text-[11.5px] leading-relaxed text-[var(--sx-text-secondary)]">
            {source}
          </pre>
        </div>
      ) : renderError ? (
        <div className="space-y-2 p-3.5 text-[12px]">
          <p className="text-[var(--sx-text-secondary)]">
            Unable to render diagram preview: <span className="text-[var(--sx-danger)]">{renderError}</span>
          </p>
          <pre className="max-h-[240px] overflow-auto rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-code-bg)] p-2.5 font-mono text-[11.5px] text-[var(--sx-text-muted)]">
            {source}
          </pre>
        </div>
      ) : !renderedSvg ? (
        <div className="flex h-36 items-center justify-center text-[12px] text-[var(--sx-text-muted)]">
          Rendering diagram...
        </div>
      ) : (
        <div
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className={`overflow-hidden bg-[var(--sx-canvas)]/50 ${
            expanded ? 'h-[72vh] min-h-[480px]' : 'min-h-[260px] max-h-[540px]'
          } flex items-center justify-center p-4 select-none ${
            dragging ? 'cursor-grabbing' : 'cursor-grab'
          }`}
        >
          <div
            ref={svgContainerRef}
            style={{
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              transformOrigin: 'center center',
            }}
            className={`w-full flex items-center justify-center transition-transform duration-75 [&_svg]:h-auto [&_svg]:max-w-full ${
              expanded ? '[&_svg]:max-h-[68vh]' : '[&_svg]:max-h-[490px]'
            }`}
            // Safe: renderedSvg is always passed through sanitizeSvg() and Mermaid runs with securityLevel: 'strict'
            dangerouslySetInnerHTML={{ __html: renderedSvg }}
          />
        </div>
      )}

      {caption && (
        <figcaption className="border-t border-[var(--sx-border-subtle)] bg-[var(--sx-composer)]/60 px-3 py-1.5 text-[11.5px] text-[var(--sx-text-secondary)]">
          {caption}
        </figcaption>
      )}
    </figure>
  );
};
