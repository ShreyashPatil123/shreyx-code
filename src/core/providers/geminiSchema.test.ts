import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Type } from '@google/genai';
import {
  convertJsonSchemaToCanonicalParams,
  toGeminiFunctionDeclaration,
  toGeminiSchema,
} from './geminiSchema';
import type { CanonicalToolDefinition } from './types';

describe('Gemini Tool Schema Sanitizer (MCP & Core Tools)', () => {
  it('preserves array items from MCP JSON schemas and fills safe fallback when array items are missing', () => {
    const rawMcpSchema = {
      type: 'object',
      properties: {
        assignees: { type: 'array', description: 'Usernames to assign' }, // missing items (exact GitHub MCP bug!)
        reviewers: { type: 'array', items: { type: 'string' }, description: 'Reviewers' },
        files: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string' },
              content: { type: 'string' },
            },
            required: ['path', 'content', 'non_existent_key'],
          },
        },
        metadata: { type: 'object', description: 'Arbitrary key-value metadata' }, // empty nested object
        nullableTitle: { type: ['string', 'null'], description: 'Optional title' },
        unionField: { anyOf: [{ type: 'integer' }, { type: 'null' }] },
      },
      required: ['assignees', 'ghost_required'],
    };

    const canonical = convertJsonSchemaToCanonicalParams(rawMcpSchema);
    assert.equal(canonical.properties.assignees.type, 'array');
    assert.deepEqual(canonical.properties.assignees.items, { type: 'string' });
    assert.equal(canonical.properties.files.items?.type, 'object');
    assert.equal(canonical.properties.files.items?.properties?.path.type, 'string');
    assert.deepEqual(canonical.properties.files.items?.required, ['path', 'content']);
    assert.equal(canonical.properties.nullableTitle.type, 'string');
    assert.equal(canonical.properties.unionField.type, 'integer');
    assert.deepEqual(canonical.required, ['assignees']);

    const decl = toGeminiFunctionDeclaration({
      name: 'mcp__github__create_pr',
      description: 'Create pull request',
      parameters: canonical,
    });

    assert.equal(decl.parameters?.properties?.assignees?.type, Type.ARRAY);
    assert.equal(decl.parameters?.properties?.assignees?.items?.type, Type.STRING);
    assert.equal(decl.parameters?.properties?.files?.items?.type, Type.OBJECT);
    assert.equal(decl.parameters?.properties?.files?.items?.properties?.path?.type, Type.STRING);
    // Empty nested object must fall back to STRING so Gemini never throws 400
    assert.equal(decl.parameters?.properties?.metadata?.type, Type.STRING);
    assert.deepEqual(decl.parameters?.required, ['assignees']);
  });

  it('guarantees Type.ARRAY always has items even if canonical parameter omitted items directly', () => {
    const schema = toGeminiSchema({ type: 'array', description: 'List of labels' });
    assert.equal(schema.type, Type.ARRAY);
    assert.equal(schema.items?.type, Type.STRING);
  });

  it('omits parameters block for zero-argument tools like git_status', () => {
    const tool: CanonicalToolDefinition = {
      name: 'git_status',
      description: 'Inspect git status',
      parameters: { type: 'object', properties: {} },
    };
    const decl = toGeminiFunctionDeclaration(tool);
    assert.equal(decl.name, 'git_status');
    assert.equal(decl.parameters, undefined);
  });
});
