import React from 'react';
import {
  Box,
  Code2,
  Cpu,
  Database,
  Folder,
  FolderGit2,
  Globe,
  Layers,
  Rocket,
  Shield,
  Sparkles,
  Terminal,
} from 'lucide-react';
import type { ProjectIconId } from '../core/types';

export const PROJECT_ICONS: Array<{
  id: ProjectIconId;
  label: string;
  Icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>;
}> = [
  { id: 'git', label: 'Repository', Icon: FolderGit2 },
  { id: 'folder', label: 'Folder', Icon: Folder },
  { id: 'code', label: 'Code', Icon: Code2 },
  { id: 'terminal', label: 'CLI', Icon: Terminal },
  { id: 'globe', label: 'Web', Icon: Globe },
  { id: 'cpu', label: 'Systems', Icon: Cpu },
  { id: 'database', label: 'Data', Icon: Database },
  { id: 'layers', label: 'Monorepo', Icon: Layers },
  { id: 'rocket', label: 'Launch', Icon: Rocket },
  { id: 'box', label: 'Package', Icon: Box },
  { id: 'sparkles', label: 'AI / Agent', Icon: Sparkles },
  { id: 'shield', label: 'Security', Icon: Shield },
];

export const PROJECT_COLORS: Array<{ hex: string; name: string }> = [
  { hex: '#6366f1', name: 'Indigo' },
  { hex: '#3b82f6', name: 'Blue' },
  { hex: '#0ea5e9', name: 'Sky' },
  { hex: '#14b8a6', name: 'Teal' },
  { hex: '#22c55e', name: 'Green' },
  { hex: '#eab308', name: 'Amber' },
  { hex: '#f97316', name: 'Orange' },
  { hex: '#ef4444', name: 'Red' },
  { hex: '#ec4899', name: 'Pink' },
  { hex: '#a855f7', name: 'Purple' },
  { hex: '#94a3b8', name: 'Slate' },
];

const ICON_MAP = new Map(PROJECT_ICONS.map((entry) => [entry.id, entry.Icon]));

interface ProjectIconProps {
  icon?: ProjectIconId | string | null;
  color?: string | null;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  className?: string;
}

const BOX_SIZES: Record<'xs' | 'sm' | 'md' | 'lg', string> = {
  xs: 'h-4 w-4 rounded-[4px]',
  sm: 'h-6 w-6 rounded-[6px]',
  md: 'h-8 w-8 rounded-[7px]',
  lg: 'h-10 w-10 rounded-[9px]',
};

const GLYPH_SIZES: Record<'xs' | 'sm' | 'md' | 'lg', string> = {
  xs: 'h-2.5 w-2.5',
  sm: 'h-3.5 w-3.5',
  md: 'h-4 w-4',
  lg: 'h-5 w-5',
};

export const ProjectIcon: React.FC<ProjectIconProps> = ({
  icon = 'git',
  color = '#6366f1',
  size = 'sm',
  className = '',
}) => {
  const Icon = ICON_MAP.get((icon as ProjectIconId) ?? 'git') ?? FolderGit2;
  const safeColor = /^#[0-9a-fA-F]{6}$/.test(color || '') ? (color as string) : '#6366f1';

  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center border ${BOX_SIZES[size]} ${className}`}
      style={{
        backgroundColor: `${safeColor}1a`,
        borderColor: `${safeColor}44`,
        color: safeColor,
      }}
      aria-hidden="true"
    >
      <Icon className={GLYPH_SIZES[size]} />
    </span>
  );
};
