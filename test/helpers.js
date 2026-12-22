import { createGame, act, legalActions } from '../engine.js';

/** Small seeded generator (mulberry32), so a failing game can be replayed from its seed. */
export function seeded(seed) {
  let a = seed >>> 0;
  return (n) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
  };
}

export const names = (size) => Array.from({ length: size }, (_, i) => ({ id: `p${i}`, name: `Player ${i}` }));

/**
 * A game with p0 as Captain, the AI in the last seat and the saboteurs just before it.
 * `top` is put on the deck; the other cards follow, so all 17 stay in play.
 */
export function rigged(size, top = [], changes = {}) {
  const game = createGame(names(size), seeded(1));
  const saboteurs = Math.floor((size - 3) / 2);
  game.players.forEach((p, i) => {
    p.role = i === size - 1 ? 'ai' : i >= size - 1 - saboteurs ? 'saboteur' : 'loyalist';
  });
  Object.assign(game, { seat: 0, captain: 'p0' }, changes);
  const rest = [
    ...Array(6 - game.repairs).fill('repair'),
    ...Array(11 - game.sabotages).fill('sabotage'),
  ];
  for (const card of top) rest.splice(rest.indexOf(card), 1);
  game.deck = [...top, ...rest];
  return game;
}

export const alive = (game) => game.players.filter((p) => p.alive);

export function voteAll(game, yes, rng = seeded(2)) {
  for (const p of alive(game)) act(game, p.id, { type: 'vote', value: yes }, rng);
}

export function elect(game, engineer) {
  act(game, game.captain, { type: 'nominate', value: engineer });
  voteAll(game, true);
}

export function reject(game) {
  act(game, game.captain, legalActions(game, game.captain)[0]);
  voteAll(game, false);
}

/** The elected pair enact `card`, which must be in the hand. */
export function pass(game, card, rng = seeded(3)) {
  const other = game.hand.findIndex((c) => c !== card);
  act(game, game.captain, { type: 'discard', value: other === -1 ? 0 : other }, rng);
  act(game, game.engineer, { type: 'enact', value: game.hand.indexOf(card) }, rng);
}

export const targets = (game) => legalActions(game, game.captain).map((a) => a.value);
