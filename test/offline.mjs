import { Socket } from 'node:net';
import { syncBuiltinESMExports } from 'node:module';
// Inherited by CLI and journal worker subprocesses.
const preload = '--import=' + import.meta.url;
if (!process.env.NODE_OPTIONS?.includes(preload))
  process.env.NODE_OPTIONS = [process.env.NODE_OPTIONS, preload].filter(Boolean).join(' ');
Socket.prototype.connect = function () {
  throw new Error('TCP disabled in offline tests');
};
globalThis.fetch = async () => {
  throw new Error('Fetch disabled in offline tests');
};
syncBuiltinESMExports();
