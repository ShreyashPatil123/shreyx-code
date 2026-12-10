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

function getComputedToken(name: string, fallback: string): string {
  if (typeof window === 'undefined') return fallback;
  const val = window.getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return val || fallback;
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
  const dragStartRef = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);
  const svgContainerRef = useRef<HTMLDivElement>(null);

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
        const bg = getComputedToken('--sx-panel', '#1a1a1d');
        const surface = getComputedToken('--sx-raised', '#222226');
        const border = getComputedToken('--sx-border-strong', '#3d3d42');
        const text = getComputedToken('--sx-text-primary', '#ececef');
        const muted = getComputedToken('--sx-text-secondary', '#a1a1aa');
        const accent = getComputedToken('--sx-info', '#60a5fa');

        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme: 'base',
          fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, sans-serif',
          themeVariables: {
            darkMode: bg.toLowerCase() !== '#ffffff' && !bg.toLowerCase().startsWith('#f'),
            background: bg,
            primaryColor: surface,
            primaryTextColor: text,
            primaryBorderColor: border,
            lineColor: muted,
            secondaryColor: bg,
            tertiaryColor: surface,
            noteBkgColor: surface,
            noteTextColor: text,
            noteBorderColor: border,
            actorBkg: surface,
            actorBorder: border,
            actorTextColor: text,
            signalColor: muted,
            signalTextColor: text,
            edgeLabelBackground: bg,
            clusterBkg: bg,
            clusterBorder: border,
            accentColor: accent,
          },
        });

        const renderId = `sx_mmd_${uniqueId}_${Date.now()}`;
        const { svg } = await mermaid.render(renderId, source.trim());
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
  }, [kind, source, uniqueId]);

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
    const bbox = svgEl?.getBoundingClientRect();
    const width = Math.max(640, Math.round((bbox?.width ?? 800) * 2));
    const height = Math.max(360, Math.round((bbox?.height ?? 480) * 2));

    const svgBlob = new Blob([renderedSvg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = getComputedToken('--sx-panel', '#1a1a1d');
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
                onClick={() => setZoom((z) => Math.min(2.5, Number((z + 0.15).toFixed(2))))}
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
            expanded ? 'h-[460px]' : 'min-h-[180px] max-h-[340px]'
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
            className="transition-transform duration-75 [&_svg]:max-h-[300px] [&_svg]:max-w-full"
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
