import React from 'react';

interface FileTechIconProps {
  fileName?: string;
  language?: string;
  className?: string;
}

interface IconSpec {
  badge: string;
  bg: string;
  fg: string;
  border: string;
}

function resolveIconSpec(fileName = '', language = ''): IconSpec {
  const lower = fileName.toLowerCase();
  const lang = language.toLowerCase();

  if (lang === 'tsx' || lower.endsWith('.tsx')) {
    return { badge: 'TSX', bg: 'rgba(56, 189, 248, 0.14)', fg: '#38bdf8', border: 'rgba(56, 189, 248, 0.35)' };
  }
  if (lang === 'typescript' || lower.endsWith('.ts') || lower.endsWith('.mts') || lower.endsWith('.cts')) {
    return { badge: 'TS', bg: 'rgba(59, 130, 246, 0.16)', fg: '#60a5fa', border: 'rgba(59, 130, 246, 0.38)' };
  }
  if (lang === 'jsx' || lower.endsWith('.jsx')) {
    return { badge: 'JSX', bg: 'rgba(250, 204, 21, 0.14)', fg: '#facc15', border: 'rgba(250, 204, 21, 0.36)' };
  }
  if (lang === 'javascript' || lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
    return { badge: 'JS', bg: 'rgba(234, 179, 8, 0.16)', fg: '#eab308', border: 'rgba(234, 179, 8, 0.38)' };
  }
  if (lang === 'python' || lower.endsWith('.py')) {
    return { badge: 'PY', bg: 'rgba(52, 211, 153, 0.14)', fg: '#34d399', border: 'rgba(52, 211, 153, 0.35)' };
  }
  if (lang === 'rust' || lower.endsWith('.rs')) {
    return { badge: 'RS', bg: 'rgba(251, 146, 60, 0.15)', fg: '#fb923c', border: 'rgba(251, 146, 60, 0.38)' };
  }
  if (lang === 'go' || lower.endsWith('.go')) {
    return { badge: 'GO', bg: 'rgba(34, 211, 238, 0.15)', fg: '#22d3ee', border: 'rgba(34, 211, 238, 0.36)' };
  }
  if (lang === 'json' || lower.endsWith('.json') || lower.endsWith('.jsonc')) {
    return { badge: '{}', bg: 'rgba(245, 158, 11, 0.14)', fg: '#f59e0b', border: 'rgba(245, 158, 11, 0.35)' };
  }
  if (lang === 'markdown' || lower.endsWith('.md') || lower.endsWith('.mdx')) {
    return { badge: 'MD', bg: 'rgba(148, 163, 184, 0.14)', fg: '#cbd5e1', border: 'rgba(148, 163, 184, 0.32)' };
  }
  if (lang === 'css' || lower.endsWith('.css') || lower.endsWith('.scss')) {
    return { badge: 'CSS', bg: 'rgba(168, 85, 247, 0.15)', fg: '#c084fc', border: 'rgba(168, 85, 247, 0.36)' };
  }
  if (lang === 'html' || lower.endsWith('.html')) {
    return { badge: '<>', bg: 'rgba(249, 115, 22, 0.15)', fg: '#fb923c', border: 'rgba(249, 115, 22, 0.36)' };
  }
  if (lang === 'yaml' || lower.endsWith('.yml') || lower.endsWith('.yaml')) {
    return { badge: 'YML', bg: 'rgba(244, 114, 182, 0.14)', fg: '#f472b6', border: 'rgba(244, 114, 182, 0.35)' };
  }
  if (lang === 'sql' || lower.endsWith('.sql')) {
    return { badge: 'SQL', bg: 'rgba(99, 102, 241, 0.16)', fg: '#818cf8', border: 'rgba(99, 102, 241, 0.38)' };
  }
  if (lang === 'shell' || lower.endsWith('.sh') || lower.endsWith('.bash') || lower.endsWith('.zsh')) {
    return { badge: 'SH', bg: 'rgba(74, 222, 128, 0.14)', fg: '#4ade80', border: 'rgba(74, 222, 128, 0.35)' };
  }
  if (lang === 'docker' || lower === 'dockerfile' || lower.startsWith('dockerfile.')) {
    return { badge: 'DK', bg: 'rgba(14, 165, 233, 0.15)', fg: '#38bdf8', border: 'rgba(14, 165, 233, 0.36)' };
  }
  if (lang === 'git' || lower.startsWith('.git') || lower === 'git') {
    return { badge: 'GIT', bg: 'rgba(248, 113, 113, 0.14)', fg: '#f87171', border: 'rgba(248, 113, 113, 0.35)' };
  }
  if (lang === 'toml' || lower.endsWith('.toml')) {
    return { badge: 'TML', bg: 'rgba(163, 163, 163, 0.14)', fg: '#d4d4d8', border: 'rgba(163, 163, 163, 0.32)' };
  }
  return { badge: 'FILE', bg: 'rgba(148, 163, 184, 0.10)', fg: '#94a3b8', border: 'rgba(148, 163, 184, 0.25)' };
}

export const FileTechIcon: React.FC<FileTechIconProps> = ({ fileName, language, className = 'h-5 w-6' }) => {
  const spec = resolveIconSpec(fileName, language);
  const fontSize = spec.badge.length >= 4 ? 6.4 : spec.badge.length === 3 ? 7.2 : 8.5;

  return (
    <svg
      viewBox="0 0 28 22"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    >
      <rect
        x="1"
        y="1"
        width="26"
        height="20"
        rx="4"
        fill={spec.bg}
        stroke={spec.border}
        strokeWidth="1"
      />
      <text
        x="14"
        y="14"
        textAnchor="middle"
        fill={spec.fg}
        fontFamily="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"
        fontWeight="700"
        fontSize={fontSize}
        letterSpacing="-0.03em"
      >
        {spec.badge}
      </text>
    </svg>
  );
};
