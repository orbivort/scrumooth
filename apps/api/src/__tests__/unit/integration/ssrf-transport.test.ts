import { beforeEach, describe, expect, it, vi } from 'vitest';

const httpsMocks = vi.hoisted(() => ({ request: vi.fn() }));

vi.mock('node:https', () => ({ default: { request: httpsMocks.request } }));

import { sendWebhookHttp } from '../../../integration/webhooks/ssrf.js';

type LookupCallback = (
  error: null,
  address: string | Array<{ address: string; family: number }>,
  family?: number,
) => void;

type RequestOptions = {
  hostname: string;
  port: number | string;
  path: string;
  method: string;
  headers: Record<string, string>;
  lookup: (hostname: string, options: unknown, callback: LookupCallback) => void;
  agent: boolean;
  servername?: string;
};

type RequestHandlers = {
  onEnd: () => void;
  onError: (error: Error) => void;
  onTimeout: () => void;
};

let capturedOptions: RequestOptions;
let responseHandler: (res: unknown) => void;
let handlers: RequestHandlers;

describe('webhook default HTTPS transport', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    handlers = { onEnd: () => undefined, onError: () => undefined, onTimeout: () => undefined };
    httpsMocks.request.mockImplementation(
      (options: RequestOptions, callback: (res: unknown) => void) => {
        capturedOptions = options;
        responseHandler = callback;
        return {
          setTimeout: vi.fn((_ms: number, timeout: () => void) => {
            handlers.onTimeout = timeout;
          }),
          on: vi.fn((event: string, listener: (error: Error) => void) => {
            if (event === 'error') handlers.onError = listener;
          }),
          destroy: vi.fn((error?: Error) => {
            if (error) handlers.onError(error);
          }),
          end: vi.fn(() => handlers.onEnd()),
        };
      },
    );
  });

  const options = {
    rawUrl: 'https://hooks.example.com/hook?a=1',
    allowedHosts: ['hooks.example.com'],
    body: '{"hello":"world"}',
    headers: { 'X-Scrumooth-Signature': 'v1=abc' },
    timeoutMs: 2500,
  };

  const resolver = async () => [{ address: '93.184.216.34', family: 4 }];

  it('pins DNS lookup to the validated address and returns the response status', async () => {
    handlers.onEnd = () => {
      capturedOptions.lookup(capturedOptions.hostname, { all: true }, (_error, addresses) => {
        expect(addresses).toEqual([{ address: '93.184.216.34', family: 4 }]);
        responseHandler({ statusCode: 202, destroy: vi.fn() });
      });
    };

    const result = await sendWebhookHttp(
      {
        ...options,
      },
      { resolver },
    );
    expect(result).toEqual({ statusCode: 202 });
    expect(capturedOptions.servername).toBe('hooks.example.com');
    expect(capturedOptions.method).toBe('POST');
    expect(capturedOptions.path).toBe('/hook?a=1');
    expect(capturedOptions.port).toBe(443);
    expect(capturedOptions.agent).toBe(false);
    expect(capturedOptions.headers['Content-Length']).toBe('17');
    expect(capturedOptions.headers['X-Scrumooth-Signature']).toBe('v1=abc');
  });

  it('defaults missing status codes to zero and handles single-address lookup callbacks', async () => {
    handlers.onEnd = () => {
      capturedOptions.lookup(capturedOptions.hostname, (_error, address, family) => {
        expect(address).toBe('93.184.216.34');
        expect(family).toBe(4);
        responseHandler({ statusCode: undefined, destroy: vi.fn() });
      });
    };

    const result = await sendWebhookHttp(
      {
        ...options,
        rawUrl: 'https://93.184.216.34/hook',
        allowedHosts: ['93.184.216.34'],
      },
      { resolver },
    );
    expect(result).toEqual({ statusCode: 0 });
    expect(capturedOptions.servername).toBeUndefined();
  });

  it('rejects when the request times out or emits an error', async () => {
    handlers.onEnd = () => {
      handlers.onTimeout();
    };
    await expect(
      sendWebhookHttp(
        {
          ...options,
        },
        { resolver },
      ),
    ).rejects.toThrow('Webhook delivery timed out');

    handlers.onEnd = () => {
      handlers.onError(new Error('ECONNRESET'));
    };
    await expect(
      sendWebhookHttp(
        {
          ...options,
        },
        { resolver },
      ),
    ).rejects.toThrow('ECONNRESET');
  });
});
