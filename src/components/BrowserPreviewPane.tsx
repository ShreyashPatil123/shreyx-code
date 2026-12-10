import React, { useState } from 'react';
import {
  Camera,
  Globe,
  Monitor,
  MoreHorizontal,
  RefreshCw,
  Smartphone,
  Tablet,
} from 'lucide-react';
import { ActionMenu, SegmentedTabs } from './ui/Controls';

interface BrowserPreviewPaneProps {
  onLogVerificationNote: (note: string) => void;
}

type ViewportPreset = 'desktop' | 'tablet' | 'mobile';

const VIEWPORT_WIDTHS: Record<ViewportPreset, string> = {
  desktop: '100%',
  tablet: '768px',
  mobile: '390px',
};

export const BrowserPreviewPane: React.FC<BrowserPreviewPaneProps> = ({
  onLogVerificationNote,
}) => {
  const defaultUrl =
    typeof window !== 'undefined' ? `${window.location.origin}/api/health` : 'http://localhost:3000/api/health';
  const [urlInput, setUrlInput] = useState(defaultUrl);
  const [activeUrl, setActiveUrl] = useState(defaultUrl);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [viewport, setViewport] = useState<ViewportPreset>('desktop');

  const handleNavigate = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = urlInput.trim();
    if (!trimmed) return;
    const normalized =
      trimmed.startsWith('http://') || trimmed.startsWith('https://') || trimmed.startsWith('/')
        ? trimmed
        : `http://${trimmed}`;
    setUrlInput(normalized);
    setActiveUrl(normalized);
    setReloadNonce((n) => n + 1);
  };

  return (
    <div className="flex h-full flex-col bg-[var(--sx-panel)]">
      {/* Browser Bar */}
      <div className="flex items-center gap-2 border-b border-[var(--sx-border-subtle)] px-3 py-2">
        <form onSubmit={handleNavigate} className="flex min-w-0 flex-1 items-center gap-1.5">
          <div className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-2.5">
            <Globe className="h-3.5 w-3.5 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
            <input
              type="text"
              aria-label="Preview URL"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              className="min-w-0 flex-1 bg-transparent font-mono text-[11.5px] text-[var(--sx-text-primary)] focus:outline-none"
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
                    onSelect: () => setReloadNonce((n) => n + 1),
                  },
                  {
                    id: 'capture-note',
                    label: 'Log verification note to prompt',
                    icon: Camera,
                    onSelect: () =>
                      onLogVerificationNote(
                        `Browser preview inspected at ${activeUrl} (${viewport} viewport). Please verify rendered output and fix any layout or API discrepancies.`
                      ),
                  },
                ],
              },
            ]}
          />
        </div>
      </div>

      {/* Preview Frame Container */}
      <div className="flex min-h-0 flex-1 flex-col items-center overflow-auto bg-[var(--sx-canvas)] p-3">
        <div
          style={{ width: VIEWPORT_WIDTHS[viewport], maxWidth: '100%' }}
          className="flex h-full min-h-[320px] flex-col overflow-hidden rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-white"
        >
          <iframe
            key={`${activeUrl}-${reloadNonce}`}
            src={activeUrl}
            title="In-app browser preview"
            sandbox="allow-scripts allow-same-origin allow-forms"
            className="h-full w-full flex-1 border-0"
          />
        </div>
      </div>
    </div>
  );
};
