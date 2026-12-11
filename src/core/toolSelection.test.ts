import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isSimpleConversationalPrompt,
  selectToolsForTurn,
  selectAndCompactToolsForTightTpm,
  resolveTurnReasoningEffort,
  selectAlternateModelOnOverload,
} from './toolSelection';
import { isChatEligibleModelId } from './providers/modelClassification';
import type { CanonicalToolDefinition } from './providers/types';
import type { ProviderWithStatus } from './types';

function makeTool(name: string, description = ''): CanonicalToolDefinition {
  return {
    name,
    description,
    parameters: { type: 'object', properties: {} },
  };
}

const CORE_TOOLS: CanonicalToolDefinition[] = [
  makeTool('list_files', 'List workspace files'),
  makeTool('read_file', 'Read a file'),
  makeTool('edit_file', 'Edit a file'),
  makeTool('search_code', 'Search codebase'),
  makeTool('run_command', 'Run shell command'),
  makeTool('git_status', 'Check git status'),
  makeTool('git_log', 'Inspect git log'),
  makeTool('update_plan', 'Update plan'),
];

const GITHUB_MCP_TOOLS: CanonicalToolDefinition[] = [
  makeTool('mcp__github_official__get_me', 'Get authenticated GitHub user'),
  makeTool('mcp__github_official__search_repositories', 'Search GitHub repositories'),
  makeTool('mcp__github_official__list_pull_requests', 'List pull requests in a repository'),
  makeTool('mcp__github_official__create_pull_request', 'Create a pull request'),
  makeTool('mcp__github_official__get_pull_request_diff', 'Get pull request diff'),
  makeTool('mcp__github_official__list_issues', 'List repository issues'),
  makeTool('mcp__github_official__create_issue', 'Create a GitHub issue'),
  makeTool('mcp__github_official__list_workflows', 'List GitHub Actions workflows'),
  makeTool('mcp__github_official__list_workflow_runs', 'List workflow runs'),
  makeTool('mcp__github_official__list_code_scanning_alerts', 'List CodeQL security alerts'),
  makeTool('mcp__github_official__list_dependabot_alerts', 'List Dependabot alerts'),
  makeTool('mcp__github_official__list_releases', 'List repository releases'),
  makeTool('mcp__github_official__list_gists', 'List gists'),
  ...Array.from({ length: 30 }, (_, i) =>
    makeTool(`mcp__github_official__extra_tool_${i}`, `Auxiliary GitHub tool ${i}`)
  ),
];

describe('toolSelection & latency fast-paths', () => {
  it('recognizes simple greetings/conversational prompts and skips all tool schemas', () => {
    assert.equal(isSimpleConversationalPrompt('hi'), true);
    assert.equal(isSimpleConversationalPrompt('Hello!'), true);
    assert.equal(isSimpleConversationalPrompt('What can you do?'), true);
    assert.equal(isSimpleConversationalPrompt('thanks'), true);

    assert.equal(isSimpleConversationalPrompt('Read package.json'), false);
    assert.equal(isSimpleConversationalPrompt('Fix the bug in src/App.tsx'), false);
    assert.equal(isSimpleConversationalPrompt('List my GitHub repos'), false);
    assert.equal(isSimpleConversationalPrompt('hi can you check git status?'), false);

    const res = selectToolsForTurn({
      prompt: 'hi',
      mode: 'autonomous',
      coreTools: CORE_TOOLS,
      mcpTools: GITHUB_MCP_TOOLS,
    });
    assert.equal(res.conversationalFastPath, true);
    assert.equal(res.tools.length, 0);
    assert.equal(res.mcpToolCount, 0);
  });

  it('omits 43+ GitHub MCP tools on local workspace coding prompts', () => {
    const res = selectToolsForTurn({
      prompt: 'Read package.json and explain the dependencies',
      mode: 'autonomous',
      coreTools: CORE_TOOLS,
      mcpTools: GITHUB_MCP_TOOLS,
    });
    assert.equal(res.conversationalFastPath, false);
    assert.equal(res.tools.length, CORE_TOOLS.length);
    assert.equal(res.mcpToolCount, 0);
  });

  it('selects only top relevant GitHub MCP tools when GitHub intent is present', () => {
    const res = selectToolsForTurn({
      prompt: 'Check open pull requests on my GitHub repo',
      mode: 'autonomous',
      coreTools: CORE_TOOLS,
      mcpTools: GITHUB_MCP_TOOLS,
      maxMcpTools: 8,
    });
    assert.equal(res.conversationalFastPath, false);
    assert.equal(res.mcpToolCount, 8);
    assert.equal(res.tools.length, CORE_TOOLS.length + 8);
    const names = res.tools.map((t) => t.name);
    assert.ok(names.includes('mcp__github_official__list_pull_requests'));
    assert.ok(names.includes('mcp__github_official__create_pull_request'));
  });

  it('resolves reasoning effort appropriately by user selection and prompt complexity', () => {
    assert.equal(
      resolveTurnReasoningEffort({ requestedEffort: 'auto', iteration: 1, isConversational: true, prompt: 'hi' }),
      'low'
    );
    assert.equal(
      resolveTurnReasoningEffort({
        requestedEffort: 'auto',
        iteration: 1,
        isConversational: false,
        prompt: 'Read package.json',
      }),
      'low'
    );
    assert.equal(
      resolveTurnReasoningEffort({
        requestedEffort: 'auto',
        iteration: 1,
        isConversational: false,
        prompt: 'Implement a dark theme toggle in the settings page',
      }),
      'medium'
    );
    assert.equal(
      resolveTurnReasoningEffort({
        requestedEffort: 'auto',
        iteration: 2,
        isConversational: false,
        prompt: 'Implement a dark theme toggle in the settings page',
      }),
      'low'
    );
    assert.equal(
      resolveTurnReasoningEffort({
        requestedEffort: 'high',
        iteration: 1,
        isConversational: true,
        prompt: 'hi',
      }),
      'high'
    );
  });

  it('picks an alternate enabled model on the same provider when 503 overload occurs', () => {
    const providers: ProviderWithStatus[] = [
      {
        id: 'prov_gemini',
        name: 'Google Gemini',
        vendor: 'Google',
        protocol: 'gemini',
        locality: 'cloud',
        baseUrl: 'https://generativelanguage.googleapis.com',
        apiKeyEnvVar: 'GEMINI_API_KEY',
        enabled: true,
        credentialConfigured: true,
        lastTestedAt: null,
        lastStatus: 'healthy',
        lastError: null,
        lastLatencyMs: 300,
        createdAt: '',
        updatedAt: '',
        models: [
          {
            id: 'mdl_flash_lite',
            providerId: 'prov_gemini',
            modelId: 'gemini-3.1-flash-lite',
            displayName: 'Gemini 3.1 Flash-Lite',
            capabilities: {
              toolCalling: true,
              structuredOutput: true,
              streaming: true,
              vision: true,
              reasoning: false,
              parallelToolCalls: true,
              contextLength: 1048576,
            },
            costPer1kInputUsd: 0,
            costPer1kOutputUsd: 0,
            avgLatencyMs: 500,
            codingScore: 76,
            toolReliability: 85,
            isManual: false,
            enabled: true,
          },
          {
            id: 'mdl_hydrogen',
            providerId: 'prov_gemini',
            modelId: 'gemini-4-hydrogen',
            displayName: 'Gemini 4 Flash (Hydrogen)',
            capabilities: {
              toolCalling: true,
              structuredOutput: true,
              streaming: true,
              vision: true,
              reasoning: true,
              parallelToolCalls: true,
              contextLength: 1048576,
            },
            costPer1kInputUsd: 0,
            costPer1kOutputUsd: 0,
            avgLatencyMs: 650,
            codingScore: 89,
            toolReliability: 94,
            isManual: false,
            enabled: true,
          },
        ],
      },
    ];

    const alt = selectAlternateModelOnOverload({
      providers,
      currentProviderId: 'prov_gemini',
      currentModelId: 'mdl_flash_lite',
      requireToolCalling: true,
      freeOnlyActive: false,
    });
    assert.ok(alt);
    assert.equal(alt.model.modelId, 'gemini-4-hydrogen');

    const reverseAlt = selectAlternateModelOnOverload({
      providers,
      currentProviderId: 'prov_gemini',
      currentModelId: 'mdl_hydrogen',
      requireToolCalling: true,
      freeOnlyActive: false,
    });
    assert.ok(reverseAlt);
    assert.equal(reverseAlt.model.modelId, 'gemini-3.1-flash-lite');
  });

  it('retains delegate_subtasks even in aggressive tight-TPM mode and excludes :batch endpoints', () => {
    const compacted = selectAndCompactToolsForTightTpm({
      tools: [...CORE_TOOLS, makeTool('delegate_subtasks', 'Launch parallel workers')],
      prompt: 'Fix backend routes and verify frontend UI',
      aggressive: true,
    });
    assert.ok(
      compacted.some((t) => t.name === 'delegate_subtasks'),
      'delegate_subtasks must remain available even under aggressive TPM compaction'
    );
    assert.equal(isChatEligibleModelId('google/gemini-4-hydrogen'), true);
    assert.equal(isChatEligibleModelId('google/gemini-4-hydrogen:batch'), false);
    assert.equal(isChatEligibleModelId('moonshotai/kimi-k3.1-pro:batch'), false);
  });
});
