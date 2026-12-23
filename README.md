# Dead Orbit

A hidden-role party game for 5 to 10 people in the same room, each on their own phone. Loyalists try to repair the ship. Saboteurs try to break it, or to get the Rogue AI made Engineer.

The whole game can be played on phones, with bots for empty seats.

## Run it

Needs Node 24.

```
npm install
npm start
npm test
```

The game is then on http://localhost:3000. For phones, use the network address that `npm start` prints: they must be on the same Wi-Fi, and the firewall must let Node in. Set `PORT` to use another port, or `HOST=127.0.0.1` to keep it to this computer.

## Host it

It runs as one Node process, and needs a host that lets WebSockets through. On Hostinger: a Node.js web app, framework Other, Node 24, entry file `main.js`, no build command.

Running games are saved in `data/rooms.json`, so they survive a restart. A new deployment starts with an empty folder and ends them. The file holds roles and seat keys, and must never be served.

## Code

- `engine.js`: the rules, with no input or output
- `view.js`: what each player may know; the only game data sent to a phone
- `main.js`: starts the server
- `server.js`: pages, rooms and connections (messages are listed at the top)
- `bots.js`: random players that fill empty seats
- `public/`: the phone screens; `app.js` draws them, `text.js` holds every sentence about the game

## Licence

The name, text and drawings were made for this game. The code has no open licence yet, so please ask before reusing it.

The fonts are Geist and Geist Mono, under the SIL Open Font License (`public/geist-license.txt`).
