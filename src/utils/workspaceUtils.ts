import type { ShreyXTheme } from '../core/types';

export interface SlashCommandDef {
  command: string;
  label: string;
  description: string;
  action: 'plan' | 'review' | 'test' | 'terminal' | 'browser' | 'agents' | 'checkpoint' | 'schedule';
}

export const SLASH_COMMANDS: SlashCommandDef[] = [
  { command: '/plan', label: 'Plan first', description: 'Switch composer to Plan First mode and draft an ordered plan', action: 'plan' },
  { command: '/review', label: 'Open code review', description: 'Open the visual diff and change review pane', action: 'review' },
  { command: '/test', label: 'Run tests', description: 'Run project tests and report verification evidence', action: 'test' },
  { command: '/terminal', label: 'Toggle terminal', description: 'Open or focus the integrated workspace terminal', action: 'terminal' },
  { command: '/browser', label: 'Open browser preview', description: 'Open the live in-app browser preview pane', action: 'browser' },
  { command: '/agents', label: 'Open multi-agent monitor', description: 'Inspect or delegate tasks to specialist subagents', action: 'agents' },
  { command: '/checkpoint', label: 'Create checkpoint', description: 'Save a non-destructive Git checkpoint snapshot', action: 'checkpoint' },
  { command: '/schedule', label: 'Schedule recurring task', description: 'Open Scheduled Tasks to configure automated runs', action: 'schedule' },
];

export function matchSlashCommands(input: string): SlashCommandDef[] {
  const trimmed = input.trimStart();
  if (!trimmed.startsWith('/')) return [];
  const token = trimmed.split(/\s+/)[0].toLowerCase();
  return SLASH_COMMANDS.filter((c) => c.command.startsWith(token));
}

export function extractMentionToken(input: string): string | null {
  const match = input.match(/(?:^|\s)@([^\s@]*)$/);
  return match ? match[1] : null;
}

export function replaceTrailingMention(input: string, filePath: string): string {
  return input.replace(/(^|\s)@([^\s@]*)$/, `$1@${filePath} `);
}

export function clampPaneWidth(widthPx: number, viewportWidthPx: number): number {
  const minWidth = 300;
  const maxWidth = Math.max(minWidth, Math.min(760, Math.floor(viewportWidthPx * 0.58)));
  return Math.max(minWidth, Math.min(maxWidth, Math.round(widthPx)));
}

export function clampTerminalHeight(heightPx: number, viewportHeightPx: number): number {
  const minHeight = 160;
  const maxHeight = Math.max(minHeight, Math.min(460, Math.floor(viewportHeightPx * 0.48)));
  return Math.max(minHeight, Math.min(maxHeight, Math.round(heightPx)));
}

export const VALID_THEMES: ShreyXTheme[] = ['graphite', 'midnight', 'charcoal', 'porcelain'];

export function normalizeTheme(value: string | null | undefined): ShreyXTheme {
  if (value && VALID_THEMES.includes(value as ShreyXTheme)) {
    return value as ShreyXTheme;
  }
  return 'graphite';
}

export function formatRunConfigSummary(input: {
  modelLabel: string;
  environment: 'local' | 'worktree' | 'cloud' | 'ssh';
  runMode: 'autonomous' | 'plan_only';
  role?: string;
}): string {
  const envLabel =
    input.environment === 'local'
      ? 'Local'
      : input.environment === 'worktree'
      ? 'Worktree'
      : input.environment === 'cloud'
      ? 'Cloud'
      : 'SSH';
  const modeLabel = input.runMode === 'plan_only' ? 'Plan First' : 'Autonomous';
  const cleanModel = input.modelLabel
    .replace(/\s*\([^)]*\)\s*$/g, '')
    .trim();
  const shortModel = cleanModel.length > 26 ? `${cleanModel.slice(0, 25).trim()}…` : cleanModel || 'Auto';
  return `${shortModel} · ${envLabel} · ${modeLabel}`;
}

export interface TriggerRectLike {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
  height: number;
}

export interface FloatingPopoverPosition {
  placement: 'above' | 'below' | 'clamped';
  left: number;
  width: number;
  maxHeight: number;
  top?: number;
  bottom?: number;
}

export function computeFloatingPopoverPosition(input: {
  triggerRect: TriggerRectLike;
  viewportWidth: number;
  viewportHeight: number;
  preferredWidth: number;
  preferredHeight: number;
  gap?: number;
  margin?: number;
}): FloatingPopoverPosition {
  const gap = input.gap ?? 8;
  const margin = input.margin ?? 10;
  const vw = Math.max(320, input.viewportWidth);
  const vh = Math.max(240, input.viewportHeight);
  const width = Math.max(200, Math.min(input.preferredWidth, vw - margin * 2));
  const left = Math.round(Math.max(margin, Math.min(input.triggerRect.left, vw - width - margin)));

  const spaceAbove = Math.max(0, Math.floor(input.triggerRect.top - margin - gap));
  const spaceBelow = Math.max(0, Math.floor(vh - input.triggerRect.bottom - margin - gap));
  const minUsable = 210;

  // Prefer opening above the trigger if it fits or has at least as much usable room as below
  if (spaceAbove >= input.preferredHeight || (spaceAbove >= minUsable && spaceAbove >= spaceBelow)) {
    const maxHeight = Math.min(input.preferredHeight, spaceAbove);
    const bottom = Math.max(margin, Math.round(vh - input.triggerRect.top + gap));
    return {
      placement: 'above',
      left,
      width: Math.round(width),
      maxHeight: Math.round(maxHeight),
      bottom,
    };
  }

  // Flip below the trigger when space below is meaningfully better
  if (spaceBelow >= minUsable) {
    const maxHeight = Math.min(input.preferredHeight, spaceBelow);
    const top = Math.max(margin, Math.round(input.triggerRect.bottom + gap));
    return {
      placement: 'below',
      left,
      width: Math.round(width),
      maxHeight: Math.round(maxHeight),
      top,
    };
  }

  // Extreme short viewport fallback: clamp strictly inside viewport margins so header and controls never clip
  const availableViewport = Math.max(160, Math.floor(vh - margin * 2));
  const maxHeight = Math.min(input.preferredHeight, availableViewport);
  const idealTop = Math.round((vh - maxHeight) / 2);
  const top = Math.max(margin, Math.min(idealTop, vh - margin - maxHeight));
  return {
    placement: 'clamped',
    left,
    width: Math.round(width),
    maxHeight: Math.round(maxHeight),
    top,
  };
}


