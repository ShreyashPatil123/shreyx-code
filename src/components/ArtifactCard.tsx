import React from 'react';
import {
  ArrowUpRight,
  BookOpen,
  ClipboardList,
  Database,
  FileCode2,
  FileText,
  GitBranch,
  Globe,
  Layers,
  ShieldCheck,
  TestTube2,
} from 'lucide-react';
import type { ArtifactRecord, ArtifactType } from '../core/types';
import { ARTIFACT_STATUS_LABELS, ARTIFACT_TYPE_LABELS } from '../core/artifacts/svgSanitizer';

interface ArtifactCardProps {
  artifact: ArtifactRecord;
  isActive?: boolean;
  onOpen: (artifactId: string) => void;
}

function getArtifactIcon(type: ArtifactType) {
  switch (type) {
    case 'implementation_plan':
    case 'roadmap':
    case 'task_list':
      return ClipboardList;
    case 'architecture_doc':
    case 'system_design':
    case 'technical_proposal':
    case 'ui_ux_proposal':
      return Layers;
    case 'database_design':
    case 'data_flow_diagram':
      return Database;
    case 'workflow_diagram':
    case 'sequence_diagram':
    case 'migration_plan':
      return GitBranch;
    case 'research_report':
      return Globe;
    case 'security_review':
      return ShieldCheck;
    case 'testing_strategy':
      return TestTube2;
    case 'walkthrough':
    case 'final_report':
      return BookOpen;
    case 'change_review':
      return FileCode2;
    default:
      return FileText;
  }
}

/**
 * Clean, clickable artifact card embedded in the conversation stream.
 * Clicking opens the rich side-by-side preview panel without dumping walls of Markdown in chat.
 */
export const ArtifactCard: React.FC<ArtifactCardProps> = ({ artifact, isActive = false, onOpen }) => {
  const Icon = getArtifactIcon(artifact.type);
  const typeLabel = ARTIFACT_TYPE_LABELS[artifact.type] ?? artifact.type;
  const statusLabel = ARTIFACT_STATUS_LABELS[artifact.status] ?? artifact.status;
  const openComments = artifact.comments.filter((c) => !c.resolved).length;
  const diagramCount =
    artifact.diagrams.length +
    (artifact.contentMarkdown.match(/```(?:mermaid|svg)\b/gi)?.length ?? 0);

  const statusTone =
    artifact.status === 'approved' || artifact.status === 'completed'
      ? 'text-[var(--sx-success)]'
      : artifact.status === 'changes_requested'
        ? 'text-[var(--sx-warning)]'
        : artifact.status === 'rejected'
          ? 'text-[var(--sx-danger)]'
          : 'text-[var(--sx-text-secondary)]';

  return (
    <div
      data-testid={`artifact-card-${artifact.id}`}
      className={`my-2 overflow-hidden rounded-[var(--sx-radius-lg)] border transition-colors ${
        isActive
          ? 'border-[var(--sx-text-muted)] bg-[var(--sx-active)]'
          : 'border-[var(--sx-border-strong)] bg-[var(--sx-panel)] hover:bg-[var(--sx-hover)]'
      }`}
    >
      <button
        type="button"
        onClick={() => onOpen(artifact.id)}
        className="flex w-full items-start justify-between gap-3 px-3.5 py-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sx-border-strong)]"
      >
        <div className="flex min-w-0 items-start gap-2.5">
          <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-composer)] text-[var(--sx-text-secondary)]">
            <Icon className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
          <div className="min-w-0 space-y-0.5">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="truncate text-[13px] font-semibold text-[var(--sx-text-primary)]">
                {artifact.title}
              </span>
              <span className="font-mono text-[11px] text-[var(--sx-text-muted)] tabular-nums">
                v{artifact.version}
              </span>
            </div>
            {artifact.summary && (
              <p className="line-clamp-2 text-[12px] leading-snug text-[var(--sx-text-secondary)]">
                {artifact.summary}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-x-1.5 pt-0.5 text-[11.5px] text-[var(--sx-text-muted)]">
              <span>{typeLabel}</span>
              <span aria-hidden="true">·</span>
              <span className={statusTone}>{statusLabel}</span>
              {diagramCount > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">
                    {diagramCount} {diagramCount === 1 ? 'diagram' : 'diagrams'}
                  </span>
                </>
              )}
              {openComments > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">
                    {openComments} {openComments === 1 ? 'comment' : 'comments'}
                  </span>
                </>
              )}
              {artifact.citations.length > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">
                    {artifact.citations.length} {artifact.citations.length === 1 ? 'source' : 'sources'}
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        <span className="mt-0.5 inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-composer)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--sx-text-primary)]">
          <span>Open</span>
          <ArrowUpRight className="h-3 w-3 shrink-0" aria-hidden="true" />
        </span>
      </button>
    </div>
  );
};
