import { randomInt } from 'node:crypto';

/** A random legal move. Bots only get the view of their own seat, so they cannot cheat. */
export const botAction = (view, rng = randomInt) => view.actions[rng(view.actions.length)];
