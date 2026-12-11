import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ensureSimpleWordsSection,
  extractArtifactOutline,
  sanitizeSvg,
  slugifySectionHeading,
} from './svgSanitizer';
import { ShreyXDatabase } from '../db';
import { resolveProjectPath } from '../sandbox';

test('sanitizeSvg strips scripts, event handlers, foreignObject, javascript: URLs, and external CSS', () => {
  const malicious = `<?xml version="1.0"?>
    <svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)" viewBox="0 0 100 100">
      <style>@import url("https://evil.example/a.css"); .a { fill: red; background: url(https://evil.example/x.png); width: expression(alert(2)); }</style>
      <script>alert('xss')</script>
      <foreignObject><div><img src=x onerror=alert(3)></div></foreignObject>
      <a href="javascript:alert(4)"><rect width="10" height="10" onclick="steal()" /></a>
      <a xlink:href="https://evil.example/phish"><circle cx="50" cy="50" r="20" /></a>
      <use href="#safe-def" />
    </svg>`;

  const safe = sanitizeSvg(malicious);
  assert.ok(safe.startsWith('<svg'));
  assert.ok(safe.endsWith('</svg>'));
  assert.equal(/<script/i.test(safe), false);
  assert.equal(/<foreignObject/i.test(safe), false);
  assert.equal(/\bonload\s*=/i.test(safe), false);
  assert.equal(/\bonclick\s*=/i.test(safe), false);
  assert.equal(/javascript:/i.test(safe), false);
  assert.equal(/@import/i.test(safe), false);
  assert.equal(/expression\s*\(/i.test(safe), false);
  assert.equal(/https:\/\/evil\.example/i.test(safe), false);
  assert.ok(safe.includes('href="#safe-def"'));
  assert.ok(safe.includes('<circle'));

  // Non-SVG returns empty string
  assert.equal(sanitizeSvg('<div>not svg</div>'), '');
});

test('sanitizeSvg preserves native SVG <text> and <tspan> diagram labels and safe theme styles', () => {
  const mermaidSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360">
    <style>text, tspan { fill: #f3f3f5; } .cluster-label text { font-weight: 600; }</style>
    <g class="cluster">
      <rect x="10" y="10" width="300" height="200" />
      <g class="cluster-label">
        <text x="160" y="30"><tspan dy="0" x="160">Frontend (Next.js 15 + TypeScript)</tspan></text>
      </g>
    </g>
    <g class="node">
      <rect x="40" y="60" width="180" height="44" />
      <g class="label">
        <text x="130" y="86"><tspan>App Router Pages</tspan></text>
      </g>
    </g>
  </svg>`;

  const safe = sanitizeSvg(mermaidSvg);
  assert.ok(safe.includes('<text'));
  assert.ok(safe.includes('<tspan'));
  assert.ok(safe.includes('Frontend (Next.js 15 + TypeScript)'));
  assert.ok(safe.includes('App Router Pages'));
  assert.ok(safe.includes('fill: #f3f3f5'));
});

test('extractArtifactOutline skips headings inside fenced code blocks and deduplicates slugs', () => {
  const md = [
    '# System Architecture',
    '## Overview',
    '```markdown',
    '# Not a real heading',
    '```',
    '### Details',
    '## Overview',
    '## In Simple Words',
  ].join('\n');

  const outline = extractArtifactOutline(md);
  assert.deepEqual(
    outline.map((i) => ({ id: i.id, title: i.title, level: i.level })),
    [
      { id: 'system-architecture', title: 'System Architecture', level: 1 },
      { id: 'overview', title: 'Overview', level: 2 },
      { id: 'details', title: 'Details', level: 3 },
      { id: 'overview-2', title: 'Overview', level: 2 },
      { id: 'in-simple-words', title: 'In Simple Words', level: 2 },
    ]
  );
  assert.equal(slugifySectionHeading('API & Auth Flow (v2)'), 'api-auth-flow-v2');
});

test('ensureSimpleWordsSection enforces mandatory "## In Simple Words" on substantial proposals', () => {
  const withoutSimple = ensureSimpleWordsSection(
    'implementation_plan',
    '# Plan\n\n## Architecture\nUse SQLite.',
    undefined
  );
  assert.equal(withoutSimple.hasSimpleWords, true);
  assert.ok(withoutSimple.contentMarkdown.includes('## In Simple Words'));
  assert.ok(withoutSimple.simpleExplanation.length > 20);

  const withExplicit = ensureSimpleWordsSection(
    'architecture_doc',
    '# Arch\n\nTechnical spec here.',
    'This keeps user data stored safely on your computer.'
  );
  assert.ok(withExplicit.contentMarkdown.endsWith('This keeps user data stored safely on your computer.'));

  const alreadyIncluded = ensureSimpleWordsSection(
    'research_report',
    '# Research\n\n## Findings\nFacts.\n\n## In Simple Words\nPlain summary.'
  );
  assert.equal(alreadyIncluded.simpleExplanation, 'Plain summary.');
  assert.equal(alreadyIncluded.contentMarkdown.match(/## In Simple Words/g)?.length, 1);
});

test('SQLite artifacts support CRUD, version snapshots, section-anchored comments, and export tracking', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shreyx-art-test-'));
  const dbPath = path.join(tmpDir, 'test.sqlite');
  const db = new ShreyXDatabase(dbPath);
  try {
    const project = db.createProject({ name: 'Demo', rootPath: tmpDir });
    const session = db.createSession({ projectId: project.id, title: 'Design API' });

    const created = db.createArtifact({
      projectId: project.id,
      sessionId: session.id,
      type: 'implementation_plan',
      title: 'Auth Migration Plan',
      summary: 'Move to session cookies',
      contentMarkdown: '# Auth Migration\n\n## Steps\n1. Add table\n\n## In Simple Words\nSafe login.',
      simpleExplanation: 'Safe login.',
      diagrams: [{ id: 'd1', title: 'Flow', kind: 'mermaid', source: 'flowchart LR\nA-->B' }],
      citations: [
        {
          id: 'c1',
          title: 'OWASP Session Mgmt',
          url: 'https://owasp.org/',
          publisher: 'owasp.org',
          retrievedAt: new Date().toISOString(),
        },
      ],
    });

    assert.equal(created.version, 1);
    assert.equal(created.status, 'awaiting_review');
    assert.equal(created.diagrams.length, 1);
    assert.equal(created.citations.length, 1);

    const comment = db.addArtifactComment({
      artifactId: created.id,
      sectionId: 'steps',
      sectionTitle: 'Steps',
      author: 'user',
      content: 'Add rollback step before schema migration.',
    });
    assert.equal(comment.resolved, false);

    const updated = db.updateArtifact(created.id, {
      contentMarkdown: '# Auth Migration\n\n## Steps\n1. Snapshot\n2. Add table\n\n## In Simple Words\nSafe login.',
      status: 'awaiting_review',
    });
    assert.equal(updated?.version, 2);

    const versions = db.listArtifactVersions(created.id);
    assert.equal(versions.length, 2);
    assert.equal(versions[0].version, 2);
    assert.equal(versions[1].version, 1);

    db.resolveArtifactComment(comment.id, true);
    db.updateArtifactStatus(created.id, 'approved');
    db.markArtifactExported(created.id, 'docs/auth-migration-plan.md');

    const reloaded = db.getArtifact(created.id);
    assert.equal(reloaded?.status, 'approved');
    assert.equal(reloaded?.exportedPath, 'docs/auth-migration-plan.md');
    assert.equal(reloaded?.comments[0].resolved, true);

    // Verify path confinement blocks traversal when exporting
    assert.throws(() => resolveProjectPath(project, '../../etc/passwd'), /escapes/i);
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
