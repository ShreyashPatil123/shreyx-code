import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Security rules specification & Dirty Dozen invariant test suite.
 * Verifies firestore.rules enforces all Eight Pillars and matches firebase-blueprint.json.
 */
test('firestore.rules satisfies Eight Pillars and blocks all Dirty Dozen attack classes', () => {
  const rulesPath = fs.existsSync(path.resolve('firestore.rules'))
    ? path.resolve('firestore.rules')
    : path.resolve('DRAFT_firestore.rules');
  const rules = fs.readFileSync(rulesPath, 'utf8');
  const blueprint = JSON.parse(fs.readFileSync(path.resolve('firebase-blueprint.json'), 'utf8')) as {
    entities: Record<string, { required?: string[]; properties: Record<string, { maxLength?: number; pattern?: string }> }>;
    firestore: Record<string, unknown>;
  };

  // Global Safety Net
  assert.match(rules, /rules_version\s*=\s*'2'/);
  assert.match(rules, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/);

  // Dirty Dozen #1 & #2: PII isolation on /users/{userId} — owner-only get, list denied
  assert.match(rules, /match \/users\/\{userId\}[\s\S]*allow get:\s*if isSignedIn\(\)\s*&&\s*isValidId\(userId\)\s*&&\s*isOwner\(userId\);/);
  assert.match(rules, /match \/users\/\{userId\}[\s\S]*allow list:\s*if false;/);

  // Dirty Dozen #3, #4, #5, #6: Verified email, identity integrity, strict keys, request.time
  assert.match(rules, /isVerifiedUser\(\)/);
  assert.match(rules, /request\.auth\.token\.email_verified == true/);
  assert.match(rules, /data\.uid == request\.auth\.uid/);
  assert.match(rules, /data\.keys\(\)\.hasAll\(/);
  assert.match(rules, /data\.keys\(\)\.hasOnly\(/);
  assert.match(rules, /incoming\(\)\.createdAt == request\.time/);
  assert.match(rules, /incoming\(\)\.updatedAt == request\.time/);

  // Dirty Dozen #7, #8, #9: Immutable fields, size/pattern sync with blueprint, action-based update
  assert.match(rules, /incoming\(\)\.uid == existing\(\)\.uid/);
  assert.match(rules, /incoming\(\)\.createdAt == existing\(\)\.createdAt/);
  assert.match(rules, /incoming\(\)\.diff\(existing\(\)\)\.affectedKeys\(\)\.hasOnly\(/);
  const userProps = blueprint.entities.UserProfile.properties;
  assert.ok(rules.includes(`data.displayName.size() <= ${userProps.displayName.maxLength}`));
  assert.ok(rules.includes(`data.bio.size() <= ${userProps.bio.maxLength}`));
  assert.ok(rules.includes(`data.email.size() <= ${userProps.email.maxLength}`));

  // Dirty Dozen #10, #11, #12: Master Gate exists(), path variable hardening, secure list query
  assert.match(rules, /match \/workspaces\/\{workspaceId\}[\s\S]*exists\(\/databases\/\$\(database\)\/documents\/users\/\$\(userId\)\)/);
  assert.match(rules, /match \/workspaces\/\{workspaceId\}[\s\S]*allow list:[\s\S]*resource\.data\.ownerId == request\.auth\.uid/);
  assert.match(rules, /function isValidId\(id\)/);
});
