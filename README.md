# Dead Orbit

A hidden-role party game for 5 to 10 people in the same room, each on their own phone. Loyalists try to repair the ship. Saboteurs try to break it, or to get the Rogue AI made Engineer.

Work in progress: you can join a room and play a full game on a phone. Until the next step, the Captain's powers and the answer to a veto are picked at random by the server.

## Run it

Needs Node 24.

```
npm install
npm start
npm test
```

The game is then on http://localhost:3000. Set `PORT` to use another port, or `HOST=127.0.0.1` to keep it to this computer.

## Code

- `engine.js`: the rules, with no input or output
- `view.js`: what each player may know; the only game data sent to a phone
- `server.js`: pages, rooms and connections (messages are listed at the top)
- `bots.js`: random players that fill empty seats
- `public/`: the phone screens; `app.js` draws them, `text.js` holds every sentence about the game

The fonts are Geist and Geist Mono, under the SIL Open Font License (`public/geist-license.txt`).
