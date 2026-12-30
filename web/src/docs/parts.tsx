import { useState, type ReactNode } from 'react';
import { constraints, deref, objectFields, typeParts, type Part, type Schema, type Spec } from './spec';

/** Backtick code, **bold**, and paragraphs: the little bit of markdown the spec's descriptions use. */
export function Prose({ text }: { text: string }) {
  return (
    <>
      {text.split(/\n{2,}/).map((para, i) => (
        <p key={i}>{inline(para)}</p>
      ))}
    </>
  );
}

function inline(text: string): ReactNode[] {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*)/).map((piece, i) => {
    if (piece.startsWith('`') && piece.endsWith('`')) return <code key={i}>{piece.slice(1, -1)}</code>;
    if (piece.startsWith('**') && piece.endsWith('**')) return <strong key={i}>{piece.slice(2, -2)}</strong>;
    return piece;
  });
}

/** A type label, with model names as links to their entry under Models or Events. */
export function TypeLabel({ parts, events }: { parts: Part[]; events: Set<string> }) {
  return (
    <span className="type">
      {parts.map((p, i) =>
        typeof p === 'string' ? (
          <span key={i}>{p}</span>
        ) : (
          <a key={i} href={`#/docs/${events.has(p.ref) ? 'event' : 'model'}-${p.ref}`}>{p.ref}</a>
        ),
      )}
    </span>
  );
}

interface Row {
  path: string;
  depth: number;
  schema: Schema;
  required: boolean;
}

const MAX_DEPTH = 3;

/** The fields of an object schema as rows, going into inline objects and arrays of them (named models stay links). */
function rowsOf(spec: Spec, schema: Schema, depth = 0, prefix = ''): Row[] {
  const { properties, required } = objectFields(spec, schema);
  const rows: Row[] = [];
  for (const [name, prop] of Object.entries(properties)) {
    const path = prefix + name;
    rows.push({ path, depth, schema: prop, required: required.has(name) });
    if (depth + 1 >= MAX_DEPTH) continue;
    const inner = prop.type === 'array' && prop.items ? prop.items : prop;
    if (!inner.$ref && (inner.properties || inner.allOf)) rows.push(...rowsOf(spec, inner, depth + 1, `${path}${prop.type === 'array' ? '[]' : ''}.`));
  }
  return rows;
}

/**
 * A table of an object's fields: name, type, whether it is required, and what it means.
 * A schema that is not an object (a union, an array, a plain value) gets a one-line type instead.
 */
export function SchemaTable({ spec, schema, events }: { spec: Spec; schema: Schema; events: Set<string> }) {
  const target = deref(spec, schema);
  const rows = rowsOf(spec, target);
  if (rows.length === 0) {
    return (
      <p className="schema-plain">
        <TypeLabel parts={typeParts(spec, schema)} events={events} />
        {target.description && <> — {target.description}</>}
      </p>
    );
  }
  return (
    <table className="fields">
      <thead>
        <tr><th>Field</th><th>Type</th><th>Required</th><th>Description</th></tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const limits = constraints(r.schema);
          const description = r.schema.description ?? (r.schema.$ref ? deref(spec, r.schema).description : undefined);
          return (
            <tr key={r.path}>
              <td className="field-name" style={{ paddingLeft: 8 + r.depth * 14 }}><code>{r.path.split('.').pop()}</code></td>
              <td><TypeLabel parts={typeParts(spec, r.schema)} events={events} /></td>
              <td>{r.required ? 'yes' : <span className="muted">no</span>}</td>
              <td>
                {description && <Prose text={description} />}
                {limits && <span className="limits">{limits}</span>}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** A block of code or JSON with a copy button. */
export function CodeBlock({ code, label }: { code: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="code">
      <div className="code-bar">
        <span>{label}</span>
        <button
          onClick={() => {
            void navigator.clipboard?.writeText(code).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            });
          }}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre>{code}</pre>
    </div>
  );
}
