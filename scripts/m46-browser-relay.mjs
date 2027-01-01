// Test-only, private two-container relay. The application and browser still
// exercise the original loopback cookie/CORS contract. No public listener.
import assert from 'node:assert/strict';
import { lookup } from 'node:dns/promises';
import { createServer, connect } from 'node:net';
export async function startBrowserRelay(mode) {
  assert.ok(mode === 'api' || mode === 'browser');
  const addresses = await lookup('m46-api-web', { all: true, family: 4 });
  assert.equal(addresses.length, 1);
  const ip = addresses[0].address;
  assert.match(ip, /^(?:10\.|172\.(?:1[6-9]|2[0-9]|3[01])\.|192\.168\.)/);
  const sockets = new Set();
  const server = createServer((client) => {
    if (sockets.size >= 64) return client.destroy();
    const upstream = connect(
      mode === 'api' ? 3001 : 3002,
      mode === 'api' ? '127.0.0.1' : ip,
    );
    for (const [socket, other] of [
      [client, upstream],
      [upstream, client],
    ]) {
      sockets.add(socket);
      socket.setTimeout(60_000, () => socket.destroy());
      socket.on('error', () => other.destroy());
      socket.on('close', () => {
        sockets.delete(socket);
        other.destroy();
      });
    }
    client.pipe(upstream).pipe(client);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(
      mode === 'api' ? 3002 : 3001,
      mode === 'api' ? ip : '127.0.0.1',
      resolve,
    );
  });
  return async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  };
}
