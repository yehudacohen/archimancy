// typecast-file-boundary: The rendered hook capture has fixed fixture input and output types.
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createApplicationRuntimeOperation, type ApplicationMutationState } from '@archimancy/client';
import { ArchimancyProvider } from '@archimancy/react';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { expect, it } from 'vitest';

it('sends rendered runtime mutation identities through real HTTP without command submission', async () => {
  const seen: string[] = [];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const input = JSON.parse(body).input;
    seen.push(request.url ?? '');
    if (request.headers['idempotency-key'] !== input.id) {
      response.writeHead(409); response.end('identity mismatch'); return;
    }
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ protocol: 'archimancy.runtime/v1alpha1', operation: 'test.create', result: { id: input.id } }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test listener');
    const operation = createApplicationRuntimeOperation<{ id: string }, { id: string }>({ apiVersion: 'archimancy.operation/v1alpha1', kind: 'applicationOperation', id: 'test.create', model: 'test', name: 'create', operation: 'custom', transport: 'runtime' });
    let mutation: ApplicationMutationState<{ id: string }, { id: string }> | undefined;
    function Form() {
      mutation = operation.useMutation({ idempotencyKey: input => input.id });
      return createElement('div', undefined, mutation.durableResult);
    }
    expect(renderToString(createElement(ArchimancyProvider, { baseUrl: `http://127.0.0.1:${address.port}` }, createElement(Form)))).toContain('unknown');
    if (!mutation) throw new Error('Missing rendered mutation');
    await expect(mutation({ id: 'first' })).resolves.toEqual({ id: 'first' });
    await expect(mutation({ id: 'first' })).resolves.toEqual({ id: 'first' });
    await expect(mutation({ id: 'second' })).resolves.toEqual({ id: 'second' });
    expect(seen).toEqual(['/runtime?operation=test.create', '/runtime?operation=test.create', '/runtime?operation=test.create']);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
