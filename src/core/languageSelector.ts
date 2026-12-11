import fs from 'node:fs';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';

export type SupportedLanguageId =
  | 'python'
  | 'typescript'
  | 'javascript'
  | 'go'
  | 'rust'
  | 'java'
  | 'kotlin'
  | 'c'
  | 'cpp'
  | 'csharp'
  | 'dart'
  | 'swift'
  | 'php'
  | 'ruby';

export interface LanguageCommands {
  install?: string;
  build?: string;
  test?: string;
  lint?: string;
  run?: string;
}

export interface DetectedStackEntry {
  language: SupportedLanguageId;
  displayName: string;
  location: string; // '.' for root or relative subdir e.g. 'apps/web'
  manifests: string[];
  frameworks: string[];
  fileCount: number;
  commands: LanguageCommands;
}

export interface ProjectStackAnalysis {
  primaryLanguage: SupportedLanguageId | null;
  languages: SupportedLanguageId[];
  isEmptyOrNew: boolean;
  isMonorepo: boolean;
  isPolyglot: boolean;
  stacks: DetectedStackEntry[];
  summary: string;
}

export interface ToolchainProbeResult {
  available: Record<string, boolean>;
  availableList: string[];
  missingNotable: string[];
}

export interface LanguageSelectionRecommendation {
  recommendedLanguages: SupportedLanguageId[];
  rationale: string;
  explicitUserPreference: SupportedLanguageId | null;
  isPolyglotRecommended: boolean;
  toolchainStatus: Array<{
    language: SupportedLanguageId;
    requiredTools: string[];
    installedTools: string[];
    missingTools: string[];
    remediation?: string;
  }>;
  commandsByLanguage: Partial<Record<SupportedLanguageId, LanguageCommands>>;
}

const DISPLAY_NAMES: Record<SupportedLanguageId, string> = {
  python: 'Python',
  typescript: 'TypeScript',
  javascript: 'JavaScript',
  go: 'Go',
  rust: 'Rust',
  java: 'Java',
  kotlin: 'Kotlin',
  c: 'C',
  cpp: 'C++',
  csharp: 'C#',
  dart: 'Dart',
  swift: 'Swift',
  php: 'PHP',
  ruby: 'Ruby',
};

const DEFAULT_COMMANDS: Record<SupportedLanguageId, LanguageCommands> = {
  typescript: {
    install: 'npm install',
    build: 'npm run build',
    test: 'npm test',
    lint: 'npx tsc --noEmit',
    run: 'npm run dev',
  },
  javascript: {
    install: 'npm install',
    build: 'npm run build',
    test: 'npm test',
    lint: 'npx eslint .',
    run: 'node index.js',
  },
  python: {
    install: 'pip install -r requirements.txt',
    test: 'pytest',
    lint: 'ruff check .',
    run: 'python3 main.py',
  },
  go: {
    install: 'go mod tidy',
    build: 'go build ./...',
    test: 'go test ./...',
    lint: 'go vet ./...',
    run: 'go run .',
  },
  rust: {
    install: 'cargo fetch',
    build: 'cargo build',
    test: 'cargo test',
    lint: 'cargo clippy',
    run: 'cargo run',
  },
  java: {
    build: 'mvn compile',
    test: 'mvn test',
    run: 'mvn exec:java',
  },
  kotlin: {
    build: './gradlew build',
    test: './gradlew test',
    run: './gradlew run',
  },
  c: {
    build: 'cmake -B build && cmake --build build',
    test: 'ctest --test-dir build',
    run: 'gcc main.c -o main',
  },
  cpp: {
    build: 'cmake -B build && cmake --build build',
    test: 'ctest --test-dir build',
    run: 'g++ -std=c++20 main.cpp -o main',
  },
  csharp: {
    install: 'dotnet restore',
    build: 'dotnet build',
    test: 'dotnet test',
    run: 'dotnet run',
  },
  dart: {
    install: 'dart pub get',
    build: 'dart compile exe bin/main.dart',
    test: 'dart test',
    lint: 'dart analyze',
    run: 'dart run',
  },
  swift: {
    build: 'swift build',
    test: 'swift test',
    run: 'swift run',
  },
  php: {
    install: 'composer install',
    test: 'vendor/bin/phpunit',
    lint: 'php -l',
    run: 'php -S 127.0.0.1:8000',
  },
  ruby: {
    install: 'bundle install',
    test: 'bundle exec rspec',
    run: 'ruby main.rb',
  },
};

const REQUIRED_TOOLS_BY_LANG: Record<SupportedLanguageId, string[]> = {
  typescript: ['node', 'npm'],
  javascript: ['node', 'npm'],
  python: ['python3', 'python'],
  go: ['go'],
  rust: ['cargo', 'rustc'],
  java: ['java', 'javac'],
  kotlin: ['kotlinc', 'gradle', 'java'],
  c: ['gcc', 'clang', 'cmake'],
  cpp: ['g++', 'clang++', 'cmake'],
  csharp: ['dotnet'],
  dart: ['dart', 'flutter'],
  swift: ['swift'],
  php: ['php', 'composer'],
  ruby: ['ruby', 'bundle'],
};

const EXT_TO_LANGUAGE: Array<[RegExp, SupportedLanguageId]> = [
  [/\.(ts|tsx|mts|cts)$/i, 'typescript'],
  [/\.(js|jsx|mjs|cjs)$/i, 'javascript'],
  [/\.py$/i, 'python'],
  [/\.go$/i, 'go'],
  [/\.rs$/i, 'rust'],
  [/\.java$/i, 'java'],
  [/\.(kt|kts)$/i, 'kotlin'],
  [/\.(cpp|cc|cxx|hpp|hh|hxx)$/i, 'cpp'],
  [/\.(c|h)$/i, 'c'],
  [/\.cs$/i, 'csharp'],
  [/\.dart$/i, 'dart'],
  [/\.swift$/i, 'swift'],
  [/\.php$/i, 'php'],
  [/\.rb$/i, 'ruby'],
];

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'target',
  '.next',
  '.nuxt',
  '.venv',
  'venv',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  'vendor',
  '.gradle',
  'bin',
  'obj',
  '.dart_tool',
  '.aistudio',
]);

function safeReadText(filePath: string, maxChars = 16000): string {
  try {
    return fs.readFileSync(filePath, 'utf8').slice(0, maxChars);
  } catch {
    return '';
  }
}

function detectFrameworksInDir(dirPath: string, lang: SupportedLanguageId, manifests: string[]): {
  frameworks: string[];
  commandsOverride: Partial<LanguageCommands>;
} {
  const frameworks: string[] = [];
  const commandsOverride: Partial<LanguageCommands> = {};

  if ((lang === 'typescript' || lang === 'javascript') && manifests.includes('package.json')) {
    const raw = safeReadText(path.join(dirPath, 'package.json'));
    try {
      const pkg = JSON.parse(raw) as {
        scripts?: Record<string, string>;
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const deps = new Set([
        ...Object.keys(pkg.dependencies ?? {}),
        ...Object.keys(pkg.devDependencies ?? {}),
      ]);
      if (deps.has('next')) frameworks.push('Next.js');
      if (deps.has('react')) frameworks.push('React');
      if (deps.has('vue')) frameworks.push('Vue');
      if (deps.has('svelte')) frameworks.push('Svelte');
      if (deps.has('express')) frameworks.push('Express');
      if (deps.has('fastify')) frameworks.push('Fastify');
      if (deps.has('@nestjs/core')) frameworks.push('NestJS');
      if (deps.has('hono')) frameworks.push('Hono');
      if (deps.has('vite')) frameworks.push('Vite');
      if (deps.has('vitest')) frameworks.push('Vitest');
      if (deps.has('jest')) frameworks.push('Jest');
      if (deps.has('tailwindcss')) frameworks.push('Tailwind CSS');

      const pm = manifests.includes('pnpm-lock.yaml')
        ? 'pnpm'
        : manifests.includes('yarn.lock')
          ? 'yarn'
          : manifests.includes('bun.lock') || manifests.includes('bun.lockb')
            ? 'bun'
            : 'npm';
      commandsOverride.install = pm === 'npm' ? 'npm install' : `${pm} install`;
      if (pkg.scripts?.build) commandsOverride.build = `${pm} run build`;
      if (pkg.scripts?.test) commandsOverride.test = `${pm} test`;
      if (pkg.scripts?.lint) commandsOverride.lint = `${pm} run lint`;
      if (pkg.scripts?.dev) commandsOverride.run = `${pm} run dev`;
      else if (pkg.scripts?.start) commandsOverride.run = `${pm} start`;
    } catch {
      // ignore invalid json
    }
  } else if (lang === 'python') {
    const pyText = [
      manifests.includes('pyproject.toml') ? safeReadText(path.join(dirPath, 'pyproject.toml')) : '',
      manifests.includes('requirements.txt') ? safeReadText(path.join(dirPath, 'requirements.txt')) : '',
    ].join('\n');
    if (/\bfastapi\b/i.test(pyText)) frameworks.push('FastAPI');
    if (/\bdjango\b/i.test(pyText)) frameworks.push('Django');
    if (/\bflask\b/i.test(pyText)) frameworks.push('Flask');
    if (/\bpytest\b/i.test(pyText)) frameworks.push('pytest');
    if (/\b(torch|pytorch|tensorflow|scikit-learn|pandas|numpy)\b/i.test(pyText)) frameworks.push('ML/Data');
    if (manifests.includes('uv.lock')) {
      commandsOverride.install = 'uv sync';
      commandsOverride.run = 'uv run python main.py';
    } else if (manifests.includes('poetry.lock')) {
      commandsOverride.install = 'poetry install';
      commandsOverride.test = 'poetry run pytest';
    }
  } else if (lang === 'go' && manifests.includes('go.mod')) {
    const goMod = safeReadText(path.join(dirPath, 'go.mod'));
    if (/gin-gonic\/gin/i.test(goMod)) frameworks.push('Gin');
    if (/labstack\/echo/i.test(goMod)) frameworks.push('Echo');
    if (/gofiber\/fiber/i.test(goMod)) frameworks.push('Fiber');
    if (/go-chi\/chi/i.test(goMod)) frameworks.push('Chi');
  } else if (lang === 'rust' && manifests.includes('Cargo.toml')) {
    const cargo = safeReadText(path.join(dirPath, 'Cargo.toml'));
    if (/\baxum\b/i.test(cargo)) frameworks.push('Axum');
    if (/\bactix-web\b/i.test(cargo)) frameworks.push('Actix-web');
    if (/\btokio\b/i.test(cargo)) frameworks.push('Tokio');
    if (/\brocket\b/i.test(cargo)) frameworks.push('Rocket');
  } else if (lang === 'java' || lang === 'kotlin') {
    const jvmText = [
      manifests.includes('pom.xml') ? safeReadText(path.join(dirPath, 'pom.xml')) : '',
      manifests.includes('build.gradle') ? safeReadText(path.join(dirPath, 'build.gradle')) : '',
      manifests.includes('build.gradle.kts') ? safeReadText(path.join(dirPath, 'build.gradle.kts')) : '',
    ].join('\n');
    if (/spring-boot/i.test(jvmText)) frameworks.push('Spring Boot');
    if (/\bktor\b/i.test(jvmText)) frameworks.push('Ktor');
    if (manifests.some((m) => m.startsWith('build.gradle'))) {
      const gradleCmd = fs.existsSync(path.join(dirPath, 'gradlew')) ? './gradlew' : 'gradle';
      commandsOverride.build = `${gradleCmd} build`;
      commandsOverride.test = `${gradleCmd} test`;
      commandsOverride.run = `${gradleCmd} run`;
    }
  } else if (lang === 'dart' && manifests.includes('pubspec.yaml')) {
    const pub = safeReadText(path.join(dirPath, 'pubspec.yaml'));
    if (/flutter:/i.test(pub)) {
      frameworks.push('Flutter');
      commandsOverride.install = 'flutter pub get';
      commandsOverride.test = 'flutter test';
      commandsOverride.build = 'flutter build';
      commandsOverride.run = 'flutter run';
    }
  } else if (lang === 'php' && manifests.includes('composer.json')) {
    const comp = safeReadText(path.join(dirPath, 'composer.json'));
    if (/laravel\/framework/i.test(comp)) frameworks.push('Laravel');
    if (/symfony\//i.test(comp)) frameworks.push('Symfony');
  } else if (lang === 'ruby' && manifests.includes('Gemfile')) {
    const gem = safeReadText(path.join(dirPath, 'Gemfile'));
    if (/['"]rails['"]/i.test(gem)) {
      frameworks.push('Ruby on Rails');
      commandsOverride.run = 'bundle exec rails server';
    }
  }

  return { frameworks, commandsOverride };
}

function scanDirectoryForStacks(
  dirPath: string,
  relLocation: string
): DetectedStackEntry[] {
  if (!fs.existsSync(dirPath)) return [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return [];
  }

  const fileNames = entries.filter((e) => e.isFile()).map((e) => e.name);
  const manifestsByLang = new Map<SupportedLanguageId, Set<string>>();
  const addManifest = (lang: SupportedLanguageId, name: string) => {
    if (!manifestsByLang.has(lang)) manifestsByLang.set(lang, new Set());
    manifestsByLang.get(lang)!.add(name);
  };

  for (const name of fileNames) {
    const lower = name.toLowerCase();
    if (lower === 'tsconfig.json') addManifest('typescript', name);
    if (lower === 'package.json' || lower === 'pnpm-lock.yaml' || lower === 'yarn.lock' || lower === 'bun.lock' || lower === 'bun.lockb') {
      const targetLang: SupportedLanguageId = fileNames.some((f) => f.toLowerCase() === 'tsconfig.json')
        ? 'typescript'
        : 'javascript';
      addManifest(targetLang, name);
    }
    if (['pyproject.toml', 'requirements.txt', 'setup.py', 'setup.cfg', 'pipfile', 'uv.lock', 'poetry.lock'].includes(lower)) {
      addManifest('python', name);
    }
    if (lower === 'go.mod' || lower === 'go.sum') addManifest('go', name);
    if (lower === 'cargo.toml' || lower === 'cargo.lock') addManifest('rust', name);
    if (lower === 'pom.xml') addManifest('java', name);
    if (lower === 'build.gradle.kts') addManifest('kotlin', name);
    if (lower === 'build.gradle') {
      // Could be Java or Kotlin; default Java unless .kt files exist
      addManifest('java', name);
    }
    if (lower === 'cmakelists.txt' || lower === 'meson.build' || lower === 'makefile') {
      addManifest('cpp', name);
    }
    if (lower.endsWith('.csproj') || lower.endsWith('.sln') || lower === 'global.json') {
      addManifest('csharp', name);
    }
    if (lower === 'pubspec.yaml') addManifest('dart', name);
    if (lower === 'package.swift') addManifest('swift', name);
    if (lower === 'composer.json') addManifest('php', name);
    if (lower === 'gemfile') addManifest('ruby', name);
  }

  // Count source files up to depth 3 inside this unit (excluding nested workspace dirs)
  const fileCounts = new Map<SupportedLanguageId, number>();
  const countWalk = (cur: string, depth: number) => {
    if (depth > 3) return;
    let list: fs.Dirent[];
    try {
      list = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of list) {
      if (item.isDirectory()) {
        if (!IGNORED_DIRS.has(item.name)) {
          countWalk(path.join(cur, item.name), depth + 1);
        }
        continue;
      }
      if (!item.isFile()) continue;
      for (const [rx, lang] of EXT_TO_LANGUAGE) {
        if (rx.test(item.name)) {
          fileCounts.set(lang, (fileCounts.get(lang) ?? 0) + 1);
          break;
        }
      }
    }
  };
  countWalk(dirPath, 0);

  // If C++ manifest was added solely from CMakeLists.txt/Makefile but only .c files exist, attribute to C
  if (manifestsByLang.has('cpp') && (fileCounts.get('cpp') ?? 0) === 0 && (fileCounts.get('c') ?? 0) > 0) {
    const m = manifestsByLang.get('cpp')!;
    manifestsByLang.delete('cpp');
    for (const f of m) addManifest('c', f);
  }
  // Same for build.gradle + Kotlin files
  if (manifestsByLang.has('java') && (fileCounts.get('kotlin') ?? 0) > (fileCounts.get('java') ?? 0)) {
    const m = manifestsByLang.get('java')!;
    if (m.has('build.gradle') && !m.has('pom.xml')) {
      manifestsByLang.delete('java');
      for (const f of m) addManifest('kotlin', f);
    }
  }
  // If package.json exists with .ts files anywhere in subtree, prefer typescript
  if (manifestsByLang.has('javascript') && (fileCounts.get('typescript') ?? 0) > 0) {
    const m = manifestsByLang.get('javascript')!;
    manifestsByLang.delete('javascript');
    for (const f of m) addManifest('typescript', f);
  }

  const allLangs = new Set<SupportedLanguageId>([...manifestsByLang.keys(), ...fileCounts.keys()]);
  const results: DetectedStackEntry[] = [];

  for (const lang of allLangs) {
    const manifests = [...(manifestsByLang.get(lang) ?? [])].sort();
    const count = fileCounts.get(lang) ?? 0;
    if (manifests.length === 0 && count === 0) continue;
    const { frameworks, commandsOverride } = detectFrameworksInDir(dirPath, lang, manifests);
    results.push({
      language: lang,
      displayName: DISPLAY_NAMES[lang],
      location: relLocation,
      manifests,
      frameworks,
      fileCount: count,
      commands: { ...DEFAULT_COMMANDS[lang], ...commandsOverride },
    });
  }

  return results.sort((a, b) => (b.manifests.length * 10 + b.fileCount) - (a.manifests.length * 10 + a.fileCount));
}

export function analyzeProjectStacks(
  workspaceRoot: string,
  secondaryRoots: Array<{ name: string; path: string }> = []
): ProjectStackAnalysis {
  const stacks: DetectedStackEntry[] = [];
  const candidateDirs: Array<{ abs: string; rel: string }> = [];

  if (workspaceRoot && fs.existsSync(workspaceRoot)) {
    candidateDirs.push({ abs: workspaceRoot, rel: '.' });
    try {
      const topDirs = fs
        .readdirSync(workspaceRoot, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !IGNORED_DIRS.has(d.name) && !d.name.startsWith('.'));

      const MONOREPO_CONTAINER_NAMES = new Set([
        'apps',
        'packages',
        'services',
        'libs',
        'crates',
        'cmd',
        'modules',
        'backend',
        'frontend',
        'server',
        'client',
        'api',
        'web',
        'mobile',
      ]);

      for (const d of topDirs) {
        const subAbs = path.join(workspaceRoot, d.name);
        if (MONOREPO_CONTAINER_NAMES.has(d.name.toLowerCase())) {
          // Check direct folder and 1 level deeper (e.g. apps/web, services/billing)
          candidateDirs.push({ abs: subAbs, rel: d.name });
          try {
            const nested = fs
              .readdirSync(subAbs, { withFileTypes: true })
              .filter((n) => n.isDirectory() && !IGNORED_DIRS.has(n.name) && !n.name.startsWith('.'));
            for (const n of nested.slice(0, 12)) {
              candidateDirs.push({ abs: path.join(subAbs, n.name), rel: `${d.name}/${n.name}` });
            }
          } catch {
            // ignore
          }
        }
      }
    } catch {
      // ignore
    }
  }

  for (const sec of secondaryRoots) {
    if (sec.path && fs.existsSync(sec.path)) {
      candidateDirs.push({ abs: sec.path, rel: `@${sec.name}` });
    }
  }

  // Deduplicate exact manifest stacks when root already scanned subfiles
  const seenKeys = new Set<string>();
  for (const dir of candidateDirs) {
    const found = scanDirectoryForStacks(dir.abs, dir.rel);
    for (const entry of found) {
      // Avoid noisy sub-folder duplicates unless the sub-folder has its own manifest
      if (dir.rel !== '.' && entry.manifests.length === 0) continue;
      const key = `${entry.location}:${entry.language}`;
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        stacks.push(entry);
      }
    }
  }

  const languageScores = new Map<SupportedLanguageId, number>();
  for (const s of stacks) {
    const score = s.manifests.length * 15 + s.fileCount + (s.location === '.' ? 5 : 0);
    languageScores.set(s.language, (languageScores.get(s.language) ?? 0) + score);
  }
  const languages = [...languageScores.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([lang]) => lang);

  const primaryLanguage = languages[0] ?? null;
  const subLocations = new Set(stacks.filter((s) => s.location !== '.' && s.manifests.length > 0).map((s) => s.location));
  const isMonorepo = subLocations.size >= 2 || (subLocations.size >= 1 && stacks.some((s) => s.location === '.'));
  const isPolyglot = languages.length >= 2;
  const isEmptyOrNew = stacks.length === 0;

  const summary = isEmptyOrNew
    ? 'New or empty workspace (no existing language manifests detected).'
    : stacks
        .map((s) => {
          const fw = s.frameworks.length > 0 ? ` [${s.frameworks.join(', ')}]` : '';
          const mf = s.manifests.length > 0 ? ` (${s.manifests.join(', ')})` : '';
          return `${s.location}: ${s.displayName}${fw}${mf} — ${s.fileCount} source file(s)`;
        })
        .join('\n');

  return {
    primaryLanguage,
    languages,
    isEmptyOrNew,
    isMonorepo,
    isPolyglot,
    stacks,
    summary,
  };
}

let cachedToolchainProbe: { ts: number; result: ToolchainProbeResult } | null = null;
const PROBE_BINARIES = [
  'node',
  'npm',
  'pnpm',
  'yarn',
  'bun',
  'deno',
  'python3',
  'python',
  'uv',
  'pip',
  'go',
  'cargo',
  'rustc',
  'java',
  'javac',
  'mvn',
  'gradle',
  'kotlinc',
  'gcc',
  'g++',
  'clang',
  'cmake',
  'make',
  'dotnet',
  'dart',
  'flutter',
  'swift',
  'php',
  'composer',
  'ruby',
  'bundle',
  'git',
  'docker',
];

let asyncProbeInFlight: Promise<ToolchainProbeResult> | null = null;
const TOOLCHAIN_CACHE_TTL_MS = 15 * 60_000;

function commandExistsSync(bin: string): boolean {
  const probeCmd = process.platform === 'win32' ? 'where' : 'which';
  try {
    execFileSync(probeCmd, [bin], { stdio: 'ignore', timeout: 1200 });
    return true;
  } catch {
    return false;
  }
}

function commandExistsAsync(bin: string): Promise<boolean> {
  const probeCmd = process.platform === 'win32' ? 'where' : 'which';
  return new Promise((resolve) => {
    execFile(probeCmd, [bin], { timeout: 1200 }, (err) => {
      resolve(!err);
    });
  });
}

/**
 * Non-blocking parallel toolchain detector that probes all 33 binaries concurrently
 * without stalling Node's event loop on Windows `where` calls.
 */
export async function detectInstalledToolchainsAsync(forceRefresh = false): Promise<ToolchainProbeResult> {
  const now = Date.now();
  if (!forceRefresh && cachedToolchainProbe && now - cachedToolchainProbe.ts < TOOLCHAIN_CACHE_TTL_MS) {
    return cachedToolchainProbe.result;
  }
  if (asyncProbeInFlight && !forceRefresh) {
    return asyncProbeInFlight;
  }

  asyncProbeInFlight = (async () => {
    const checks = await Promise.all(PROBE_BINARIES.map(async (bin) => ({ bin, ok: await commandExistsAsync(bin) })));
    const available: Record<string, boolean> = {};
    const availableList: string[] = [];
    const missingNotable: string[] = [];
    for (const { bin, ok } of checks) {
      available[bin] = ok;
      if (ok) availableList.push(bin);
      else missingNotable.push(bin);
    }
    const result: ToolchainProbeResult = { available, availableList, missingNotable };
    cachedToolchainProbe = { ts: Date.now(), result };
    return result;
  })();

  try {
    return await asyncProbeInFlight;
  } finally {
    asyncProbeInFlight = null;
  }
}

export function detectInstalledToolchains(forceRefresh = false): ToolchainProbeResult {
  const now = Date.now();
  if (!forceRefresh && cachedToolchainProbe) {
    if (now - cachedToolchainProbe.ts >= TOOLCHAIN_CACHE_TTL_MS) {
      // Trigger non-blocking background refresh while returning warm snapshot immediately
      void detectInstalledToolchainsAsync(true);
    }
    return cachedToolchainProbe.result;
  }

  const available: Record<string, boolean> = {};
  const availableList: string[] = [];
  const missingNotable: string[] = [];

  for (const bin of PROBE_BINARIES) {
    const ok = commandExistsSync(bin);
    available[bin] = ok;
    if (ok) {
      availableList.push(bin);
    } else {
      missingNotable.push(bin);
    }
  }

  const result: ToolchainProbeResult = { available, availableList, missingNotable };
  cachedToolchainProbe = { ts: now, result };
  return result;
}

const EXPLICIT_LANGUAGE_PATTERNS: Array<[RegExp, SupportedLanguageId]> = [
  [/\b(typescript|ts|tsx|nest\.?js|next\.?js)\b/i, 'typescript'],
  [/\b(javascript|node\.?js|express\.?js|vanilla\s+js)\b/i, 'javascript'],
  [/\b(rust|cargo|tokio|axum|actix)\b/i, 'rust'],
  [/\b(golang|go\s+service|go\s+api|go\s+cli|\bin\s+go\b|\busing\s+go\b|\bwith\s+go\b)/i, 'go'],
  [/\b(java|spring\s*boot|maven)\b/i, 'java'],
  [/\b(kotlin|ktor|jetpack\s+compose)\b/i, 'kotlin'],
  [/\b(c\+\+|cpp|cmake)\b/i, 'cpp'],
  [/\b(\bin\s+c\b|\busing\s+c\b|\bc\s+program|\bc\s+library)\b/i, 'c'],
  [/\b(c#|csharp|\.net|dotnet|asp\.net)\b/i, 'csharp'],
  [/\b(dart|flutter)\b/i, 'dart'],
  [/\b(swift|swiftui|xcode)\b/i, 'swift'],
  [/\b(php|laravel|symfony|composer)\b/i, 'php'],
  [/\b(ruby|rails|sinatra)\b/i, 'ruby'],
  [/\b(python|fastapi|django|flask|pytorch|tensorflow|scikit-learn|pandas|numpy)\b/i, 'python'],
];

export function detectExplicitUserLanguage(prompt: string): SupportedLanguageId | null {
  const text = (prompt || '').trim();
  if (!text) return null;
  for (const [rx, lang] of EXPLICIT_LANGUAGE_PATTERNS) {
    if (rx.test(text)) return lang;
  }
  return null;
}

/**
 * Selects the optimal language(s) and technology stack objectively:
 * 1. Honor explicit user preferences first.
 * 2. In existing/monorepo projects, follow established languages and conventions.
 * 3. In new projects, select by workload suitability (never defaulting to Python unnecessarily).
 */
export function selectLanguageStrategy(input: {
  prompt: string;
  projectAnalysis: ProjectStackAnalysis;
  toolchains?: ToolchainProbeResult;
}): LanguageSelectionRecommendation {
  const { prompt, projectAnalysis } = input;
  const toolchains = input.toolchains ?? detectInstalledToolchains();
  const explicit = detectExplicitUserLanguage(prompt);
  const lower = (prompt || '').toLowerCase();

  let recommended: SupportedLanguageId[] = [];
  let rationale = '';
  let isPolyglotRecommended = false;

  if (explicit) {
    recommended = [explicit];
    rationale = `Explicit user preference detected for ${DISPLAY_NAMES[explicit]}.`;
    // Detect genuine polyglot combination (e.g., frontend + explicit ML backend or vice versa)
    if (explicit === 'python' && /\b(react|next|vue|svelte|frontend|dashboard|ui)\b/i.test(lower)) {
      recommended = ['typescript', 'python'];
      isPolyglotRecommended = true;
      rationale = 'Polyglot workload: TypeScript frontend paired with Python backend/ML services as requested.';
    }
  } else if (!projectAnalysis.isEmptyOrNew && projectAnalysis.languages.length > 0) {
    recommended = [...projectAnalysis.languages];
    isPolyglotRecommended = projectAnalysis.isPolyglot;
    rationale = projectAnalysis.isPolyglot
      ? `Existing polyglot/monorepo workspace detected (${projectAnalysis.languages.map((l) => DISPLAY_NAMES[l]).join(', ')}). Follow each service/module's established stack.`
      : `Existing ${DISPLAY_NAMES[projectAnalysis.languages[0]]} project detected. Preserve existing language, frameworks, and conventions.`;
  } else {
    // Greenfield / New project: evaluate engineering workload objectively without Python bias
    const isMlOrData =
      /\b(machine\s+learning|deep\s+learning|neural\s+net|llm\s+training|fine-?tun|pytorch|tensorflow|scikit|pandas|numpy|data\s+science|jupyter|notebook|etl\s+pipeline|computer\s+vision|nlp\s+model)\b/i.test(
        lower
      );
    const hasWebFrontend =
      /\b(web\s*app|website|dashboard|frontend|landing\s+page|saas|ui|react|portal|admin\s+panel|blog|storefront|ecommerce)\b/i.test(
        lower
      );
    const isSystemsOrPerf =
      /\b(systems?\s+programming|memory-?safe|zero-?copy|allocator|kernel|embedded|firmware|game\s+engine|raytracer|compiler|parser|wasm|webassembly|high-?throughput\s+engine|low-?latency)\b/i.test(
        lower
      );
    const isConcurrencyOrInfra =
      /\b(microservice|grpc|reverse\s+proxy|load\s+balancer|distributed\s+queue|kubernetes|k8s|operator|concurrency|network\s+daemon|webhook\s+relay|api\s+gateway)\b/i.test(
        lower
      );
    const isMobileCrossPlatform = /\b(mobile\s+app|ios\s+and\s+android|cross-?platform\s+app)\b/i.test(lower);
    const isIosMacos = /\b(ios\s+app|macos\s+app|iphone|ipad|cocoa)\b/i.test(lower);
    const isAndroid = /\b(android\s+app|play\s+store)\b/i.test(lower);
    const isEnterpriseJvm = /\b(enterprise\s+billing|banking\s+ledger|kafka\s+consumer|jvm)\b/i.test(lower);
    const isDotNet = /\b(windows\s+service|desktop\s+wpf|unity|enterprise\s+erp)\b/i.test(lower);
    const isCmsOrContent = /\b(wordpress|cms\s+plugin|php\s+site)\b/i.test(lower);

    if (isMlOrData && hasWebFrontend) {
      recommended = ['typescript', 'python'];
      isPolyglotRecommended = true;
      rationale =
        'Polyglot workload: TypeScript/React is optimal for interactive web UI, paired with Python for ML/data processing.';
    } else if (isMlOrData) {
      recommended = ['python'];
      rationale = 'ML/data-science workload genuinely suits Python and its scientific ecosystem.';
    } else if (isSystemsOrPerf) {
      recommended = ['rust'];
      rationale = 'Systems/low-latency performance workload selects Rust for memory safety and native speed.';
    } else if (isConcurrencyOrInfra) {
      recommended = ['go'];
      rationale = 'Concurrent network/infrastructure service selects Go for lightweight goroutines, static binaries, and simple deployment.';
    } else if (isIosMacos) {
      recommended = ['swift'];
      rationale = 'Apple platform native workload selects Swift.';
    } else if (isAndroid) {
      recommended = ['kotlin'];
      rationale = 'Android native workload selects Kotlin.';
    } else if (isMobileCrossPlatform) {
      recommended = ['dart'];
      rationale = 'Cross-platform mobile workload selects Dart/Flutter.';
    } else if (isEnterpriseJvm) {
      recommended = ['java'];
      rationale = 'Enterprise JVM workload selects Java.';
    } else if (isDotNet) {
      recommended = ['csharp'];
      rationale = 'Windows/.NET workload selects C#.';
    } else if (isCmsOrContent) {
      recommended = ['php'];
      rationale = 'CMS/server-rendered PHP workload selects PHP.';
    } else if (hasWebFrontend || /\b(full-?stack|api|backend|rest|graphql|cli|tool|app|server|chat)\b/i.test(lower)) {
      recommended = ['typescript'];
      rationale =
        'General web, full-stack, API, or CLI workload selects TypeScript/Node.js for end-to-end type safety and fast iteration.';
    } else {
      recommended = ['typescript'];
      rationale =
        'General-purpose software task defaults to TypeScript unless domain signals call for Go, Rust, Python, Java, C#, or another specialized stack.';
    }
  }

  const commandsByLanguage: Partial<Record<SupportedLanguageId, LanguageCommands>> = {};
  const toolchainStatus = recommended.map((lang) => {
    const existingEntry = projectAnalysis.stacks.find((s) => s.language === lang);
    commandsByLanguage[lang] = existingEntry?.commands ?? DEFAULT_COMMANDS[lang];

    const requiredTools = REQUIRED_TOOLS_BY_LANG[lang] ?? [];
    const installedTools = requiredTools.filter((t) => toolchains.available[t]);
    const missingTools = requiredTools.filter((t) => !toolchains.available[t]);
    const hasAtLeastOneCompilerOrRuntime = installedTools.length > 0;

    return {
      language: lang,
      requiredTools,
      installedTools,
      missingTools,
      remediation:
        !hasAtLeastOneCompilerOrRuntime && missingTools.length > 0
          ? `Toolchain for ${DISPLAY_NAMES[lang]} (${missingTools.join(', ')}) was not found on PATH. Check installation or ask the user before switching stacks — do NOT silently switch to Python.`
          : undefined,
    };
  });

  return {
    recommendedLanguages: recommended,
    rationale,
    explicitUserPreference: explicit,
    isPolyglotRecommended,
    toolchainStatus,
    commandsByLanguage,
  };
}
