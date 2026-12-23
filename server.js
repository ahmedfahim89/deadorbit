// Static files plus the game rooms, in one process. Rooms live in memory; with `saveTo` they are also
// kept in a file, so games survive a restart (some hosts stop a quiet app and start it again).
//
// WebSocket messages from a phone (JSON):
//   { t: 'create', name } / { t: 'join', code, name }   -> { t: 'joined', code, id, token }
//   { t: 'resume', code, token }                        back in the same seat after a lost connection
//   lobby: { t: 'remove', id } (host: anyone, others: themself), and for the host only
//          { t: 'addBot' }, { t: 'seats', order: [ids] }, { t: 'start' }
//   game:  { t: 'act', action }                         see engine.js
//          { t: 'end' } (host) back to the lobby, during a game or after it; 'remove' also works after it
// To a phone: { t: 'state', code, round, host, you, players, game } after every change, always complete
// (game is null in the lobby; round counts the games in this room), or { t: 'error', message, gone? }; gone = that seat no longer exists, forget the token.
// The token is the only key to a seat and goes to its owner alone; ids are public.
import { createServer } from 'node:http';
import { readdirSync, readFileSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { dirname, extname, join } from 'node:path';
import { WebSocketServer } from 'ws';
import { createGame, act, RuleError, MIN_PLAYERS, MAX_PLAYERS } from './engine.js';
import { viewFor } from './view.js';
import { botAction } from './bots.js';

const PUBLIC = join(import.meta.dirname, 'public');
// Some hosts make browsers keep these files for days, so the page asks for them under /v/<version>/, which
// changes with their content. Links between the files are relative and follow along.
const VERSION = readdirSync(PUBLIC).sort().reduce((hash, name) => hash.update(name).update(readFileSync(join(PUBLIC, name))), createHash('sha256')).digest('hex').slice(0, 10);
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};
const HEADERS = {
  'Cache-Control': 'no-cache',
  'Content-Security-Policy': "default-src 'self'; connect-src 'self' ws: wss:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};
const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O
const MAX_ROOMS = 500;
const MAX_NAME = 16;
const IDLE_MS = 30 * 60_000;     // an empty room is kept this long
const HEARTBEAT_MS = 30_000;
const MESSAGES_PER_BEAT = 300;   // per phone; far above what a person can tap
// Per visitor address. Generous, because a whole party, or many customers of one phone company, can share one.
const MAX_SOCKETS = 100;
const WINDOW_MS = 10 * 60_000;
const MAX_CREATED = 20;          // new rooms in one window
const MAX_WRONG_CODES = 60;      // in one window, against guessing
const REPLACED = 4000;           // close code: this seat was opened somewhere else, do not reconnect

/** A message to show the player; anything else thrown is a bug. */
class UserError extends Error {
  constructor(message, extra) {
    super(message);
    this.extra = extra;
  }
}

/** Who is asking. Behind a host's own proxy that is in X-Real-IP, which the proxy sets; null = this computer. */
function visitorOf(req) {
  const direct = req.socket.remoteAddress ?? '127.0.0.1';
  const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(direct);
  const address = local ? req.headers['x-real-ip'] : direct;
  if (!address) return null;
  return address.includes('.') ? address : address.split(':').slice(0, 4).join(':'); // one home has a whole IPv6 block
}

export function startServer({ port = 3000, host, botDelay = 1200, saveTo } = {}) {
  const rooms = new Map();
  const sockets = new Map();  // visitor -> open connections
  const used = new Map();     // what a visitor did in this window -> how often

  function limit(socket, what, max) {
    if (!socket.visitor) return;
    const key = `${what} ${socket.visitor}`;
    const count = (used.get(key) ?? 0) + 1;
    used.set(key, count);
    if (count > max) throw new UserError('Too many tries. Wait a few minutes');
  }

  // ---- Static files: only the names found in public/, so no path can leave it ----
  const http = createServer(async (req, res) => {
    try {
      const name = req.url.split('?')[0].replace(/^\/v\/[0-9a-f]+\//, '/').slice(1) || 'index.html';
      const found = (req.method === 'GET' || req.method === 'HEAD') && (await readdir(PUBLIC)).includes(name);
      if (!found) {
        res.writeHead(404, HEADERS).end('Not found');
        return;
      }
      let body = await readFile(join(PUBLIC, name));
      if (name === 'index.html') body = String(body).replace(/(href|src)="([\w-]+\.\w+)"/g, `$1="/v/${VERSION}/$2"`);
      res.writeHead(200, { ...HEADERS, 'Content-Type': TYPES[extname(name)] ?? 'application/octet-stream' });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch (error) {
      console.error(error);
      if (!res.headersSent) res.writeHead(500, HEADERS);
      res.end();
    }
  });

  // ---- Rooms ----
  function send(socket, message) {
    if (socket?.readyState === 1) socket.send(JSON.stringify(message));
  }

  function broadcast(room) {
    room.lastUsed = Date.now();
    save();
    const players = room.players.map((p) => ({ id: p.id, name: p.name, bot: p.bot, online: p.bot || !!p.socket }));
    for (const p of room.players) {
      if (!p.socket) continue;
      send(p.socket, { t: 'state', code: room.code, round: room.round, host: hostOf(room), you: p.id, players, game: room.game && viewFor(room.game, p.id) });
    }
    scheduleBot(room);
  }

  /** Whoever runs the lobby. While the host's phone is away someone else can, so the room never gets stuck. */
  function hostOf(room) {
    const host = room.players.find((p) => p.id === room.host);
    return (host?.socket ? host : room.players.find((p) => p.socket) ?? host)?.id;
  }

  /** Bots vote together; every other bot move comes alone, so people can follow what happens. */
  function scheduleBot(room) {
    if (room.botTimer || !room.game) return;
    const waiting = () => room.players
      .filter((p) => p.bot)
      .map((p) => ({ id: p.id, view: viewFor(room.game, p.id) }))
      .filter(({ view }) => view.actions.length);
    if (!waiting().length) return;
    room.botTimer = setTimeout(() => {
      room.botTimer = null;
      if (!room.game) return; // the host ended it
      // Look again: people may have acted meanwhile. More than one can only be waiting in a vote.
      for (const { id, view } of waiting()) act(room.game, id, botAction(view));
      broadcast(room);
    }, botDelay);
  }

  function dropRoom(room) {
    clearTimeout(room.botTimer);
    rooms.delete(room.code);
    save();
  }

  // ---- Saved rooms ----
  let saving = false;
  let changed = false;
  /** Writes one file at a time; changes made meanwhile go into the next one. */
  async function save() {
    changed = true;
    if (!saveTo || saving) return;
    saving = true;
    try {
      await mkdir(dirname(saveTo), { recursive: true });
      while (changed) {
        changed = false;
        const plain = [...rooms.values()].map((room) => ({ ...room, botTimer: null, players: room.players.map((p) => ({ ...p, socket: null })) }));
        await writeFile(`${saveTo}.new`, JSON.stringify(plain), { mode: 0o600 }); // it holds roles and tokens
        await rename(`${saveTo}.new`, saveTo); // never leaves half a file
      }
    } catch (error) {
      console.error('Could not save the rooms:', error.message);
    }
    saving = false;
  }

  function restore() {
    if (!saveTo) return;
    try {
      for (const room of JSON.parse(readFileSync(saveTo, 'utf8'))) {
        if (Date.now() - room.lastUsed > IDLE_MS) continue;
        rooms.set(room.code, room);
        scheduleBot(room);
      }
    } catch (error) {
      if (error.code !== 'ENOENT') console.error('Could not read the saved rooms:', error.message);
    }
  }

  function newCode() {
    let code;
    do code = Array.from({ length: 4 }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join('');
    while (rooms.has(code));
    return code;
  }

  function addPlayer(room, rawName, bot) {
    if (room.game) throw new UserError('That game has already started');
    if (room.players.length >= MAX_PLAYERS) throw new UserError(`The room is full (${MAX_PLAYERS} players)`);
    // Control and invisible characters go, so two names cannot look the same.
    const name = typeof rawName === 'string' ? rawName.normalize('NFKC').replace(/\p{C}/gu, '').replace(/\s+/g, ' ').trim() : '';
    if (!name || name.length > MAX_NAME) throw new UserError(`Enter a name of 1 to ${MAX_NAME} characters`);
    if (room.players.some((p) => p.name.toLowerCase() === name.toLowerCase())) throw new UserError('That name is taken in this room');
    const player = { id: `p${room.nextId++}`, name, bot, token: bot ? null : randomBytes(16).toString('hex'), socket: null };
    room.players.push(player);
    return player;
  }

  function findRoom(socket, code) {
    const room = typeof code === 'string' && rooms.get(code.trim().toUpperCase());
    if (!room) limit(socket, 'code', MAX_WRONG_CODES);
    if (!room) throw new UserError('No room has that code', { gone: true });
    return room;
  }

  function seat(socket, room, player) {
    player.socket?.close(REPLACED, 'Opened somewhere else');
    player.socket = socket;
    socket.seat = { room, player };
  }

  function welcome(socket, room, player) {
    seat(socket, room, player);
    send(socket, { t: 'joined', code: room.code, id: player.id, token: player.token });
    broadcast(room);
  }

  // ---- Messages ----
  const ENTRY = {
    create(socket, { name }) {
      if (rooms.size >= MAX_ROOMS) throw new UserError('Too many games are running. Try again later');
      const room = { code: newCode(), host: null, players: [], nextId: 1, round: 0, game: null, botTimer: null, lastUsed: Date.now() };
      const player = addPlayer(room, name, false); // throws before the room is kept
      limit(socket, 'create', MAX_CREATED);
      room.host = player.id;
      rooms.set(room.code, room);
      welcome(socket, room, player);
    },
    join(socket, { code, name }) {
      const room = findRoom(socket, code);
      welcome(socket, room, addPlayer(room, name, false));
    },
    resume(socket, { code, token }) {
      const room = findRoom(socket, code);
      const player = typeof token === 'string' && room.players.find((p) => p.token === token);
      if (!player) throw new UserError('You are no longer in that room', { gone: true });
      seat(socket, room, player);
      broadcast(room);
    },
  };

  const LOBBY = {
    remove(room, me, { id }) {
      if (id !== me.id && me.id !== hostOf(room)) throw new UserError('Only the host can remove players');
      const player = room.players.find((p) => p.id === id);
      if (!player) return;
      room.players = room.players.filter((p) => p !== player);
      if (player.socket) {
        player.socket.seat = null;
        send(player.socket, { t: 'error', message: id === me.id ? 'You left the room' : 'The host removed you from the room', gone: true });
      }
      const people = room.players.filter((p) => !p.bot);
      if (!people.length) dropRoom(room);
      else if (id === room.host) room.host = (people.find((p) => p.socket) ?? people[0]).id;
    },
    addBot(room, me) {
      hostOnly(room, me);
      let n = 1;
      while (room.players.some((p) => p.name.toLowerCase() === `bot ${n}`)) n++;
      addPlayer(room, `Bot ${n}`, true);
    },
    seats(room, me, { order }) {
      hostOnly(room, me);
      const players = Array.isArray(order) ? order.map((id) => room.players.find((p) => p.id === id)) : [];
      // A list from before someone joined or left is out of date: ignore it and send the current one.
      if (players.length === room.players.length && new Set(players).size === players.length && !players.includes(undefined)) room.players = players;
    },
    start(room, me) {
      hostOnly(room, me);
      if (room.players.length < MIN_PLAYERS) throw new UserError(`You need at least ${MIN_PLAYERS} players`);
      room.game = createGame(room.players);
      room.round += 1;
    },
  };

  function hostOnly(room, me) {
    if (me.id !== hostOf(room)) throw new UserError('Only the host can do that');
  }

  function handle(socket, message) {
    const type = message?.t;
    if (!socket.seat) {
      if (!Object.hasOwn(ENTRY, type ?? '')) throw new UserError('Join a room first');
      ENTRY[type](socket, message);
      return;
    }
    const { room, player } = socket.seat;
    if (type === 'act') {
      if (!room.game) throw new UserError('The game has not started');
      act(room.game, player.id, message.action);
    } else if (type === 'end') {
      hostOnly(room, player);
      room.game = null;
    } else if (Object.hasOwn(LOBBY, type ?? '')) {
      if (room.game && !(type === 'remove' && room.game.phase === 'over')) throw new UserError('The game has already started');
      LOBBY[type](room, player, message);
    } else {
      throw new UserError('Unknown message');
    }
    broadcast(room);
  }

  restore();

  // ---- Sockets ----
  const wss = new WebSocketServer({ server: http, maxPayload: 4096 });
  wss.on('error', () => {}); // the HTTP server reports the same error
  wss.on('connection', (socket, req) => {
    socket.visitor = visitorOf(req);
    if (socket.visitor) {
      const { visitor } = socket;
      sockets.set(visitor, (sockets.get(visitor) ?? 0) + 1);
      socket.on('close', () => {
        const left = sockets.get(visitor) - 1;
        if (left) sockets.set(visitor, left);
        else sockets.delete(visitor);
      });
      if (sockets.get(visitor) > MAX_SOCKETS) {
        socket.on('error', () => {});
        socket.close(1013, 'Too many connections');
        return;
      }
    }
    socket.seat = null;
    socket.answered = true;
    socket.budget = MESSAGES_PER_BEAT;
    socket.on('pong', () => { socket.answered = true; });
    socket.on('error', () => {}); // a close event always follows
    socket.on('message', (data) => {
      if (socket.budget-- <= 0) {
        socket.close(1008, 'Too many messages');
        return;
      }
      try {
        let message;
        try {
          message = JSON.parse(data);
        } catch {
          throw new UserError('Unreadable message');
        }
        handle(socket, message);
      } catch (error) {
        const known = error instanceof UserError || error instanceof RuleError;
        if (!known) console.error(error);
        send(socket, { t: 'error', message: known ? error.message : 'Something went wrong', ...error.extra });
      }
    });
    socket.on('close', () => {
      if (socket.seat?.player.socket !== socket) return; // removed, or replaced by a newer connection
      socket.seat.player.socket = null;
      broadcast(socket.seat.room);
    });
  });

  const heartbeat = setInterval(() => {
    for (const socket of wss.clients) {
      if (!socket.answered) {
        socket.terminate(); // a locked phone often vanishes without closing
        continue;
      }
      socket.answered = false;
      socket.budget = MESSAGES_PER_BEAT;
      socket.ping();
    }
    for (const room of rooms.values()) {
      if (!room.players.some((p) => p.socket) && Date.now() - room.lastUsed > IDLE_MS) dropRoom(room);
    }
  }, HEARTBEAT_MS);

  const forget = setInterval(() => used.clear(), WINDOW_MS);

  return new Promise((resolve, reject) => {
    http.once('error', reject);
    http.listen(port, host, () => resolve({
      port: http.address()?.port, // none on hosts that use a socket file
      rooms,
      close() {
        clearInterval(heartbeat);
        clearInterval(forget);
        for (const room of rooms.values()) clearTimeout(room.botTimer);
        for (const socket of wss.clients) socket.terminate();
        wss.close();
        return new Promise((done) => { http.close(done); });
      },
    }));
  });
}
