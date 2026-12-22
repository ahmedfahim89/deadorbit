import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGame, act } from '../engine.js';
import { viewFor } from '../view.js';
import { botAction } from '../bots.js';
import { roleText, inspectionText, news, driftText, winText, waitingText } from '../public/text.js';
import { seeded, names, rigged, elect, pass } from './helpers.js';

const textFor = (game, id) => {
  const view = viewFor(game, id);
  return roleText(view, view.players.find((p) => p.id === id));
};

test('role texts name exactly the people that player knows', () => {
  for (const size of [5, 6, 7, 8, 9, 10]) {
    const game = rigged(size);
    for (const { id, name } of game.players) {
      const text = JSON.stringify(textFor(game, id));
      const known = viewFor(game, id).players.filter((p) => p.role && p.id !== id).map((p) => p.name);
      for (const p of game.players) if (p.name !== name) assert.equal(text.includes(p.name), known.includes(p.name), `${size} ${id} about ${p.id}`);
    }
  }
});

test('no role stands out from across the table: same number of lines, no missing names', () => {
  for (const size of [5, 7, 10]) {
    for (const { id } of names(size)) {
      const { facts, heading, goal } = textFor(rigged(size), id);
      assert.equal(facts.length, 2);
      assert.ok(!`${heading} ${goal} ${facts}`.includes('undefined'));
    }
  }
});

test('an inspection shows a team, never that someone is the AI, and stays readable later', () => {
  for (const [target, team] of [['p1', 'Loyalist'], ['p8', 'Saboteur']]) {
    const game = rigged(9, ['sabotage', 'sabotage', 'sabotage']);
    elect(game, 'p2');
    pass(game, 'sabotage');
    act(game, 'p0', { type: 'investigate', value: target });
    const { name, heading } = inspectionText(viewFor(game, 'p0'), 'p0');
    assert.equal(heading, `${name} is a ${team}`);
    assert.ok(textFor(game, 'p0').facts.includes(`You inspected ${name}: ${team}`));
    assert.equal(textFor(game, 'p3').facts.length, 2);
  }
});

test('every moment of a game has a full sentence', () => {
  const seen = new Set();
  for (let seed = 0; seed < 150; seed++) {
    const rng = seeded(seed);
    const game = createGame(names(5 + (seed % 6)), rng);
    const nameOf = (id) => game.players.find((p) => p.id === id)?.name ?? '';
    while (game.phase !== 'over') {
      const view = viewFor(game, 'p0');
      const lines = [...news(view.log, nameOf), waitingText(view, nameOf), driftText(view.drift)];
      for (const line of lines) assert.ok(line && !/undefined|null|^ |  | \.| ,/.test(line), JSON.stringify(line));
      for (const entry of view.log) seen.add(entry.type);
      const id = view.waitingFor[rng(view.waitingFor.length)];
      act(game, id, botAction(viewFor(game, id), rng), rng);
    }
    const end = winText(viewFor(game, 'p0'), nameOf);
    assert.ok(end.heading && end.reason && !end.reason.includes('undefined'));
  }
  assert.deepEqual([...seen].sort(), ['airlock', 'enact', 'investigate', 'peek', 'special', 'vetoAsked', 'vetoReply', 'vote']);
});
