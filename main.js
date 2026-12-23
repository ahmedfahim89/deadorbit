// Starts the game. A file of its own, because some hosts load it from their own launcher.
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { startServer } from './server.js';

const { port } = await startServer({ port: Number(process.env.PORT) || 3000, host: process.env.HOST, saveTo: join(import.meta.dirname, 'data', 'rooms.json') });
console.log(`Dead Orbit is on http://localhost:${port}`);
if (!process.env.HOST) {
  const addresses = Object.values(networkInterfaces()).flat().filter((a) => a.family === 'IPv4' && !a.internal);
  for (const { address } of addresses) console.log(`For phones on the same network: http://${address}:${port}`);
}
