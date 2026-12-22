import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGame, act, teamOf } from '../engine.js';
import { viewFor } from '../view.js';
import { botAction } from '../bots.js';
import { seeded, names, rigged, elect, pass } from './helpers.js';

const flipCard = (card) => (card === 'repair' ? 'sabotage' : 'repair');

/**
 * The same game with everything `viewer` must not know changed to something else. If the viewer's view
 * changes too, it leaked. The rules about who knows what are written again here on purpose, not imported.
 */
function scramble(state, viewer) {
  const other = { ...state, players: state.players.map((p) => ({ ...p })), votes: { ...state.votes } };
  const me = state.players.find((p) => p.id === viewer);
  const checked = state.investigations.filter((i) => i.by === viewer).map((i) => i.target);

  if (state.phase !== 'over') {
    for (const p of other.players) {
      if (p.id === viewer || me.role === 'saboteur') continue; // saboteurs know every role
      if (me.role === 'ai') {
        if (state.players.length <= 6 || checked.includes(p.id)) continue; // small table: all known by elimination
        p.role = p.role === 'loyalist' ? 'saboteur' : 'loyalist';
      } else if (checked.includes(p.id)) {
        if (p.role !== 'loyalist') p.role = p.role === 'ai' ? 'saboteur' : 'ai'; // the team is known, the role is not
      } else {
        p.role = { loyalist: 'ai', ai: 'saboteur', saboteur: 'loyalist' }[p.role];
      }
    }
  }
  const peeking = state.phase === 'peek' && viewer === state.captain;
  other.deck = state.deck.map((card, i) => (peeking && i < 3 ? card : flipCard(card)));
  other.discard = state.discard.map(flipCard);
  const holds = (state.phase === 'discard' && viewer === state.captain) || (state.phase === 'enact' && viewer === state.engineer);
  if (!holds) other.hand = state.hand.map(flipCard);
  for (const id of Object.keys(other.votes)) if (id !== viewer) other.votes[id] = !other.votes[id];
  other.investigations = state.investigations.filter((i) => i.by === viewer);
  return other;
}

for (let size = 5; size <= 10; size++) {
  test(`no view leaks a secret in 100 games with ${size} players`, () => {
    for (let i = 0; i < 100; i++) {
      const rng = seeded(size * 1000 + i);
      const game = createGame(names(size), rng);
      for (;;) {
        for (const { id } of game.players) {
          // Compared as text, which is what goes over the wire and is much faster than deepEqual.
          const [real, scrambled] = [viewFor(game, id), viewFor(scramble(game, id), id)];
          if (JSON.stringify(real) !== JSON.stringify(scrambled)) assert.deepEqual(real, scrambled, `seed ${size * 1000 + i}, ${game.phase}, ${id}`);
        }
        if (game.phase === 'over') break;
        const { waitingFor } = viewFor(game, 'p0');
        const id = waitingFor[rng(waitingFor.length)];
        act(game, id, botAction(viewFor(game, id), rng), rng);
      }
    }
  });
}

const known = (game, viewer) => Object.fromEntries(viewFor(game, viewer).players.filter((p) => p.role).map((p) => [p.id, p.role]));

test('who knows whom at the start', () => {
  const small = rigged(6); // p4 saboteur, p5 AI
  assert.deepEqual(known(small, 'p0'), { p0: 'loyalist' });
  assert.deepEqual(known(small, 'p4'), { p4: 'saboteur', p5: 'ai' });
  assert.deepEqual(known(small, 'p5'), { p4: 'saboteur', p5: 'ai' });
  const big = rigged(7); // p4 and p5 saboteurs, p6 AI
  assert.deepEqual(known(big, 'p0'), { p0: 'loyalist' });
  assert.deepEqual(known(big, 'p4'), { p4: 'saboteur', p5: 'saboteur', p6: 'ai' });
  assert.deepEqual(known(big, 'p6'), { p6: 'ai' });
});

test('only the player holding the cards sees them', () => {
  const game = rigged(5, ['repair', 'sabotage', 'sabotage']);
  const seen = () => game.players.filter((p) => viewFor(game, p.id).hand).map((p) => p.id);
  assert.deepEqual(seen(), []);
  elect(game, 'p1');
  assert.deepEqual(seen(), ['p0']);
  assert.deepEqual(viewFor(game, 'p0').hand, ['repair', 'sabotage', 'sabotage']);
  act(game, 'p0', { type: 'discard', value: 1 });
  assert.deepEqual(seen(), ['p1']);
});

test('only the Captain sees the peek, and only during it', () => {
  const game = rigged(5, ['sabotage', 'sabotage', 'sabotage', 'repair', 'sabotage', 'repair'], { sabotages: 2 });
  elect(game, 'p1');
  pass(game, 'sabotage');
  assert.deepEqual(viewFor(game, 'p0').peek, ['repair', 'sabotage', 'repair']);
  for (const id of ['p1', 'p2', 'p3', 'p4']) assert.equal(viewFor(game, id).peek, null);
  act(game, 'p0', { type: 'done', value: true });
  assert.equal(viewFor(game, 'p0').peek, null);
});

test('an investigation shows the team to the Captain only, and stays visible to them', () => {
  const game = rigged(9, ['sabotage', 'sabotage', 'sabotage']);
  elect(game, 'p1');
  pass(game, 'sabotage');
  act(game, 'p0', { type: 'investigate', value: 'p8' });
  act(game, 'p0', { type: 'done', value: true });
  const seen = (viewer) => viewFor(game, viewer).players[8];
  assert.deepEqual([seen('p0').team, seen('p0').role], ['saboteur', null]); // p8 is the AI, which stays hidden
  assert.equal(seen('p1').team, null);
  assert.equal(teamOf(game.players[8]), 'saboteur');
});

test('a vote shows who is still missing, never how anyone voted', () => {
  const game = rigged(5);
  act(game, 'p0', { type: 'nominate', value: 'p1' });
  act(game, 'p2', { type: 'vote', value: false });
  const view = viewFor(game, 'p0');
  assert.deepEqual(view.waitingFor, ['p0', 'p1', 'p3', 'p4']);
  assert.ok(!('votes' in view));
});

test('every role is shown when the game is over', () => {
  const game = rigged(5, [], { sabotages: 3 });
  elect(game, 'p4');
  assert.equal(Object.keys(known(game, 'p0')).length, 5);
});
