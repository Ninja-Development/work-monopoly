/**
 * Reading the engine's OpenAPI document. The page fetches it from the engine (GET /api/v1/openapi.json, which
 * needs no token), so the reference is always what the running engine really accepts and returns.
 */

export interface Schema {
  $ref?: string;
  type?: string | string[];
  description?: string;
  enum?: unknown[];
  const?: unknown;
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  oneOf?: Schema[];
  allOf?: Schema[];
  additionalProperties?: boolean | Schema;
  default?: unknown;
  examples?: unknown[];
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  format?: string;
}

export interface Parameter {
  name: string;
  in: 'path' | 'query' | 'header';
  required?: boolean;
  description?: string;
  schema?: Schema;
}

export interface ResponseSpec {
  description?: string;
  headers?: Record<string, { description?: string; schema?: Schema }>;
  content?: Record<string, { schema?: Schema }>;
}

export interface Operation {
  summary?: string;
  description?: string;
  tags?: string[];
  parameters?: Parameter[];
  security?: unknown[];
  requestBody?: { required?: boolean; content: Record<string, { schema: Schema }> };
  responses: Record<string, ResponseSpec>;
}

export interface Spec {
  openapi: string;
  info: { title: string; version: string; description?: string };
  tags: { name: string; description?: string }[];
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, Schema> };
}

export interface Endpoint {
  id: string;
  method: string;
  path: string;
  op: Operation;
  tag: string;
  /** False for the few endpoints that need no token (register, health, this document). */
  needsToken: boolean;
}

const METHODS = ['get', 'post', 'put', 'patch', 'delete'];

/** A stable anchor for an endpoint: "post-games-id-actions-roll". */
export function endpointId(method: string, path: string): string {
  const slug = path
    .replace(/^\/api\/v1/, '')
    .replace(/[{}]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return `${method.toLowerCase()}-${slug || 'root'}`;
}

/** Every operation, grouped in the order the spec lists its tags (then path order within a tag). */
export function endpoints(spec: Spec): Endpoint[] {
  const all: Endpoint[] = [];
  for (const [path, item] of Object.entries(spec.paths)) {
    for (const [method, op] of Object.entries(item)) {
      if (!METHODS.includes(method)) continue;
      all.push({ id: endpointId(method, path), method: method.toUpperCase(), path, op, tag: op.tags?.[0] ?? 'Other', needsToken: (op.security ?? []).length > 0 });
    }
  }
  const order = spec.tags.map((t) => t.name);
  const rank = (tag: string) => (order.includes(tag) ? order.indexOf(tag) : order.length);
  return all.map((e, i) => ({ e, i })).sort((a, b) => rank(a.e.tag) - rank(b.e.tag) || a.i - b.i).map((x) => x.e);
}

export const refName = (ref: string): string => ref.split('/').pop() ?? ref;

export function deref(spec: Spec, schema: Schema): Schema {
  return schema.$ref ? (spec.components.schemas[refName(schema.$ref)] ?? {}) : schema;
}

/** The models that are events: every `XxxEvent` schema. (`Event` itself is the union of them.) */
export const isEventModel = (name: string): boolean => name.endsWith('Event') && name !== 'Event';

/** One piece of a type label: plain text, or the name of a model the reader can jump to. */
export type Part = string | { ref: string };

/** "array of Property", "'chance' | 'community_chest'", "integer | null" ... as parts, so model names can be links. */
export function typeParts(spec: Spec, s: Schema): Part[] {
  if (s.$ref) return [{ ref: refName(s.$ref) }];
  if (s.const !== undefined) return [JSON.stringify(s.const)];
  if (s.enum) {
    const shown = s.enum.slice(0, 8).map((v) => JSON.stringify(v));
    return [shown.join(' | ') + (s.enum.length > 8 ? ` | … (${s.enum.length} values)` : '')];
  }
  if (s.oneOf) return join(s.oneOf.map((x) => typeParts(spec, x)), ' | ');
  if (s.allOf) return join(s.allOf.map((x) => typeParts(spec, x)), ' & ');
  const t = Array.isArray(s.type) ? s.type.join(' | ') : s.type;
  if (t === 'array') return ['array of ', ...(s.items ? typeParts(spec, s.items) : ['any'])];
  if (t === 'object' && s.additionalProperties && typeof s.additionalProperties === 'object' && !s.properties) return ['map of ', ...typeParts(spec, s.additionalProperties)];
  return [t ?? 'any'];
}

function join(groups: Part[][], sep: string): Part[] {
  return groups.flatMap((g, i) => (i === 0 ? g : [sep, ...g]));
}

export const partsText = (parts: Part[]): string => parts.map((p) => (typeof p === 'string' ? p : p.ref)).join('');

/** "min 0, max 39, default 0": the limits a schema puts on a value, for the description column. */
export function constraints(s: Schema): string {
  const out: string[] = [];
  if (s.minimum !== undefined) out.push(`min ${s.minimum}`);
  if (s.exclusiveMinimum !== undefined) out.push(`greater than ${s.exclusiveMinimum}`);
  // The spec's 2^53 - 1 "maximum" on whole numbers is JSON-safe-integer noise, not a rule worth showing.
  if (s.maximum !== undefined && s.maximum < Number.MAX_SAFE_INTEGER) out.push(`max ${s.maximum}`);
  if (s.minLength !== undefined) out.push(`min length ${s.minLength}`);
  if (s.maxLength !== undefined) out.push(`max length ${s.maxLength}`);
  if (s.minItems !== undefined) out.push(`min ${s.minItems} items`);
  if (s.maxItems !== undefined) out.push(`max ${s.maxItems} items`);
  if (s.default !== undefined) out.push(`default ${JSON.stringify(s.default)}`);
  return out.join(', ');
}

/** An object schema's fields, with `allOf` parts merged in. Empty for anything that is not an object. */
export function objectFields(spec: Spec, schema: Schema): { properties: Record<string, Schema>; required: Set<string> } {
  const s = deref(spec, schema);
  const properties: Record<string, Schema> = { ...(s.properties ?? {}) };
  const required = new Set(s.required ?? []);
  for (const part of s.allOf ?? []) {
    const inner = objectFields(spec, part);
    Object.assign(properties, inner.properties);
    inner.required.forEach((r) => required.add(r));
  }
  return { properties, required };
}

/** A made-up value that fits the schema, for examples. Depth-limited so a large model stays readable. */
export function exampleOf(spec: Spec, schema: Schema, depth = 0, seen: string[] = []): unknown {
  if (schema.$ref) {
    const name = refName(schema.$ref);
    if (seen.includes(name) || depth > 3) return '…';
    return exampleOf(spec, spec.components.schemas[name] ?? {}, depth + 1, [...seen, name]);
  }
  if (schema.examples?.length) return schema.examples[0];
  if (schema.default !== undefined && schema.type !== 'object') return schema.default;
  if (schema.const !== undefined) return schema.const;
  if (schema.enum?.length) return schema.enum[0];
  if (schema.oneOf?.length) {
    const first = schema.oneOf.find((s) => s.type !== 'null') ?? schema.oneOf[0]!;
    return exampleOf(spec, first, depth + 1, seen);
  }
  if (schema.allOf?.length || schema.properties) {
    const { properties, required } = objectFields(spec, schema);
    const out: Record<string, unknown> = {};
    for (const [name, prop] of Object.entries(properties)) {
      // Optional fields are left out of request examples to keep them minimal, but kept when they are the point of the model.
      if (depth > 0 && !required.has(name) && Object.keys(properties).length > 8) continue;
      out[name] = exampleOf(spec, prop, depth + 1, seen);
    }
    return out;
  }
  const t = Array.isArray(schema.type) ? schema.type.find((x) => x !== 'null') : schema.type;
  switch (t) {
    case 'array': return schema.items ? [exampleOf(spec, schema.items, depth + 1, seen)] : [];
    case 'object': {
      const extra = schema.additionalProperties;
      return extra && typeof extra === 'object' ? { '<key>': exampleOf(spec, extra, depth + 1, seen) } : {};
    }
    case 'integer': return Math.max(schema.minimum ?? 0, (schema.exclusiveMinimum ?? -1) + 1, 0);
    case 'number': return 0;
    case 'boolean': return false;
    case 'string': return 'string';
    case 'null': return null;
    default: return null;
  }
}

/** The JSON body schema of an operation, if it takes one. */
export function bodySchema(op: Operation): Schema | null {
  return op.requestBody?.content['application/json']?.schema ?? null;
}

/** A ready-to-run curl command for an endpoint, with example values filled in. */
export function curlFor(spec: Spec, base: string, ep: Endpoint): string {
  // The address box holds the .../api/v1 root; /health lives beside it, not under it.
  const root = ep.path.startsWith('/api/v1') ? base : base.replace(/\/api\/v1$/, '');
  const path = ep.path.replace(/^\/api\/v1/, '').replace(/\{(\w+)\}/g, (_m, name: string) => `<${name}>`);
  const query = (ep.op.parameters ?? []).filter((p) => p.in === 'query' && p.required);
  const qs = query.length ? `?${query.map((p) => `${p.name}=${String(exampleOf(spec, p.schema ?? {}))}`).join('&')}` : '';
  const lines = [`curl ${ep.method === 'GET' ? '' : `-X ${ep.method} `}"${root}${path}${qs}"`];
  if (ep.needsToken) lines.push('  -H "Authorization: Bearer $TOKEN"');
  const body = bodySchema(ep.op);
  if (body) {
    lines.push('  -H "Content-Type: application/json"');
    lines.push(`  -d '${JSON.stringify(exampleOf(spec, body))}'`);
  }
  return lines.join(' \\\n');
}

/** The codes the API can answer with (the `Error` model's list). */
export function errorCodes(spec: Spec): string[] {
  const codeSchema = spec.components.schemas.Error?.properties?.error?.properties?.code;
  return (codeSchema?.enum ?? []).map(String);
}
