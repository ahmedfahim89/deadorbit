import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGame, act, legalActions } from '../engine.js';
import { seeded, names } from './helpers.js';

const GAMES = 1000;

function check(game) {
  assert.equal(game.deck.length + game.discard.length + game.hand.length + game.repairs + game.sabotages, 17, 'all 17 cards');
  const cards = [...game.deck, ...game.discard, ...game.hand];
  assert.equal(cards.filter((c) => c === 'repair').length + game.repairs, 6, '6 Repair cards');
  assert.ok(game.drift >= 0 && game.drift < 3, 'drift');
  if (game.phase === 'over') {
    assert.ok(game.winner && game.winReason);
    return;
  }
  assert.equal(game.winner, null);
  assert.ok(game.deck.length >= 3 || game.hand.length > 0, 'enough cards to draw');
  assert.ok(game.players.find((p) => p.id === game.captain).alive, 'living Captain');
  assert.ok(game.players.find((p) => p.role === 'ai').alive, 'the AI is alive while the game runs');
  assert.ok(game.players.some((p) => legalActions(game, p.id).length), `someone can act in ${game.phase}`);
}

for (let size = 5; size <= 10; size++) {
  test(`${GAMES} random games with ${size} players`, (t) => {
    const reasons = {};
    const phases = new Set();
    for (let i = 0; i < GAMES; i++) {
      const seed = size * 100000 + i;
      const rng = seeded(seed);
      const game = createGame(names(size), rng);
      let steps = 0;
      try {
        check(game);
        while (game.phase !== 'over') {
          assert.ok(++steps < 5000, 'the game ends');
          phases.add(game.phase);
          const actors = game.players.filter((p) => legalActions(game, p.id).length);
          const { id } = actors[rng(actors.length)];
          const options = legalActions(game, id);
          act(game, id, options[rng(options.length)], rng);
          check(game);
        }
      } catch (error) {
        error.message = `seed ${seed}, step ${steps}: ${error.message}`;
        throw error;
      }
      reasons[game.winReason] = (reasons[game.winReason] ?? 0) + 1;
    }
    t.diagnostic(JSON.stringify(reasons));
    assert.equal(Object.keys(reasons).length, 4, 'every way to win happens');
    const powers = size <= 6 ? ['peek'] : ['investigate', 'investigateResult', 'special'];
    for (const phase of ['nominate', 'vote', 'discard', 'enact', 'vetoReply', 'airlock', ...powers]) assert.ok(phases.has(phase), phase);
  });
}
