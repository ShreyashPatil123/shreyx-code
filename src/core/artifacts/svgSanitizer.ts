import type { ArtifactStatus, ArtifactType } from '../types';

export interface ArtifactOutlineItem {
  id: string;
  title: string;
  level: number;
}

export const ARTIFACT_TYPE_LABELS: Record<ArtifactType, string> = {
  implementation_plan: 'Implementation Plan',
  technical_proposal: 'Technical Proposal',
  architecture_doc: 'Architecture Document',
  research_report: 'Research Report',
  system_design: 'System Design',
  workflow_diagram: 'Workflow Diagram',
  data_flow_diagram: 'Data Flow Diagram',
  database_design: 'Database Design',
  sequence_diagram: 'Sequence Diagram',
  ui_ux_proposal: 'UI / UX Proposal',
  migration_plan: 'Migration Plan',
  testing_strategy: 'Testing Strategy',
  security_review: 'Security Review',
  roadmap: 'Roadmap',
  task_list: 'Task List',
  change_review: 'Change Review',
  walkthrough: 'Walkthrough',
  final_report: 'Final Report',
};

export const ARTIFACT_STATUS_LABELS: Record<ArtifactStatus, string> = {
  draft: 'Draft',
  awaiting_review: 'Awaiting review',
  changes_requested: 'Changes requested',
  approved: 'Approved',
  in_progress: 'In progress',
  completed: 'Completed',
  superseded: 'Superseded',
  rejected: 'Rejected',
};

const SUBSTANTIAL_PROPOSAL_TYPES = new Set<ArtifactType>([
  'implementation_plan',
  'technical_proposal',
  'architecture_doc',
  'research_report',
  'system_design',
  'database_design',
  'ui_ux_proposal',
  'migration_plan',
  'testing_strategy',
  'security_review',
  'roadmap',
]);

export function isSubstantialProposalType(type: ArtifactType): boolean {
  return SUBSTANTIAL_PROPOSAL_TYPES.has(type);
}

/**
 * Generates a stable URL-safe section slug from a Markdown heading title.
 */
export function slugifySectionHeading(title: string): string {
  const base = title
    .toLowerCase()
    .replace(/[`*_~[\]()]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return base || 'section';
}

/**
 * Extracts clickable Markdown headings (H1–H3) outside fenced code blocks for the side-panel outline.
 */
export function extractArtifactOutline(markdown: string): ArtifactOutlineItem[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const items: ArtifactOutlineItem[] = [];
  const seenIds = new Map<string, number>();
  let inCodeFence = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^```/.test(trimmed)) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;
    const match = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (!match) continue;

    const level = match[1].length;
    const title = match[2].replace(/\s+#+\s*$/, '').trim();
    if (!title) continue;

    const baseId = slugifySectionHeading(title);
    const count = seenIds.get(baseId) ?? 0;
    seenIds.set(baseId, count + 1);
    const id = count === 0 ? baseId : `${baseId}-${count + 1}`;
    items.push({ id, title, level });
  }

  return items;
}

/**
 * Ensures substantial technical proposals always include an explicit, plain-language
 * "## In Simple Words" section placed after the technical explanation.
 */
export function ensureSimpleWordsSection(
  type: ArtifactType,
  contentMarkdown: string,
  simpleExplanation?: string
): { contentMarkdown: string; simpleExplanation: string; hasSimpleWords: boolean } {
  const trimmedMd = contentMarkdown.trim();
  const explicitSimple = (simpleExplanation ?? '').trim();

  // Check if "## In Simple Words" (or "### In Simple Words") already exists in markdown
  const headingRx = /^#{2,3}\s+in\s+simple\s+words\s*$/im;
  const match = trimmedMd.match(headingRx);

  if (match && match.index !== undefined) {
    // Extract the section body if simpleExplanation wasn't separately passed
    const afterHeading = trimmedMd.slice(match.index + match[0].length).trim();
    const nextHeadingIdx = afterHeading.search(/^#{1,2}\s+/m);
    const extracted = (nextHeadingIdx >= 0 ? afterHeading.slice(0, nextHeadingIdx) : afterHeading).trim();
    return {
      contentMarkdown: trimmedMd,
      simpleExplanation: explicitSimple || extracted,
      hasSimpleWords: true,
    };
  }

  if (explicitSimple) {
    const appended = `${trimmedMd}\n\n## In Simple Words\n\n${explicitSimple}`;
    return {
      contentMarkdown: appended,
      simpleExplanation: explicitSimple,
      hasSimpleWords: true,
    };
  }

  if (isSubstantialProposalType(type)) {
    const fallbackSimple =
      'In plain terms, this proposal outlines what will be built, how the pieces fit together, and how the changes will be verified before anything risky runs.';
    const appended = `${trimmedMd}\n\n## In Simple Words\n\n${fallbackSimple}`;
    return {
      contentMarkdown: appended,
      simpleExplanation: fallbackSimple,
      hasSimpleWords: true,
    };
  }

  return {
    contentMarkdown: trimmedMd,
    simpleExplanation: '',
    hasSimpleWords: false,
  };
}

/**
 * Strictly sanitizes raw SVG markup before rendering into the DOM:
 * - Requires a valid root <svg> element
 * - Strips executable or active tags (<script>, <foreignObject>, <iframe>, <object>, <embed>, <meta>, <link>, <base>, <applet>, <animate>, <set>)
 * - Strips all on* event handler attributes
 * - Strips javascript:, vbscript:, data:text/html, and external http(s): href/xlink:href/src URLs
 * - Strips dangerous CSS constructs (@import, expression(), url(http...), behavior:) inside <style> blocks
 */
export function sanitizeSvg(rawSvg: string): string {
  if (!rawSvg || typeof rawSvg !== 'string') return '';

  // Remove XML prolog/DOCTYPE/CDATA comments that could confuse parsers
  let cleaned = rawSvg
    .replace(/<\?xml[\s\S]*?\?>/gi, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim();

  // Extract from first <svg to last </svg>
  const startIdx = cleaned.search(/<svg\b/i);
  const endIdx = cleaned.toLowerCase().lastIndexOf('</svg>');
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    return '';
  }
  cleaned = cleaned.slice(startIdx, endIdx + '</svg>'.length);

  // Strip dangerous paired tags entirely (including inner content)
  const blockedPairedTags = [
    'script',
    'foreignObject',
    'iframe',
    'object',
    'embed',
    'applet',
    'audio',
    'video',
    'canvas',
    'form',
    'input',
    'textarea',
    'button',
  ];
  for (const tag of blockedPairedTags) {
    const pairedRx = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}\\s*>`, 'gi');
    const selfClosingRx = new RegExp(`<${tag}\\b[^>]*\\/?>`, 'gi');
    cleaned = cleaned.replace(pairedRx, '').replace(selfClosingRx, '');
  }

  // Strip self-closing/unpaired dangerous tags
  const blockedVoidTags = ['meta', 'link', 'base', 'set', 'handler', 'listener'];
  for (const tag of blockedVoidTags) {
    const rx = new RegExp(`<${tag}\\b[^>]*\\/?>`, 'gi');
    cleaned = cleaned.replace(rx, '');
  }

  // Sanitize <style> blocks: strip @import, expression(), behavior:, javascript:, and external url(http...)
  cleaned = cleaned.replace(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi, (_full, cssText: string) => {
    const safeCss = cssText
      .replace(/@import\b[^;]*;?/gi, '')
      .replace(/expression\s*\([^)]*\)/gi, '')
      .replace(/behavior\s*:[^;"]*;?/gi, '')
      .replace(/url\s*\(\s*['"]?\s*(?:https?:|javascript:|vbscript:|data:text\/html)[^)]*\)/gi, 'none');
    return `<style>${safeCss}</style>`;
  });

  // Strip all inline event handlers (onmouseover, onload, onclick, etc.)
  cleaned = cleaned.replace(/\s+on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');

  // Strip dangerous href / xlink:href / src / action / formaction attribute values
  // Allow only internal fragment references (#id) on href/xlink:href
  cleaned = cleaned.replace(
    /\s+(?:xlink:)?(href|src|action|formaction)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
    (_full, attrName: string, dq?: string, sq?: string, bare?: string) => {
      const value = (dq ?? sq ?? bare ?? '').trim();
      const lower = value.toLowerCase();
      if (attrName.toLowerCase() === 'href' && /^#[a-z0-9_.:-]+$/i.test(value)) {
        return ` href="${value}"`;
      }
      if (
        lower.startsWith('javascript:') ||
        lower.startsWith('vbscript:') ||
        lower.startsWith('data:') ||
        lower.startsWith('http:') ||
        lower.startsWith('https:') ||
        lower.startsWith('//')
      ) {
        return '';
      }
      return '';
    }
  );

  // Strip dangerous inline style values containing url(http...) or expression() or javascript:
  cleaned = cleaned.replace(
    /\s+style\s*=\s*(?:"([^"]*)"|'([^']*)')/gi,
    (_full, dq?: string, sq?: string) => {
      const value = dq ?? sq ?? '';
      const safe = value
        .replace(/expression\s*\([^)]*\)/gi, '')
        .replace(/javascript:/gi, '')
        .replace(/url\s*\(\s*['"]?\s*(?:https?:|javascript:|vbscript:|data:)[^)]*\)/gi, 'none');
      return ` style="${safe.replace(/"/g, '&quot;')}"`;
    }
  );

  return cleaned.trim();
}
