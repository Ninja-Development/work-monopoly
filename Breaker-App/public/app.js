'use strict';
const $ = (id) => document.getElementById(id);
// Text only: findings quote hostile input, which must never become markup.
const el = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
};

let selected = null;
let shown = '';
let status = null;

async function api(path, body) {
  const res = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}

function fail(e) {
  $('error').textContent = e ? e.message : '';
  $('error').hidden = !e;
}

const block = (title, text) => [el('h4', title), el('pre', text)];
const exchange = (e) => `${e.method} ${e.path}  (as ${e.who})${e.body === null ? '' : `\n  body: ${e.body.slice(0, 600)}`}\n  -> ${e.status} ${e.response.slice(0, 300)}`;

function finding(runId, f) {
  const box = el('details', undefined, 'finding');
  const summary = el('summary');
  summary.append(el('span', f.severity, `sev ${f.severity}`), el('span', f.title), el('span', `×${f.count}`, 'muted'));
  const body = el('div');
  box.append(summary, body);
  box.addEventListener('toggle', async () => {
    if (!box.open || body.childElementCount) return;
    try {
      const d = await api(`/api/runs/${runId}/finding-${f.id}`);
      body.append(el('p', `Suite: ${d.suite} · ${d.category}`, 'muted'), ...block('Trying', d.trying), ...block('Expected', d.expected), ...block('Actual', d.actual));
      if (d.routes?.length) body.append(...block('Routes', d.routes.join('\n')));
      if (d.exchange) body.append(...block('The request', exchange(d.exchange)));
      if (d.history.length) body.append(...block('Leading up to it', d.history.map(exchange).join('\n')));
      if (d.serverLog.length) body.append(...block('Engine log', d.serverLog.join('\n').slice(0, 3000)));
      body.append(el('p', `Saved in finding-${f.id}.json, with the game state before and after.`, 'muted'));
    } catch (e) {
      fail(e);
    }
  });
  return box;
}

async function showRun(runId) {
  const summary = await api(`/api/runs/${runId}`).catch(() => null);
  const key = summary ? `${runId}:${JSON.stringify(summary.findings.map((f) => [f.id, f.count > 0]))}` : runId;
  const coverage = status.run?.runId === runId ? status.run.coverage : (summary?.coverage ?? {});
  $('coverage').replaceChildren(...Object.entries(coverage).sort().map(([k, v]) => el('span', `${k.replaceAll('_', ' ')} ${v}`, 'chip')));
  if (key === shown) return; // leave open findings open
  shown = key;
  $('heading').textContent = summary ? `${summary.findings.length} findings` : 'Findings';
  $('report').hidden = !summary;
  $('report').href = `/api/runs/${runId}/report`;
  $('folder').textContent = `Breaker-App/reports/${runId}/`;
  const list = summary?.findings ?? [];
  $('findings').replaceChildren(...(list.length ? list.map((f) => finding(runId, f)) : [el('p', 'Nothing found so far.', 'muted')]));
}

async function refresh() {
  try {
    status = await api('/api/status');
    const run = status.run;
    const running = run?.status === 'running';
    $('status').textContent = run ? run.status : 'idle';
    $('status').classList.toggle('busy', running);
    $('note').textContent = run ? (running ? `${run.note} · ${run.attempts} requests` : run.note) : '';
    $('stop').hidden = !running;
    $('start').disabled = running;
    if (!$('suites').querySelector('input')) {
      for (const [id, label] of Object.entries(status.suites)) {
        const row = el('label', undefined, 'check');
        const box = el('input');
        Object.assign(box, { type: 'checkbox', name: 'suites', value: id, checked: true });
        row.append(box, el('span', label));
        $('suites').append(row);
      }
    }
    $('runs').replaceChildren(...status.runs.map((r) => {
      const item = el('li');
      const button = el('button', `${r.runId.slice(0, 16).replace('T', ' ')} · seed ${r.seed} · ${r.findings} findings · ${running && r.runId === run.runId ? 'running' : r.status}`);
      button.addEventListener('click', () => {
        selected = r.runId;
        refresh();
      });
      item.append(button);
      return item;
    }));
    const id = selected ?? run?.runId ?? status.runs[0]?.runId;
    if (id) await showRun(id);
    fail(null);
  } catch (e) {
    fail(e);
  }
}

$('config').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = new FormData(event.target);
  try {
    await api('/api/run', { seed: form.get('seed'), games: form.get('games'), steps: form.get('steps'), suites: form.getAll('suites') });
    selected = null;
    await refresh();
  } catch (e) {
    fail(e);
  }
});
$('stop').addEventListener('click', () => api('/api/stop', {}).then(refresh, fail));

(async function loop() {
  await refresh();
  setTimeout(loop, 2000);
})();
