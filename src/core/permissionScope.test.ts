import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  computeNarrowPermissionScope,
  isRedundantOtherOption,
  normalizeClarifyingQuestions,
} from './permissionScope';
import { ShreyXDatabase } from './db';

test('computeNarrowPermissionScope narrows package manager commands cleanly', () => {
  const scope = computeNarrowPermissionScope('command', { command: 'npm install mermaid' }, 'medium');
  assert.equal(scope.scopeKey, 'cmd:npm:install');
  assert.equal(scope.allowAlwaysEligible, true);
  assert.equal(scope.reversible, true);
  assert.deepEqual(scope.parsedArgs, ['npm', 'install', 'mermaid']);
});

test('computeNarrowPermissionScope narrows read-only curl to explicit hostname and blocks write curl from Always allow', () => {
  const readCurl = computeNarrowPermissionScope(
    'command',
    { command: 'curl https://api.github.com/repos/foo/bar' },
    'high'
  );
  assert.equal(readCurl.scopeKey, 'cmd:curl:host:api.github.com');
  assert.equal(readCurl.allowAlwaysEligible, true);
  assert.equal(readCurl.reversible, true);

  const postCurl = computeNarrowPermissionScope(
    'command',
    { command: 'curl -X POST https://api.github.com/repos/foo/bar -d "{}"' },
    'high'
  );
  assert.equal(postCurl.allowAlwaysEligible, false);
  assert.equal(postCurl.reversible, false);

  const bareCurl = computeNarrowPermissionScope('command', { command: 'curl' }, 'high');
  assert.equal(bareCurl.allowAlwaysEligible, false);
});

test('computeNarrowPermissionScope never permits Always allow on destructive, force, file_delete, or secret_access actions', () => {
  const rmRf = computeNarrowPermissionScope(
    'command',
    { command: 'rm -rf ./dist', category: 'destructive_filesystem' },
    'critical'
  );
  assert.equal(rmRf.allowAlwaysEligible, false);
  assert.equal(rmRf.reversible, false);

  const forcePush = computeNarrowPermissionScope(
    'command',
    { command: 'git push --force origin main', category: 'remote_git_or_publish' },
    'critical'
  );
  assert.equal(forcePush.allowAlwaysEligible, false);
  assert.equal(forcePush.reversible, false);

  const fileDelete = computeNarrowPermissionScope('file_delete', { path: 'src/index.ts' }, 'high');
  assert.equal(fileDelete.allowAlwaysEligible, false);
  assert.equal(fileDelete.reversible, false);

  const secret = computeNarrowPermissionScope('secret_access', { path: '.env' }, 'critical');
  assert.equal(secret.allowAlwaysEligible, false);
  assert.equal(secret.reversible, false);
});

test('isRedundantOtherOption and normalizeClarifyingQuestions strip duplicate Other/Custom options and support all 6 types', () => {
  assert.equal(isRedundantOtherOption('Other (specify)'), true);
  assert.equal(isRedundantOtherOption('3. Other (specify)'), true);
  assert.equal(isRedundantOtherOption('Custom'), true);
  assert.equal(isRedundantOtherOption('Something else'), true);
  assert.equal(isRedundantOtherOption('PostgreSQL + Drizzle'), false);

  const normalized = normalizeClarifyingQuestions([
    {
      id: 'q1',
      question: 'Preferred testing stack?',
      questionType: 'single_select',
      options: [
        { label: 'pytest + Jest + Playwright', recommended: true },
        { label: 'unittest + Cypress' },
        { label: 'Other (specify)' },
        { label: 'Custom (type your own)' },
      ],
    },
    {
      id: 'q2',
      question: 'Select target platforms',
      questionType: 'multi_select',
      options: ['Web', 'CLI', 'Web', 'Other'],
    },
    {
      id: 'q3',
      question: 'Enter your project slug',
      questionType: 'short_text',
    },
    {
      id: 'q4',
      question: 'Describe compliance requirements',
      questionType: 'long_text',
    },
    {
      id: 'q5',
      question: 'Default port configuration',
      questionType: 'config',
      options: [{ label: '3000' }, { label: '8080' }],
    },
    {
      id: 'q6',
      question: 'Preferred coding style',
      questionType: 'preference',
      options: [{ label: 'Minimal' }, { label: 'Verbose' }],
    },
  ]);

  assert.equal(normalized.length, 6);
  assert.equal(normalized[0].options.length, 2);
  assert.equal(normalized[0].options.some((o) => /other|custom/i.test(o.label)), false);
  assert.equal(normalized[1].questionType, 'multi_select');
  assert.equal(normalized[1].multiSelect, true);
  assert.deepEqual(
    normalized[1].options.map((o) => o.label),
    ['Web', 'CLI']
  );
  assert.equal(normalized[2].questionType, 'short_text');
  assert.equal(normalized[2].options.length, 0);
  assert.equal(normalized[3].questionType, 'long_text');
  assert.equal(normalized[4].questionType, 'config');
  assert.equal(normalized[5].questionType, 'preference');
});

test('SQLite scoped_permissions grants, matches, rejects wildcards, and revokes per project', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shreyx-perm-test-'));
  const dbPath = path.join(tmpDir, 'test.sqlite');
  const db = new ShreyXDatabase(dbPath);
  try {
    const projectA = db.createProject({ name: 'Proj A', rootPath: tmpDir });
    const projectB = db.createProject({ name: 'Proj B', rootPath: path.join(tmpDir, 'b') });

    assert.throws(() => {
      db.grantScopedPermission({
        projectId: projectA.id,
        actionType: 'command',
        scopeKey: '*',
        label: 'Wildcard',
      });
    }, /Wildcard/i);

    const granted = db.grantScopedPermission({
      projectId: projectA.id,
      actionType: 'command',
      scopeKey: 'cmd:npm:install',
      label: 'Allow "npm install" commands in this project',
    });

    assert.equal(db.hasScopedPermission(projectA.id, 'command', 'cmd:npm:install'), true);
    assert.equal(db.hasScopedPermission(projectB.id, 'command', 'cmd:npm:install'), false);
    assert.equal(db.hasScopedPermission(projectA.id, 'command', 'cmd:rm'), false);

    assert.equal(db.listScopedPermissions(projectA.id).length, 1);
    db.revokeScopedPermission(granted.id);
    assert.equal(db.hasScopedPermission(projectA.id, 'command', 'cmd:npm:install'), false);
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
