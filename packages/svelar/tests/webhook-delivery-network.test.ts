import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertWebhookUrl, postWebhook } from '../src/webhooks/Delivery.js';
import { Webhooks } from '../src/webhooks/index.js';

describe('outgoing webhook network boundary', () => {
  let server: Server;
  let port: number;
  let hits: string[];
  beforeEach(async () => {
    hits = [];
    server = createServer((request, response) => {
      hits.push(request.url!);
      if (request.url === '/redirect') { response.writeHead(302, { location: '/internal' }); response.end(); }
      else if (request.url === '/large') response.end(Buffer.alloc(1024 * 1024, 'x'));
      else if (request.url !== '/hang') response.end('ok');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    Webhooks.configure({ driver: 'memory', allowPrivateNetwork: false });
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const post = (url: string, allowPrivateNetwork = false, timeout = 2000) => postWebhook(url, { headers: {}, body: '{}', timeout, allowPrivateNetwork });

  it.each(['http://127.0.0.1', 'http://2130706433', 'http://0x7f.1', 'http://[::1]', 'http://[::ffff:127.0.0.1]', 'http://[64:ff9b::7f00:1]',
    'http://169.254.169.254', 'http://10.1.2.3', 'http://172.16.0.1', 'http://192.168.1.1', 'http://100.64.0.1', 'http://0.0.0.0', 'http://[fd00::1]', 'http://[fe80::1]',
  ])('refuses the literal address %s', async (url) => {
    expect(() => assertWebhookUrl(url)).toThrow('private network');
    await expect(Webhooks.register({ url, events: ['*'], active: true })).rejects.toThrow('private network');
  });
  it.each(['file:///etc/passwd', 'ftp://example.com', 'not a url'])('refuses %s', (url) => { expect(() => assertWebhookUrl(url)).toThrow(); });
  it('accepts public addresses', () => { expect(assertWebhookUrl('https://8.8.8.8/hook').hostname).toBe('8.8.8.8'); });

  it('checks the address used by the connection, not only the hostname', async () => {
    await expect(post(`http://localhost:${port}/internal`)).rejects.toThrow('private network');
    expect(hits).toEqual([]);
  });
  it('delivers to private addresses only when enabled, without following redirects', async () => {
    expect(await post(`http://127.0.0.1:${port}/hook`, true)).toEqual({ status: 200, body: 'ok' });
    expect((await post(`http://127.0.0.1:${port}/redirect`, true)).status).toBe(302);
    expect(hits).toEqual(['/hook', '/redirect']);
  });
  it('bounds the stored response and the request time', async () => {
    expect((await post(`http://127.0.0.1:${port}/large`, true)).body).toHaveLength(64 * 1024);
    await expect(post(`http://127.0.0.1:${port}/hang`, true, 100)).rejects.toThrow();
  });
  it('delivers a user-scoped event only to endpoints of that user', async () => {
    Webhooks.configure({ driver: 'memory', allowPrivateNetwork: true });
    const event = 'scoped.' + port;
    for (const userId of [1, 2]) await Webhooks.register({ userId, url: `http://127.0.0.1:${port}/user-${userId}`, events: [event], active: true });
    await Webhooks.dispatch(event, {}, { userId: 1 });
    expect(hits).toEqual(['/user-1']);
    await expect(Webhooks.dispatch(event, {}, { userId: undefined })).rejects.toThrow('userId');
  });
});
