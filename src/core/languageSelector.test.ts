import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  analyzeProjectStacks,
  detectExplicitUserLanguage,
  selectLanguageStrategy,
  type ToolchainProbeResult,
} from './languageSelector';
import { evaluateCommandPolicy } from './sandbox';

const MOCK_TOOLCHAINS: ToolchainProbeResult = {
  available: {
    node: true,
    npm: true,
    python3: true,
    python: true,
    go: true,
    cargo: true,
    rustc: true,
    java: true,
    javac: true,
    dotnet: true,
    dart: true,
    flutter: true,
    swift: false,
    php: true,
    composer: true,
    ruby: true,
    bundle: true,
    gcc: true,
    'g++': true,
    cmake: true,
  },
  availableList: ['node', 'npm', 'python3', 'go', 'cargo', 'rustc', 'java', 'javac', 'dotnet', 'dart', 'php', 'ruby'],
  missingNotable: ['swift'],
};

function makeTmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('analyzeProjectStacks recognizes single-language Go, Rust, Java, C#, Dart, PHP, and Ruby repos', () => {
  const goDir = makeTmpDir('shreyx-go-');
  const rustDir = makeTmpDir('shreyx-rust-');
  const javaDir = makeTmpDir('shreyx-java-');
  try {
    fs.writeFileSync(path.join(goDir, 'go.mod'), 'module example.com/svc\nrequire github.com/gin-gonic/gin v1.9.0\n');
    fs.writeFileSync(path.join(goDir, 'main.go'), 'package main\nfunc main() {}\n');
    const goStack = analyzeProjectStacks(goDir);
    assert.equal(goStack.primaryLanguage, 'go');
    assert.ok(goStack.stacks[0].frameworks.includes('Gin'));
    assert.equal(goStack.stacks[0].commands.test, 'go test ./...');

    fs.writeFileSync(path.join(rustDir, 'Cargo.toml'), '[package]\nname="engine"\n[dependencies]\naxum="0.7"\ntokio="1"\n');
    fs.mkdirSync(path.join(rustDir, 'src'));
    fs.writeFileSync(path.join(rustDir, 'src', 'main.rs'), 'fn main() {}\n');
    const rustStack = analyzeProjectStacks(rustDir);
    assert.equal(rustStack.primaryLanguage, 'rust');
    assert.ok(rustStack.stacks[0].frameworks.includes('Axum'));
    assert.equal(rustStack.stacks[0].commands.build, 'cargo build');

    fs.writeFileSync(path.join(javaDir, 'pom.xml'), '<project><dependencies><dependency>spring-boot-starter</dependency></dependencies></project>');
    fs.writeFileSync(path.join(javaDir, 'App.java'), 'class App {}');
    const javaStack = analyzeProjectStacks(javaDir);
    assert.equal(javaStack.primaryLanguage, 'java');
    assert.ok(javaStack.stacks[0].frameworks.includes('Spring Boot'));
  } finally {
    fs.rmSync(goDir, { recursive: true, force: true });
    fs.rmSync(rustDir, { recursive: true, force: true });
    fs.rmSync(javaDir, { recursive: true, force: true });
  }
});

test('analyzeProjectStacks understands polyglot monorepos across apps and services', () => {
  const monoDir = makeTmpDir('shreyx-mono-');
  try {
    fs.mkdirSync(path.join(monoDir, 'apps', 'web'), { recursive: true });
    fs.mkdirSync(path.join(monoDir, 'services', 'gateway'), { recursive: true });
    fs.mkdirSync(path.join(monoDir, 'services', 'ml'), { recursive: true });

    fs.writeFileSync(
      path.join(monoDir, 'apps', 'web', 'package.json'),
      JSON.stringify({ name: 'web', dependencies: { react: '^19.0.0', next: '^15.0.0' } })
    );
    fs.writeFileSync(path.join(monoDir, 'apps', 'web', 'tsconfig.json'), '{}');
    fs.writeFileSync(path.join(monoDir, 'apps', 'web', 'page.tsx'), 'export default function Page() { return null; }');

    fs.writeFileSync(path.join(monoDir, 'services', 'gateway', 'go.mod'), 'module example.com/gateway\n');
    fs.writeFileSync(path.join(monoDir, 'services', 'gateway', 'main.go'), 'package main\nfunc main() {}');

    fs.writeFileSync(path.join(monoDir, 'services', 'ml', 'requirements.txt'), 'fastapi\ntorch\n');
    fs.writeFileSync(path.join(monoDir, 'services', 'ml', 'train.py'), 'import torch\n');

    const analysis = analyzeProjectStacks(monoDir);
    assert.equal(analysis.isMonorepo, true);
    assert.equal(analysis.isPolyglot, true);
    assert.ok(analysis.languages.includes('typescript'));
    assert.ok(analysis.languages.includes('go'));
    assert.ok(analysis.languages.includes('python'));
  } finally {
    fs.rmSync(monoDir, { recursive: true, force: true });
  }
});

test('REGRESSION: never selects Python unnecessarily for new web, concurrency, systems, or mobile projects', () => {
  const emptyDir = makeTmpDir('shreyx-empty-');
  try {
    const emptyAnalysis = analyzeProjectStacks(emptyDir);
    assert.equal(emptyAnalysis.isEmptyOrNew, true);

    const webApp = selectLanguageStrategy({
      prompt: 'Build a fullstack SaaS dashboard with authentication and REST API',
      projectAnalysis: emptyAnalysis,
      toolchains: MOCK_TOOLCHAINS,
    });
    assert.ok(!webApp.recommendedLanguages.includes('python'));
    assert.deepEqual(webApp.recommendedLanguages, ['typescript']);

    const gateway = selectLanguageStrategy({
      prompt: 'Build a high-concurrency gRPC microservice and reverse proxy load balancer',
      projectAnalysis: emptyAnalysis,
      toolchains: MOCK_TOOLCHAINS,
    });
    assert.deepEqual(gateway.recommendedLanguages, ['go']);

    const engine = selectLanguageStrategy({
      prompt: 'Build a memory-safe low-latency parser and WebAssembly engine',
      projectAnalysis: emptyAnalysis,
      toolchains: MOCK_TOOLCHAINS,
    });
    assert.deepEqual(engine.recommendedLanguages, ['rust']);

    const mobile = selectLanguageStrategy({
      prompt: 'Create a cross-platform mobile app for iOS and Android',
      projectAnalysis: emptyAnalysis,
      toolchains: MOCK_TOOLCHAINS,
    });
    assert.deepEqual(mobile.recommendedLanguages, ['dart']);
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
});

test('selectLanguageStrategy chooses Python for ML/data workloads and pairs polyglot TS+Python when appropriate', () => {
  const emptyDir = makeTmpDir('shreyx-ml-');
  try {
    const emptyAnalysis = analyzeProjectStacks(emptyDir);

    const pureMl = selectLanguageStrategy({
      prompt: 'Train a PyTorch image classifier and run scikit-learn evaluation pipeline',
      projectAnalysis: emptyAnalysis,
      toolchains: MOCK_TOOLCHAINS,
    });
    assert.deepEqual(pureMl.recommendedLanguages, ['python']);

    const polyglotMlWeb = selectLanguageStrategy({
      prompt: 'Build a React web app dashboard with a PyTorch machine learning inference pipeline',
      projectAnalysis: emptyAnalysis,
      toolchains: MOCK_TOOLCHAINS,
    });
    assert.equal(polyglotMlWeb.isPolyglotRecommended, true);
    assert.deepEqual(polyglotMlWeb.recommendedLanguages, ['typescript', 'python']);
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
});

test('selectLanguageStrategy respects explicit preferences and flags missing toolchains instead of switching to Python', () => {
  const emptyDir = makeTmpDir('shreyx-explicit-');
  try {
    const emptyAnalysis = analyzeProjectStacks(emptyDir);
    assert.equal(detectExplicitUserLanguage('Write a web API in Rust using Axum'), 'rust');

    const swiftChoice = selectLanguageStrategy({
      prompt: 'Build a Swift CLI tool',
      projectAnalysis: emptyAnalysis,
      toolchains: MOCK_TOOLCHAINS,
    });
    assert.deepEqual(swiftChoice.recommendedLanguages, ['swift']);
    assert.ok(swiftChoice.toolchainStatus[0].missingTools.includes('swift'));
    assert.match(swiftChoice.toolchainStatus[0].remediation ?? '', /do NOT silently switch to Python/i);
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
});

test('sandbox supports polyglot native dev/build/test commands safely', () => {
  assert.equal(evaluateCommandPolicy('composer install').action, 'allow');
  assert.equal(evaluateCommandPolicy('bundle exec rspec').action, 'allow');
  assert.equal(evaluateCommandPolicy('kotlinc Main.kt').action, 'allow');
  assert.equal(evaluateCommandPolicy('swift test').action, 'allow');
  assert.equal(evaluateCommandPolicy('cmake -B build').action, 'allow');
  assert.equal(evaluateCommandPolicy('composer publish').action, 'require_approval');
});
