import { useEffect, useMemo, useState } from 'react';
import { Guide } from './Guide';
import { CodeBlock, Prose, SchemaTable, TypeLabel } from './parts';
import { bodySchema, curlFor, deref, endpoints, exampleOf, isEventModel, typeParts, type Endpoint, type Schema, type Spec } from './spec';

const GUIDE_SECTIONS: [id: string, title: string][] = [
  ['guide-overview', 'Overview'],
  ['guide-quickstart', 'Quick start'],
  ['guide-sandbox', 'Testing against bots'],
  ['guide-loop', 'The game loop'],
  ['guide-phases', 'Phases'],
  ['guide-actions', 'Actions and calls'],
  ['guide-events', 'Events'],
  ['guide-errors', 'Errors'],
  ['guide-limits', 'Limits'],
];

function useSpec(): { spec: Spec | null; error: string | null } {
  const [spec, setSpec] = useState<Spec | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetch('/api/v1/openapi.json')
      .then((r) => (r.ok ? (r.json() as Promise<Spec>) : Promise.reject(new Error(`The engine answered ${r.status}`))))
      .then((s) => !cancelled && setSpec(s))
      .catch((e: unknown) => !cancelled && setError(e instanceof TypeError ? 'Cannot reach the engine to read its API description. Is it running?' : String(e instanceof Error ? e.message : e)));
    return () => {
      cancelled = true;
    };
  }, []);
  return { spec, error };
}

/** The API documentation: a hand-written guide, then a reference built from the engine's own OpenAPI document. */
export function Docs({ anchor }: { anchor: string | null }) {
  const { spec, error } = useSpec();
  const [base, setBase] = useState('http://localhost:3000/api/v1');

  // Jump to the section the address names, once there is something to jump to.
  useEffect(() => {
    if (anchor && spec) document.getElementById(anchor)?.scrollIntoView({ block: 'start' });
  }, [anchor, spec]);

  return (
    <div className="docs">
      {spec ? <Nav spec={spec} anchor={anchor} /> : <nav className="docs-nav" />}
      <main className="docs-main" id="docs-main">
        <header className="docs-head">
          <a href="#/">← Watch games</a>
          <h1>{spec?.info.title ?? 'API documentation'}</h1>
          <p className="muted">For people building a bot or client. {spec && <>Version {spec.info.version}, built from the engine&rsquo;s own OpenAPI document.</>}</p>
          <label className="base">
            Engine address for the examples
            <input value={base} onChange={(e) => setBase(e.target.value.trim().replace(/\/$/, ''))} spellCheck={false} />
          </label>
        </header>
        {error && <p className="error">{error}</p>}
        {!spec && !error && <p className="muted">Loading the API description…</p>}
        {spec && (
          <>
            <Guide />
            <Reference spec={spec} base={base} />
          </>
        )}
      </main>
    </div>
  );
}

function Nav({ spec, anchor }: { spec: Spec; anchor: string | null }) {
  const eps = useMemo(() => endpoints(spec), [spec]);
  const tags = [...new Set(eps.map((e) => e.tag))];
  const names = Object.keys(spec.components.schemas);
  const link = (id: string, text: string, extra = '') => (
    <a key={id} href={`#/docs/${id}`} className={`${id === anchor ? 'on' : ''} ${extra}`}>{text}</a>
  );
  return (
    <nav className="docs-nav" aria-label="Documentation sections">
      <h3>Guide</h3>
      {GUIDE_SECTIONS.map(([id, title]) => link(id, title))}
      <h3>Reference</h3>
      {tags.map((tag) => (
        <div key={tag}>
          <div className="nav-tag">{tag}</div>
          {eps.filter((e) => e.tag === tag).map((e) => link(e.id, `${e.method} ${e.path.replace('/api/v1', '')}`, 'nav-endpoint'))}
        </div>
      ))}
      <h3>Data</h3>
      {link('events', 'Events')}
      {link('models', 'Models')}
      <div className="nav-tag muted">{names.filter((n) => !isEventModel(n) && n !== 'Event').length} models, {names.filter(isEventModel).length} event types</div>
    </nav>
  );
}

export function Reference({ spec, base }: { spec: Spec; base: string }) {
  const eps = useMemo(() => endpoints(spec), [spec]);
  const eventNames = useMemo(() => new Set(Object.keys(spec.components.schemas).filter(isEventModel)), [spec]);
  return (
    <>
      {spec.tags.map((tag) => {
        const inTag = eps.filter((e) => e.tag === tag.name);
        if (inTag.length === 0) return null;
        return (
          <section key={tag.name} className="tag" id={`tag-${tag.name}`}>
            <h2>{tag.name}</h2>
            {tag.description && <p className="tag-desc">{tag.description}</p>}
            {inTag.map((e) => (
              <EndpointCard key={e.id} spec={spec} ep={e} base={base} events={eventNames} />
            ))}
          </section>
        );
      })}
      <Events spec={spec} events={eventNames} />
      <Models spec={spec} events={eventNames} />
    </>
  );
}

function EndpointCard({ spec, ep, base, events }: { spec: Spec; ep: Endpoint; base: string; events: Set<string> }) {
  const body = bodySchema(ep.op);
  const params = ep.op.parameters ?? [];
  const responses = Object.entries(ep.op.responses);
  return (
    <article className="endpoint" id={ep.id}>
      <h3>
        <span className={`method m-${ep.method.toLowerCase()}`}>{ep.method}</span>
        <code className="path">{ep.path}</code>
        {ep.needsToken ? <span className="badge">needs token</span> : <span className="badge open">no token</span>}
      </h3>
      <p className="summary">{ep.op.summary}</p>
      {ep.op.description && <Prose text={ep.op.description} />}

      {params.length > 0 && (
        <>
          <h4>Parameters</h4>
          <table className="fields">
            <thead><tr><th>Name</th><th>In</th><th>Type</th><th>Required</th><th>Description</th></tr></thead>
            <tbody>
              {params.map((p) => (
                <tr key={`${p.in}-${p.name}`}>
                  <td><code>{p.name}</code></td>
                  <td>{p.in}</td>
                  <td><TypeLabel parts={typeParts(spec, p.schema ?? {})} events={events} /></td>
                  <td>{p.required ? 'yes' : <span className="muted">no</span>}</td>
                  <td>
                    {p.description && <Prose text={p.description} />}
                    {p.schema && <ParamLimits schema={p.schema} />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      {body ? (
        <>
          <h4>Request body <span className="muted">(JSON{ep.op.requestBody?.required ? '' : ', optional'})</span></h4>
          <SchemaTable spec={spec} schema={body} events={events} />
          <CodeBlock code={JSON.stringify(exampleOf(spec, body), null, 2)} label="example body" />
        </>
      ) : (
        ep.method !== 'GET' && <p className="muted">No request body.</p>
      )}

      <h4>Responses</h4>
      <div className="responses">
        {responses.map(([status, r]) => {
          const schema: Schema | undefined = r.content?.['application/json']?.schema;
          const ok = status.startsWith('2');
          return (
            <div key={status} className={`response ${ok ? 'ok' : 'bad'}`}>
              <div className="response-head">
                <span className="status">{status}</span>
                <span className="response-desc"><Prose text={r.description ?? ''} /></span>
              </div>
              {ok && schema && (
                <details open={responses.filter(([s]) => s.startsWith('2')).length === 1 && !schema.$ref}>
                  <summary>
                    Returns <TypeLabel parts={typeParts(spec, schema)} events={events} />
                  </summary>
                  <SchemaTable spec={spec} schema={schema} events={events} />
                  <CodeBlock code={JSON.stringify(exampleOf(spec, schema), null, 2)} label="example (abridged)" />
                </details>
              )}
              {ok && r.content?.['text/event-stream'] && <p className="muted">A <code>text/event-stream</code>: each message has <code>id</code>, <code>event</code> and <code>data</code>.</p>}
              {!ok && schema && <p className="muted">Body: <TypeLabel parts={typeParts(spec, schema)} events={events} /> — <code>{`{ "error": { "code", "message" } }`}</code></p>}
              {r.headers && Object.entries(r.headers).map(([h, v]) => (
                <p key={h} className="muted"><code>{h}</code>: {v.description}</p>
              ))}
            </div>
          );
        })}
      </div>

      <CodeBlock code={curlFor(spec, base, ep)} label="curl" />
    </article>
  );
}

function ParamLimits({ schema }: { schema: Schema }) {
  const bits = [
    schema.minimum !== undefined ? `min ${schema.minimum}` : '',
    schema.maximum !== undefined && schema.maximum < Number.MAX_SAFE_INTEGER ? `max ${schema.maximum}` : '',
    schema.default !== undefined ? `default ${JSON.stringify(schema.default)}` : '',
  ].filter(Boolean);
  return bits.length ? <span className="limits">{bits.join(', ')}</span> : null;
}

function Events({ spec, events }: { spec: Spec; events: Set<string> }) {
  const names = [...events];
  const union = spec.components.schemas.Event;
  return (
    <section className="tag" id="events">
      <h2>Events</h2>
      {union?.description && <Prose text={union.description} />}
      <p>
        Every event has a <code>type</code> and the fields listed for it here. They arrive in <code>events</code> in an action&rsquo;s response and in the event feed
        (<code>{`{ seq, at, event }`}</code>).
      </p>
      {names.map((name) => {
        const schema = spec.components.schemas[name]!;
        const type = schema.properties?.type?.const;
        const fields: Schema = { ...schema, properties: Object.fromEntries(Object.entries(schema.properties ?? {}).filter(([k]) => k !== 'type')) };
        return (
          <article key={name} className="endpoint event" id={`event-${name}`}>
            <h3><code>{String(type ?? name)}</code> <span className="muted small">{name}</span></h3>
            {schema.description && <Prose text={schema.description} />}
            {Object.keys(fields.properties ?? {}).length > 0 ? <SchemaTable spec={spec} schema={fields} events={events} /> : <p className="muted">No fields besides <code>type</code>.</p>}
          </article>
        );
      })}
    </section>
  );
}

function Models({ spec, events }: { spec: Spec; events: Set<string> }) {
  const names = Object.keys(spec.components.schemas).filter((n) => !isEventModel(n) && n !== 'Event');
  return (
    <section className="tag" id="models">
      <h2>Models</h2>
      <p>The objects the endpoints take and return.</p>
      {names.map((name) => {
        const schema = spec.components.schemas[name]!;
        const target = deref(spec, schema);
        return (
          <article key={name} className="endpoint" id={`model-${name}`}>
            <h3><code>{name}</code></h3>
            {target.description && <Prose text={target.description} />}
            <SchemaTable spec={spec} schema={schema} events={events} />
          </article>
        );
      })}
    </section>
  );
}
