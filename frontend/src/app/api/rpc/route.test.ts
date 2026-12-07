import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { POST } from './route';

const ORIGINAL_FETCH = globalThis.fetch;
const ENV_KEYS = ['QUICKNODE_RPC_URL', 'RPC_HEADERS'] as const;
const ORIGINAL_ENV = new Map(ENV_KEYS.map((key) => [key, process.env[key]]));

// A provider URL that carries its credential in the path, which Fetch accepts.
const UPSTREAM_URL = 'https://rpc.example.test/path-key-sentinel-0a4f';
// JSON-RPC bodies whose whitespace and key order a parse and reserialization would change, so a
// byte comparison shows a route that rewrites them.
const RPC_BODY = '{ "params": [],\n  "method": "eth_blockNumber", "id": 7, "jsonrpc": "2.0" }\n';
const UPSTREAM_BODY = '{ "result": "0x10",\n  "id": 7, "jsonrpc": "2.0" }\n';

// Returns the bytes of `body` as an array, for an exact comparison.
async function bytes(body: BodyInit | null | undefined): Promise<number[]> {
  return [...new Uint8Array(await new Response(body).arrayBuffer())];
}

type Outbound = { url: string; init: RequestInit | undefined };
let outbound: Outbound[];

// Replace fetch with a recorder that answers with `respond`.
function mockUpstream(respond: () => Promise<Response>): void {
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      outbound.push({ url: String(input), init });
      return respond();
    },
    { preconnect: ORIGINAL_FETCH.preconnect },
  );
}

function unsetEnv(key: string): void {
  delete process.env[key];
}

function rpcRequest(contentType: string | null, body = RPC_BODY): Request {
  return new Request('http://localhost/api/rpc', {
    method: 'POST',
    headers: contentType ? { 'content-type': contentType } : {},
    body,
  });
}

beforeEach(() => {
  outbound = [];
  process.env.QUICKNODE_RPC_URL = UPSTREAM_URL;
  process.env.RPC_HEADERS = '["x-api-key: key-sentinel-51c0", "x-team: seatbelt"]';
  mockUpstream(async () => new Response('unexpected', { status: 599 }));
});

afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
  for (const key of ENV_KEYS) {
    const value = ORIGINAL_ENV.get(key);
    if (value === undefined) unsetEnv(key);
    else process.env[key] = value;
  }
});

describe('POST /api/rpc', () => {
  it('forwards the body unchanged with the configured headers and returns the upstream answer', async () => {
    mockUpstream(
      async () =>
        new Response(UPSTREAM_BODY, {
          status: 207,
          headers: { 'content-type': 'application/json', 'x-upstream-secret': 'internal' },
        }),
    );

    const response = await POST(rpcRequest('application/json'));

    expect(outbound).toHaveLength(1);
    expect(outbound[0].url).toBe(UPSTREAM_URL);
    expect(outbound[0].init?.method).toBe('POST');
    expect(await bytes(outbound[0].init?.body)).toEqual(await bytes(RPC_BODY));
    const sent = new Headers(outbound[0].init?.headers);
    expect(sent.get('content-type')).toBe('application/json');
    expect(sent.get('x-api-key')).toBe('key-sentinel-51c0');
    expect(sent.get('x-team')).toBe('seatbelt');
    expect(response.status).toBe(207);
    expect(await bytes(response.body)).toEqual(await bytes(UPSTREAM_BODY));
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(response.headers.get('x-upstream-secret')).toBeNull();
  });

  for (const [label, value] of [
    ['unset', undefined],
    ['blank', '  '],
  ] as const) {
    it(`answers 503 without an outbound request when QUICKNODE_RPC_URL is ${label}`, async () => {
      if (value === undefined) unsetEnv('QUICKNODE_RPC_URL');
      else process.env.QUICKNODE_RPC_URL = value;

      const response = await POST(rpcRequest('application/json'));

      expect(response.status).toBe(503);
      expect(outbound).toHaveLength(0);
    });
  }

  it('answers 415 without an outbound request when the content type is not application/json', async () => {
    const response = await POST(rpcRequest('text/plain'));

    expect(response.status).toBe(415);
    expect(outbound).toHaveLength(0);
  });

  it('answers 500 naming RPC_HEADERS, without its value or an outbound request, when RPC_HEADERS is malformed', async () => {
    process.env.RPC_HEADERS = '["x-api-key key-sentinel-51c0"]';

    const response = await POST(rpcRequest('application/json'));

    expect(response.status).toBe(500);
    const body = await response.text();
    expect(body).toContain('RPC_HEADERS');
    expect(body).not.toContain('key-sentinel-51c0');
    expect(outbound).toHaveLength(0);
  });

  it('answers 502 without the upstream URL when the upstream fetch throws', async () => {
    mockUpstream(async () => {
      throw new TypeError(`fetch failed for ${UPSTREAM_URL}`);
    });

    const response = await POST(rpcRequest('application/json'));

    expect(response.status).toBe(502);
    const body = await response.text();
    expect(body).not.toContain('rpc.example.test');
    expect(body).not.toContain('path-key-sentinel-0a4f');
  });

  it('returns an upstream 204 as 204 with no body', async () => {
    // The 204 is an injected status, not a capture of a provider's answer.
    mockUpstream(async () => new Response(null, { status: 204 }));

    const response = await POST(rpcRequest('application/json'));

    expect(response.status).toBe(204);
    expect(response.body).toBeNull();
  });

  for (const spelling of ['Content-Type', 'content-type']) {
    // The configured value differs from the default, so a send that replaced it would show.
    it(`sends the configured content type when RPC_HEADERS names ${spelling}`, async () => {
      process.env.RPC_HEADERS = JSON.stringify([
        `${spelling}: application/json; charset=utf-8`,
        'x-api-key: key-sentinel-51c0',
      ]);
      mockUpstream(async () => Response.json({ jsonrpc: '2.0', id: 7, result: '0x10' }));

      await POST(rpcRequest('application/json'));

      expect(outbound).toHaveLength(1);
      const sent = new Headers(outbound[0].init?.headers);
      expect(sent.get('content-type')).toBe('application/json; charset=utf-8');
      expect(sent.get('x-api-key')).toBe('key-sentinel-51c0');
    });
  }

  it('answers an upstream redirect with 502, without following it or passing on its body', async () => {
    // Serve the provider and the redirect target on two local origins, with the real fetch.
    globalThis.fetch = ORIGINAL_FETCH;
    const reached: (string | null)[] = [];
    const target = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(request) {
        reached.push(request.headers.get('x-api-key'));
        return Response.json({ jsonrpc: '2.0', id: 7, result: '0x10' });
      },
    });
    const provider = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      // Quote the provider's URL in the body, as a server's default redirect page does.
      fetch: (request) =>
        new Response(`<a href="${request.url}/">Moved</a>`, {
          status: 307,
          headers: { location: `${target.url}rpc`, 'content-type': 'text/html' },
        }),
    });
    process.env.QUICKNODE_RPC_URL = `${provider.url}rpc`;
    try {
      const response = await POST(rpcRequest('application/json'));

      expect(response.status).toBe(502);
      expect(response.headers.get('location')).toBeNull();
      expect(await response.text()).not.toContain(provider.url.host);
      expect(reached).toEqual([]);
    } finally {
      provider.stop(true);
      target.stop(true);
    }
  });
});
