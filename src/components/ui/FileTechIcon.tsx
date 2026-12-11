import React from 'react';

export type TechIconId =
  | 'python'
  | 'typescript'
  | 'react'
  | 'javascript'
  | 'rust'
  | 'go'
  | 'java'
  | 'kotlin'
  | 'c'
  | 'cpp'
  | 'csharp'
  | 'dart'
  | 'swift'
  | 'php'
  | 'ruby'
  | 'html'
  | 'css'
  | 'json'
  | 'yaml'
  | 'markdown'
  | 'sql'
  | 'shell'
  | 'docker'
  | 'git'
  | 'node'
  | 'vue'
  | 'svelte'
  | 'toml'
  | 'file';

interface FileTechIconProps {
  fileName?: string;
  language?: string;
  actionTarget?: string;
  className?: string;
}

export function resolveTechIconId(
  fileName = '',
  language = '',
  actionTarget = ''
): TechIconId {
  const lower = fileName.toLowerCase();
  const lang = language.toLowerCase();
  const target = actionTarget.toLowerCase().trim();

  // 1. Explicit language / file extension detection
  if (lang === 'tsx' || lang === 'jsx' || lower.endsWith('.tsx') || lower.endsWith('.jsx')) return 'react';
  if (lang === 'typescript' || lower.endsWith('.ts') || lower.endsWith('.mts') || lower.endsWith('.cts') || lower === 'tsconfig.json') return 'typescript';
  if (lang === 'javascript' || lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) return 'javascript';
  if (lang === 'python' || lower.endsWith('.py') || lower.endsWith('.ipynb') || lower === 'requirements.txt' || lower === 'pyproject.toml') return 'python';
  if (lang === 'rust' || lower.endsWith('.rs') || lower === 'cargo.toml' || lower === 'cargo.lock') return 'rust';
  if (lang === 'go' || lower.endsWith('.go') || lower === 'go.mod' || lower === 'go.sum') return 'go';
  if (lang === 'java' || lower.endsWith('.java') || lower === 'pom.xml' || lower === 'build.gradle') return 'java';
  if (lang === 'kotlin' || lower.endsWith('.kt') || lower.endsWith('.kts') || lower === 'build.gradle.kts') return 'kotlin';
  if (lang === 'cpp' || /\.(cpp|cc|cxx|hpp|hh|hxx)$/i.test(lower) || lower === 'cmakelists.txt') return 'cpp';
  if (lang === 'c' || /\.(c|h)$/i.test(lower)) return 'c';
  if (lang === 'csharp' || lower.endsWith('.cs') || lower.endsWith('.csproj') || lower.endsWith('.sln')) return 'csharp';
  if (lang === 'dart' || lower.endsWith('.dart') || lower === 'pubspec.yaml') return 'dart';
  if (lang === 'swift' || lower.endsWith('.swift') || lower === 'package.swift') return 'swift';
  if (lang === 'php' || lower.endsWith('.php') || lower === 'composer.json') return 'php';
  if (lang === 'ruby' || lower.endsWith('.rb') || lower === 'gemfile') return 'ruby';
  if (lang === 'vue' || lower.endsWith('.vue')) return 'vue';
  if (lang === 'svelte' || lower.endsWith('.svelte')) return 'svelte';
  if (lang === 'html' || lower.endsWith('.html') || lower.endsWith('.htm')) return 'html';
  if (lang === 'css' || lower.endsWith('.css') || lower.endsWith('.scss') || lower.endsWith('.sass')) return 'css';
  if (lang === 'json' || lower.endsWith('.json') || lower.endsWith('.jsonc')) return 'json';
  if (lang === 'yaml' || lower.endsWith('.yml') || lower.endsWith('.yaml')) return 'yaml';
  if (lang === 'markdown' || lower.endsWith('.md') || lower.endsWith('.mdx')) return 'markdown';
  if (lang === 'sql' || lower.endsWith('.sql')) return 'sql';
  if (lang === 'shell' || lower.endsWith('.sh') || lower.endsWith('.bash') || lower.endsWith('.zsh') || lower.endsWith('.ps1')) return 'shell';
  if (lang === 'docker' || lower === 'dockerfile' || lower.startsWith('dockerfile.') || lower.includes('docker-compose')) return 'docker';
  if (lang === 'git' || lower.startsWith('.git') || lower === 'git') return 'git';
  if (lang === 'toml' || lower.endsWith('.toml')) return 'toml';

  // 2. Action / command / toolchain detection (match executable binary, never path substrings)
  if (target) {
    const tokens = target.split(/\s+/).filter(Boolean);
    const rawBin = (tokens[0] ?? '').replace(/^.*[/\\]/, '').replace(/\.(exe|cmd|bat)$/i, '');
    // Unwrap package runners (`npx`, `pnpx`, `bunx`, `uv run`, `poetry run`, `bundle exec`)
    let bin = rawBin;
    if (['npx', 'pnpx', 'bunx'].includes(rawBin) && tokens[1]) {
      bin = tokens[1].replace(/^.*[/\\]/, '');
    } else if (['uv', 'poetry'].includes(rawBin) && tokens[1] === 'run' && tokens[2]) {
      bin = tokens[2].replace(/^.*[/\\]/, '');
    } else if (['bundle', 'bundler'].includes(rawBin) && tokens[1] === 'exec' && tokens[2]) {
      bin = tokens[2].replace(/^.*[/\\]/, '');
    }

    if (['wsl', 'bash', 'sh', 'zsh', 'fish', 'powershell', 'pwsh', 'cmd'].includes(bin)) return 'shell';
    if (['python', 'python3', 'pytest', 'pip', 'pip3', 'uv', 'poetry', 'ruff', 'mypy', 'pyright', 'uvicorn', 'fastapi', 'flask'].includes(bin)) {
      return 'python';
    }
    if (['tsc', 'tsx', 'ts-node'].includes(bin)) return 'typescript';
    if (['node', 'npm', 'npx', 'pnpm', 'pnpx', 'yarn', 'bun', 'bunx', 'deno', 'vite', 'vitest', 'jest', 'eslint'].includes(bin)) return 'node';
    if (bin === 'go' || bin === 'gofmt' || bin === 'golangci-lint') return 'go';
    if (['cargo', 'rustc', 'rustfmt', 'clippy'].includes(bin)) return 'rust';
    if (['java', 'javac', 'mvn', 'mvnw', 'gradle', 'gradlew'].includes(bin)) return 'java';
    if (['kotlinc', 'kotlin'].includes(bin)) return 'kotlin';
    if (['g++', 'clang++', 'cmake', 'ctest', 'ninja', 'meson'].includes(bin)) return 'cpp';
    if (['gcc', 'clang', 'make'].includes(bin)) return 'c';
    if (bin === 'dotnet' || bin === 'nuget') return 'csharp';
    if (bin === 'dart' || bin === 'flutter') return 'dart';
    if (bin === 'swift' || bin === 'swiftc') return 'swift';
    if (bin === 'php' || bin === 'composer' || bin === 'phpunit') return 'php';
    if (['ruby', 'bundle', 'bundler', 'gem', 'rake', 'rspec', 'rails'].includes(bin)) return 'ruby';
    if (bin === 'docker' || bin === 'docker-compose' || bin === 'podman') return 'docker';
    if (bin === 'git' || bin === 'gh') return 'git';
    if (['psql', 'sqlite3', 'mysql', 'prisma', 'alembic'].includes(bin)) return 'sql';
  }

  return 'file';
}

export const FileTechIcon: React.FC<FileTechIconProps> = ({
  fileName,
  language,
  actionTarget,
  className = 'h-4 w-4',
}) => {
  const tech = resolveTechIconId(fileName, language, actionTarget);
  const svgProps = {
    viewBox: '0 0 24 24',
    fill: 'none' as const,
    'aria-hidden': true as const,
    className: `shrink-0 bg-transparent ${className}`,
  };

  switch (tech) {
    case 'python':
      return (
        <svg {...svgProps}>
          <path
            d="M11.9 2.2C7.8 2.2 8.1 4 8.1 4v1.9h3.9v.6H6.5S3.8 6.2 3.8 10.4s2.3 4.1 2.3 4.1h1.4v-2s-.1-2.3 2.3-2.3h4s2.2.1 2.2-2.1V4.5s.3-2.3-4.1-2.3Zm-2.1 1.3a.75.75 0 1 1 0 1.5.75.75 0 0 1 0-1.5Z"
            fill="#3776AB"
          />
          <path
            d="M12.1 21.8c4.1 0 3.8-1.8 3.8-1.8v-1.9H12v-.6h5.5s2.7.3 2.7-3.9-2.3-4.1-2.3-4.1h-1.4v2s.1 2.3-2.3 2.3h-4s-2.2-.1-2.2 2.1v3.6s-.3 2.3 4.1 2.3Zm2.1-1.3a.75.75 0 1 1 0-1.5.75.75 0 0 1 0 1.5Z"
            fill="#FFD43B"
          />
        </svg>
      );

    case 'typescript':
      return (
        <svg {...svgProps}>
          <path
            d="M4.2 8.5h15.6M12 8.5V20M18.8 13.1c-.4-.7-1.1-1-2-1-1.1 0-1.9.5-1.9 1.4 0 .9.7 1.3 2 1.7 1.6.5 2.4 1.1 2.4 2.5 0 1.5-1.2 2.4-3 2.4-1.3 0-2.4-.5-3.1-1.4"
            stroke="#3178C6"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path d="M5 4.5h14" stroke="#3178C6" strokeWidth="1.5" strokeLinecap="round" opacity="0.5" />
        </svg>
      );

    case 'react':
      return (
        <svg {...svgProps}>
          <circle cx="12" cy="12" r="2.1" fill="#61DAFB" />
          <ellipse cx="12" cy="12" rx="9.2" ry="3.7" stroke="#61DAFB" strokeWidth="1.35" />
          <ellipse cx="12" cy="12" rx="9.2" ry="3.7" stroke="#61DAFB" strokeWidth="1.35" transform="rotate(60 12 12)" />
          <ellipse cx="12" cy="12" rx="9.2" ry="3.7" stroke="#61DAFB" strokeWidth="1.35" transform="rotate(120 12 12)" />
        </svg>
      );

    case 'javascript':
      return (
        <svg {...svgProps}>
          <path
            d="M9.5 6.5v8.8c0 1.8-.9 2.7-2.4 2.7-1.1 0-1.9-.5-2.4-1.3M19.3 9.5c-.4-.8-1.2-1.2-2.2-1.2-1.2 0-2.1.6-2.1 1.6 0 1 .8 1.5 2.2 1.9 1.7.5 2.6 1.2 2.6 2.8 0 1.7-1.3 2.7-3.3 2.7-1.5 0-2.7-.6-3.4-1.7"
            stroke="#F7DF1E"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case 'node':
      return (
        <svg {...svgProps}>
          <path
            d="M12 2.4 20.3 7.2v9.6L12 21.6l-8.3-4.8V7.2L12 2.4Z"
            stroke="#5FA04E"
            strokeWidth="1.8"
            strokeLinejoin="round"
          />
          <path d="M9.5 14.8V9.2l5 5.6V9.2" stroke="#5FA04E" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );

    case 'rust':
      return (
        <svg {...svgProps}>
          <circle cx="12" cy="12" r="5.6" stroke="#F74C00" strokeWidth="2.2" />
          <path
            d="M12 3.2v2.4M12 18.4v2.4M3.2 12h2.4M18.4 12h2.4M5.8 5.8l1.7 1.7M16.5 16.5l1.7 1.7M18.2 5.8l-1.7 1.7M7.5 16.5l-1.7 1.7"
            stroke="#F74C00"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <path d="M10 14.5v-5h2.7a1.6 1.6 0 0 1 0 3.2H10m2.3 0 1.8 1.8" stroke="#F74C00" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );

    case 'go':
      return (
        <svg {...svgProps}>
          <path
            d="M10.5 9.2a4.3 4.3 0 1 0 .2 5.6H7.8M17 8.4a3.6 3.6 0 1 0 0 7.2 3.6 3.6 0 0 0 0-7.2Z"
            stroke="#00ADD8"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path d="M2.5 10.5h3M1.8 13h3.2" stroke="#00ADD8" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );

    case 'java':
      return (
        <svg {...svgProps}>
          <path
            d="M7 13.5h8.5a2.2 2.2 0 0 1 0 4.4H7c-1.5 0-2.5-.8-2.5-2.2 0-1.4 1-2.2 2.5-2.2Z"
            stroke="#F89820"
            strokeWidth="1.7"
            strokeLinejoin="round"
          />
          <path
            d="M6.5 20h11M11 4.2c1.4 1.6-1.4 2.8 0 4.6M14 5c1.1 1.3-1.1 2.2 0 3.8"
            stroke="#5382A1"
            strokeWidth="1.7"
            strokeLinecap="round"
          />
        </svg>
      );

    case 'kotlin':
      return (
        <svg {...svgProps}>
          <polygon points="4,4 20,4 12,12 4,20" fill="#7F52FF" />
          <polygon points="4,20 12,12 20,20" fill="#C711E1" />
          <polygon points="12,4 20,4 12,12" fill="#E44857" />
        </svg>
      );

    case 'c':
      return (
        <svg {...svgProps}>
          <path
            d="M12 2.8 19.8 7.3v9.4L12 21.2 4.2 16.7V7.3L12 2.8Z"
            stroke="#659AD2"
            strokeWidth="1.8"
            strokeLinejoin="round"
          />
          <path d="M14.7 9.4a3.6 3.6 0 1 0 0 5.2" stroke="#659AD2" strokeWidth="2.1" strokeLinecap="round" />
        </svg>
      );

    case 'cpp':
      return (
        <svg {...svgProps}>
          <path
            d="M12 2.8 19.8 7.3v9.4L12 21.2 4.2 16.7V7.3L12 2.8Z"
            stroke="#00599C"
            strokeWidth="1.8"
            strokeLinejoin="round"
          />
          <path d="M11.6 9.5a3.3 3.3 0 1 0 0 5" stroke="#659AD2" strokeWidth="2" strokeLinecap="round" />
          <path d="M13.8 12h2.6M15.1 10.7v2.6M17.2 12h2.2M18.3 10.9v2.2" stroke="#659AD2" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      );

    case 'csharp':
      return (
        <svg {...svgProps}>
          <path
            d="M12 2.8 19.8 7.3v9.4L12 21.2 4.2 16.7V7.3L12 2.8Z"
            stroke="#9B4F96"
            strokeWidth="1.8"
            strokeLinejoin="round"
          />
          <path d="M11.8 9.4a3.4 3.4 0 1 0 0 5.2" stroke="#9B4F96" strokeWidth="2" strokeLinecap="round" />
          <path d="M14.5 10.3v3.4M16.5 10.3v3.4M13.6 11.4h3.8M13.6 12.8h3.8" stroke="#9B4F96" strokeWidth="1.35" strokeLinecap="round" />
        </svg>
      );

    case 'dart':
      return (
        <svg {...svgProps}>
          <path d="M6.2 7.5 13 3.2l7 7-3.4 8.5-7.4-2.2-3-9Z" fill="#0175C2" />
          <path d="M6.2 7.5 13 14.3v5.7l-6.8-3.5V7.5Z" fill="#29B6F6" />
          <path d="M13 3.2 20 10.2h-7V3.2Z" fill="#02569B" />
        </svg>
      );

    case 'swift':
      return (
        <svg {...svgProps}>
          <path
            d="M19.8 16.4c.7-2.8-.2-6.5-3.2-9.6 1.5 2.4 1.6 4.7.8 6.4-2.4-1.7-5.1-4.3-7.6-7.2 1.4 2.6 3.5 5 5.4 6.8-2.6-1.3-5.3-3.4-7.8-6 1.7 2.8 4 5.3 6.3 7.1-2.6.8-5.3.4-8.2-1.4 2.4 3.3 6.3 5.2 10.3 4.8 1.5-.1 2.7.5 3.8 1.4.2-.8.3-1.5.2-2.3Z"
            fill="#F05138"
          />
        </svg>
      );

    case 'php':
      return (
        <svg {...svgProps}>
          <ellipse cx="12" cy="12" rx="9.5" ry="5.5" stroke="#777BB4" strokeWidth="1.7" />
          <path
            d="M6.8 14.3V9.7h1.9a1.2 1.2 0 0 1 0 2.4H6.8M11.3 9.7v4.6m0-2.4h2.1v2.4M15.4 14.3V9.7h1.9a1.2 1.2 0 0 1 0 2.4h-1.9"
            stroke="#777BB4"
            strokeWidth="1.45"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case 'ruby':
      return (
        <svg {...svgProps}>
          <polygon points="7.5,4.5 16.5,4.5 20.5,9.5 12,19.5 3.5,9.5" stroke="#CC342D" strokeWidth="1.7" fill="rgba(204,52,45,0.16)" strokeLinejoin="round" />
          <path d="M3.5 9.5h17M7.5 4.5 12 19.5 16.5 4.5" stroke="#CC342D" strokeWidth="1.3" strokeLinejoin="round" />
        </svg>
      );

    case 'vue':
      return (
        <svg {...svgProps}>
          <polygon points="3,5 7,5 12,13.5 17,5 21,5 12,20" fill="#41B883" />
          <polygon points="7,5 10,5 12,8.5 14,5 17,5 12,13.5" fill="#35495E" />
        </svg>
      );

    case 'svelte':
      return (
        <svg {...svgProps}>
          <path
            d="M17.2 5.4c-1.8-2.2-5-2.6-7.3-1l-4 2.7a5.1 5.1 0 0 0-1.9 6 4.7 4.7 0 0 0-.6 4.2c1 2.7 4.2 3.9 6.8 2.4l4.1-2.6a5.1 5.1 0 0 0 1.9-6 4.7 4.7 0 0 0 1-5.7Z"
            stroke="#FF3E00"
            strokeWidth="1.9"
            strokeLinejoin="round"
          />
        </svg>
      );

    case 'html':
      return (
        <svg {...svgProps}>
          <path d="M4.5 3.5h15l-1.4 14.7L12 20.5l-6.1-2.3L4.5 3.5Z" stroke="#E34F26" strokeWidth="1.8" strokeLinejoin="round" />
          <path d="M8.2 8h7.6M8.5 11.5h7l-.4 4.2-3.1 1-3.1-1-.2-1.8" stroke="#E34F26" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );

    case 'css':
      return (
        <svg {...svgProps}>
          <path d="M4.5 3.5h15l-1.4 14.7L12 20.5l-6.1-2.3L4.5 3.5Z" stroke="#1572B6" strokeWidth="1.8" strokeLinejoin="round" />
          <path d="M8.2 8h7.6l-3.6 3.5h3.2l-.4 4.2-3 1-3-1-.2-1.8" stroke="#33A9DC" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );

    case 'json':
      return (
        <svg {...svgProps}>
          <path
            d="M9 5c-1.7 0-2.5.9-2.5 2.5v2.3c0 1.2-.7 2-1.8 2.2 1.1.2 1.8 1 1.8 2.2v2.3C6.5 18.1 7.3 19 9 19M15 5c1.7 0 2.5.9 2.5 2.5v2.3c0 1.2.7 2 1.8 2.2-1.1.2-1.8 1-1.8 2.2v2.3c0 1.6-.8 2.5-2.5 2.5"
            stroke="#F59E0B"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case 'yaml':
      return (
        <svg {...svgProps}>
          <path d="M6 6.5 10.5 12v5.5M15 6.5 10.5 12" stroke="#CB171E" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="17.5" cy="15.5" r="1.5" fill="#F472B6" />
        </svg>
      );

    case 'markdown':
      return (
        <svg {...svgProps}>
          <path
            d="M4 16.5v-9l4 4.5 4-4.5v9M17.5 7.5v8.5m0 0-2.5-2.5m2.5 2.5 2.5-2.5"
            stroke="#94A3B8"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case 'sql':
      return (
        <svg {...svgProps}>
          <ellipse cx="12" cy="6.2" rx="7" ry="2.6" stroke="#818CF8" strokeWidth="1.7" />
          <path d="M5 6.2v11.6c0 1.4 3.1 2.6 7 2.6s7-1.2 7-2.6V6.2M5 12c0 1.4 3.1 2.6 7 2.6s7-1.2 7-2.6" stroke="#818CF8" strokeWidth="1.7" />
        </svg>
      );

    case 'shell':
      return (
        <svg {...svgProps}>
          <path d="M5.5 7.5 10.5 12l-5 4.5M12.5 16.5h6" stroke="#4ADE80" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );

    case 'docker':
      return (
        <svg {...svgProps}>
          <path
            d="M4 13.5h15.5c-.5 3.6-3.4 6-7.8 6-4.7 0-7.7-2.4-7.7-6Z"
            stroke="#2496ED"
            strokeWidth="1.7"
            strokeLinejoin="round"
          />
          <path
            d="M7 10.5h2v2H7zM10 10.5h2v2h-2zM13 10.5h2v2h-2zM10 7.5h2v2h-2zM13 7.5h2v2h-2z"
            fill="#2496ED"
          />
        </svg>
      );

    case 'git':
      return (
        <svg {...svgProps}>
          <circle cx="7" cy="6.5" r="2" stroke="#F05032" strokeWidth="1.8" />
          <circle cx="7" cy="17.5" r="2" stroke="#F05032" strokeWidth="1.8" />
          <circle cx="17" cy="9.5" r="2" stroke="#F05032" strokeWidth="1.8" />
          <path d="M7 8.5v7M7 8.5c0 2.5 2 3.5 8 1.5" stroke="#F05032" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      );

    case 'toml':
      return (
        <svg {...svgProps}>
          <path d="M7.5 5.5H5v13h2.5M16.5 5.5H19v13h-2.5M9 9.5h6M12 9.5v6.5" stroke="#9C4121" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );

    default:
      return (
        <svg {...svgProps}>
          <path
            d="M7 3.5h6.5L18 8v12.5H7V3.5Z"
            stroke="#94A3B8"
            strokeWidth="1.7"
            strokeLinejoin="round"
          />
          <path d="M13.5 3.5V8H18" stroke="#94A3B8" strokeWidth="1.7" strokeLinejoin="round" />
        </svg>
      );
  }
};
