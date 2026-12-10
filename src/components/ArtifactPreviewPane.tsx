import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Download,
  ExternalLink,
  FileDown,
  History,
  ListTree,
  Maximize2,
  MessageSquarePlus,
  Minimize2,
  Play,
  RefreshCw,
  Send,
  Sparkles,
  X,
  XCircle,
} from 'lucide-react';
import type {
  ArtifactComment,
  ArtifactRecord,
  ArtifactReviewAction,
  ArtifactVersion,
} from '../core/types';
import {
  ARTIFACT_STATUS_LABELS,
  ARTIFACT_TYPE_LABELS,
  extractArtifactOutline,
  slugifySectionHeading,
} from '../core/artifacts/svgSanitizer';
import { parseInlineTokens, parseMarkdownBlocks } from '../utils/antigravityTimeline';
import { DiagramRenderer } from './DiagramRenderer';

interface ArtifactPreviewPaneProps {
  artifacts: ArtifactRecord[];
  openTabIds: string[];
  activeArtifactId: string | null;
  isMaximized: boolean;
  onSelectArtifact: (artifactId: string) => void;
  onCloseTab: (artifactId: string) => void;
  onToggleMaximize: () => void;
  onClosePane: () => void;
  onAddComment: (
    artifactId: string,
    sectionId: string,
    sectionTitle: string,
    content: string
  ) => Promise<void>;
  onResolveComment: (artifactId: string, commentId: string, resolved: boolean) => Promise<void>;
  onReviewArtifact: (
    artifactId: string,
    action: ArtifactReviewAction,
    feedback?: string
  ) => Promise<void>;
  onExportArtifact: (artifactId: string, relativePath: string) => Promise<{ path: string }>;
  onLoadVersions: (artifactId: string) => Promise<ArtifactVersion[]>;
}

const InlineFormattedText: React.FC<{ text: string }> = ({ text }) => {
  const tokens = parseInlineTokens(text);
  return (
    <>
      {tokens.map((tok, i) => {
        if (tok.type === 'code') {
          return (
            <code
              key={i}
              className="rounded-[4px] border border-[var(--sx-border-subtle)] bg-[var(--sx-code-bg)] px-1 py-0.5 font-mono text-[11.5px] text-[var(--sx-text-primary)]"
            >
              {tok.value}
            </code>
          );
        }
        if (tok.type === 'bold') {
          return (
            <strong key={i} className="font-semibold text-[var(--sx-text-primary)]">
              {tok.value}
            </strong>
          );
        }
        if (tok.type === 'italic') {
          return (
            <em key={i} className="italic">
              {tok.value}
            </em>
          );
        }
        if (tok.type === 'strike') {
          return (
            <del key={i} className="line-through opacity-75">
              {tok.value}
            </del>
          );
        }
        if (tok.type === 'link') {
          const safeHref = /^https?:\/\//i.test(tok.href) ? tok.href : undefined;
          return safeHref ? (
            <a
              key={i}
              href={safeHref}
              target="_blank"
              rel="noopener noreferrer"
              className="underline decoration-[var(--sx-border-strong)] underline-offset-2 hover:text-[var(--sx-text-primary)]"
            >
              {tok.label}
            </a>
          ) : (
            <span key={i}>{tok.label}</span>
          );
        }
        return <React.Fragment key={i}>{tok.value}</React.Fragment>;
      })}
    </>
  );
};

/**
 * Interactive side-by-side Artifact Preview & Review Panel inspired by Antigravity.
 * Supports multi-artifact tabs, version history, clickable section outline, rendered Mermaid/SVG
 * diagrams, highlighted "In Simple Words" callout, section-anchored inline comments, explicit
 * export to workspace, and Plan Approval / Request Changes / Proceed actions.
 */
export const ArtifactPreviewPane: React.FC<ArtifactPreviewPaneProps> = ({
  artifacts,
  openTabIds,
  activeArtifactId,
  isMaximized,
  onSelectArtifact,
  onCloseTab,
  onToggleMaximize,
  onClosePane,
  onAddComment,
  onResolveComment,
  onReviewArtifact,
  onExportArtifact,
  onLoadVersions,
}) => {
  const [showOutline, setShowOutline] = useState(true);
  const [commentTarget, setCommentTarget] = useState<{ sectionId: string; sectionTitle: string } | null>(null);
  const [commentDraft, setCommentDraft] = useState('');
  const [submittingComment, setSubmittingComment] = useState(false);

  const [reviewActionBusy, setReviewActionBusy] = useState<ArtifactReviewAction | null>(null);
  const [showChangesModal, setShowChangesModal] = useState(false);
  const [changesNote, setChangesNote] = useState('');

  const [showExportBox, setShowExportBox] = useState(false);
  const [exportPath, setExportPath] = useState('');
  const [exportBusy, setExportBusy] = useState(false);
  const [exportNotice, setExportNotice] = useState<string | null>(null);

  const [versions, setVersions] = useState<ArtifactVersion[]>([]);
  const [selectedVersionNum, setSelectedVersionNum] = useState<number | null>(null);
  const [showVersionMenu, setShowVersionMenu] = useState(false);

  const scrollContainerRef = useRef<HTMLDivElement>(null);

  const tabArtifacts = useMemo(() => {
    const byId = new Map(artifacts.map((a) => [a.id, a]));
    const resolved = openTabIds.map((id) => byId.get(id)).filter((a): a is ArtifactRecord => Boolean(a));
    if (resolved.length === 0 && artifacts.length > 0) {
      return [artifacts[0]];
    }
    return resolved;
  }, [artifacts, openTabIds]);

  const activeArtifact = useMemo(() => {
    if (activeArtifactId) {
      const exact = artifacts.find((a) => a.id === activeArtifactId);
      if (exact) return exact;
    }
    return tabArtifacts[0] ?? artifacts[0] ?? null;
  }, [artifacts, tabArtifacts, activeArtifactId]);

  useEffect(() => {
    setSelectedVersionNum(null);
    setVersions([]);
    setShowVersionMenu(false);
    setCommentTarget(null);
    setExportNotice(null);
    setShowExportBox(false);
    if (activeArtifact) {
      const slug = slugifySectionHeading(activeArtifact.title);
      setExportPath(`docs/${slug}.md`);
    }
  }, [activeArtifact?.id]);

  const displayedContent = useMemo(() => {
    if (!activeArtifact) return null;
    if (selectedVersionNum !== null && selectedVersionNum !== activeArtifact.version) {
      const v = versions.find((item) => item.version === selectedVersionNum);
      if (v) {
        return {
          title: v.title,
          summary: v.summary,
          contentMarkdown: v.contentMarkdown,
          simpleExplanation: v.simpleExplanation,
          diagrams: v.diagrams,
          citations: v.citations,
          version: v.version,
          isHistorical: true,
        };
      }
    }
    return {
      title: activeArtifact.title,
      summary: activeArtifact.summary,
      contentMarkdown: activeArtifact.contentMarkdown,
      simpleExplanation: activeArtifact.simpleExplanation,
      diagrams: activeArtifact.diagrams,
      citations: activeArtifact.citations,
      version: activeArtifact.version,
      isHistorical: false,
    };
  }, [activeArtifact, selectedVersionNum, versions]);

  const outline = useMemo(
    () => (displayedContent ? extractArtifactOutline(displayedContent.contentMarkdown) : []),
    [displayedContent]
  );

  const blocks = useMemo(
    () => (displayedContent ? parseMarkdownBlocks(displayedContent.contentMarkdown) : []),
    [displayedContent]
  );

  const commentsBySection = useMemo(() => {
    const map = new Map<string, ArtifactComment[]>();
    if (!activeArtifact) return map;
    for (const c of activeArtifact.comments) {
      const list = map.get(c.sectionId) ?? [];
      list.push(c);
      map.set(c.sectionId, list);
    }
    return map;
  }, [activeArtifact]);

  if (!activeArtifact || !displayedContent) {
    return (
      <div className="flex h-full flex-col items-center justify-center p-8 text-center">
        <p className="text-[13px] font-medium text-[var(--sx-text-primary)]">No artifacts in this session yet</p>
        <p className="mt-1 max-w-xs text-[12px] text-[var(--sx-text-muted)]">
          Proposals, architecture plans, diagrams, research reports, and walkthroughs created by the agent appear here for side-by-side review.
        </p>
      </div>
    );
  }

  const unresolvedComments = activeArtifact.comments.filter((c) => !c.resolved);
  const typeLabel = ARTIFACT_TYPE_LABELS[activeArtifact.type] ?? activeArtifact.type;
  const statusLabel = ARTIFACT_STATUS_LABELS[activeArtifact.status] ?? activeArtifact.status;

  const scrollToSection = (sectionId: string) => {
    const el = scrollContainerRef.current?.querySelector(`[data-section-id="${CSS.escape(sectionId)}"]`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const handleToggleVersions = async () => {
    const next = !showVersionMenu;
    setShowVersionMenu(next);
    if (next && versions.length === 0) {
      try {
        const list = await onLoadVersions(activeArtifact.id);
        setVersions(list);
      } catch {
        // Ignore
      }
    }
  };

  const handleSubmitComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!commentTarget || !commentDraft.trim() || submittingComment) return;
    setSubmittingComment(true);
    try {
      await onAddComment(
        activeArtifact.id,
        commentTarget.sectionId,
        commentTarget.sectionTitle,
        commentDraft.trim()
      );
      setCommentDraft('');
      setCommentTarget(null);
    } finally {
      setSubmittingComment(false);
    }
  };

  const handleReview = async (action: ArtifactReviewAction, feedback?: string) => {
    if (reviewActionBusy) return;
    setReviewActionBusy(action);
    try {
      await onReviewArtifact(activeArtifact.id, action, feedback);
      if (action === 'request_changes') {
        setShowChangesModal(false);
        setChangesNote('');
      }
    } finally {
      setReviewActionBusy(null);
    }
  };

  const handleExport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!exportPath.trim() || exportBusy) return;
    setExportBusy(true);
    setExportNotice(null);
    try {
      const res = await onExportArtifact(activeArtifact.id, exportPath.trim());
      setExportNotice(`Exported to ${res.path}`);
      setShowExportBox(false);
    } catch (err) {
      setExportNotice(err instanceof Error ? err.message : 'Export failed');
    } finally {
      setExportBusy(false);
    }
  };

  const handleDownloadMarkdown = () => {
    const blob = new Blob([displayedContent.contentMarkdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${slugifySectionHeading(displayedContent.title)}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  // Track duplicate heading IDs identically to extractArtifactOutline
  const seenHeadingIds = new Map<string, number>();

  return (
    <div
      data-testid="artifact-preview-pane"
      className="flex h-full min-h-0 flex-col bg-[var(--sx-canvas)] text-[var(--sx-text-primary)]"
    >
      {/* Multi-Artifact Tab Bar + Window Controls */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-2 py-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto" role="tablist" aria-label="Open artifacts">
          {tabArtifacts.map((tab) => {
            const active = tab.id === activeArtifact.id;
            const openCount = tab.comments.filter((c) => !c.resolved).length;
            return (
              <div
                key={tab.id}
                role="tab"
                aria-selected={active}
                className={`group flex max-w-[200px] shrink-0 items-center gap-1.5 rounded-[var(--sx-radius-sm)] border px-2.5 py-1 text-[11.5px] transition-colors ${
                  active
                    ? 'border-[var(--sx-border-strong)] bg-[var(--sx-active)] font-medium text-[var(--sx-text-primary)]'
                    : 'border-transparent text-[var(--sx-text-muted)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectArtifact(tab.id)}
                  className="min-w-0 truncate text-left"
                >
                  {tab.title}
                </button>
                {openCount > 0 && (
                  <span className="font-mono text-[10px] text-[var(--sx-text-muted)] tabular-nums">
                    ({openCount})
                  </span>
                )}
                {tabArtifacts.length > 1 && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCloseTab(tab.id);
                    }}
                    aria-label={`Close ${tab.title}`}
                    className="ml-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[var(--sx-text-muted)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                )}
              </div>
            );
          })}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => setShowOutline((v) => !v)}
            title={showOutline ? 'Hide section outline' : 'Show section outline'}
            aria-label="Toggle section outline"
            className={`inline-flex h-7 w-7 items-center justify-center rounded-[var(--sx-radius-xs)] transition-colors ${
              showOutline
                ? 'bg-[var(--sx-active)] text-[var(--sx-text-primary)]'
                : 'text-[var(--sx-text-muted)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]'
            }`}
          >
            <ListTree className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() => void handleToggleVersions()}
            title="Version history"
            aria-label="Version history"
            className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-[var(--sx-radius-xs)] px-2 font-mono text-[11px] text-[var(--sx-text-secondary)] transition-colors hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)] tabular-nums"
          >
            <History className="h-3.5 w-3.5" aria-hidden="true" />
            <span>v{displayedContent.version}</span>
          </button>

          <button
            type="button"
            onClick={handleDownloadMarkdown}
            title="Download Markdown"
            aria-label="Download Markdown"
            className="inline-flex h-7 w-7 items-center justify-center rounded-[var(--sx-radius-xs)] text-[var(--sx-text-muted)] transition-colors hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() => setShowExportBox((v) => !v)}
            title="Export to project directory"
            aria-label="Export to project directory"
            className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-[var(--sx-radius-xs)] px-2 text-[11.5px] font-medium text-[var(--sx-text-secondary)] transition-colors hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
          >
            <FileDown className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden xl:inline">Export</span>
          </button>

          <button
            type="button"
            onClick={onToggleMaximize}
            title={isMaximized ? 'Restore split view' : 'Maximize preview'}
            aria-label={isMaximized ? 'Restore split view' : 'Maximize preview'}
            className="inline-flex h-7 w-7 items-center justify-center rounded-[var(--sx-radius-xs)] text-[var(--sx-text-muted)] transition-colors hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
          >
            {isMaximized ? (
              <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            onClick={onClosePane}
            title="Close preview panel"
            aria-label="Close preview panel"
            className="inline-flex h-7 w-7 items-center justify-center rounded-[var(--sx-radius-xs)] text-[var(--sx-text-muted)] transition-colors hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Optional Version Switcher Strip */}
      {showVersionMenu && (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--sx-border-subtle)] bg-[var(--sx-composer)] px-3.5 py-2 text-[11.5px]">
          <span className="text-[var(--sx-text-muted)]">Versions:</span>
          {versions.length === 0 ? (
            <span className="text-[var(--sx-text-secondary)]">v{activeArtifact.version} (current)</span>
          ) : (
            versions.map((v) => {
              const isSelected = (selectedVersionNum ?? activeArtifact.version) === v.version;
              return (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => setSelectedVersionNum(v.version === activeArtifact.version ? null : v.version)}
                  className={`rounded-[var(--sx-radius-xs)] px-2 py-0.5 font-mono text-[11px] tabular-nums transition-colors ${
                    isSelected
                      ? 'bg-[var(--sx-accent)] font-semibold text-[var(--sx-accent-ink)]'
                      : 'border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] text-[var(--sx-text-secondary)] hover:text-[var(--sx-text-primary)]'
                  }`}
                >
                  v{v.version}
                  {v.version === activeArtifact.version ? ' (latest)' : ''}
                </button>
              );
            })
          )}
        </div>
      )}

      {/* Optional Explicit Export to Project Form */}
      {showExportBox && (
        <form
          onSubmit={(e) => void handleExport(e)}
          className="flex flex-wrap items-center gap-2 border-b border-[var(--sx-border-subtle)] bg-[var(--sx-composer)] px-3.5 py-2 text-[12px]"
        >
          <label htmlFor="artifact-export-path" className="text-[11.5px] text-[var(--sx-text-secondary)]">
            Save inside project:
          </label>
          <input
            id="artifact-export-path"
            type="text"
            value={exportPath}
            onChange={(e) => setExportPath(e.target.value)}
            placeholder="docs/implementation-plan.md"
            className="min-w-[180px] flex-1 rounded-[var(--sx-radius-xs)] border border-[var(--sx-border-strong)] bg-[var(--sx-canvas)] px-2.5 py-1 font-mono text-[11.5px] text-[var(--sx-text-primary)] focus:outline-none"
          />
          <button
            type="submit"
            disabled={exportBusy || !exportPath.trim()}
            className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-[var(--sx-radius-sm)] bg-[var(--sx-accent)] px-2.5 text-[11.5px] font-semibold text-[var(--sx-accent-ink)] disabled:opacity-50"
          >
            {exportBusy ? 'Exporting...' : 'Save copy'}
          </button>
          <button
            type="button"
            onClick={() => setShowExportBox(false)}
            className="inline-flex h-7 items-center px-2 text-[11.5px] text-[var(--sx-text-muted)] hover:text-[var(--sx-text-primary)]"
          >
            Cancel
          </button>
        </form>
      )}

      {exportNotice && (
        <div className="flex items-center justify-between border-b border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-3.5 py-1.5 text-[11.5px] text-[var(--sx-text-secondary)]">
          <span>{exportNotice}</span>
          <button
            type="button"
            onClick={() => setExportNotice(null)}
            className="text-[var(--sx-text-muted)] hover:text-[var(--sx-text-primary)]"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Main Split: Clickable Section Outline + Rich Document Body */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {showOutline && outline.length > 0 && (
          <aside
            aria-label="Document outline"
            className="hidden w-48 shrink-0 overflow-y-auto border-r border-[var(--sx-border-subtle)] bg-[var(--sx-panel)]/50 p-3 md:block"
          >
            <div className="mb-2 text-[11px] font-medium text-[var(--sx-text-muted)]">Contents</div>
            <nav className="space-y-0.5">
              {outline.map((item) => {
                const count = (commentsBySection.get(item.id) ?? []).filter((c) => !c.resolved).length;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => scrollToSection(item.id)}
                    className={`flex w-full items-center justify-between gap-1.5 rounded-[var(--sx-radius-xs)] px-2 py-1 text-left text-[11.5px] text-[var(--sx-text-secondary)] transition-colors hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)] ${
                      item.level === 3 ? 'pl-4 text-[11px]' : ''
                    }`}
                  >
                    <span className="truncate">{item.title}</span>
                    {count > 0 && (
                      <span className="font-mono text-[10px] text-[var(--sx-text-muted)] tabular-nums">
                        {count}
                      </span>
                    )}
                  </button>
                );
              })}
              {displayedContent.diagrams.length > 0 && (
                <button
                  type="button"
                  onClick={() => scrollToSection('artifact-diagrams')}
                  className="flex w-full items-center justify-between rounded-[var(--sx-radius-xs)] px-2 py-1 text-left text-[11.5px] text-[var(--sx-text-secondary)] transition-colors hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
                >
                  <span className="truncate">Diagrams</span>
                  <span className="font-mono text-[10px] text-[var(--sx-text-muted)] tabular-nums">
                    {displayedContent.diagrams.length}
                  </span>
                </button>
              )}
              {displayedContent.citations.length > 0 && (
                <button
                  type="button"
                  onClick={() => scrollToSection('artifact-sources')}
                  className="flex w-full items-center justify-between rounded-[var(--sx-radius-xs)] px-2 py-1 text-left text-[11.5px] text-[var(--sx-text-secondary)] transition-colors hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
                >
                  <span className="truncate">Sources</span>
                  <span className="font-mono text-[10px] text-[var(--sx-text-muted)] tabular-nums">
                    {displayedContent.citations.length}
                  </span>
                </button>
              )}
            </nav>
          </aside>
        )}

        {/* Document Viewport */}
        <div ref={scrollContainerRef} className="min-w-0 flex-1 overflow-y-auto px-5 py-4">
          {/* Artifact Metadata Header */}
          <header className="mb-4 border-b border-[var(--sx-border-subtle)] pb-3.5">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-[var(--sx-text-muted)]">
              <span>{typeLabel}</span>
              <span aria-hidden="true">·</span>
              <span className="font-medium text-[var(--sx-text-primary)]">{statusLabel}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">v{displayedContent.version}</span>
              {displayedContent.isHistorical && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-[var(--sx-warning)]">Viewing historical revision</span>
                </>
              )}
              {activeArtifact.exportedPath && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono text-[11px]">Exported: {activeArtifact.exportedPath}</span>
                </>
              )}
            </div>
            <h2 className="mt-1 text-[17px] font-semibold tracking-tight text-[var(--sx-text-primary)]">
              {displayedContent.title}
            </h2>
            {displayedContent.summary && (
              <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--sx-text-secondary)]">
                {displayedContent.summary}
              </p>
            )}
          </header>

          {/* Rendered Markdown Blocks + Inline Diagrams + Section Comment Anchors */}
          <article className="space-y-3 text-[13px] leading-relaxed text-[var(--sx-text-secondary)]">
            {blocks.map((block, idx) => {
              if (block.type === 'heading') {
                const baseId = slugifySectionHeading(block.text);
                const count = seenHeadingIds.get(baseId) ?? 0;
                seenHeadingIds.set(baseId, count + 1);
                const sectionId = count === 0 ? baseId : `${baseId}-${count + 1}`;
                const sectionComments = commentsBySection.get(sectionId) ?? [];
                const isSimpleWords = /^in\s+simple\s+words$/i.test(block.text.trim());
                const isCommentingHere = commentTarget?.sectionId === sectionId;

                return (
                  <div key={idx} data-section-id={sectionId} className="pt-2">
                    <div
                      className={`group flex items-center justify-between gap-2 ${
                        isSimpleWords
                          ? 'rounded-[var(--sx-radius-md)] border border-[var(--sx-border-strong)] bg-[var(--sx-panel)] px-3 py-2'
                          : ''
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        {isSimpleWords && (
                          <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--sx-text-secondary)]" aria-hidden="true" />
                        )}
                        <h3
                          className={
                            block.level === 1
                              ? 'text-[15.5px] font-semibold text-[var(--sx-text-primary)]'
                              : block.level === 2
                                ? 'text-[14px] font-semibold text-[var(--sx-text-primary)]'
                                : 'text-[13px] font-semibold text-[var(--sx-text-primary)]'
                          }
                        >
                          {block.text}
                        </h3>
                      </div>

                      {!displayedContent.isHistorical && (
                        <button
                          type="button"
                          onClick={() => {
                            setCommentTarget(
                              isCommentingHere ? null : { sectionId, sectionTitle: block.text }
                            );
                            setCommentDraft('');
                          }}
                          className="inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-[var(--sx-radius-xs)] px-2 text-[11px] text-[var(--sx-text-muted)] opacity-80 transition-colors hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)] group-hover:opacity-100"
                        >
                          <MessageSquarePlus className="h-3 w-3 shrink-0" aria-hidden="true" />
                          <span>Comment</span>
                        </button>
                      )}
                    </div>

                    {/* Section-Anchored Persisted Comments */}
                    {sectionComments.length > 0 && (
                      <div className="mt-2 space-y-1.5 rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] p-2.5">
                        {sectionComments.map((c) => (
                          <div
                            key={c.id}
                            className={`flex items-start justify-between gap-2 text-[12px] ${
                              c.resolved ? 'opacity-55' : ''
                            }`}
                          >
                            <div className="min-w-0 flex-1">
                              <span className="font-medium text-[var(--sx-text-primary)]">
                                {c.author === 'agent' ? 'Agent' : 'You'}
                              </span>
                              <span aria-hidden="true" className="mx-1.5 text-[var(--sx-text-muted)]">·</span>
                              <span className="text-[var(--sx-text-secondary)]">{c.content}</span>
                            </div>
                            <button
                              type="button"
                              onClick={() => void onResolveComment(activeArtifact.id, c.id, !c.resolved)}
                              className="shrink-0 whitespace-nowrap rounded-[var(--sx-radius-xs)] px-1.5 py-0.5 text-[11px] text-[var(--sx-text-muted)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
                            >
                              {c.resolved ? 'Reopen' : 'Resolve'}
                            </button>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Inline Comment Input Box */}
                    {isCommentingHere && (
                      <form
                        onSubmit={(e) => void handleSubmitComment(e)}
                        className="mt-2 flex items-center gap-2 rounded-[var(--sx-radius-md)] border border-[var(--sx-border-strong)] bg-[var(--sx-composer)] p-2"
                      >
                        <input
                          type="text"
                          autoFocus
                          value={commentDraft}
                          onChange={(e) => setCommentDraft(e.target.value)}
                          placeholder={`Add feedback on "${block.text}"...`}
                          aria-label={`Comment on ${block.text}`}
                          className="min-w-0 flex-1 bg-transparent text-[12px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] focus:outline-none"
                        />
                        <button
                          type="submit"
                          disabled={submittingComment || !commentDraft.trim()}
                          className="inline-flex h-6.5 items-center gap-1 whitespace-nowrap rounded-[var(--sx-radius-xs)] bg-[var(--sx-accent)] px-2.5 text-[11.5px] font-semibold text-[var(--sx-accent-ink)] disabled:opacity-50"
                        >
                          <Send className="h-3 w-3" aria-hidden="true" />
                          <span>Add</span>
                        </button>
                      </form>
                    )}
                  </div>
                );
              }

              if (block.type === 'code') {
                const lang = (block.lang || '').toLowerCase();
                if (lang === 'mermaid') {
                  return <DiagramRenderer key={idx} kind="mermaid" source={block.code} />;
                }
                if (lang === 'svg') {
                  return <DiagramRenderer key={idx} kind="svg" source={block.code} />;
                }
                return (
                  <div
                    key={idx}
                    className="overflow-hidden rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-code-bg)]"
                  >
                    {block.lang && (
                      <div className="border-b border-[var(--sx-border-subtle)] px-3 py-1 font-mono text-[10.5px] text-[var(--sx-text-muted)]">
                        {block.lang}
                      </div>
                    )}
                    <pre className="overflow-x-auto p-3 font-mono text-[12px] leading-relaxed text-[var(--sx-text-primary)]">
                      {block.code}
                    </pre>
                  </div>
                );
              }

              if (block.type === 'list') {
                const hasCheckboxes = block.items.some((item) => typeof item.checked === 'boolean');
                const Tag = block.ordered ? 'ol' : 'ul';
                return (
                  <Tag
                    key={idx}
                    className={`space-y-1 ${hasCheckboxes ? 'list-none pl-1' : `pl-5 ${block.ordered ? 'list-decimal' : 'list-disc'}`}`}
                  >
                    {block.items.map((item, li) => (
                      <li key={li} className={hasCheckboxes ? 'flex items-start gap-2' : ''}>
                        {typeof item.checked === 'boolean' && (
                          <span
                            aria-hidden="true"
                            className={`mt-1 inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[3px] border text-[10px] ${
                              item.checked
                                ? 'border-[var(--sx-accent)] bg-[var(--sx-accent)] text-[var(--sx-accent-ink)]'
                                : 'border-[var(--sx-border-strong)] bg-[var(--sx-canvas)]'
                            }`}
                          >
                            {item.checked ? '✓' : ''}
                          </span>
                        )}
                        <span className={item.checked ? 'line-through opacity-70' : ''}>
                          <InlineFormattedText text={item.text} />
                        </span>
                      </li>
                    ))}
                  </Tag>
                );
              }

              if (block.type === 'blockquote') {
                return (
                  <blockquote
                    key={idx}
                    className="rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-3 py-2 text-[12.5px] text-[var(--sx-text-secondary)]"
                  >
                    <InlineFormattedText text={block.text} />
                  </blockquote>
                );
              }

              if (block.type === 'table') {
                return (
                  <div
                    key={idx}
                    className="overflow-x-auto rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)]"
                  >
                    <table className="w-full border-collapse text-left text-[12px]">
                      <thead>
                        <tr className="border-b border-[var(--sx-border-subtle)] bg-[var(--sx-panel)]">
                          {block.headers.map((h, hi) => (
                            <th key={hi} className="px-3 py-1.5 font-semibold text-[var(--sx-text-primary)]">
                              <InlineFormattedText text={h} />
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {block.rows.map((row, ri) => (
                          <tr
                            key={ri}
                            className="border-b border-[var(--sx-border-subtle)] last:border-b-0"
                          >
                            {row.map((cell, ci) => (
                              <td key={ci} className="px-3 py-1.5 text-[var(--sx-text-secondary)]">
                                <InlineFormattedText text={cell} />
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                );
              }

              if (block.type === 'hr') {
                return <hr key={idx} className="border-[var(--sx-border-subtle)]" />;
              }

              return (
                <p key={idx}>
                  <InlineFormattedText text={block.text} />
                </p>
              );
            })}
          </article>

          {/* Attached Structured Diagrams */}
          {displayedContent.diagrams.length > 0 && (
            <section data-section-id="artifact-diagrams" className="mt-5 space-y-3 border-t border-[var(--sx-border-subtle)] pt-4">
              <h3 className="text-[13.5px] font-semibold text-[var(--sx-text-primary)]">Diagrams</h3>
              {displayedContent.diagrams.map((diag) => (
                <DiagramRenderer
                  key={diag.id}
                  title={diag.title}
                  kind={diag.kind}
                  source={diag.source}
                  caption={diag.caption}
                />
              ))}
            </section>
          )}

          {/* Citations & Research Sources */}
          {displayedContent.citations.length > 0 && (
            <section data-section-id="artifact-sources" className="mt-5 space-y-2 border-t border-[var(--sx-border-subtle)] pt-4">
              <h3 className="text-[13.5px] font-semibold text-[var(--sx-text-primary)]">Sources</h3>
              <ul className="space-y-1.5">
                {displayedContent.citations.map((src) => {
                  const safeUrl = /^https?:\/\//i.test(src.url) ? src.url : null;
                  return (
                    <li
                      key={src.id}
                      className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-3 py-2 text-[12px]"
                    >
                      <div className="flex items-start justify-between gap-2">
                        {safeUrl ? (
                          <a
                            href={safeUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 font-medium text-[var(--sx-text-primary)] hover:underline"
                          >
                            <span>{src.title}</span>
                            <ExternalLink className="h-3 w-3 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
                          </a>
                        ) : (
                          <span className="font-medium text-[var(--sx-text-primary)]">{src.title}</span>
                        )}
                        <span className="shrink-0 font-mono text-[10.5px] text-[var(--sx-text-muted)] tabular-nums">
                          {new Date(src.retrievedAt).toLocaleDateString()}
                        </span>
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px] text-[var(--sx-text-muted)]">
                        {src.publisher && <span>{src.publisher}</span>}
                        {src.publishedAt && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>Published {src.publishedAt}</span>
                          </>
                        )}
                      </div>
                      {src.excerpt && (
                        <p className="mt-1 line-clamp-2 text-[11.5px] text-[var(--sx-text-secondary)]">
                          {src.excerpt}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </div>
      </div>

      {/* Request Changes Feedback Drawer */}
      {showChangesModal && (
        <div className="border-t border-[var(--sx-border-strong)] bg-[var(--sx-composer)] px-3.5 py-2.5">
          <div className="mb-1.5 flex items-center justify-between text-[12px]">
            <span className="font-medium text-[var(--sx-text-primary)]">
              Request revisions{unresolvedComments.length > 0 ? ` (${unresolvedComments.length} inline comments included)` : ''}
            </span>
            <button
              type="button"
              onClick={() => setShowChangesModal(false)}
              className="text-[11.5px] text-[var(--sx-text-muted)] hover:text-[var(--sx-text-primary)]"
            >
              Cancel
            </button>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="text"
              autoFocus
              value={changesNote}
              onChange={(e) => setChangesNote(e.target.value)}
              placeholder="Optional summary of changes you want..."
              className="min-w-0 flex-1 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-strong)] bg-[var(--sx-canvas)] px-2.5 py-1.5 text-[12px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] focus:outline-none"
            />
            <button
              type="button"
              disabled={reviewActionBusy !== null || (!changesNote.trim() && unresolvedComments.length === 0)}
              onClick={() => void handleReview('request_changes', changesNote.trim() || undefined)}
              className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-[var(--sx-radius-sm)] bg-[var(--sx-accent)] px-3 text-[12px] font-semibold text-[var(--sx-accent-ink)] disabled:opacity-50"
            >
              <Send className="h-3 w-3" aria-hidden="true" />
              <span>{reviewActionBusy === 'request_changes' ? 'Sending...' : 'Send to agent'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Plan Review & Proceed Footer (strictly separate from execution permissions) */}
      {!displayedContent.isHistorical && (
        <footer
          data-testid="artifact-review-footer"
          className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-3.5 py-2"
        >
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={reviewActionBusy !== null}
              onClick={() => void handleReview('reject')}
              className="inline-flex h-7.5 items-center gap-1 whitespace-nowrap shrink-0 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 text-[11.5px] font-medium text-[var(--sx-text-muted)] transition-colors hover:border-[var(--sx-border-strong)] hover:text-[var(--sx-danger)] disabled:opacity-50"
            >
              <XCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Reject</span>
            </button>

            <button
              type="button"
              disabled={reviewActionBusy !== null}
              onClick={() => void handleReview('regenerate')}
              className="inline-flex h-7.5 items-center gap-1 whitespace-nowrap shrink-0 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 text-[11.5px] font-medium text-[var(--sx-text-secondary)] transition-colors hover:border-[var(--sx-border-strong)] hover:text-[var(--sx-text-primary)] disabled:opacity-50"
            >
              <RefreshCw className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>{reviewActionBusy === 'regenerate' ? 'Regenerating...' : 'Regenerate'}</span>
            </button>

            <button
              type="button"
              disabled={reviewActionBusy !== null}
              onClick={() => setShowChangesModal((v) => !v)}
              className="inline-flex h-7.5 items-center gap-1 whitespace-nowrap shrink-0 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-strong)] bg-[var(--sx-raised)] px-2.5 text-[11.5px] font-medium text-[var(--sx-text-primary)] transition-colors hover:bg-[var(--sx-hover)] disabled:opacity-50"
            >
              <span>
                Request changes
                {unresolvedComments.length > 0 ? ` (${unresolvedComments.length})` : ''}
              </span>
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            {activeArtifact.status !== 'approved' && activeArtifact.status !== 'completed' && (
              <button
                type="button"
                disabled={reviewActionBusy !== null}
                onClick={() => void handleReview('approve')}
                data-testid="artifact-approve-btn"
                className="inline-flex h-7.5 items-center gap-1 whitespace-nowrap shrink-0 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-strong)] bg-[var(--sx-raised)] px-2.5 text-[11.5px] font-medium text-[var(--sx-text-primary)] transition-colors hover:bg-[var(--sx-hover)] disabled:opacity-50"
              >
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{reviewActionBusy === 'approve' ? 'Approving...' : 'Approve plan'}</span>
              </button>
            )}

            <button
              type="button"
              disabled={reviewActionBusy !== null}
              onClick={() => void handleReview('proceed')}
              data-testid="artifact-proceed-btn"
              className="inline-flex h-7.5 items-center gap-1 whitespace-nowrap shrink-0 rounded-[var(--sx-radius-sm)] bg-[var(--sx-accent)] px-3 text-[12px] font-semibold text-[var(--sx-accent-ink)] transition-colors hover:bg-[var(--sx-accent-hover)] disabled:opacity-50"
            >
              {activeArtifact.status === 'approved' ? (
                <Play className="h-3 w-3 shrink-0" aria-hidden="true" />
              ) : (
                <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              )}
              <span>
                {reviewActionBusy === 'proceed'
                  ? 'Starting...'
                  : activeArtifact.status === 'approved'
                    ? 'Proceed to implementation'
                    : 'Approve & proceed'}
              </span>
            </button>
          </div>
        </footer>
      )}
    </div>
  );
};
