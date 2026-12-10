import test from 'node:test';
import assert from 'node:assert/strict';
import { parseUnifiedDiff } from './diffParser';

const SAMPLE_DIFF = `diff --git a/src/app.ts b/src/app.ts
index 1111111..2222222 100644
--- a/src/app.ts
+++ b/src/app.ts
@@ -1,4 +1,5 @@
 const a = 1;
-const b = 2;
+const b = 20;
+const c = 30;
 export { a, b };
diff --git a/README.md b/README.md
index 3333333..4444444 100644
--- a/README.md
+++ b/README.md
@@ -1,2 +1,1 @@
 # Title
-Old subtitle`;

test('parseUnifiedDiff accurately computes per-file and total additions/deletions', () => {
  const parsed = parseUnifiedDiff(SAMPLE_DIFF);
  assert.equal(parsed.files.length, 2);
  assert.equal(parsed.files[0].path, 'src/app.ts');
  assert.equal(parsed.files[0].additions, 2);
  assert.equal(parsed.files[0].deletions, 1);
  assert.equal(parsed.files[1].path, 'README.md');
  assert.equal(parsed.files[1].additions, 0);
  assert.equal(parsed.files[1].deletions, 1);
  assert.equal(parsed.totalAdditions, 2);
  assert.equal(parsed.totalDeletions, 2);
});

test('parseUnifiedDiff builds aligned side-by-side split rows', () => {
  const parsed = parseUnifiedDiff(SAMPLE_DIFF);
  const rows = parsed.files[0].splitRows;
  assert.equal(rows[0].isHunk, true);
  assert.equal(rows[1].left?.text, 'const a = 1;');
  assert.equal(rows[1].right?.text, 'const a = 1;');
  // Paired removal + first addition on same row
  assert.equal(rows[2].left?.type, 'remove');
  assert.equal(rows[2].right?.type, 'add');
  // Second addition has empty left side
  assert.equal(rows[3].left, null);
  assert.equal(rows[3].right?.text, 'const c = 30;');
});

test('parseUnifiedDiff handles empty diff cleanly', () => {
  const parsed = parseUnifiedDiff('');
  assert.equal(parsed.files.length, 0);
  assert.equal(parsed.totalAdditions, 0);
  assert.equal(parsed.totalDeletions, 0);
});
