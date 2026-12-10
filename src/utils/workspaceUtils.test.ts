import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampPaneWidth,
  clampTerminalHeight,
  computeFloatingPopoverPosition,
  extractMentionToken,
  formatRunConfigSummary,
  matchSlashCommands,
  normalizeTheme,
  replaceTrailingMention,
} from './workspaceUtils';

test('matchSlashCommands filters leading slash commands accurately', () => {
  assert.equal(matchSlashCommands('hello').length, 0);
  const planMatches = matchSlashCommands('/pl');
  assert.equal(planMatches.length, 1);
  assert.equal(planMatches[0].action, 'plan');
  assert.ok(matchSlashCommands('/').length >= 6);
});

test('extractMentionToken and replaceTrailingMention handle @ file mentions', () => {
  assert.equal(extractMentionToken('Inspect @src/cor'), 'src/cor');
  assert.equal(extractMentionToken('No mention here'), null);
  assert.equal(
    replaceTrailingMention('Inspect @src/cor', 'src/core/router.ts'),
    'Inspect @src/core/router.ts '
  );
});

test('pane resize clampers enforce safe bounds across viewports', () => {
  assert.equal(clampPaneWidth(120, 1440), 300);
  assert.equal(clampPaneWidth(1200, 1440), 760);
  assert.equal(clampPaneWidth(460, 1440), 460);
  assert.equal(clampTerminalHeight(50, 900), 160);
  assert.equal(clampTerminalHeight(800, 900), 432);
});

test('normalizeTheme defaults safely to graphite for unknown values', () => {
  assert.equal(normalizeTheme('porcelain'), 'porcelain');
  assert.equal(normalizeTheme('charcoal'), 'charcoal');
  assert.equal(normalizeTheme('midnight'), 'midnight');
  assert.equal(normalizeTheme('unknown'), 'graphite');
  assert.equal(normalizeTheme(null), 'graphite');
});

test('formatRunConfigSummary builds clean single-line composer summary', () => {
  assert.equal(
    formatRunConfigSummary({
      modelLabel: 'Gemini 4 Flash (Hydrogen)',
      environment: 'local',
      runMode: 'autonomous',
    }),
    'Gemini 4 Flash · Local · Autonomous'
  );
  assert.equal(
    formatRunConfigSummary({
      modelLabel: 'Auto',
      environment: 'worktree',
      runMode: 'plan_only',
    }),
    'Auto · Worktree · Plan First'
  );
});

test('computeFloatingPopoverPosition prevents clipping on short and extreme viewports', () => {
  // Short desktop window (e.g. 1280x500) where composer sits ~340px down
  const shortWin = computeFloatingPopoverPosition({
    triggerRect: { top: 340, bottom: 368, left: 420, right: 640, width: 220, height: 28 },
    viewportWidth: 1280,
    viewportHeight: 500,
    preferredWidth: 360,
    preferredHeight: 468,
    gap: 8,
    margin: 10,
  });
  assert.equal(shortWin.placement, 'above');
  assert.ok(shortWin.bottom !== undefined);
  const topEdge = 500 - shortWin.bottom - shortWin.maxHeight;
  assert.ok(topEdge >= 10, `expected popover topEdge (${topEdge}) >= 10`);

  // Trigger near top of viewport flips below
  const nearTop = computeFloatingPopoverPosition({
    triggerRect: { top: 80, bottom: 108, left: 400, right: 600, width: 200, height: 28 },
    viewportWidth: 1280,
    viewportHeight: 600,
    preferredWidth: 360,
    preferredHeight: 468,
    gap: 8,
    margin: 10,
  });
  assert.equal(nearTop.placement, 'below');
  assert.ok(nearTop.top !== undefined && nearTop.top >= 116);
  assert.ok(nearTop.top + nearTop.maxHeight <= 590);

  // Ultra-short viewport (360px tall) where neither above nor below has 210px -> clamps cleanly inside viewport
  const ultraShort = computeFloatingPopoverPosition({
    triggerRect: { top: 180, bottom: 208, left: 300, right: 500, width: 200, height: 28 },
    viewportWidth: 1024,
    viewportHeight: 360,
    preferredWidth: 360,
    preferredHeight: 468,
    gap: 8,
    margin: 10,
  });
  assert.equal(ultraShort.placement, 'clamped');
  assert.ok(ultraShort.top !== undefined && ultraShort.top >= 10);
  assert.ok(ultraShort.top + ultraShort.maxHeight <= 350);

  // Narrow mobile viewport clamps width and horizontal left within viewport margins
  const mobile = computeFloatingPopoverPosition({
    triggerRect: { top: 520, bottom: 548, left: 260, right: 360, width: 100, height: 28 },
    viewportWidth: 375,
    viewportHeight: 667,
    preferredWidth: 360,
    preferredHeight: 468,
    gap: 8,
    margin: 10,
  });
  assert.ok(mobile.width <= 355);
  assert.ok(mobile.left >= 10);
  assert.ok(mobile.left + mobile.width <= 365);
});
