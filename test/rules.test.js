import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGame, act, legalActions, powerFor, teamOf, RuleError } from '../engine.js';
import { seeded, names, rigged, voteAll, elect, reject, pass, targets, alive } from './helpers.js';

const S = 'sabotage';
const R = 'repair';
const count = (list, value) => list.filter((x) => x === value).length;

test('roles for each table size', () => {
  const expected = { 5: [3, 1], 6: [4, 1], 7: [4, 2], 8: [5, 2], 9: [5, 3], 10: [6, 3] };
  for (const [size, [loyalists, saboteurs]] of Object.entries(expected)) {
    const roles = createGame(names(Number(size)), seeded(4)).players.map((p) => p.role);
    assert.deepEqual([count(roles, 'loyalist'), count(roles, 'saboteur'), count(roles, 'ai')], [loyalists, saboteurs, 1]);
  }
});

test('the deck starts with 6 Repair and 11 Sabotage', () => {
  const { deck } = createGame(names(5));
  assert.deepEqual([count(deck, R), count(deck, S)], [6, 11]);
});

test('bad tables are refused', () => {
  assert.throws(() => createGame(names(4)), RuleError);
  assert.throws(() => createGame(names(11)), RuleError);
  assert.throws(() => createGame([...names(5), { id: 'p0', name: 'Copy' }]), RuleError);
});

test('powers for each table size', () => {
  const track = (size) => [1, 2, 3, 4, 5, 6].map((n) => powerFor(size, n));
  for (const size of [5, 6]) assert.deepEqual(track(size), [null, null, 'peek', 'airlock', 'airlock', null]);
  for (const size of [7, 8]) assert.deepEqual(track(size), [null, 'investigate', 'special', 'airlock', 'airlock', null]);
  for (const size of [9, 10]) assert.deepEqual(track(size), ['investigate', 'investigate', 'special', 'airlock', 'airlock', null]);
});

test('a tied vote fails, and the next seat becomes Captain', () => {
  const game = rigged(6);
  act(game, 'p0', { type: 'nominate', value: 'p1' });
  game.players.forEach((p, i) => act(game, p.id, { type: 'vote', value: i < 3 }));
  assert.equal(game.log.at(-1).elected, false);
  assert.equal(game.drift, 1);
  assert.equal(game.captain, 'p1');
});

test('one vote more than half elects', () => {
  const game = rigged(6);
  act(game, 'p0', { type: 'nominate', value: 'p1' });
  game.players.forEach((p, i) => act(game, p.id, { type: 'vote', value: i < 4 }));
  assert.equal(game.phase, 'discard');
});

test('votes stay out of the log until everyone has voted, and cannot be changed', () => {
  const game = rigged(5);
  act(game, 'p0', { type: 'nominate', value: 'p1' });
  act(game, 'p0', { type: 'vote', value: true });
  assert.equal(game.log.length, 0);
  assert.throws(() => act(game, 'p0', { type: 'vote', value: false }), RuleError);
});

test('the Captain draws 3 and discards 1, the Engineer enacts 1 and discards 1', () => {
  const game = rigged(5, [R, S, S]);
  elect(game, 'p1');
  assert.deepEqual(game.hand, [R, S, S]);
  act(game, 'p0', { type: 'discard', value: 1 });
  assert.deepEqual(game.hand, [R, S]);
  act(game, 'p1', { type: 'enact', value: 0 });
  assert.deepEqual([game.repairs, game.sabotages, game.discard], [1, 0, [S, S]]);
});

test('term limits bar the last elected pair, not the last nominated one', () => {
  const game = rigged(7, [R, S, S]);
  elect(game, 'p1');
  pass(game, R);
  assert.equal(game.captain, 'p1');
  assert.deepEqual(targets(game), ['p2', 'p3', 'p4', 'p5', 'p6']); // p0 was Captain, p1 is Captain now
  reject(game); // p1 with p2: nominated, not elected
  assert.deepEqual(targets(game), ['p3', 'p4', 'p5', 'p6']);
  reject(game);
  assert.equal(game.captain, 'p3');
  assert.deepEqual(targets(game), ['p2', 'p4', 'p5', 'p6']); // p2 may be nominated again
});

test('with 5 or fewer alive only the last Engineer is barred', () => {
  const five = rigged(5, [], { captain: 'p2', seat: 2, lastCaptain: 'p0', lastEngineer: 'p1' });
  assert.deepEqual(targets(five), ['p0', 'p3', 'p4']);
  const six = rigged(6, [], { captain: 'p2', seat: 2, lastCaptain: 'p0', lastEngineer: 'p1' });
  assert.deepEqual(targets(six), ['p3', 'p4', 'p5']);
  six.players[3].alive = false;
  assert.deepEqual(targets(six), ['p0', 'p4', 'p5']);
});

test('an enacted directive resets drift', () => {
  const game = rigged(5, [R, S, S]);
  reject(game);
  reject(game);
  assert.equal(game.drift, 2);
  elect(game, 'p1');
  pass(game, R);
  assert.equal(game.drift, 0);
});

test('3 failures enact the top card with no power and forget term limits', () => {
  // The 3rd Sabotage at 5 players would give a peek.
  const game = rigged(5, [S], { sabotages: 2, lastCaptain: 'p3', lastEngineer: 'p1' });
  reject(game);
  reject(game);
  reject(game);
  assert.equal(game.sabotages, 3);
  assert.equal(game.phase, 'nominate');
  assert.equal(game.drift, 0);
  assert.deepEqual([game.lastCaptain, game.lastEngineer], [null, null]);
  assert.equal(game.captain, 'p3');
  assert.deepEqual(targets(game), ['p0', 'p1', 'p2', 'p4']);
});

test('the drift card can win the game for either team', () => {
  for (const [card, changes, winner] of [[S, { sabotages: 5 }, 'saboteur'], [R, { repairs: 4 }, 'loyalist']]) {
    const game = rigged(5, [card], { ...changes, drift: 2 });
    reject(game);
    assert.deepEqual([game.phase, game.winner], ['over', winner]);
  }
});

test('the deck is refilled from the discards when fewer than 3 cards remain', () => {
  const game = rigged(5, [R, S, S]);
  game.discard = game.deck.splice(5); // 3 to draw, 2 left over
  elect(game, 'p1');
  pass(game, R);
  assert.equal(game.discard.length, 0);
  assert.equal(game.deck.length, 16);

  const enough = rigged(5, [R, S, S]);
  enough.discard = enough.deck.splice(6); // 3 left over: no refill
  elect(enough, 'p1');
  pass(enough, R);
  assert.equal(enough.deck.length, 3);
});

test('the deck is also refilled after a drift card', () => {
  const game = rigged(5, [R], { drift: 2 });
  game.discard = game.deck.splice(3);
  reject(game);
  assert.equal(game.discard.length, 0);
  assert.equal(game.deck.length, 16);
});

test('peek: the Captain reads the top 3, then play goes on with the deck unchanged', () => {
  const game = rigged(5, [S, S, S, R, S, R], { sabotages: 2 });
  elect(game, 'p1');
  pass(game, S);
  assert.equal(game.phase, 'peek');
  const deck = [...game.deck];
  assert.deepEqual(deck.slice(0, 3), [R, S, R]);
  assert.deepEqual(legalActions(game, 'p1'), []);
  act(game, 'p0', { type: 'done', value: true });
  assert.deepEqual(game.deck, deck);
  assert.equal(game.captain, 'p1');
});

test('investigate: shows a team, never twice for the same player', () => {
  const game = rigged(9, [S, S, S, S, S, S]);
  elect(game, 'p1');
  pass(game, S);
  assert.equal(game.phase, 'investigate');
  act(game, 'p0', { type: 'investigate', value: 'p8' });
  assert.equal(teamOf(game.players[8]), 'saboteur'); // the AI shows as a plain saboteur
  assert.deepEqual(game.investigations, [{ by: 'p0', target: 'p8' }]);
  act(game, 'p0', { type: 'done', value: true });
  elect(game, 'p2');
  pass(game, S);
  assert.equal(game.phase, 'investigate');
  assert.ok(!targets(game).includes('p8'));
  assert.ok(!targets(game).includes('p1'));
});

test('special election: anyone else may be picked, then the normal order resumes', () => {
  const start = () => {
    const game = rigged(7, [S, S, S], { sabotages: 2 });
    elect(game, 'p1');
    pass(game, S);
    assert.equal(game.phase, 'special');
    assert.deepEqual(targets(game), ['p1', 'p2', 'p3', 'p4', 'p5', 'p6']); // term limits do not matter
    return game;
  };
  const far = start();
  act(far, 'p0', { type: 'special', value: 'p4' });
  assert.equal(far.captain, 'p4');
  reject(far);
  assert.equal(far.captain, 'p1');

  const next = start(); // picking the next seat gives that player two turns in a row
  act(next, 'p0', { type: 'special', value: 'p1' });
  reject(next);
  assert.equal(next.captain, 'p1');
});

test('airlock: the dead cannot vote, hold office or be picked, and the role stays hidden', () => {
  const game = rigged(7, [S, S, S], { sabotages: 3 });
  elect(game, 'p2');
  pass(game, S);
  assert.equal(game.phase, 'airlock');
  assert.ok(!targets(game).includes('p0'));
  act(game, 'p0', { type: 'airlock', value: 'p1' });
  assert.deepEqual(game.log.at(-1), { type: 'airlock', captain: 'p0', target: 'p1', wasAi: false });
  assert.equal(game.captain, 'p2'); // p1's turn is skipped
  assert.ok(!targets(game).includes('p1'));
  act(game, 'p2', { type: 'nominate', value: 'p3' });
  assert.deepEqual(legalActions(game, 'p1'), []);
  voteAll(game, true);
  assert.equal(game.phase, 'discard'); // 6 votes were enough
});

test('sending the AI out of the airlock wins for the loyalists', () => {
  const game = rigged(5, [S, S, S], { sabotages: 3 });
  elect(game, 'p1');
  pass(game, S);
  act(game, 'p0', { type: 'airlock', value: 'p4' });
  assert.deepEqual([game.winner, game.winReason], ['loyalist', 'aiAirlocked']);
});

test('electing the AI as Engineer wins only once 3 Sabotages have passed', () => {
  const early = rigged(5, [], { sabotages: 2 });
  elect(early, 'p4');
  assert.equal(early.phase, 'discard');
  const late = rigged(5, [], { sabotages: 3 });
  elect(late, 'p4');
  assert.deepEqual([late.winner, late.winReason], ['saboteur', 'aiEngineer']);
  const captain = rigged(5, [], { sabotages: 3, captain: 'p4', seat: 4 });
  elect(captain, 'p1');
  assert.equal(captain.phase, 'discard'); // the AI as Captain is safe
});

test('5 Repairs win for the loyalists, 6 Sabotages for the saboteurs', () => {
  const repairs = rigged(5, [R, R, S], { repairs: 4 });
  elect(repairs, 'p1');
  pass(repairs, R);
  assert.deepEqual([repairs.winner, repairs.winReason], ['loyalist', 'repairs']);
  const sabotages = rigged(5, [S, S, R], { sabotages: 5 });
  elect(sabotages, 'p1');
  pass(sabotages, S);
  assert.deepEqual([sabotages.winner, sabotages.winReason], ['saboteur', 'sabotages']);
  for (const p of sabotages.players) assert.deepEqual(legalActions(sabotages, p.id), []);
});

test('veto is only open after 5 Sabotages', () => {
  for (const [sabotages, open] of [[4, false], [5, true]]) {
    const game = rigged(5, [S, S, R], { sabotages });
    elect(game, 'p1');
    act(game, 'p0', { type: 'discard', value: 0 });
    assert.equal(legalActions(game, 'p1').some((a) => a.type === 'veto'), open);
  }
});

test('an agreed veto discards everything and adds 1 drift', () => {
  const game = rigged(5, [S, S, R], { sabotages: 5 });
  elect(game, 'p1');
  act(game, 'p0', { type: 'discard', value: 0 });
  act(game, 'p1', { type: 'veto', value: true });
  act(game, 'p0', { type: 'vetoReply', value: true });
  assert.deepEqual([game.hand, game.discard.length, game.drift, game.sabotages], [[], 3, 1, 5]);
  assert.equal(game.captain, 'p1');
  assert.deepEqual([game.lastCaptain, game.lastEngineer], ['p0', 'p1']); // they were elected
});

test('a refused veto forces the Engineer to enact, with no second try', () => {
  const game = rigged(5, [S, S, R], { sabotages: 5 });
  elect(game, 'p1');
  act(game, 'p0', { type: 'discard', value: 0 });
  act(game, 'p1', { type: 'veto', value: true });
  act(game, 'p0', { type: 'vetoReply', value: false });
  assert.deepEqual(legalActions(game, 'p1').map((a) => a.type), ['enact', 'enact']);
  act(game, 'p1', { type: 'enact', value: 1 });
  assert.equal(game.repairs, 1);
  assert.equal(game.vetoRefused, false); // the next session can ask again
});

test('an agreed veto can be the third failure', () => {
  const game = rigged(5, [S, S, S, R], { sabotages: 5, drift: 2 });
  elect(game, 'p1');
  act(game, 'p0', { type: 'discard', value: 0 });
  act(game, 'p1', { type: 'veto', value: true });
  act(game, 'p0', { type: 'vetoReply', value: true });
  assert.deepEqual([game.repairs, game.drift, game.lastEngineer], [1, 0, null]);
});

test('illegal actions are refused and change nothing', () => {
  const game = rigged(5);
  const before = JSON.stringify(game);
  const bad = [
    ['p1', { type: 'nominate', value: 'p2' }], // not the Captain
    ['p0', { type: 'nominate', value: 'p0' }], // themself
    ['p0', { type: 'nominate', value: 'nobody' }],
    ['p0', { type: 'enact', value: 0 }],       // wrong phase
    ['p0', { type: 'constructor', value: 0 }],
    ['nobody', { type: 'nominate', value: 'p1' }],
    ['p0', null],
    ['p0', 'nominate'],
  ];
  for (const [id, action] of bad) assert.throws(() => act(game, id, action), RuleError);
  assert.equal(JSON.stringify(game), before);
  assert.equal(alive(game).length, 5);
});
