import { createServer } from 'node:http';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { pinnedAddressLookup } from '../src/network-address.js';

describe('pinned address lookup', () => {
  it('connects a request to the pinned address under either lookup callback shape', async () => {
    const server = createServer((_request, response) => response.end('pinned'));
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo; // typecast: a TCP listener always reports AddressInfo.
    try {
      const lookup = pinnedAddressLookup({ address: '127.0.0.1', family: 4 });
      const get = () => new Promise<string>((resolve, reject) => {
        // The hostname never resolves; only the pinned lookup can connect it.
        const outgoing = request({ hostname: 'pinned.invalid', port, path: '/', lookup }, response => {
          let body = '';
          response.on('data', chunk => { body += String(chunk); });
          response.on('end', () => resolve(body));
        });
        outgoing.once('error', reject);
        outgoing.end();
      });
      // Node races address families by default and then asks the lookup for every address ({ all: true }).
      await expect(get()).resolves.toBe('pinned');
      const answers: unknown[] = [];
      lookup('pinned.invalid', { all: true }, (_error, addresses) => answers.push(addresses));
      lookup('pinned.invalid', {}, (_error, address, family) => answers.push([address, family]));
      expect(answers).toEqual([[{ address: '127.0.0.1', family: 4 }], ['127.0.0.1', 4]]);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  });
});
