import dns from 'node:dns';
import https from 'node:https';
import net from 'node:net';

const blocked = new net.BlockList();
const blockV4: Array<[string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];
const blockV6: Array<[string, number]> = [
  ['::', 128],
  ['::1', 128],
  ['::', 96],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001::', 32],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
];
for (const [address, prefix] of blockV4) blocked.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of blockV6) blocked.addSubnet(address, prefix, 'ipv6');

export class WebhookDestinationError extends Error {}

const mappedIpv4 = (address: string): string | null => {
  const lower = address.toLowerCase();
  if (!lower.startsWith('::ffff:')) return null;
  const tail = lower.slice('::ffff:'.length);
  if (net.isIP(tail) === 4) return tail;
  const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
  if (!hex) return null;
  const [, highText, lowText] = hex;
  if (!highText || !lowText) return null;
  const high = parseInt(highText, 16);
  const low = parseInt(lowText, 16);
  return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
};

export const isPublicAddress = (address: string): boolean => {
  const family = net.isIP(address);
  if (family === 4) return !blocked.check(address, 'ipv4');
  if (family === 6) {
    const embedded = mappedIpv4(address);
    if (embedded) return isPublicAddress(embedded);
    return !blocked.check(address, 'ipv6');
  }
  return false;
};

const parseAllowlistEntry = (entry: string): { host: string; port: string } | null => {
  try {
    const url = new URL(`https://${entry}`);
    if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
    return { host: url.hostname.toLowerCase(), port: url.port || '443' };
  } catch {
    return null;
  }
};

export const validateWebhookPolicy = (
  url: URL,
  allowedHosts: string[],
): { host: string; port: string } => {
  if (url.protocol !== 'https:') throw new WebhookDestinationError('Webhook URL must use HTTPS');
  if (url.username || url.password || url.hash) {
    throw new WebhookDestinationError('Webhook URL must not contain credentials or a fragment');
  }
  const port = url.port || '443';
  const host = url.hostname.toLowerCase();
  const allowed = allowedHosts.some((entry) => {
    const parsed = parseAllowlistEntry(entry);
    return parsed?.host === host && parsed.port === port;
  });
  if (!allowed) throw new WebhookDestinationError('Webhook host is not allowlisted');
  return { host, port };
};

export interface ResolvedAddress {
  address: string;
  family: number;
}

export type Resolver = (hostname: string) => Promise<ResolvedAddress[]>;

const defaultResolver: Resolver = async (hostname) =>
  dns.promises.lookup(hostname, { all: true, verbatim: true });

export const resolveWebhookDestination = async (
  rawUrl: string,
  allowedHosts: string[],
  resolver: Resolver = defaultResolver,
): Promise<{ url: URL; address: string; family: number }> => {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new WebhookDestinationError('Invalid webhook URL');
  }
  validateWebhookPolicy(url, allowedHosts);
  const addresses = await resolver(url.hostname);
  const first = addresses[0];
  if (!first) throw new WebhookDestinationError('Webhook host did not resolve');
  if (addresses.some((entry) => !isPublicAddress(entry.address))) {
    throw new WebhookDestinationError('Webhook host resolves to a blocked address');
  }
  return { url, address: first.address, family: first.family };
};

export interface WebhookHttpTransport {
  send(options: {
    url: URL;
    address: string;
    family: number;
    body: string;
    headers: Record<string, string>;
    timeoutMs: number;
  }): Promise<{ statusCode: number }>;
}

const defaultTransport: WebhookHttpTransport = {
  send: ({ url, address, family, body, headers, timeoutMs }) =>
    new Promise((resolve, reject) => {
      const lookup = ((_hostname: string, options: unknown, callback: unknown) => {
        const cb =
          typeof options === 'function'
            ? options
            : (callback as (
                error: null,
                address: string | ResolvedAddress[],
                family?: number,
              ) => void);
        const opts = typeof options === 'object' && options ? (options as { all?: boolean }) : {};
        if (opts.all) {
          (cb as (error: null, addresses: ResolvedAddress[]) => void)(null, [{ address, family }]);
          return;
        }
        (cb as (error: null, address: string, family: number) => void)(null, address, family);
      }) as unknown as net.LookupFunction;
      const req = https.request(
        {
          protocol: 'https:',
          hostname: url.hostname,
          port: url.port || 443,
          path: `${url.pathname}${url.search}`,
          method: 'POST',
          headers: { ...headers, 'Content-Length': Buffer.byteLength(body).toString() },
          lookup,
          agent: false,
          servername: net.isIP(url.hostname) ? undefined : url.hostname,
        },
        (res) => {
          const statusCode = res.statusCode ?? 0;
          res.destroy();
          resolve({ statusCode });
        },
      );
      req.setTimeout(timeoutMs, () => req.destroy(new Error('Webhook delivery timed out')));
      req.on('error', reject);
      req.end(body);
    }),
};

export const sendWebhookHttp = (
  options: {
    rawUrl: string;
    allowedHosts: string[];
    body: string;
    headers: Record<string, string>;
    timeoutMs: number;
  },
  deps: { resolver?: Resolver; transport?: WebhookHttpTransport } = {},
): Promise<{ statusCode: number }> =>
  resolveWebhookDestination(options.rawUrl, options.allowedHosts, deps.resolver).then(
    ({ url, address, family }) =>
      (deps.transport ?? defaultTransport).send({
        url,
        address,
        family,
        body: options.body,
        headers: options.headers,
        timeoutMs: options.timeoutMs,
      }),
  );
