import { Type, type FunctionDeclaration, type Schema } from '@google/genai';
import type { CanonicalToolDefinition, CanonicalToolParameter } from './types';

const MAX_SCHEMA_DEPTH = 6;

function normalizeJsonSchemaType(raw: unknown): CanonicalToolParameter['type'] {
  if (Array.isArray(raw)) {
    const nonNull = raw.find((t) => t !== 'null');
    return normalizeJsonSchemaType(nonNull ?? 'string');
  }
  switch (String(raw ?? '').toLowerCase()) {
    case 'number':
      return 'number';
    case 'integer':
      return 'integer';
    case 'boolean':
      return 'boolean';
    case 'array':
      return 'array';
    case 'object':
      return 'object';
    default:
      return 'string';
  }
}

function unwrapSchemaBranch(raw: Record<string, unknown>): Record<string, unknown> {
  if (raw.type) return raw;
  const variants = (Array.isArray(raw.anyOf) ? raw.anyOf : Array.isArray(raw.oneOf) ? raw.oneOf : null) as
    | Array<Record<string, unknown>>
    | null;
  if (!variants || variants.length === 0) return raw;
  const nonNull = variants.find((v) => v && v.type !== 'null');
  return nonNull ? { ...raw, ...nonNull } : raw;
}

/**
 * Recursively converts an arbitrary JSON Schema parameter (e.g. from MCP servers)
 * into a clean CanonicalToolParameter while preserving nested `items` and `properties`.
 */
export function convertJsonSchemaToCanonicalParameter(
  rawInput: unknown,
  depth = 0
): CanonicalToolParameter {
  const raw =
    rawInput && typeof rawInput === 'object'
      ? unwrapSchemaBranch(rawInput as Record<string, unknown>)
      : ({} as Record<string, unknown>);

  const inferredType: CanonicalToolParameter['type'] = raw.type
    ? normalizeJsonSchemaType(raw.type)
    : raw.properties
      ? 'object'
      : raw.items
        ? 'array'
        : 'string';

  const param: CanonicalToolParameter = {
    type: inferredType,
    description: typeof raw.description === 'string' && raw.description.trim() ? raw.description.trim() : undefined,
  };

  if (Array.isArray(raw.enum) && raw.enum.length > 0 && inferredType === 'string') {
    const cleanEnum = raw.enum.map((v) => String(v)).filter((v) => v.length > 0);
    if (cleanEnum.length > 0) {
      param.enum = cleanEnum;
    }
  }

  if (inferredType === 'array') {
    if (depth < MAX_SCHEMA_DEPTH && raw.items && typeof raw.items === 'object') {
      const itemSource = Array.isArray(raw.items) ? raw.items[0] : raw.items;
      param.items = convertJsonSchemaToCanonicalParameter(itemSource, depth + 1);
    } else {
      param.items = { type: 'string' };
    }
  }

  if (inferredType === 'object' && depth < MAX_SCHEMA_DEPTH && raw.properties && typeof raw.properties === 'object') {
    const nested: Record<string, CanonicalToolParameter> = {};
    for (const [k, v] of Object.entries(raw.properties as Record<string, unknown>)) {
      if (!k) continue;
      nested[k] = convertJsonSchemaToCanonicalParameter(v, depth + 1);
    }
    if (Object.keys(nested).length > 0) {
      param.properties = nested;
      if (Array.isArray(raw.required)) {
        const validRequired = raw.required.map(String).filter((key) => key in nested);
        if (validRequired.length > 0) {
          param.required = validRequired;
        }
      }
    }
  }

  return param;
}

export function convertJsonSchemaToCanonicalParams(
  schema: Record<string, unknown> | undefined | null
): CanonicalToolDefinition['parameters'] {
  const rawProps =
    schema && typeof schema === 'object' && schema.properties && typeof schema.properties === 'object'
      ? (schema.properties as Record<string, unknown>)
      : {};
  const properties: Record<string, CanonicalToolParameter> = {};

  for (const [k, v] of Object.entries(rawProps)) {
    if (!k) continue;
    properties[k] = convertJsonSchemaToCanonicalParameter(v, 0);
  }

  const rawRequired = Array.isArray(schema?.required) ? schema.required.map(String) : [];
  const validRequired = rawRequired.filter((key) => key in properties);

  return {
    type: 'object',
    properties,
    ...(validRequired.length > 0 ? { required: validRequired } : {}),
  };
}

const TYPE_MAP: Record<CanonicalToolParameter['type'], Type> = {
  string: Type.STRING,
  number: Type.NUMBER,
  integer: Type.INTEGER,
  boolean: Type.BOOLEAN,
  array: Type.ARRAY,
  object: Type.OBJECT,
};

/**
 * Converts a CanonicalToolParameter into a strictly valid Gemini OpenAPI Schema:
 * - Every Type.ARRAY is guaranteed to have a valid `items` schema (never missing).
 * - Every nested Type.OBJECT without non-empty `properties` falls back safely to Type.STRING
 *   (Gemini rejects empty `OBJECT` schemas with `properties: {}`).
 * - `enum` is only emitted on Type.STRING.
 * - `required` only references existing keys in `properties`.
 */
export function toGeminiSchema(param: CanonicalToolParameter, depth = 0): Schema {
  const geminiType = TYPE_MAP[param.type] ?? Type.STRING;

  if (geminiType === Type.ARRAY) {
    const itemSchema: Schema =
      depth < MAX_SCHEMA_DEPTH && param.items
        ? toGeminiSchema(param.items, depth + 1)
        : { type: Type.STRING };
    return {
      type: Type.ARRAY,
      ...(param.description ? { description: param.description } : {}),
      items: itemSchema,
    };
  }

  if (geminiType === Type.OBJECT) {
    const entries =
      depth < MAX_SCHEMA_DEPTH && param.properties ? Object.entries(param.properties) : [];
    if (entries.length === 0) {
      // Gemini rejects empty OBJECT schemas; represent arbitrary JSON object as stringified JSON
      return {
        type: Type.STRING,
        description: param.description
          ? `${param.description} (JSON object)`
          : 'JSON-encoded object value',
      };
    }

    const props: Record<string, Schema> = {};
    for (const [key, val] of entries) {
      props[key] = toGeminiSchema(val, depth + 1);
    }
    const validRequired = (param.required ?? []).filter((r) => r in props);
    return {
      type: Type.OBJECT,
      ...(param.description ? { description: param.description } : {}),
      properties: props,
      ...(validRequired.length > 0 ? { required: validRequired } : {}),
    };
  }

  const schema: Schema = {
    type: geminiType,
    ...(param.description ? { description: param.description } : {}),
  };

  if (geminiType === Type.STRING && param.enum && param.enum.length > 0) {
    schema.enum = param.enum.map(String);
  }

  return schema;
}

/**
 * Builds a Gemini-valid FunctionDeclaration from a CanonicalToolDefinition.
 * Omits `parameters` entirely when the tool takes no properties.
 */
export function toGeminiFunctionDeclaration(tool: CanonicalToolDefinition): FunctionDeclaration {
  const propEntries = Object.entries(tool.parameters?.properties ?? {});
  const decl: FunctionDeclaration = {
    name: tool.name,
    description: (tool.description || tool.name).slice(0, 1024),
  };

  if (propEntries.length > 0) {
    const properties: Record<string, Schema> = {};
    for (const [key, val] of propEntries) {
      properties[key] = toGeminiSchema(val, 0);
    }
    const validRequired = (tool.parameters.required ?? []).filter((r) => r in properties);
    decl.parameters = {
      type: Type.OBJECT,
      properties,
      ...(validRequired.length > 0 ? { required: validRequired } : {}),
    };
  }

  return decl;
}
