import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGame, act } from '../engine.js';
import { viewFor } from '../view.js';
import { botAction } from '../bots.js';
import { roleText, news, driftText, winText, waitingText } from '../public/text.js';
import { seeded, names, rigged } from './helpers.js';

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

test('every moment of a game has a full sentence', () => {
  const seen = new Set();
  for (let seed = 0; seed < 150; seed++) {
    const rng = seeded(seed);
    const game = createGame(names(5 + (seed % 6)), rng);
    const nameOf = (id) => game.players.find((p) => p.id === id)?.name ?? '';
    while (game.phase !== 'over') {
      const view = viewFor(game, 'p0');
      const lines = [...news(view.log, nameOf), waitingText(view, 'p0', nameOf), driftText(view.drift)];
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
