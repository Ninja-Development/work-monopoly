import { writeFileSync } from 'node:fs';
import { buildOpenApiDocument } from '../src/api/openapi.js';

writeFileSync('docs/openapi.json', JSON.stringify(buildOpenApiDocument(), null, 2) + '\n');
console.log('wrote docs/openapi.json');
