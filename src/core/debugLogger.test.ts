import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DebugLogger, formatDebugLogsAsText } from './debugLogger';

test('DebugLogger persists entries, filters by level/category, and redacts secrets', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shreyx-debug-log-'));
  try {
    const logPath = path.join(tmpDir, 'shreyx-debug.log');
    const logger = new DebugLogger(logPath, { maxEntries: 100, maxBytes: 50_000 });

    logger.log({
      level: 'info',
      source: 'manual',
      category: 'manual',
      message: 'Verified popover fits short viewport',
      details: { viewport: '1280x500' },
    });

    logger.log({
      level: 'error',
      source: 'server',
      category: 'provider',
      message: 'Failed with key gsk_testFakeKeyValue1234567890abcdef and Bearer secret_token_abcdef123456',
      details: {
        apiKey: 'gsk_anotherFakeSecret1234567890',
        authorization: 'Bearer top_secret_value_12345',
        status: 401,
      },
    });

    const all = logger.readLogs();
    assert.equal(all.total, 2);
    // Newest first
    assert.equal(all.entries[0].level, 'error');
    assert.equal(all.entries[1].category, 'manual');

    // Secret redaction check in memory and raw file on disk
    const rawFile = fs.readFileSync(logPath, 'utf-8');
    assert.equal(rawFile.includes('gsk_testFakeKeyValue'), false);
    assert.equal(rawFile.includes('gsk_anotherFakeSecret'), false);
    assert.equal(rawFile.includes('top_secret_value'), false);
    assert.match(all.entries[0].message, /REDACTED/);
    assert.equal((all.entries[0].details as Record<string, unknown>).apiKey, '[REDACTED]');
    assert.equal((all.entries[0].details as Record<string, unknown>).authorization, '[REDACTED]');

    // Filtering
    const onlyManual = logger.readLogs({ category: 'manual' });
    assert.equal(onlyManual.total, 1);
    assert.equal(onlyManual.entries[0].message, 'Verified popover fits short viewport');

    const onlyErrors = logger.readLogs({ level: 'error' });
    assert.equal(onlyErrors.total, 1);

    // Formatting
    const plain = formatDebugLogsAsText(onlyManual.entries);
    assert.ok(plain.includes('[INFO] [manual/manual] Verified popover fits short viewport'));

    // Clear
    logger.clearLogs();
    assert.equal(logger.readLogs().total, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
