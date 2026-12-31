// Everything from the engine is written with textContent: names and pieces are chosen by other players.
const $ = (id) => document.getElementById(id);
const el = (tag, text = '', className = '') => {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
};
const row = (cells, className) => {
  const tr = el('tr', '', className);
  tr.append(...cells.map((c) => el('td', String(c))));
  return tr;
};

const PLAYER_COLOURS = ['#1f6feb', '#d1242f', '#1a7f37', '#9a6700'];
const GROUP_COLOURS = {
  brown: '#8b4513', light_blue: '#87ceeb', pink: '#d63384', orange: '#f28c28', red: '#d1242f',
  yellow: '#e3c000', green: '#1a7f37', dark_blue: '#1f3fbf', railroad: '#666', utility: '#999',
};

let board = [];
let settingsLoaded = false;
let latest = null;
let tab = 'play';
/** A finished game stays on screen until it is dismissed, so its result can be seen. */
let dismissedGame = null;
let lobby = null;

async function api(path, method = 'GET', body) {
  const response = await fetch(path, {
    method,
    headers: method === 'GET' ? {} : { 'content-type': 'application/json' },
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  });
  const json = await response.json();
  if (!response.ok) throw new Error(json.error ?? response.statusText);
  return json;
}

function showError(message) {
  $('error').textContent = message ?? '';
  $('error').hidden = !message;
}

// Clockwise from Go in the bottom-right corner.
function cell(i) {
  if (i <= 10) return [11, 11 - i];
  if (i <= 20) return [21 - i, 1];
  if (i <= 30) return [1, i - 19];
  return [i - 29, 11];
}

// The server can also be busy between games of a batch, when there is no game to show.
const seated = () => lobby?.activeGameId ?? null;
const inGame = () => {
  const state = latest?.game?.state;
  return latest?.running || !!seated() || (!!state && state.id !== dismissedGame);
};

function initial(name) {
  return name.replace(/^Bot /, '').charAt(0).toUpperCase();
}

const DOING = {
  awaiting_roll: 'rolling', awaiting_buy_decision: 'deciding whether to buy', auction: 'auction',
  resolving_debt: 'settling a debt', awaiting_end_turn: 'finishing up',
};

function renderGame(game, meId) {
  const state = game?.state;
  $('board').hidden = !state;
  if (!state) {
    $('summary').textContent = latest.running ? 'Finding a game…' : 'You are still seated in a game';
    $('playing-with').replaceChildren();
    return;
  }
  const current = state.players[state.currentPlayerIndex];
  const winner = state.players.find((p) => p.id === state.winnerId);
  $('summary').textContent = `${state.options.sandbox ? 'Practice' : 'Tournament'} game`;
  $('summary').title = state.id;
  $('turn').textContent =
    state.phase === 'lobby' ? 'Waiting for players'
      : state.phase === 'finished' ? (winner ? `${winner.name} won` : 'Game over')
        : `${current?.name}'s turn: ${DOING[state.phase]}`;

  const colour = (id) => PLAYER_COLOURS[state.players.findIndex((p) => p.id === id) % PLAYER_COLOURS.length];
  const piece = (player) => {
    const node = el('span', initial(player.name), 'piece');
    node.style.background = colour(player.id);
    node.title = `${player.name} (${player.token})`;
    return node;
  };
  const centre = $('centre');
  $('board').replaceChildren(centre, ...board.map((space) => {
    const property = state.properties.find((p) => p.spaceIndex === space.index);
    const node = el('div', space.name, 'space');
    node.title = space.name;
    [node.style.gridRow, node.style.gridColumn] = cell(space.index);
    node.style.borderTopColor = GROUP_COLOURS[space.group] ?? '';
    const owner = state.players.find((p) => p.id === property?.ownerId);
    if (owner) {
      node.classList.add('owned');
      node.style.setProperty('--owner', colour(owner.id));
      const houses = property.buildings === 5 ? ' ★' : '▪'.repeat(property.buildings);
      node.append(el('span', `${initial(owner.name)}${houses}${property.mortgaged ? ' (M)' : ''}`, 'owner'));
    }
    const pieces = el('span', '', 'pieces');
    pieces.append(...state.players.filter((p) => !p.bankrupt && p.position === space.index).map(piece));
    node.append(pieces);
    return node;
  }));

  $('players').replaceChildren(...state.players.map((p) => {
    const count = state.properties.filter((x) => x.ownerId === p.id).length;
    const where = p.bankrupt ? 'out of the game' : p.inJail ? 'in jail' : `on ${board[p.position]?.name}`;
    const turn = state.phase !== 'finished' && state.phase !== 'lobby' && p.id === current?.id;
    const item = el('li', '', ['player', turn && 'turn', p.bankrupt && 'out'].filter(Boolean).join(' '));
    item.style.setProperty('--owner', colour(p.id));
    item.append(
      piece(p),
      el('span', `${p.name}${p.id === meId ? ' (you)' : ''}`, 'name'),
      el('span', `$${p.cash}`, 'cash'),
      el('span', `${count} ${count === 1 ? 'property' : 'properties'} · ${where}`, 'detail'),
    );
    return item;
  }));
  renderDice(state.lastRoll);
}

// Which of the nine cells of a die face hold a pip.
const PIPS = [[], [4], [2, 6], [2, 4, 6], [0, 2, 6, 8], [0, 2, 4, 6, 8], [0, 2, 3, 5, 6, 8]];

function renderDice(roll) {
  $('dice').setAttribute('aria-label', roll ? `Last roll ${roll.join(' and ')}` : 'No roll yet');
  $('dice').replaceChildren(...(roll ?? []).map((value) => {
    const die = el('span', '', 'die');
    die.append(...PIPS[value].map((spot) => {
      const pip = el('i');
      pip.style.gridArea = `${Math.floor(spot / 3) + 1} / ${(spot % 3) + 1}`;
      return pip;
    }));
    return die;
  }));
}

// Settings are locked during a game, so the saved ones are the ones in play, except in a batch.
function renderPlayingWith({ settings, batch }) {
  const s = settings.strategy;
  const chips = batch.running ? ['Comparison batch: see Compare strategies'] : [
    `Reserve $${s.cashReserve}`, `Aggression ${s.aggression}`, `Build to ${s.buildUpTo}`,
    `Jail: ${s.jail}`, s.trading ? 'Offers to buy' : 'No offers',
  ];
  $('playing-with').replaceChildren(...chips.map((c) => el('span', c)));
}

function renderScreen() {
  const playing = inGame();
  for (const panel of document.querySelectorAll('[data-panel]')) {
    panel.hidden = panel.dataset.panel !== tab || (panel.id === 'setup' && playing) || (panel.id === 'live' && !playing);
  }
  for (const button of document.querySelectorAll('.tab')) {
    button.toggleAttribute('aria-current', false);
    if (button.dataset.tab === tab) button.setAttribute('aria-current', 'page');
  }
  const running = latest?.running ?? false;
  $('stop').hidden = !running;
  $('stop').textContent = latest?.batch.running ? 'Stop batch' : 'Stop';
  $('resume').hidden = running || !seated();
  $('leave').hidden = !seated() || !!latest?.batch.running;
  $('new-game').hidden = running || !!seated();
}

function fillForm(settings) {
  for (const input of $('settings').elements) {
    if (!input.name) continue;
    const value = input.name.split('.').reduce((o, k) => o?.[k], settings);
    if (input.type === 'checkbox') input.checked = value;
    else input.value = value;
  }
}

function readForm() {
  const settings = { strategy: {} };
  for (const input of $('settings').elements) {
    if (!input.name) continue;
    const [first, second] = input.name.split('.');
    const value = input.type === 'checkbox' ? input.checked : input.type === 'number' ? input.valueAsNumber : input.value;
    if (second) settings[first][second] = value;
    else settings[first] = value;
  }
  return settings;
}

function render(data) {
  latest = data;
  $('status').textContent = data.status;
  $('status').classList.toggle('busy', data.running);
  $('who').textContent = data.settings.name;
  showError(data.batch.error ?? data.error);
  renderLobby();
  renderBatch(data.batch);
  if (!settingsLoaded) {
    fillForm(data.settings);
    settingsLoaded = true;
  }
  renderGame(data.game, data.playerId);
  renderPlayingWith(data);
  renderScreen();
  $('log').replaceChildren(...data.log.slice().reverse().map((line) => {
    const li = el('li', '', line.mine ? 'mine' : '');
    li.append(el('time', new Date(line.at).toLocaleTimeString()), line.text);
    return li;
  }));
  const { games, wins, points } = data.totals;
  $('tiles').replaceChildren(...[
    ['Games with a result', games], ['Wins', wins], ['Win rate', games ? `${Math.round((100 * wins) / games)}%` : '–'], ['Points', points],
  ].map(([label, value]) => {
    const tile = el('div');
    tile.append(el('span', label, 'muted'), el('strong', String(value)));
    return tile;
  }));
  $('history').replaceChildren(...data.history.map((r) =>
    row([new Date(r.firstSeenAt).toLocaleString(), r.kind, r.leftGame ? 'left' : r.status === 'aborted' && r.place ? 'out' : r.status,
      r.place ? `${r.place} of ${r.players}` : '–', r.points ?? '–', r.gameMinutes ?? '–', r.winner ?? '–'])));
}

// Column names are the keys of the rows, so a new statistic needs no change here.
function table(rows) {
  if (rows.length === 0) return el('p', 'No results yet.', 'muted');
  const node = el('table');
  const head = el('tr');
  head.append(...Object.keys(rows[0]).map((k) => el('th', k.replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`))));
  node.append(head, ...rows.map((r) => row(Object.values(r).map((v) => v ?? '–'))));
  return node;
}

function renderBatch({ running, done, total }) {
  $('batch-run').disabled = latest.running || !!seated();
  $('batch-stop').disabled = !running;
  $('batch-bar').hidden = !running;
  $('batch-bar').max = total || 1;
  $('batch-bar').value = done;
  $('batch-progress').textContent = total ? `${running ? 'Running' : 'Last batch'}: ${done} of ${total} games` : '';
}

async function refreshBatches() {
  try {
    $('batch-results').replaceChildren(...(await api('/api/batches')).flatMap((batch) => [
      el('h3', `${new Date(batch.createdAt).toLocaleString()}: ${batch.setting}, against ${batch.opponents}`),
      el('p', batch.verdict),
      table(batch.results.map(({ low, high, winRate, ...r }) => ({
        value: r.value, games: r.games, wins: r.wins, winRate: winRate === null ? null : `${winRate}%`,
        likelyRange: `${low}–${high}%`, avgPlace: r.avgPlace, avgTurns: r.avgTurns, unfinished: r.unfinished,
      }))),
    ]));
  } catch (error) {
    showError(error.message);
  }
}

async function refreshStats() {
  try {
    for (const [name, rows] of Object.entries(await api('/api/stats'))) $(`stats-${name}`).replaceChildren(table(rows));
  } catch (error) {
    showError(error.message);
  }
}

function renderLobby() {
  $('lobby-note').textContent = lobby?.error ?? 'Nothing starts until you choose.';
}

// Built only when the lobby is fetched, so a button is not replaced while it is being clicked every second.
function renderRooms() {
  const rooms = lobby?.rooms ?? [];
  $('rooms').replaceChildren(...rooms.map((room) => {
    const tr = row([
      room.players.map((p) => p.name).join(', '),
      `${room.playerCount} of ${room.maxPlayers}`,
      room.sandbox ? 'practice' : 'tournament',
      room.secondsUntilStart === null ? 'waiting for players' : `in ${room.secondsUntilStart}s`,
    ]);
    const join = el('button', 'Join');
    join.addEventListener('click', () => play({ kind: 'join', gameId: room.id }));
    const cell = el('td');
    cell.append(join);
    tr.append(cell);
    return tr;
  }));
  if (rooms.length === 0) $('rooms').replaceChildren(row(['No open rooms', '', '', '', '']));
}

async function refreshLobby() {
  try {
    lobby = await api('/api/lobby');
  } catch (error) {
    lobby = { rooms: [], activeGameId: null, error: error.message };
  }
  renderRooms();
  renderLobby();
}

async function refresh() {
  try {
    render(await api('/api/status'));
  } catch {
    showError('The bot app is not responding. Is it still running?');
  }
}

async function command(run) {
  try {
    await run();
    await refreshLobby();
    await refresh();
  } catch (error) {
    showError(error.message);
  }
}

let saving = Promise.resolve();

// Saves are queued, so an earlier one cannot arrive after a later one.
function saveSettings() {
  const body = readForm();
  const result = saving.then(async () => {
    await api('/api/settings', 'PUT', body);
    $('saved').textContent = 'Saved';
  });
  saving = result.catch((error) => ($('saved').textContent = `Not saved: ${error.message}`));
  return result;
}

/** Starts only with settings that are valid and saved. */
const play = (request) => command(async () => {
  if (!$('settings').reportValidity()) return;
  await saveSettings();
  dismissedGame = null;
  await api('/api/play', 'POST', request);
  tab = 'play';
});
// Which kind of game the setup page offers. Remembered in this browser.
function showMode(mode) {
  for (const input of document.querySelectorAll('input[name="mode"]')) {
    input.checked = input.value === mode;
    $(`mode-${input.value}`).hidden = input.value !== mode;
  }
}
showMode(localStorage.getItem('mode') === 'tournament' ? 'tournament' : 'sandbox');
for (const input of document.querySelectorAll('input[name="mode"]')) {
  input.addEventListener('change', () => {
    localStorage.setItem('mode', input.value);
    showMode(input.value);
  });
}
$('practice').addEventListener('click', () => play({ kind: 'practice', opponents: Number($('opponents').value) }));
$('create').addEventListener('click', () => play({ kind: 'create', maxPlayers: Number($('seats').value) }));
$('quick').addEventListener('click', () => play({ kind: 'quick' }));
$('resume').addEventListener('click', () => command(() => api('/api/play', 'POST', { kind: 'resume' })));
$('new-game').addEventListener('click', () => {
  dismissedGame = latest.game?.state.id;
  renderScreen();
});
for (const button of document.querySelectorAll('.tab')) {
  button.addEventListener('click', () => {
    tab = button.dataset.tab;
    renderScreen();
    if (tab === 'stats') refreshStats();
    if (tab === 'compare') refreshBatches();
  });
}
$('join').addEventListener('submit', (event) => {
  event.preventDefault();
  play({ kind: 'join', gameId: $('game-id').value });
});
$('stop').addEventListener('click', () => command(() => api('/api/stop', 'POST')));
$('leave').addEventListener('click', () => command(async () => {
  const warning = await api('/api/leave', 'POST');
  if (confirm(warning.message)) await api('/api/leave/confirm', 'POST', { confirmationCode: warning.confirmationCode });
}));
$('settings').addEventListener('submit', (event) => event.preventDefault());
$('settings').addEventListener('change', async () => {
  if (!$('settings').checkValidity()) {
    $('saved').textContent = 'Not saved: check the highlighted value';
    return;
  }
  try {
    await saveSettings();
    await refreshLobby();
  } catch {
    // saveSettings has already shown why.
  }
});
$('refresh').addEventListener('click', async () => {
  try {
    const { entries } = await api(`/api/leaderboard?scope=${$('scope').value}`);
    $('leaderboard').replaceChildren(...entries.map((e) =>
      row([e.rank, e.name, e.points, e.games, e.wins], e.playerId === latest?.playerId ? 'me' : '')));
  } catch (error) {
    showError(error.message);
  }
});

$('stats-refresh').addEventListener('click', refreshStats);

const SUGGESTED = { cashReserve: '0, 150, 400', aggression: '0.8, 1, 1.4', buildUpTo: '3, 4, 5', trading: 'true, false', jail: 'auto, leave, stay' };
$('batch-setting').addEventListener('change', () => ($('batch-values').value = SUGGESTED[$('batch-setting').value]));
$('batch').addEventListener('submit', (event) => {
  event.preventDefault();
  const values = $('batch-values').value.split(',').map((v) => v.trim()).filter(Boolean)
    .map((v) => (v === 'true' ? true : v === 'false' ? false : Number.isNaN(Number(v)) ? v : Number(v)));
  command(() => api('/api/batch', 'POST', {
    setting: $('batch-setting').value,
    values,
    games: Number($('batch-games').value),
    opponents: Number($('batch-opponents').value),
  }));
});
$('batch-stop').addEventListener('click', () => command(() => api('/api/stop', 'POST')));

board = await api('/api/board');
for (let tick = 0; ; tick++) {
  if (tick % 3 === 0) await refreshLobby();
  if (tab === 'stats' && tick % 30 === 0) await refreshStats();
  if (tab === 'compare' && tick % 3 === 0) await refreshBatches();
  await refresh();
  await new Promise((resolve) => setTimeout(resolve, 1000));
}
