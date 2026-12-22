// The rules of Dead Orbit. No I/O: the state is plain JSON and holds every secret, so never send it to a phone.
//
//   createGame(players, rng)          players = [{ id, name }] in seat order; rng(n) = integer from 0 to n - 1
//   legalActions(state, playerId)     every action that player may take now, as [{ type, value }]
//   act(state, playerId, action, rng) plays one of them on the state, or throws RuleError and changes nothing
//
// Phases, and who acts:
//   nominate     captain    { type: 'nominate', value: playerId }
//   vote         all alive  { type: 'vote', value: boolean }
//   discard      captain    { type: 'discard', value: hand index }
//   enact        engineer   { type: 'enact', value: hand index } or { type: 'veto', value: true }
//   vetoReply    captain    { type: 'vetoReply', value: boolean }
//   investigate, special, airlock   captain   { type: <phase>, value: playerId }
//   peek, investigateResult         captain   { type: 'done', value: true } after reading the secret
//   over         nobody
import { randomInt } from 'node:crypto';

export const MIN_PLAYERS = 5;
export const MAX_PLAYERS = 10;
export const REPAIRS_TO_WIN = 5;
export const SABOTAGES_TO_WIN = 6;
export const MAX_DRIFT = 3;
const REPAIR_CARDS = 6;
const SABOTAGE_CARDS = 11;
const AI_DANGER_AT = 3; // sabotages after which electing the AI as Engineer ends the game
const VETO_AT = 5;

export class RuleError extends Error {}

/** The Captain's power for the nth Sabotage, or null. `size` is the number of players at the start. */
export function powerFor(size, sabotages) {
  const track = size <= 6 ? [null, null, 'peek', 'airlock', 'airlock']
    : size <= 8 ? [null, 'investigate', 'special', 'airlock', 'airlock']
      : ['investigate', 'investigate', 'special', 'airlock', 'airlock'];
  return track[sabotages - 1] ?? null;
}

/** The team an investigation shows: the AI counts as a plain saboteur. */
export const teamOf = (player) => (player.role === 'loyalist' ? 'loyalist' : 'saboteur');

function shuffle(list, rng) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = rng(i + 1);
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

export function createGame(players, rng = randomInt) {
  const size = players.length;
  if (size < MIN_PLAYERS || size > MAX_PLAYERS) throw new RuleError(`The game needs ${MIN_PLAYERS} to ${MAX_PLAYERS} players`);
  if (new Set(players.map((p) => p.id)).size !== size) throw new RuleError('Player ids must be unique');
  const saboteurs = Math.floor((size - 3) / 2);
  const roles = shuffle(['ai', ...Array(saboteurs).fill('saboteur'), ...Array(size - saboteurs - 1).fill('loyalist')], rng);
  const first = rng(size);
  return {
    players: players.map(({ id, name }, i) => ({ id, name, role: roles[i], alive: true, investigated: false })),
    phase: 'nominate',
    seat: first,              // seat of the last Captain in the normal order; a special election leaves it alone
    captain: players[first].id,
    engineer: null,           // the nominee, then the elected Engineer
    lastCaptain: null,        // the last elected pair, for the term limits
    lastEngineer: null,
    votes: {},                // secret until everyone has voted, then moved to the log
    deck: shuffle([...Array(REPAIR_CARDS).fill('repair'), ...Array(SABOTAGE_CARDS).fill('sabotage')], rng), // top = index 0
    discard: [],
    hand: [],
    vetoRefused: false,
    repairs: 0,
    sabotages: 0,
    drift: 0,
    investigations: [],       // [{ by, target }], secret from everyone but `by`
    winner: null,             // 'loyalist' or 'saboteur'
    winReason: null,          // 'repairs', 'sabotages', 'aiAirlocked' or 'aiEngineer'
    log: [],                  // public events only, oldest first
  };
}

const find = (state, id) => state.players.find((p) => p.id === id);
const alive = (state) => state.players.filter((p) => p.alive);

function canBeEngineer(state, player) {
  if (player.id === state.captain || player.id === state.lastEngineer) return false;
  return player.id !== state.lastCaptain || alive(state).length <= 5;
}

export function legalActions(state, playerId) {
  const me = find(state, playerId);
  if (!me?.alive) return [];
  const { phase } = state;
  if (phase === 'vote') return playerId in state.votes ? [] : [true, false].map((value) => ({ type: 'vote', value }));
  if (playerId !== (phase === 'enact' ? state.engineer : state.captain)) return [];

  const others = alive(state).filter((p) => p.id !== playerId);
  const targets = (list) => list.map((p) => ({ type: phase, value: p.id }));
  const cards = () => state.hand.map((_, value) => ({ type: phase, value }));
  switch (phase) {
    case 'nominate': return targets(others.filter((p) => canBeEngineer(state, p)));
    case 'discard': return cards();
    case 'enact': return state.sabotages >= VETO_AT && !state.vetoRefused ? [...cards(), { type: 'veto', value: true }] : cards();
    case 'vetoReply': return [true, false].map((value) => ({ type: 'vetoReply', value }));
    case 'investigate': return targets(others.filter((p) => !p.investigated));
    case 'special':
    case 'airlock': return targets(others);
    case 'peek':
    case 'investigateResult': return [{ type: 'done', value: true }];
    default: return [];
  }
}

export function act(state, playerId, action, rng = randomInt) {
  // Only the matching legal action is used from here on, never the caller's object.
  const legal = legalActions(state, playerId).find((a) => a.type === action?.type && a.value === action?.value);
  if (!legal) throw new RuleError('That action is not allowed now');
  HANDLERS[legal.type](state, legal.value, playerId, rng);
  return state;
}

const HANDLERS = {
  nominate(state, target) {
    state.engineer = target;
    state.phase = 'vote';
  },

  vote(state, yes, playerId, rng) {
    state.votes[playerId] = yes;
    const voters = alive(state).length;
    const cast = Object.values(state.votes);
    if (cast.length < voters) return;
    const elected = cast.filter(Boolean).length * 2 > voters;
    state.log.push({ type: 'vote', captain: state.captain, engineer: state.engineer, votes: state.votes, elected });
    state.votes = {};
    if (!elected) {
      addDrift(state, rng);
      return;
    }
    state.lastCaptain = state.captain;
    state.lastEngineer = state.engineer;
    if (state.sabotages >= AI_DANGER_AT && find(state, state.engineer).role === 'ai') {
      win(state, 'saboteur', 'aiEngineer');
      return;
    }
    state.hand = state.deck.splice(0, 3);
    state.phase = 'discard';
  },

  discard(state, index) {
    state.discard.push(...state.hand.splice(index, 1));
    state.phase = 'enact';
  },

  enact(state, index, _playerId, rng) {
    const [card] = state.hand.splice(index, 1);
    endSession(state);
    enactCard(state, card, false);
    refillDeck(state, rng);
    if (state.winner) return;
    const power = card === 'sabotage' ? powerFor(state.players.length, state.sabotages) : null;
    if (power) state.phase = power;
    else nextRound(state);
  },

  veto(state) {
    state.log.push({ type: 'vetoAsked', engineer: state.engineer });
    state.phase = 'vetoReply';
  },

  vetoReply(state, agreed, _playerId, rng) {
    state.log.push({ type: 'vetoReply', captain: state.captain, agreed });
    if (!agreed) {
      state.vetoRefused = true;
      state.phase = 'enact';
      return;
    }
    endSession(state);
    refillDeck(state, rng);
    addDrift(state, rng);
  },

  investigate(state, target, playerId) {
    find(state, target).investigated = true;
    state.investigations.push({ by: playerId, target });
    state.log.push({ type: 'investigate', captain: playerId, target });
    state.phase = 'investigateResult';
  },

  special(state, target, playerId) {
    state.log.push({ type: 'special', captain: playerId, target });
    nextRound(state, target);
  },

  airlock(state, target, playerId) {
    const victim = find(state, target);
    victim.alive = false;
    const wasAi = victim.role === 'ai';
    state.log.push({ type: 'airlock', captain: playerId, target, wasAi });
    if (wasAi) win(state, 'loyalist', 'aiAirlocked');
    else nextRound(state);
  },

  done(state) {
    if (state.phase === 'peek') state.log.push({ type: 'peek', captain: state.captain });
    nextRound(state);
  },
};

/** A failed vote or an agreed veto. The third in a row enacts the top card with no power. */
function addDrift(state, rng) {
  state.drift += 1;
  if (state.drift === MAX_DRIFT) {
    enactCard(state, state.deck.shift(), true);
    refillDeck(state, rng);
    state.lastCaptain = null;
    state.lastEngineer = null;
  }
  if (!state.winner) nextRound(state);
}

function enactCard(state, card, chaos) {
  state[card === 'repair' ? 'repairs' : 'sabotages'] += 1;
  state.drift = 0;
  state.log.push({ type: 'enact', card, chaos, captain: chaos ? null : state.captain, engineer: chaos ? null : state.engineer });
  if (state.repairs === REPAIRS_TO_WIN) win(state, 'loyalist', 'repairs');
  if (state.sabotages === SABOTAGES_TO_WIN) win(state, 'saboteur', 'sabotages');
}

function endSession(state) {
  state.discard.push(...state.hand);
  state.hand = [];
  state.vetoRefused = false;
}

function refillDeck(state, rng) {
  if (state.deck.length >= 3) return;
  state.deck = shuffle([...state.deck, ...state.discard], rng);
  state.discard = [];
}

/** The next living player in seat order becomes Captain, unless a special election named one. */
function nextRound(state, specialCaptain = null) {
  if (!specialCaptain) {
    do state.seat = (state.seat + 1) % state.players.length;
    while (!state.players[state.seat].alive);
  }
  state.captain = specialCaptain ?? state.players[state.seat].id;
  state.engineer = null;
  state.phase = 'nominate';
}

function win(state, team, reason) {
  state.winner = team;
  state.winReason = reason;
  state.phase = 'over';
}
