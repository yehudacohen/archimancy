// Run directly by a runtime under test (for example Bun): open the protocol gateway in front of a
// stand-in engine endpoint, connect one client through it, then close and report how long it took.
import { WebSocketServer } from 'ws';
import { openCdpGateway } from '../../src/protocol-gateway.js';

const engine = new WebSocketServer({ host: '127.0.0.1', port: 0 });
await new Promise<void>(resolve => engine.once('listening', () => resolve()));
engine.on('connection', socket => socket.on('message', data => {
  // typecast: the test client sends only { id } frames.
  const { id } = JSON.parse(String(data)) as { id: number };
  socket.send(JSON.stringify({ id, result: {} }));
}));
const address = engine.address();
if (!address || typeof address === 'string') throw new Error('The stand-in engine did not bind.');
const gateway = await openCdpGateway(new URL(`ws://127.0.0.1:${address.port}/devtools/browser/fixture`), Date.now() + 30_000, 'automation');
const client = await gateway.useEndpoint(endpoint => new WebSocket(endpoint));
await new Promise<void>((resolve, reject) => { client.onopen = () => resolve(); client.onerror = () => reject(new Error('client failed')); });
const reply = new Promise<void>(resolve => { client.onmessage = () => resolve(); });
client.send(JSON.stringify({ id: 1, method: 'Browser.getVersion' }));
await reply;
const started = performance.now();
await gateway.close();
console.log(JSON.stringify({ closed: true, milliseconds: Math.round(performance.now() - started) }));
engine.close();
process.exit(0);
