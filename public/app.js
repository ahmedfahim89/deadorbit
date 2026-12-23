// The phone. The server sends the whole picture after every change (see server.js); this file draws it.
import { roleText, inspectionText, news, driftText, winText, waitingText, plural } from './text.js';

const TITLE = 'Dead Orbit';
const MIN_PLAYERS = 5;
const MAX_PLAYERS = 10;
const REPLACED = 4000; // the server's close code when this seat was opened somewhere else
const root = document.getElementById('app');

// ---- What this phone remembers ----
const KEY = 'deadorbit.seat'; // { code, token, ready }; ready = the round whose role the player has looked at
let seat = null;
try { seat = JSON.parse(localStorage.getItem(KEY)); } catch { /* blocked or damaged storage: start fresh */ }
const invited = new URLSearchParams(location.search).get('room')?.toUpperCase() ?? '';
if (seat && invited && invited !== seat.code) seat = null; // a new invitation beats an old seat

function saveSeat(value) {
  seat = value;
  try {
    if (value) localStorage.setItem(KEY, JSON.stringify(value));
    else localStorage.removeItem(KEY);
  } catch { /* private mode: the seat only lasts until the page closes */ }
}

let room = null;      // the last state from the server
let message = '';     // an error to show
let pending = false;  // an action is on its way, so the buttons wait
let picked = null;    // the player or card chosen but not confirmed yet
let looked = false;   // the secret on screen has been opened, so it can be confirmed
let moment = '';      // changes when the game moves on, which drops `picked` and `looked`
let ending = false;   // the host is being asked whether to end the game
let replaced = false; // this seat is open somewhere else

// ---- Connection ----
let socket = null;
let retry = 0;
let retryTimer = null;

function connect() {
  clearTimeout(retryTimer);
  const mine = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`);
  const old = socket;
  socket = mine;
  old?.close();
  mine.onopen = () => {
    if (socket !== mine) return;
    retry = 0;
    document.getElementById('offline').hidden = true;
    if (seat) send({ t: 'resume', code: seat.code, token: seat.token });
  };
  mine.onmessage = ({ data }) => { if (socket === mine) receive(JSON.parse(data)); };
  mine.onclose = ({ code }) => {
    if (socket !== mine) return;
    pending = false;
    if (code === REPLACED) {
      replaced = true; // reconnecting would only throw the other one out again
      draw();
      return;
    }
    document.getElementById('offline').hidden = false;
    retryTimer = setTimeout(connect, Math.min(5000, 500 * 2 ** retry++));
    draw();
  };
}

function send(data) {
  if (socket.readyState !== WebSocket.OPEN) return;
  socket.send(JSON.stringify(data));
}

/** Sends something the player tapped, and holds the buttons until the server answers. */
function ask(data) {
  if (pending || socket.readyState !== WebSocket.OPEN) return;
  pending = true;
  message = '';
  send(data);
  draw();
}

function receive(data) {
  pending = false;
  if (data.t === 'joined') {
    saveSeat({ code: data.code, token: data.token, ready: 0 });
    history.replaceState(null, '', `?room=${data.code}`);
    return; // the state follows at once
  }
  if (data.t === 'error') {
    message = data.message;
    if (data.gone && seat) leave();
  } else if (seat) {
    message = room?.game && room.game.phase !== 'over' && !data.game ? 'The host ended the game.' : '';
    room = data;
    const { game, round } = room;
    if (!game) ending = false;
    // Bots may play on while a player still reads their role: that is one moment for them.
    const now = !game ? 'lobby' : seat.ready !== round ? `role ${round}` : `${round} ${game.phase} ${game.captain} ${game.log.length}`;
    if (now !== moment) {
      picked = null;
      looked = false;
    }
    moment = now;
  }
  draw();
}

/** Forgets the seat on this phone. */
function leave() {
  saveSeat(null);
  room = null;
  history.replaceState(null, '', location.pathname);
}

// A phone that wakes up often has a dead connection that still looks open, so make a new one.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (!replaced) connect();
  keepAwake();
});

/** Keeps the screen on during a game, where the browser allows it (HTTPS only). */
let awake = null;
async function keepAwake() {
  if (!room?.game || room.game.phase === 'over' || document.visibilityState !== 'visible' || (awake && !awake.released)) return;
  try { awake = await navigator.wakeLock?.request('screen'); } catch { /* low battery, or not allowed */ }
}

// ---- Drawing ----
/** h('button.btn#go', { onclick }, 'Text', child): text is always set as text, never as HTML. */
function h(spec, props = {}, ...children) {
  const [, tag, rest] = spec.match(/^([a-z0-9]+)(.*)$/);
  const node = document.createElement(tag);
  for (const [, mark, name] of rest.matchAll(/([.#])([\w-]+)/g)) {
    if (mark === '#') node.id = name;
    else node.classList.add(name);
  }
  if (tag === 'button') node.type = 'button';
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('on') || key === 'disabled' || key === 'value' || key === 'type') node[key] = value;
    else if (value !== null && value !== undefined) node.setAttribute(key, value);
  }
  node.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return node;
}

/** A drawing from this file's own constants; no outside text ever goes in here. */
function drawing(box, inner, stretch) {
  const holder = document.createElement('template');
  holder.innerHTML = `<svg viewBox="0 0 ${box}" aria-hidden="true"${stretch ? ' preserveAspectRatio="none"' : ''}>${inner}</svg>`;
  return holder.content.firstChild;
}
const MARKS = {
  repair: '<path fill-rule="evenodd" d="M1 1h54v42H1zM25 12v7h-7v6h7v7h6v-7h7v-6h-7v-7z"/>',
  sabotage: '<path d="M1 1h34L21 24l8 2-9 17H1z"/><path d="M41 1h14v42H27l10-20-8-2z"/>',
  empty: '<path vector-effect="non-scaling-stroke" d="M1 1h54v42H1z"/>',
};
const mark = (name) => drawing('56 44', MARKS[name], true);

const nameOf = (id) => (room.game ?? room).players.find((p) => p.id === id)?.name ?? '';
const me = () => room.game.players.find((p) => p.id === room.you);

const button = (id, label, onclick, { primary = false, off = false } = {}) => h(`button.btn${primary ? '.btn--primary' : ''}#${id}`, { onclick, disabled: off || pending }, label);
const rules = document.getElementById('rules');
const rulesButton = () => h('button.link#how', { onclick: () => { rules.showModal(); rules.scrollTop = 0; } }, 'How to play');
document.getElementById('rules-close').onclick = () => rules.close();
rules.addEventListener('close', () => document.getElementById('how')?.focus({ preventScroll: true }));
const errorLine = () => h('p.error#error', { role: 'alert' }, message);

/**
 * While a finger or key is down nothing is redrawn: a redraw would swallow the tap, or leave a secret
 * open with nothing left to close it. The newest state is drawn on release.
 */
let pressing = false;
let waitingToDraw = false;
let shutSecret = null;
let releaseTimer = null;
let heldFocus = ''; // a disabled button can't keep the focus, so it waits here for the server's answer

function draw() {
  if (pressing) {
    waitingToDraw = true;
    return;
  }
  const focused = document.activeElement?.id || heldFocus;
  heldFocus = '';
  const typed = root.querySelector('form') && Object.fromEntries([...root.querySelectorAll('input')].map((i) => [i.id, i.value]));
  root.replaceChildren(...screen());
  for (const [id, value] of Object.entries(typed ?? {})) {
    const input = document.getElementById(id);
    if (input) input.value = value;
  }
  if (focused && !rules.open) {
    // When the control is gone the next step gets the focus, so nobody starts again from the top.
    const same = document.getElementById(focused);
    if (same?.disabled && pending) heldFocus = focused;
    else {
      const next = same && !same.disabled ? same : root.querySelector('.dock h1') ?? root.querySelector('#cover') ?? root.querySelector('h1, h2'); // #cover: never the secret under it
      if (/^H/.test(next.tagName)) {
        next.id ||= 'step';
        next.tabIndex = -1;
      }
      next.focus({ preventScroll: true });
    }
  }
  announce();
  keepAwake();
}

function shutNow() {
  shutSecret?.();
  shutSecret = null;
}
/** Tells screen readers what changed. The region stays in the page; the rest is redrawn, which they would miss. */
function announce() {
  const text = room?.game && seat?.ready === room.round
    ? [...root.querySelectorAll('.news p, .dock h1, .result h1, .result p')].map((node) => node.textContent).join(' ') : '';
  const live = document.getElementById('live');
  if (live.textContent !== text) live.textContent = text;
}

function release() {
  clearTimeout(releaseTimer);
  shutNow();
  pressing = false;
  if (!waitingToDraw) return;
  waitingToDraw = false;
  draw();
}
function pressed() {
  clearTimeout(releaseTimer);
  pressing = true;
}
/** Secrets shut at once; redrawing waits for the click, which touchscreens send a moment later. */
function lifted() {
  shutNow();
  clearTimeout(releaseTimer);
  releaseTimer = setTimeout(release, 50);
}
document.addEventListener('pointerdown', pressed);
document.addEventListener('pointerup', lifted);
document.addEventListener('pointercancel', release);
document.addEventListener('keydown', (event) => { if (event.key === ' ' || event.key === 'Enter') pressed(); });
document.addEventListener('keyup', lifted);
window.addEventListener('blur', release);
document.addEventListener('visibilitychange', release);

/**
 * Makes `control` show something only while it is held, by finger, mouse, Space or Enter. Screen readers and
 * switches can only click, so for them a click opens it for a few seconds and moves the focus to the secret.
 */
const CLICK_OPEN_MS = 8000;
function holdable(control, open, shut, secret) {
  let held = 0;
  const start = () => {
    held = Date.now();
    if (shutSecret) return;
    clearTimeout(releaseTimer);
    pressing = true;
    shutSecret = shut;
    open();
  };
  control.addEventListener('pointerdown', (event) => { if (event.button === 0) start(); });
  control.addEventListener('keydown', (event) => {
    if (event.key !== ' ' && event.key !== 'Enter') return;
    event.preventDefault();
    start();
  });
  control.addEventListener('keyup', () => { held = Date.now(); });
  control.addEventListener('click', (event) => {
    if (event.detail !== 0 || Date.now() - held < 1000) return; // the end of an ordinary press
    start();
    secret.tabIndex = -1;
    secret.focus();
    releaseTimer = setTimeout(() => {
      release();
      document.getElementById(control.id)?.focus({ preventScroll: true });
    }, CLICK_OPEN_MS);
  });
  control.addEventListener('contextmenu', (event) => event.preventDefault());
  return control;
}

function screen() {
  if (replaced) return replacedScreen();
  if (!seat) return entryScreen();
  if (!room) return [h('div.screen__body', {}, h('p.quiet', { role: 'status' }, 'Finding your seat…')), h('div.dock', {}, button('forget', 'Leave this room', () => { leave(); connect(); draw(); }))];
  if (!room.game) return lobbyScreen();
  if (room.game.phase === 'over') return endScreen();
  if (seat.ready !== room.round) return roleScreen();
  return gameScreen();
}

const homeLink = () => h('a.link#home', { href: 'https://mokhrush.online/' }, 'Back to Mokh Rush');

const bar = (right) => h('header.bar', {}, h('span', {}, 'Room ', h('strong.measure', {}, room.code)), right);

function replacedScreen() {
  return [
    h('div.screen__body', {}, h('h1', {}, 'Your seat is open somewhere else'), h('p.quiet', {}, 'Only one phone or tab can hold a seat at a time.')),
    h('div.dock', {}, button('takeback', 'Use it here', () => { replaced = false; connect(); draw(); }, { primary: true })),
  ];
}

// ---- Joining ----
function entryScreen() {
  const nameField = h('input#name', { name: 'name', type: 'text', maxlength: 16, autocomplete: 'nickname', 'aria-describedby': 'error' });
  const codeField = h('input#code.measure', { name: 'code', type: 'text', value: invited, maxlength: 4, autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', 'aria-describedby': 'error' });
  const enter = (event) => {
    event.preventDefault();
    const creating = event.submitter?.id === 'create';
    if (!nameField.value.trim()) return fault('Enter your name first', 'name');
    if (creating) return ask({ t: 'create', name: nameField.value });
    if (codeField.value.trim().length !== 4) return fault('Enter the 4-letter code from the host’s phone', 'code');
    return ask({ t: 'join', code: codeField.value, name: nameField.value });
  };
  const fault = (text, id) => {
    message = text;
    draw();
    document.getElementById(id).focus();
  };
  const submit = (id, label, primary) => {
    const control = button(id, label, null, { primary });
    control.type = 'submit';
    return control;
  };
  return [
    h('header.title', {}, h('h1', {}, TITLE), h('p', {}, 'A game of hidden roles for 5 to 10 people in one room.')),
    h('form.entry', { onsubmit: enter, novalidate: '' },
      h('div.field', {}, h('label', { for: 'name' }, 'Your name'), nameField),
      h('div.field', {}, h('label', { for: 'code' }, 'Room code'), codeField),
      errorLine(),
      submit('join', 'Join the room', true),
      submit('create', 'Start a new room', false),
      h('div.foot', {}, rulesButton(), homeLink())),
  ];
}

// ---- Lobby ----
const ARROW = { up: '<path d="M4 13l6-6 6 6"/>', down: '<path d="M4 7l6 6 6-6"/>', remove: '<path d="M5 5l10 10M15 5L5 15"/>' };

function lobbyScreen() {
  const { players, host, you, code } = room;
  const hosting = host === you;
  const link = `${location.origin}/?room=${code}`;
  const local = ['localhost', '127.0.0.1'].includes(location.hostname);
  const move = (from, to) => {
    const order = players.map((p) => p.id);
    order.splice(to, 0, ...order.splice(from, 1));
    ask({ t: 'seats', order });
  };
  const tool = (kind, p, label, onclick, off) => h(`button.tool#${kind}-${p.id}`, { onclick, disabled: off || pending, 'aria-label': label }, drawing('20 20', ARROW[kind]));
  const short = MIN_PLAYERS - players.length;
  return [
    bar(h('button.btn.btn--small#leave', { onclick: () => ask({ t: 'remove', id: you }), disabled: pending }, 'Leave')),
    h('div.screen__body', {},
      h('section.invite', {},
        h('div.invite__qr', {}, window.DeadOrbitQR.svg(link, `QR code to join room ${code}`)),
        h('div', {}, h('h1.invite__code.measure', {}, code), h('p.quiet', {}, 'Scan to join, or type this code.'))),
      local && h('p.note', {}, 'This address only works on this computer. Open the page by its network address to let phones join.'),
      h('section', {},
        h('div.crew-head', {}, h('h2', {}, `${players.length} aboard`),
          h('p.quiet', {}, hosting ? 'Put everyone in the order they sit around the table.' : 'In the order you sit around the table.')),
        h('ol.crew', {}, players.map((p, i) => h('li', {},
          h('span.crew__name', {}, p.name, p.id === you && ' (you)', p.id === host && h('span.crew__office', {}, ' Host')),
          hosting
            ? h('span.tools', {},
              tool('up', p, `Move ${p.name} up`, () => move(i, i - 1), i === 0),
              tool('down', p, `Move ${p.name} down`, () => move(i, i + 1), i === players.length - 1),
              tool('remove', p, `Remove ${p.name}`, () => ask({ t: 'remove', id: p.id }), p.id === you))
            : h('span.crew__state', {}, p.online ? '' : 'Offline'))))),
      h('div.foot', {}, rulesButton(), homeLink())),
    h('div.dock', {},
      errorLine(),
      h('p', {}, short > 0 ? `${plural(short, 'more player')} needed to start.` : hosting ? 'Everyone here? Start when the seats are right.' : `Waiting for ${nameOf(host)} to start.`),
      hosting && h('div.dock__pair', {},
        button('bot', 'Add a bot', () => ask({ t: 'addBot' }), { off: players.length >= MAX_PLAYERS }),
        button('start', 'Start game', () => ask({ t: 'start' }), { primary: true, off: short > 0 }))),
  ];
}

// ---- Secrets ----
function roleFace() {
  const { heading, goal, facts } = roleText(room.game, me());
  return h('div.secret__face', {}, h('h1', {}, heading), h('p', {}, goal), h('ul', {}, facts.map((fact) => h('li', {}, fact))));
}

/** A secret under its cover. `done` can be tapped once the player has looked. */
function covered(title, face, done) {
  const plate = h('div.secret', {}, face);
  plate.append(holdable(
    h('button.cover#cover', {}, h('strong', {}, title), h('span', {}, 'Shield your screen, then press and hold.')),
    () => { plate.classList.add('secret--open'); looked = true; done.disabled = false; },
    () => plate.classList.remove('secret--open'),
    face,
  ));
  return plate;
}

function roleScreen() {
  const seatNumber = room.players.findIndex((p) => p.id === room.you) + 1;
  const done = button('ready', 'I know my role', () => { saveSeat({ ...seat, ready: room.round }); looked = false; draw(); }, { primary: true, off: !looked });
  const plate = covered('Your role', roleFace(), done);
  return [bar(h('span', {}, `${me().name}, seat ${seatNumber} of ${room.players.length}`)), h('div.screen__body', {}, plate), h('div.dock', {}, done)];
}

function roleHold() {
  const sheet = h('div.secret.secret--sheet', { hidden: '' }, roleFace());
  sheet.classList.add('secret--open');
  return [
    holdable(h('button.btn.btn--small.hold#role', {}, 'Hold for your role'), () => { sheet.hidden = false; }, () => { sheet.hidden = true; }, sheet),
    sheet,
  ];
}

// ---- The game ----
const POWER_NAMES = { peek: 'Peek', investigate: 'Inspect', special: 'Election', airlock: 'Airlock' };

function hull(running = true) {
  const { repairs, sabotages, drift, powers } = room.game;
  const track = (title, kind, done, total, labels) => h('div.track', {},
    h('div.track__head', {}, h('h2', {}, title), h('span.num.quiet', {}, `${done} of ${total}`)),
    h('ol.plates', { 'aria-hidden': labels ? null : 'true' }, Array.from({ length: total }, (_, i) => h(`li.plate${i < done ? `.plate--${kind}` : i === done && labels ? '.plate--next' : ''}`, {},
      mark(i < done ? kind : 'empty'), labels && h('span', {}, labels[i] ?? '\u00a0')))));
  const step = Math.min(drift, 2);
  return h('section.hull', { 'aria-label': 'Ship status' },
    track('Repairs', 'repair', repairs, 5),
    track('Sabotage', 'sabotage', sabotages, 6, powers.map((power, i) => (i === 5 ? 'Ship lost' : i === 4 ? 'Airlock and veto' : POWER_NAMES[power]))),
    running && h('div.drift', {},
      h('div', {}, h('div.track__head', {}, h('h2', {}, 'Drift'), h('span.num.quiet', {}, `${drift} of 3`)), h('p', {}, driftText(drift))),
      drawing('132 52', `<path d="M1 15h32v12h32v12h32v12h34"/><rect x="${11 + step * 32}" y="${4 + step * 12}" width="11" height="11"/>`)));
}

/** One word about each player: what we wait for, or how they voted last. */
function crewState(p) {
  const { game } = room;
  if (!p.alive) return ['Out of the airlock'];
  if (!room.players.find((x) => x.id === p.id).online) return ['Offline', true];
  if (game.phase === 'vote') return game.waitingFor.includes(p.id) ? ['Voting', true] : ['Voted'];
  const last = game.log.findLast((entry) => entry.type === 'vote');
  if (!last || !(p.id in last.votes)) return [''];
  return [last.votes[p.id] ? 'Approved' : 'Rejected'];
}

function crewList(choices) {
  const { game } = room;
  return h(`ol.crew${choices ? '.crew--choose' : ''}`, { 'aria-label': 'Crew in seat order' }, game.players.map((p) => {
    const office = p.id === game.captain ? ' Captain' : p.id === game.engineer ? ' Engineer' : '';
    const label = h('span.crew__name', {}, p.name, p.id === room.you && ' (you)', office && h('span.crew__office', {}, office));
    const served = game.phase === 'nominate' && p.alive && p.id !== game.captain && (p.id === game.lastEngineer || p.id === game.lastCaptain);
    const inspected = game.phase === 'investigate' && game.log.some((entry) => entry.type === 'investigate' && entry.target === p.id);
    const barred = choices && !choices.includes(p.id) && (served ? 'Just served' : inspected && 'Inspected before');
    const [text, strong] = barred ? [barred] : crewState(p);
    const state = h(`span.crew__state${strong ? '.crew__state--wait' : ''}`, {}, text);
    if (!choices?.includes(p.id)) return h(`li${p.alive ? '' : '.crew--out'}`, {}, label, state);
    return h('li', {}, h(`button.crew__pick#pick-${p.id}`, { 'aria-pressed': String(picked === p.id), onclick: () => { picked = p.id; draw(); } }, label, h('span.crew__state', {}, picked === p.id ? 'Chosen' : text)));
  }));
}

/** Directives, face down until held. In a hand they are chosen by position; in a peek only looked at. */
function cardRow(cards, choosing) {
  return h('div.hand', {}, cards.map((card, i) => h(choosing ? `button.card#card-${i}` : 'div.card', choosing ? { 'aria-pressed': String(picked === i), onclick: () => { picked = i; draw(); } } : {},
    h('span.measure', {}, String(i + 1)),
    h('span.card__face', {}, mark(card), card === 'repair' ? 'Repair' : 'Sabotage'))));
}

const lookAt = (row, seen) => holdable(h('button.btn.hold#look', {}, 'Hold to look'), () => { row.classList.add('hand--open'); seen?.(); }, () => row.classList.remove('hand--open'), row);

/** Every phase where the Captain picks a person works the same way: tap a name, then confirm. */
const CHOICES = {
  nominate: { heading: 'Captain, choose your Engineer', verb: (name) => `Nominate ${name}` },
  investigate: { heading: 'Captain, inspect someone', note: 'Only you will see which team they are on.', verb: (name) => `Inspect ${name}` },
  special: { heading: 'Captain, name the next Captain', note: 'After their turn, the order goes on from your seat.', verb: (name) => `Name ${name}` },
  airlock: { heading: 'Captain, send someone out of the airlock', note: 'They are out for the rest of the game.', verb: (name) => `Send ${name} out` },
};


function gameScreen() {
  const { game } = room;
  const act = (type, value) => ask({ t: 'act', action: { type, value } });
  const mine = game.actions.length > 0;
  const danger = game.sabotages >= 3 && ['nominate', 'vote'].includes(game.phase) && h('p', {}, 'If the Rogue AI is made Engineer now, the Saboteurs win.');
  const body = [hull()];
  let dock;

  if (!me().alive) {
    dock = [h('h1', {}, 'You are outside the ship'), h('p', {}, 'Watch in silence. You can’t vote or talk about the game.')];
  } else if (mine && CHOICES[game.phase]) {
    const { heading, note, verb } = CHOICES[game.phase];
    body.unshift(crewList(game.actions.map((a) => a.value))); // names first, so choosing needs no scrolling
    dock = [h('h1', {}, heading), note && h('p', {}, note), danger,
      button('choose', picked ? verb(nameOf(picked)) : 'Tap a name above', () => act(game.phase, picked), { primary: true, off: !picked })];
  } else if (game.phase === 'vote' && mine) {
    dock = [h('h1', {}, `${nameOf(game.captain)} as Captain, ${nameOf(game.engineer)} as Engineer?`), danger,
      h('div.dock__pair', {}, button('approve', 'Approve', () => act('vote', true)), button('reject', 'Reject', () => act('vote', false)))];
  } else if (game.hand) {
    const discarding = game.phase === 'discard';
    const hand = cardRow(game.hand, true);
    body.unshift(hand); // cards first, or a small phone would open them out of view
    const canVeto = game.actions.some((a) => a.type === 'veto');
    const verb = discarding ? 'Discard' : 'Enact';
    dock = [h('h1', {}, discarding ? `Discard one, pass two to ${nameOf(game.engineer)}` : 'Enact one, discard the other'),
      h('div.dock__pair', {}, lookAt(hand), button('play', picked === null ? 'Tap a card' : `${verb} card ${picked + 1}`, () => act(game.phase, picked), { primary: true, off: picked === null })),
      canVeto && button('veto', 'Ask the Captain to scrap both', () => act('veto', true))];
  } else if (mine && game.phase === 'vetoReply') {
    dock = [h('h1', {}, `${nameOf(game.engineer)} asks to scrap both directives`), h('p', {}, 'If you agree, it counts as a failed vote and drift goes up.'),
      h('div.dock__pair', {}, button('agree', 'Agree', () => act('vetoReply', true)), button('refuse', 'Refuse', () => act('vetoReply', false)))];
  } else if (game.peek) {
    const row = cardRow(game.peek, false);
    const done = button('done', 'Done', () => act('done', true), { primary: true, off: !looked });
    body.unshift(row);
    dock = [h('h1', {}, 'The next three directives'), h('p', {}, 'Card 1 is drawn first. Only you see them.'),
      h('div.dock__pair', {}, lookAt(row, () => { looked = true; done.disabled = false; }), done)];
  } else if (mine && game.phase === 'investigateResult') {
    const { name, heading, note } = inspectionText(game, room.you);
    const done = button('done', 'Done', () => act('done', true), { primary: true, off: !looked });
    return [bar(h('span', {}, ...roleHold())), h('div.screen__body', {}, covered(name, h('div.secret__face', {}, h('h1', {}, heading), h('p', {}, note)), done)), h('div.dock', {}, errorLine(), done)];
  } else {
    const away = game.waitingFor.filter((id) => !room.players.find((p) => p.id === id).online).map(nameOf);
    dock = [h('h1', {}, waitingText(game, nameOf)), away.length > 0 && h('p', {}, `Offline: ${away.join(', ')}. The game waits until they are back.`)];
  }
  if (body.length === 1) body.push(crewList());
  const lines = news(game.log, nameOf);
  if (lines.length) body.unshift(h('div.news', {}, lines.map((line) => h('p', {}, line))));
  const hosting = room.host === room.you;
  body.push(h('div.foot', {}, rulesButton(), hosting && !ending && button('end', 'End the game', () => { ending = true; draw(); })));
  if (hosting) { // a way out when someone has left for good
    if (ending) {
      dock = [h('h1', {}, 'End this game for everyone?'), h('p', {}, 'You all go back to the lobby, and no roles are shown.'),
        h('div.dock__pair', {}, button('keep', 'Keep playing', () => { ending = false; draw(); }), button('confirm-end', 'End it', () => ask({ t: 'end' })))];
    }
  }
  return [bar(h('span', {}, ...roleHold())), h('div.screen__body', {}, body), h('div.dock', {}, errorLine(), dock)];
}

const ROLE_NAMES = { loyalist: 'Loyalist', saboteur: 'Saboteur', ai: 'Rogue AI' };

function endScreen() {
  const { game } = room;
  const { heading, reason } = winText(game, nameOf);
  return [
    bar(h('span', {}, me().role === 'loyalist' === (game.winner === 'loyalist') ? 'You won' : 'You lost')),
    h('div.screen__body', {},
      h('div.result', {}, h('h1', {}, heading), h('p', {}, reason)),
      hull(false),
      h('ol.crew', { 'aria-label': 'Everyone’s role' }, game.players.map((p) => h('li', {}, h('span.crew__name', {}, p.name, p.id === room.you && ' (you)'), h('span.crew__state.crew__state--wait', {}, ROLE_NAMES[p.role])))),
      h('div.foot', {}, homeLink())),
    h('div.dock', {},
      errorLine(),
      room.host !== room.you && h('p', {}, `${nameOf(room.host)} can start another game.`),
      h('div.dock__pair', {},
        button('quit', 'Leave room', () => ask({ t: 'remove', id: room.you })),
        room.host === room.you && button('again', 'Play again', () => ask({ t: 'end' }), { primary: true }))),
  ];
}

draw();
connect();
