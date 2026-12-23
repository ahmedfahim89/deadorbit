import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer, request } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join as joinPath } from 'node:path';
import { WebSocket } from 'ws';
import { startServer } from '../server.js';
import { botAction } from '../bots.js';

let server;
before(async () => { server = await startServer({ port: 0, host: '127.0.0.1', botDelay: 0 }); });
after(() => server.close());

/** A phone: keeps every message, and can wait for one that matches. */
async function phone(port = server.port, visitor) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}`, { headers: visitor ? { 'X-Real-IP': visitor } : {} });
  const all = [];
  const waiters = new Set();
  let read = 0;
  socket.on('message', (data) => {
    all.push(JSON.parse(data));
    for (const check of waiters) check();
  });
  const self = {
    socket,
    all,
    send: (message) => socket.send(typeof message === 'string' ? message : JSON.stringify(message)),
    /** The next unread message that passes `match`. */
    next: (match) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => { waiters.delete(check); reject(new Error(`No such message: ${match}`)); }, 5000);
      function check() {
        while (read < all.length) {
          const message = all[read++];
          if (!match(message)) continue;
          clearTimeout(timer);
          waiters.delete(check);
          resolve(message);
          return;
        }
      }
      waiters.add(check);
      check();
    }),
    state: (match = () => true) => self.next((m) => m.t === 'state' && match(m)),
    error: () => self.next((m) => m.t === 'error'),
  };
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  return self;
}

async function enter(message) {
  const p = await phone();
  p.send(message);
  Object.assign(p, await p.next((m) => m.t === 'joined'));
  return p;
}

const create = (name = 'Host') => enter({ t: 'create', name });
const join = (code, name) => enter({ t: 'join', code, name });

async function roomWithBots(size) {
  const host = await create();
  for (let i = 1; i < size; i++) host.send({ t: 'addBot' });
  await host.state((m) => m.players.length === size);
  return host;
}

test('static files: the page is served, nothing outside public/ is', async () => {
  const get = (path) => new Promise((resolve, reject) => {
    request({ host: '127.0.0.1', port: server.port, path }, (res) => { res.resume(); resolve(res); }).on('error', reject).end();
  });
  const page = await get('/?room=ABCD');
  assert.equal(page.statusCode, 200);
  assert.match(page.headers['content-type'], /text\/html/);
  const files = [...(await (await fetch(`http://127.0.0.1:${server.port}/`)).text()).matchAll(/(?:href|src)="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(files.length, 5);
  for (const file of [...files, files[0].replace(/[^/]+$/, 'text.js')]) {
    assert.match(file, /^\/v\/[0-9a-f]{10}\//); // a new version gets new addresses, whatever a host caches
    assert.equal((await get(file)).statusCode, 200, file);
  }
  for (const path of ['/v/abc/server.js', '/v/abc/../server.js', '/server.js', '/../server.js', '/..%2fserver.js', '/..\\server.js', '/%', '//']) {
    assert.equal((await get(path)).statusCode, 404, path);
  }
});

test('players join by code, in any case, and names are checked', async () => {
  const host = await create();
  assert.match(host.code, /^[A-HJ-NP-Z]{4}$/);
  const guest = await join(host.code.toLowerCase(), '  Mona \u200B Ali ');
  const { players, host: hostId, game } = await guest.state();
  assert.deepEqual(players.map((p) => p.name), ['Host', 'Mona Ali']);
  assert.equal(hostId, host.id);
  assert.equal(game, null);
  const third = await phone();
  for (const name of ['', '   ', 'x'.repeat(17), 'HOST', 42, null]) {
    third.send({ t: 'join', code: host.code, name });
    await third.error();
  }
  third.send({ t: 'join', code: 'ZZZZZ', name: 'Lost' });
  assert.equal((await third.error()).gone, true);
});

test('a room holds 10 players, and starts with 5 or more', async () => {
  const host = await roomWithBots(4);
  host.send({ t: 'start' });
  assert.match((await host.error()).message, /at least 5/);
  for (let i = 0; i < 6; i++) host.send({ t: 'addBot' });
  await host.state((m) => m.players.length === 10);
  host.send({ t: 'addBot' });
  assert.match((await host.error()).message, /full/);
});

test('lobby controls belong to the host', async () => {
  const host = await create();
  const guest = await join(host.code, 'Guest');
  for (const message of [{ t: 'addBot' }, { t: 'start' }, { t: 'seats', order: [guest.id, host.id] }, { t: 'remove', id: host.id }]) {
    guest.send(message);
    assert.match((await guest.error()).message, /Only the host/);
  }
  host.send({ t: 'seats', order: [guest.id, host.id] });
  assert.equal((await host.state((m) => m.players[0].id === guest.id)).players.length, 2);
  for (const order of [[guest.id, guest.id], [guest.id], null, [guest.id, 'nobody']]) {
    host.send({ t: 'seats', order });
    assert.deepEqual((await host.state()).players.map((p) => p.id), [guest.id, host.id]);
  }
  host.send({ t: 'remove', id: guest.id });
  assert.equal((await guest.error()).gone, true);
  assert.equal((await host.state()).players.length, 1);
});

test('when the host leaves the lobby, someone else becomes host; an empty room is dropped', async () => {
  const host = await create();
  const guest = await join(host.code, 'Guest');
  host.send({ t: 'remove', id: host.id });
  assert.equal((await guest.state((m) => m.players.length === 1)).host, guest.id);
  guest.send({ t: 'remove', id: guest.id });
  await guest.error();
  assert.equal(server.rooms.has(host.code), false);
});

test('while the host is offline someone else runs the lobby, and the host gets it back', async () => {
  const host = await create();
  const guest = await join(host.code, 'Guest');
  host.socket.terminate();
  assert.equal((await guest.state((m) => !m.players[0].online)).host, guest.id);
  guest.send({ t: 'addBot' });
  await guest.state((m) => m.players.length === 3);
  const back = await phone();
  back.send({ t: 'resume', code: host.code, token: host.token });
  assert.equal((await back.state()).host, host.id);
  guest.send({ t: 'addBot' });
  assert.match((await guest.error()).message, /Only the host/);
});

test('bots vote together, before the people have', async () => {
  const host = await roomWithBots(6);
  host.send({ t: 'start' });
  const first = await host.state((m) => m.game);
  if (first.game.captain === host.id) host.send({ t: 'act', action: first.game.actions[0] });
  const votes = await host.state((m) => m.game.phase === 'vote' && m.game.waitingFor.length < 6);
  assert.deepEqual(votes.game.waitingFor, [host.id]);
});

test('the host can end a game that is stuck, and a new one can start', async () => {
  const host = await roomWithBots(5);
  const guest = await join(host.code, 'Guest');
  host.send({ t: 'start' });
  await guest.state((m) => m.game);
  guest.send({ t: 'end' });
  assert.match((await guest.error()).message, /Only the host/);
  guest.send({ t: 'remove', id: guest.id });
  assert.match((await guest.error()).message, /already started/);
  host.send({ t: 'end' });
  assert.equal((await guest.state((m) => !m.game)).players.length, 6);
  await new Promise((resolve) => { setTimeout(resolve, 50); }); // a bot that was about to move must not crash the server
  host.send({ t: 'remove', id: guest.id });
  await host.state((m) => m.players.length === 5);
  host.send({ t: 'start' });
  const second = await host.state((m) => m.game);
  assert.equal(second.game.players.length, 5);
  assert.equal(second.round, 2); // phones that slept through the lobby see that this is another game
});

test('after a game people can leave, and the rest can play again', async () => {
  const host = await roomWithBots(5);
  const guest = await join(host.code, 'Guest');
  host.send({ t: 'start' });
  await host.state((m) => m.game);
  const { game } = server.rooms.get(host.code);
  Object.assign(game, { phase: 'over', winner: 'loyalist', winReason: 'repairs' });
  guest.send({ t: 'remove', id: guest.id });
  assert.equal((await guest.error()).gone, true);
  const after = await host.state((m) => m.players.length === 5);
  assert.equal(after.game.players.length, 6); // the result still lists everyone who played
  host.send({ t: 'end' });
  assert.equal((await host.state((m) => !m.game)).players.length, 5);
});

test('a token never reaches anyone but its owner, and an id does not open a seat', async () => {
  const host = await create();
  const guest = await join(host.code, 'Guest');
  await host.state((m) => m.players.length === 2);
  assert.ok(!JSON.stringify(host.all).includes(guest.token));
  assert.ok(!JSON.stringify(guest.all).includes(host.token));
  const thief = await phone();
  for (const token of [host.id, '', null, undefined, {}]) {
    thief.send({ t: 'resume', code: host.code, token });
    assert.equal((await thief.error()).gone, true);
  }
});

test('a bot seat cannot be taken over', async () => {
  const host = await roomWithBots(5);
  const thief = await phone();
  thief.send({ t: 'resume', code: host.code, token: null });
  assert.equal((await thief.error()).gone, true);
});

test('a lost phone shows as offline and comes back to the same seat; a second copy replaces the first', async () => {
  const host = await create();
  const guest = await join(host.code, 'Guest');
  guest.socket.terminate();
  await host.state((m) => m.players[1]?.online === false);
  const back = await phone();
  back.send({ t: 'resume', code: host.code, token: guest.token });
  assert.equal((await back.state()).you, guest.id);
  const closed = new Promise((resolve) => { back.socket.once('close', resolve); });
  const copy = await phone();
  copy.send({ t: 'resume', code: host.code, token: guest.token });
  assert.equal((await copy.state()).players[1].online, true);
  assert.equal(await closed, 4000);
  host.send({ t: 'addBot' });
  assert.equal((await copy.state((m) => m.players.length === 3)).players[1].online, true); // the old close did not mark it offline
});

test('bad messages get an error and never stop the server', async () => {
  const p = await phone();
  for (const message of ['nonsense', 'null', '[]', '5', '{"t":"constructor"}', '{"t":"__proto__"}', '{"t":["create"]}', '{"t":"act"}']) {
    p.send(message);
    await p.error();
  }
  const host = await roomWithBots(5);
  host.send({ t: 'act', action: {} });
  assert.match((await host.error()).message, /not started/);
  host.send({ t: 'start' });
  await host.state((m) => m.game);
  for (const action of [null, undefined, 'vote', { type: 'constructor' }, { type: 'discard', value: 99 }]) {
    host.send({ t: 'act', action });
    await host.error();
  }
  host.send({ t: 'addBot' });
  assert.match((await host.error()).message, /already started/);
  const late = await phone();
  late.send({ t: 'join', code: host.code, name: 'Late' });
  assert.match((await late.error()).message, /already started/);
});

test('a phone that floods the server is cut off', async () => {
  const p = await phone();
  const closed = new Promise((resolve) => { p.socket.once('close', resolve); });
  for (let i = 0; i < 301; i++) p.send('x');
  assert.equal(await closed, 1008);
});

for (const size of [5, 7, 10]) {
  test(`one person and ${size - 1} bots finish a game, with a lost connection on the way`, async () => {
    let me = await roomWithBots(size);
    const { code, token } = me;
    me.send({ t: 'start' });
    let moves = 0;
    for (;;) {
      const { game } = await me.state((m) => m.game && (m.game.phase === 'over' || m.game.actions.length));
      if (game.phase === 'over') {
        assert.ok(game.winner);
        assert.ok(game.players.every((p) => p.role));
        break;
      }
      if (moves++ === 2) {
        me.socket.terminate();
        me = await phone();
        me.send({ t: 'resume', code, token });
        continue;
      }
      me.send({ t: 'act', action: botAction(game) });
    }
  });
}

test('two people in one game: each phone gets its own view, and the game waits for a lost phone', async () => {
  const host = await roomWithBots(4);
  let guest = await join(host.code, 'Guest');
  const people = [host, guest];
  host.send({ t: 'start' });
  const truth = () => server.rooms.get(host.code).game;

  // Whoever is Captain nominates; then everyone but the guest votes.
  const first = await host.state((m) => m.game);
  const captain = people.find((p) => p.id === first.game.captain);
  if (captain) captain.send({ t: 'act', action: first.game.actions[0] ?? (await captain.state((m) => m.game)).game.actions[0] });
  await host.state((m) => m.game.phase === 'vote');
  guest.socket.terminate();
  host.send({ t: 'act', action: { type: 'vote', value: true } });
  const waiting = await host.state((m) => m.game.waitingFor.length === 1);
  assert.deepEqual(waiting.game.waitingFor, [guest.id]);
  await new Promise((resolve) => { setTimeout(resolve, 100); }); // time for a bot to do something wrong
  assert.equal(truth().phase, 'vote');
  assert.equal(server.rooms.get(host.code).players.find((p) => p.id === guest.id).socket, null);

  const back = await phone();
  back.send({ t: 'resume', code: host.code, token: guest.token });
  guest = Object.assign(back, { id: guest.id });
  const voting = await guest.state();
  assert.equal(voting.game.phase, 'vote');
  guest.send({ t: 'act', action: { type: 'vote', value: true } });
  await host.state((m) => m.game.phase !== 'vote');

  // Play on to the end, then check every state either phone ever got.
  await Promise.all([host, guest].map(async (p) => {
    p.send({ t: 'resume' }); // refused inside a room; just proves an error does not disturb the game
    let game = truth().phase === 'over' ? null : p.all.findLast((m) => m.t === 'state').game;
    while (game && game.phase !== 'over') {
      if (game.actions.length) p.send({ t: 'act', action: botAction(game) });
      ({ game } = await p.state());
    }
  }));
  for (const p of [host, guest]) {
    const role = truth().players.find((x) => x.id === p.id).role;
    for (const { you, game } of p.all.filter((m) => m.t === 'state' && m.game)) {
      assert.equal(you, p.id);
      assert.equal(game.players.find((x) => x.id === p.id).role, role);
      const holds = (game.phase === 'discard' && game.captain === p.id) || (game.phase === 'enact' && game.engineer === p.id);
      assert.equal(game.hand !== null, holds);
    }
  }
});

test('a running game survives a restart, with every seat and role; a damaged file only means no rooms', async () => {
  const folder = await mkdtemp(joinPath(tmpdir(), 'orbit-'));
  const options = { port: 0, host: '127.0.0.1', botDelay: 60_000, saveTo: joinPath(folder, 'data', 'rooms.json') };
  let first = await startServer(options);
  try {
    const host = await phone(first.port);
    host.send({ t: 'create', name: 'Mona' });
    const { code, token } = await host.next((m) => m.t === 'joined');
    for (let i = 0; i < 4; i++) host.send({ t: 'addBot' });
    host.send({ t: 'start' });
    const before = await host.state((m) => m.game);
    while (!(await readFile(options.saveTo, 'utf8').catch(() => '')).includes('"round":1')) await new Promise((done) => { setTimeout(done, 10); });
    await first.close();

    first = await startServer(options);
    const back = await phone(first.port);
    back.send({ t: 'resume', code, token });
    const after = await back.state((m) => m.game);
    assert.deepEqual(after.game, before.game);
    assert.equal(after.host, before.host);
    await first.close();

    await writeFile(options.saveTo, '[{"code":');
    first = await startServer(options);
    assert.equal(first.rooms.size, 0);
  } finally {
    await first.close();
    await rm(folder, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('main.js also starts when a host loads it with require()', async () => {
  const probe = createServer().listen(0, '127.0.0.1');
  await new Promise((done) => { probe.once('listening', done); });
  const { port } = probe.address();
  await new Promise((done) => { probe.close(done); });
  const app = spawn(process.execPath, ['-e', `require(${JSON.stringify(joinPath(import.meta.dirname, '..', 'main.js'))})`], { env: { ...process.env, PORT: port, HOST: '127.0.0.1' } });
  let output = '';
  try {
    await new Promise((done, reject) => {
      app.stdout.on('data', (text) => { output += text; if (output.includes(`:${port}`)) done(); });
      app.stderr.on('data', (text) => { output += text; });
      app.on('exit', () => reject(new Error(output)));
    });
    assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 200);
  } finally {
    app.removeAllListeners('exit');
    app.kill();
  }
});

test('one visitor cannot fill the server or guess codes for long, and others are not affected', async () => {
  const own = await startServer({ port: 0, host: '127.0.0.1' });
  try {
    for (let i = 0; i < 20; i++) {
      const p = await phone(own.port, '203.0.113.1');
      p.send({ t: 'create', name: 'Mona' });
      await p.next((m) => m.t === 'joined');
    }
    const greedy = await phone(own.port, '203.0.113.1');
    greedy.send({ t: 'create', name: 'Mona' });
    assert.match((await greedy.error()).message, /Too many tries/);
    assert.equal(own.rooms.size, 20);

    const guesser = await phone(own.port, '2001:db8:1:2:aaaa::1');
    for (let i = 0; i < 60; i++) {
      guesser.send({ t: 'join', code: '0000', name: 'Sam' });
      assert.match((await guesser.error()).message, /No room/);
    }
    const sameHome = await phone(own.port, '2001:db8:1:2:bbbb::9');
    sameHome.send({ t: 'join', code: '0000', name: 'Sam' });
    assert.match((await sameHome.error()).message, /Too many tries/);

    const other = await phone(own.port, '203.0.113.2');
    other.send({ t: 'create', name: 'Mona' });
    await other.next((m) => m.t === 'joined');

    const many = await Promise.all(Array.from({ length: 100 }, () => phone(own.port, '203.0.113.3')));
    const extra = await phone(own.port, '203.0.113.3');
    assert.equal((await new Promise((done) => { extra.socket.once('close', done); })), 1013);
    many[0].socket.close();
    await new Promise((done) => { many[0].socket.once('close', done); });
    await new Promise((done) => { setTimeout(done, 50); });
    const next = await phone(own.port, '203.0.113.3');
    next.send({ t: 'create', name: 'Mona' });
    await next.next((m) => m.t === 'joined');
  } finally {
    await own.close();
  }
});
