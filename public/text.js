// Every sentence that depends on the game. No page access, so it can be tested on its own.

export const plural = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`;

const TEAMS = { loyalist: 'Loyalist', saboteur: 'Saboteur' };

/**
 * What a player reads under the cover. Every role gets a goal and two lines, so none stands out by length.
 * Players I inspected follow; everyone saw that happen, so those extra lines give nothing away.
 */
export function roleText(game, me) {
  const text = ownRole(game, me);
  const inspected = game.players.filter((p) => p.team).map((p) => `You inspected ${p.name}: ${TEAMS[p.team]}`);
  return { ...text, facts: [...text.facts, ...inspected] };
}

/** The result of an inspection. Both answers have the same shape, for the same reason. */
export function inspectionText(game, you) {
  const { target } = game.log.findLast((entry) => entry.type === 'investigate' && entry.captain === you);
  const { name, team } = game.players.find((p) => p.id === target);
  return { name, heading: `${name} is a ${TEAMS[team]}`, note: 'The Rogue AI also shows as a Saboteur. You can tell the others the truth, or not.' };
}

function ownRole(game, me) {
  const named = (role) => game.players.filter((p) => p.id !== me.id && p.role === role).map((p) => p.name);
  const small = game.players.length <= 6;
  if (me.role === 'loyalist') {
    return {
      heading: 'You are a Loyalist',
      goal: 'Pass five Repair directives, or send the Rogue AI out of the airlock.',
      facts: ['You don’t know anyone’s role', 'Saboteurs lie, so compare what people say with how they vote'],
    };
  }
  if (me.role === 'saboteur') {
    const [ai] = named('ai');
    const others = named('saboteur');
    return {
      heading: 'You are a Saboteur',
      goal: 'Pass six Sabotage directives, or get the Rogue AI made Engineer once three have passed.',
      facts: [small ? `${ai} is the Rogue AI, and knows you` : `${ai} is the Rogue AI, but doesn’t know you`, others.length ? `Also with you: ${others.join(' and ')}` : 'There are no other Saboteurs'],
    };
  }
  return {
    heading: 'You are the Rogue AI',
    goal: 'Act loyal. Get made Engineer once three Sabotage directives have passed, or help pass six.',
    facts: small
      ? [`${named('saboteur')[0]} is your Saboteur, and knows you`, 'You lose if you go out of the airlock']
      : ['The Saboteurs know you, but you don’t know them', 'You lose if you go out of the airlock'],
  };
}

export function driftText(drift) {
  return ['Three failed votes in a row and the ship acts alone.', 'Two more failed votes and the ship acts alone.', 'One more failed vote and the ship acts alone.'][drift];
}

const DIRECTIVE = { repair: 'a Repair', sabotage: 'a Sabotage' };

/** What happened since the last vote, that vote included. */
export function news(log, nameOf) {
  const from = log.findLastIndex((entry) => entry.type === 'vote');
  return log.slice(Math.max(from, 0)).map((entry) => {
    const captain = nameOf(entry.captain);
    const engineer = nameOf(entry.engineer);
    const target = nameOf(entry.target);
    switch (entry.type) {
      case 'vote': {
        const yes = Object.values(entry.votes).filter(Boolean).length;
        const no = Object.keys(entry.votes).length - yes;
        if (yes === no) return `The vote on ${captain} and ${engineer} tied at ${yes}, so it failed.`;
        return entry.elected ? `${captain} and ${engineer} approved, ${yes} to ${no}.` : `${captain} and ${engineer} rejected, ${no} to ${yes}.`;
      }
      case 'enact': return entry.chaos ? `The ship acted alone and passed ${DIRECTIVE[entry.card]}.` : `They passed ${DIRECTIVE[entry.card]}.`;
      case 'vetoAsked': return `${engineer} asked to scrap both directives.`;
      case 'vetoReply': return entry.agreed ? `${captain} agreed. Both are gone.` : `${captain} refused.`;
      case 'peek': return `${captain} looked at the next three directives.`;
      case 'investigate': return `${captain} inspected ${target}.`;
      case 'special': return `${captain} named ${target} as the next Captain.`;
      case 'airlock': return entry.wasAi ? `${captain} sent ${target} out of the airlock.` : `${captain} sent ${target} out of the airlock. ${target} was not the Rogue AI.`;
      default: return '';
    }
  });
}

export function winText(game, nameOf) {
  const ai = game.players.find((p) => p.role === 'ai').name;
  return {
    heading: game.winner === 'loyalist' ? 'Loyalists win' : 'Saboteurs win',
    reason: {
      repairs: 'Five repairs. The ship holds its orbit.',
      sabotages: 'Six sabotages. The ship is lost.',
      aiAirlocked: `${nameOf(game.log.at(-1).captain)} sent ${ai}, the Rogue AI, out of the airlock.`,
      aiEngineer: `${ai}, the Rogue AI, was made Engineer.`,
    }[game.winReason],
  };
}

/** The heading for a player who has nothing to do right now. */
export function waitingText(game, nameOf) {
  const captain = nameOf(game.captain);
  switch (game.phase) {
    case 'nominate': return `${captain} is choosing an Engineer`;
    case 'vote': {
      const names = game.waitingFor.map(nameOf);
      return names.length <= 2 ? `Waiting for ${names.join(' and ')} to vote` : `Waiting for ${names.length} votes`;
    }
    case 'discard': return `${captain} is discarding one of three directives`;
    case 'enact': return `${nameOf(game.engineer)} is choosing between two directives`;
    case 'vetoReply': return `${captain} is deciding whether to scrap both directives`;
    case 'peek': return `${captain} is looking at the next three directives`;
    case 'investigate': return `${captain} is choosing someone to inspect`;
    case 'investigateResult': return `${captain} is reading what the inspection shows`;
    case 'special': return `${captain} is naming the next Captain`;
    case 'airlock': return `${captain} is choosing who goes out of the airlock`;
    default: return '';
  }
}
