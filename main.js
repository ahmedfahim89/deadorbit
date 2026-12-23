// Starts the game. A file of its own, because some hosts load it from their own launcher. They may use
// require(), which refuses a file with a top-level await.
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { startServer } from './server.js';

const saveTo = join(import.meta.dirname, 'data', 'rooms.json');
startServer({ port: Number(process.env.PORT) || 3000, host: process.env.HOST, saveTo }).then(({ port }) => {
  console.log(`Dead Orbit is on http://localhost:${port}`);
  if (process.env.HOST) return;
  const addresses = Object.values(networkInterfaces()).flat().filter((a) => a.family === 'IPv4' && !a.internal);
  for (const { address } of addresses) console.log(`For phones on the same network: http://${address}:${port}`);
});
