import { lookup as dnsLookup } from 'node:dns';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

const RESPONSE_LIMIT = 64 * 1024;

const internal = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) internal.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of [
  // Includes NAT64 and 6to4, which can carry an internal IPv4 address.
  ['::', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
] as const) internal.addSubnet(network, prefix, 'ipv6');

function assertPublicAddress(address: string): void {
  if (internal.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4')) {
    throw new Error('Webhook endpoint resolves to a private network address. Set allowPrivateNetwork to deliver to internal services.');
  }
}

export function assertWebhookUrl(value: string, allowPrivateNetwork = false): URL {
  const url = new URL(value);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new TypeError('Webhook endpoints must use http or https.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  // Node skips DNS lookup for literal addresses, so check them here.
  if (!allowPrivateNetwork && isIP(host)) assertPublicAddress(host);
  return url;
}

// Checks the addresses the socket will actually use. A separate check before the request would
// let a hostname resolve to a public address first and an internal one on connect.
const publicLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, '', 0);
    try { for (const { address } of addresses) assertPublicAddress(address); }
    catch (blocked) { return callback(blocked as NodeJS.ErrnoException, '', 0); }
    if (options.all) return (callback as (error: null, addresses: unknown) => void)(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
};

/** POST without following redirects, which could point to an internal address. */
export function postWebhook(target: string, options: {
  headers: Record<string, string>; body: string; timeout: number; allowPrivateNetwork?: boolean;
}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const url = assertWebhookUrl(target, options.allowPrivateNetwork);
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const request = send(url, {
      method: 'POST',
      headers: { ...options.headers, 'Content-Length': Buffer.byteLength(options.body) },
      signal: AbortSignal.timeout(options.timeout),
      ...(options.allowPrivateNetwork ? {} : { lookup: publicLookup }),
    }, (response) => {
      const chunks: Buffer[] = [];
      let size = 0;
      const finish = () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).subarray(0, RESPONSE_LIMIT).toString('utf8') });
      response.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
        size += chunk.length;
        if (size >= RESPONSE_LIMIT) { finish(); response.destroy(); }
      });
      response.on('end', finish);
      response.on('error', reject);
    });
    request.on('error', reject);
    request.end(options.body);
  });
}
