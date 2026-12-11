import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ShreyXDatabase } from './db';
import { CredentialVault } from './freeFinder/vault';
import { ProviderRegistry } from './providers/registry';
import { ToolEngine, type LiveFileActivityEvent } from './toolEngine';
import { AgentCore, type AgentEvent } from './agentCore';

describe('Phase 5 — Live Agent Streaming, Grounded Progress & Truthful File Activity', () => {
  it('streams incremental answer tokens, emits grounded progress & file activities, and never marks failed writes as edited', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shreyx-stream-test-'));
    const db = new ShreyXDatabase(':memory:');
    try {
      fs.writeFileSync(path.join(tmpDir, 'hello.ts'), 'export const greeting = "hello";\n', 'utf8');

      const vault = new CredentialVault({ memoryOnly: true });
      const registry = new ProviderRegistry(db, vault);
      const tools = new ToolEngine();

      const provider = db.createProvider({
        name: 'Stream Test Provider',
        vendor: 'Ollama',
        protocol: 'ollama',
        locality: 'local',
        baseUrl: 'http://127.0.0.1:11434',
        apiKeyEnvVar: null,
        enabled: true,
      });
      db.upsertModel({
        id: 'mdl_stream_test',
        providerId: provider.id,
        modelId: 'stream-coder-1',
        displayName: 'Stream Coder 1',
        capabilities: {
          toolCalling: true,
          structuredOutput: true,
          streaming: true,
          vision: false,
          reasoning: true,
          parallelToolCalls: false,
          contextLength: 32768,
        },
        costPer1kInputUsd: 0,
        costPer1kOutputUsd: 0,
        avgLatencyMs: 25,
        codingScore: 95,
        toolReliability: 95,
        isManual: true,
        enabled: true,
      });

      const project = db.createProject({ name: 'StreamProj', rootPath: tmpDir });
      const session = db.createSession({
        projectId: project.id,
        title: 'Live Stream Test',
        routingMode: 'local-only',
      });

      let turn = 0;
      const agent = new AgentCore(db, registry, tools, async (req) => {
        turn++;
        if (turn === 1) {
          return {
            text: '',
            toolCalls: [
              { id: 'tc1', name: 'read_file', arguments: { path: 'hello.ts' } },
              {
                id: 'tc2',
                name: 'edit_file',
                arguments: { path: 'hello.ts', oldText: 'DOES_NOT_EXIST', newText: 'broken' },
              },
            ],
            inputTokens: 120,
            outputTokens: 40,
            latencyMs: 12,
            finishReason: 'tool_calls',
            streamed: false,
          };
        }
        const thoughtChunks = ['Checking hello.ts ', 'and summarizing findings.'];
        for (const tChunk of thoughtChunks) {
          req.onThoughtDelta?.(tChunk);
        }
        const chunks = ['Verified ', 'hello.ts ', 'cleanly.'];
        for (const chunk of chunks) {
          req.onTextDelta?.(chunk);
        }
        return {
          text: chunks.join(''),
          toolCalls: [],
          inputTokens: 160,
          outputTokens: 30,
          latencyMs: 15,
          finishReason: 'stop',
          streamed: true,
          thoughtSummary: thoughtChunks.join(''),
          thoughtDurationMs: 420,
        };
      });

      const events: AgentEvent[] = [];
      agent.on('agent_event', (ev: AgentEvent) => events.push(ev));

      await agent.runTurn(session.id, 'Inspect hello.ts', { mode: 'autonomous' });

      const eventTypes = events.map((e) => e.type);
      assert.ok(eventTypes.includes('progress_update'), 'must emit grounded progress_update events');
      assert.ok(eventTypes.includes('file_activity'), 'must emit live file_activity events');
      assert.ok(eventTypes.includes('thought_start'), 'must emit thought_start');
      assert.ok(eventTypes.includes('thought_delta'), 'must emit thought_delta');
      assert.ok(eventTypes.includes('thought_done'), 'must emit thought_done');
      assert.ok(eventTypes.includes('answer_start'), 'must emit answer_start');
      assert.ok(eventTypes.includes('answer_delta'), 'must emit incremental answer_delta chunks');
      assert.ok(eventTypes.includes('answer_done'), 'must emit answer_done');

      const deltas = events
        .filter((e) => e.type === 'answer_delta')
        .map((e) => (e.payload as { delta: string }).delta)
        .join('');
      assert.equal(deltas, 'Verified hello.ts cleanly.');

      const persistedAssistant = db
        .listMessages(session.id)
        .filter((m) => m.role === 'assistant')
        .pop();
      assert.equal(persistedAssistant?.thoughtSummary, 'Checking hello.ts and summarizing findings.');
      assert.equal(persistedAssistant?.thoughtDurationMs, 420);

      // Verify truthful file activity: read_file completed, failed edit_file is status === 'failed'
      const fileActs = events
        .filter((e) => e.type === 'file_activity')
        .map((e) => e.payload as LiveFileActivityEvent);

      const finalRead = fileActs.filter((a) => a.operation === 'reading').pop();
      assert.equal(finalRead?.status, 'completed');
      assert.equal(finalRead?.language, 'typescript');

      const finalEdit = fileActs.filter((a) => a.operation === 'editing').pop();
      assert.equal(finalEdit?.status, 'failed', 'failed file edit must be reported as failed, never completed');
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('clears streamingAnswer and streamingThought immediately when a provider call fails', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shreyx-err-stream-'));
    const db = new ShreyXDatabase(':memory:');
    try {
      const vault = new CredentialVault({ memoryOnly: true });
      const registry = new ProviderRegistry(db, vault);
      const tools = new ToolEngine();

      const provider = db.createProvider({
        name: 'Failing Provider',
        vendor: 'Ollama',
        protocol: 'ollama',
        locality: 'local',
        baseUrl: 'http://127.0.0.1:11434',
        apiKeyEnvVar: null,
        enabled: true,
      });
      db.upsertModel({
        id: 'mdl_fail_test',
        providerId: provider.id,
        modelId: 'fail-coder-1',
        displayName: 'Fail Coder 1',
        capabilities: {
          toolCalling: true,
          structuredOutput: true,
          streaming: true,
          vision: false,
          reasoning: true,
          parallelToolCalls: false,
          contextLength: 32768,
        },
        codingScore: 90,
        toolReliability: 90,
        isManual: true,
        enabled: true,
      });

      const project = db.createProject({ name: 'FailProj', rootPath: tmpDir });
      const session = db.createSession({
        projectId: project.id,
        title: 'Error Cleanup Test',
        routingMode: 'local-only',
      });

      const agent = new AgentCore(db, registry, tools, async () => {
        throw new Error('Simulated 400 INVALID_ARGUMENT');
      });

      const result = await agent.runTurn(session.id, 'Say hi', { mode: 'autonomous' });
      assert.equal(result.status, 'failed');

      const snap = agent.getLiveSnapshot(session.id);
      assert.equal(snap.running, false);
      assert.equal(snap.streamingAnswer.active, false);
      assert.equal(snap.streamingThought?.active, false);
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('automatically fails over to an alternate model on 503 high-demand errors', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shreyx-503-failover-'));
    const db = new ShreyXDatabase(':memory:');
    try {
      const vault = new CredentialVault({ memoryOnly: true });
      const registry = new ProviderRegistry(db, vault);
      const tools = new ToolEngine();

      const provider = db.createProvider({
        name: 'Cloud Dual Provider',
        vendor: 'Ollama',
        protocol: 'ollama',
        locality: 'local',
        baseUrl: 'http://127.0.0.1:11434',
        apiKeyEnvVar: null,
        enabled: true,
      });
      db.upsertModel({
        id: 'mdl_primary_503',
        providerId: provider.id,
        modelId: 'primary-model',
        displayName: 'Primary Model',
        capabilities: {
          toolCalling: true,
          structuredOutput: true,
          streaming: true,
          vision: false,
          reasoning: true,
          parallelToolCalls: true,
          contextLength: 65536,
        },
        codingScore: 95,
        toolReliability: 95,
        isManual: true,
        enabled: true,
      });
      db.upsertModel({
        id: 'mdl_backup_200',
        providerId: provider.id,
        modelId: 'backup-model',
        displayName: 'Backup Model',
        capabilities: {
          toolCalling: true,
          structuredOutput: true,
          streaming: true,
          vision: false,
          reasoning: true,
          parallelToolCalls: true,
          contextLength: 65536,
        },
        codingScore: 88,
        toolReliability: 90,
        isManual: true,
        enabled: true,
      });

      const project = db.createProject({ name: 'FailoverProj', rootPath: tmpDir });
      const session = db.createSession({
        projectId: project.id,
        title: 'Failover Test',
        routingMode: 'local-only',
      });

      const calledModels: string[] = [];
      const agent = new AgentCore(db, registry, tools, async (req) => {
        calledModels.push(req.model.modelId);
        if (req.model.modelId === 'primary-model') {
          throw new Error('503 UNAVAILABLE: This model is currently experiencing high demand.');
        }
        req.onTextDelta?.('Hello from backup model!');
        return {
          text: 'Hello from backup model!',
          toolCalls: [],
          inputTokens: 20,
          outputTokens: 6,
          latencyMs: 90,
          finishReason: 'STOP',
          streamed: true,
        };
      });

      const result = await agent.runTurn(session.id, 'hi', { mode: 'autonomous' });
      assert.equal(result.status, 'completed');
      assert.deepEqual(calledModels, ['primary-model', 'backup-model']);
      assert.equal(result.finalMessage, 'Hello from backup model!');
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('pushes freshly written and edited file content on live file_activity events while keeping snapshot compact', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shreyx-live-ed-'));
    const db = new ShreyXDatabase(':memory:');
    try {
      const vault = new CredentialVault({ memoryOnly: true });
      const registry = new ProviderRegistry(db, vault);
      const tools = new ToolEngine();

      const provider = db.createProvider({
        name: 'Local Test',
        vendor: 'Ollama',
        protocol: 'ollama',
        locality: 'local',
        baseUrl: 'http://127.0.0.1:11434',
        apiKeyEnvVar: null,
        enabled: true,
      });
      db.upsertModel({
        id: 'mdl_live_ed',
        providerId: provider.id,
        modelId: 'live-editor-coder',
        displayName: 'Live Editor Coder',
        capabilities: {
          toolCalling: true,
          structuredOutput: true,
          streaming: true,
          vision: false,
          reasoning: true,
          parallelToolCalls: false,
          contextLength: 32768,
        },
        codingScore: 90,
        toolReliability: 95,
        isManual: true,
        enabled: true,
      });

      const project = db.createProject({ name: 'LiveEdProj', rootPath: tmpDir });
      const session = db.createSession({
        projectId: project.id,
        title: 'Live Editor Sync',
        routingMode: 'local-only',
      });

      let step = 0;
      const agent = new AgentCore(db, registry, tools, async () => {
        step++;
        if (step === 1) {
          return {
            text: '',
            toolCalls: [
              {
                id: 'tc_write',
                name: 'write_file',
                arguments: { path: 'backend/models/user.py', content: 'class User:\n    id: int\n' },
              },
            ],
            inputTokens: 100,
            outputTokens: 30,
            latencyMs: 10,
            finishReason: 'tool_calls',
            streamed: false,
          };
        }
        if (step === 2) {
          return {
            text: '',
            toolCalls: [
              {
                id: 'tc_edit',
                name: 'edit_file',
                arguments: {
                  path: 'backend/models/user.py',
                  oldText: '    id: int\n',
                  newText: '    id: int\n    email: str\n',
                },
              },
            ],
            inputTokens: 120,
            outputTokens: 30,
            latencyMs: 10,
            finishReason: 'tool_calls',
            streamed: false,
          };
        }
        return {
          text: 'Created and updated backend/models/user.py.',
          toolCalls: [],
          inputTokens: 140,
          outputTokens: 15,
          latencyMs: 10,
          finishReason: 'stop',
          streamed: true,
        };
      });

      const fileEvents: LiveFileActivityEvent[] = [];
      let snapshotActivitiesDuringWrite: LiveFileActivityEvent[] = [];
      agent.on('agent_event', (ev: AgentEvent) => {
        if (ev.type === 'file_activity') {
          const payload = ev.payload as LiveFileActivityEvent;
          fileEvents.push(payload);
          if (payload.status === 'completed' && payload.operation === 'creating') {
            snapshotActivitiesDuringWrite = agent.getLiveSnapshot(session.id).fileActivities;
          }
        }
      });

      await agent.runTurn(session.id, 'Create backend/models/user.py and add email field', {
        mode: 'autonomous',
      });

      const createCompleted = fileEvents.find(
        (e) => e.operation === 'creating' && e.status === 'completed' && e.relativePath === 'backend/models/user.py'
      );
      assert.ok(createCompleted, 'expected completed creating file_activity');
      assert.equal(createCompleted?.diffAvailable, true);
      assert.equal(createCompleted?.content, 'class User:\n    id: int\n');

      const editCompleted = fileEvents.find(
        (e) => e.operation === 'editing' && e.status === 'completed' && e.relativePath === 'backend/models/user.py'
      );
      assert.ok(editCompleted, 'expected completed editing file_activity');
      assert.equal(editCompleted?.diffAvailable, true);
      assert.equal(editCompleted?.content, 'class User:\n    id: int\n    email: str\n');

      assert.ok(snapshotActivitiesDuringWrite.length > 0);
      assert.equal(
        snapshotActivitiesDuringWrite.every((a) => a.content === undefined),
        true,
        'in-memory live snapshot must stay compact without retaining raw file contents'
      );
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
