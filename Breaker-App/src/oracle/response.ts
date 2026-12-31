// What every response must look like, however bad the request was.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { Problem } from '../log.js';
import type { Reply } from '../http.js';

const spec = JSON.parse(readFileSync(fileURLToPath(new URL('../../../docs/openapi.json', import.meta.url)), 'utf8')) as { components: { schemas: Record<string, object> } };
const ajv = new Ajv2020({ strict: false, validateFormats: false });
ajv.addSchema({ $id: 'spec', components: spec.components });
const validators = new Map<string, ReturnType<typeof ajv.getSchema>>();

/** Each event against its own schema in the published API document. */
export function checkEvent(event: { type: string }): Problem | null {
  const name = `${event.type.split('_').map((w) => w[0]!.toUpperCase() + w.slice(1)).join('')}Event`;
  if (!validators.has(name)) validators.set(name, spec.components.schemas[name] ? ajv.getSchema(`spec#/components/schemas/${name}`) : undefined);
  const validate = validators.get(name);
  if (validate?.(event)) return null;
  return { key: `event-schema:${event.type}`, severity: 'medium', category: 'API contract', title: `A ${event.type} event does not match the API document`, expected: `the ${name} schema`, actual: `${validate ? ajv.errorsText(validate.errors) : 'no schema for this type'}: ${JSON.stringify(event)}` };
}

export function checkResponse(route: string, reply: Reply): Problem[] {
  const found: Problem[] = [];
  const bad = (key: string, severity: Problem['severity'], category: string, title: string, expected: string) => found.push({ key, route, severity, category, title, expected, actual: `${reply.status} ${reply.body.slice(0, 500)}` });
  if (reply.status === 0) bad('no-answer', 'critical', 'availability', 'The engine did not answer', 'a response');
  else if (reply.status >= 500 && reply.status !== 501) bad('5xx', 'high', 'error handling', 'Server error (500) instead of a clean rejection', 'a 4xx with a code that says what was wrong');
  else if (reply.status >= 400) {
    const error = (reply.json as { error?: { code?: unknown; message?: unknown } } | undefined)?.error;
    if (typeof error?.code !== 'string' || typeof error.message !== 'string') bad(`shape:${reply.status}`, 'low', 'error handling', `A ${reply.status} error is not in the standard shape`, '{ "error": { "code", "message" } }');
  }
  if (reply.status >= 400 && /\bat .+:\d+:\d+|node_modules/.test(reply.body)) bad('leak', 'medium', 'security', 'An error response leaks internal detail', 'no stack traces or file paths');
  if (reply.ms > 2000 && !route.includes('/events')) bad('slow', 'low', 'availability', 'A request took over 2 seconds', 'a quick answer');
  return found;
}
