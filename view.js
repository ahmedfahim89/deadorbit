// What one player may know. This is the only game data sent to a phone, so every field is picked by hand:
// never spread the state in here.
import { legalActions, powerFor, teamOf, SABOTAGES_TO_WIN } from './engine.js';

/** The role of `other` if `me` may know it, else null. */
function knownRole(state, me, other) {
  if (state.phase === 'over' || other === me) return other.role;
  if (me.role === 'saboteur' && other.role !== 'loyalist') return other.role;
  // At 5 and 6 players the AI knows its one saboteur; at bigger tables it knows nobody.
  if (me.role === 'ai' && state.players.length <= 6 && other.role === 'saboteur') return other.role;
  return null;
}

function hand(state, me) {
  const mine = (state.phase === 'discard' && me.id === state.captain) || (state.phase === 'enact' && me.id === state.engineer);
  return mine ? [...state.hand] : null;
}

export function viewFor(state, playerId) {
  const me = state.players.find((p) => p.id === playerId);
  const investigated = new Set(state.investigations.filter((i) => i.by === playerId).map((i) => i.target));
  const size = state.players.length;
  return {
    phase: state.phase,
    captain: state.captain,
    engineer: state.engineer,
    lastCaptain: state.lastCaptain,
    lastEngineer: state.lastEngineer,
    repairs: state.repairs,
    sabotages: state.sabotages,
    drift: state.drift,
    powers: Array.from({ length: SABOTAGES_TO_WIN }, (_, i) => powerFor(size, i + 1)),
    deckCount: state.deck.length,
    discardCount: state.discard.length,
    vetoRefused: state.vetoRefused,
    winner: state.winner,
    winReason: state.winReason,
    log: state.log, // public by definition, see engine.js
    waitingFor: state.players.filter((p) => legalActions(state, p.id).length).map((p) => p.id),
    players: state.players.map((p) => ({
      id: p.id,
      name: p.name,
      alive: p.alive,
      role: knownRole(state, me, p),
      team: investigated.has(p.id) ? teamOf(p) : null, // the result of my own investigation
    })),
    hand: hand(state, me),
    peek: state.phase === 'peek' && playerId === state.captain ? state.deck.slice(0, 3) : null,
    actions: legalActions(state, playerId),
  };
}
