import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { rpcHeaders, rpcUrl } from '../utils/clients/rpc-provider';

const REPO_ROOT = path.join(import.meta.dir, '..');

// Allow for the subprocesses below, which load the CLI's modules and wait out an HTTP 429 retry.
setDefaultTimeout(30_000);

const TEMPLATE = 'https://gateway.example/rpc/{chainId}';

// Calls `fn` and returns the message of the error it throws.
function errorMessage(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
    return (error as Error).message;
  }
  throw new Error('expected an error');
}

describe('rpcUrl gives each chain its RPC URL', () => {
  test("a chain's own *_RPC_URL", () => {
    expect(rpcUrl(8453, { BASE_RPC_URL: ' https://base.example ' })).toBe('https://base.example');
  });

  test('RPC_URL_TEMPLATE with the chain ID in place of {chainId}', () => {
    expect(rpcUrl(8453, { RPC_URL_TEMPLATE: TEMPLATE })).toBe('https://gateway.example/rpc/8453');
  });

  test("a chain's own *_RPC_URL wins over RPC_URL_TEMPLATE", () => {
    expect(rpcUrl(8453, { RPC_URL_TEMPLATE: TEMPLATE, BASE_RPC_URL: 'https://base.example' })).toBe(
      'https://base.example',
    );
  });

  test('neither gives no URL', () => {
    expect(rpcUrl(8453, {})).toBe('');
  });

  // Each template carries a sentinel, so an error message that echoes the template shows it.
  const malformed = {
    'a template without {chainId}': 'https://sentinel-5e0a.example/rpc',
    'a template that is not a URL': 'sentinel-5e0a/{chainId}',
    'a template that is not http or https': 'wss://sentinel-5e0a.example/{chainId}',
  };
  for (const [shape, template] of Object.entries(malformed)) {
    test(`${shape} throws an error naming RPC_URL_TEMPLATE without its value`, () => {
      const message = errorMessage(() => rpcUrl(8453, { RPC_URL_TEMPLATE: template }));
      expect(message).toContain('RPC_URL_TEMPLATE');
      expect(message).not.toContain('sentinel-5e0a');
    });
  }
});

describe('rpcHeaders parses RPC_HEADERS for the origin of RPC_URL_TEMPLATE', () => {
  // Returns the headers RPC_HEADERS `value` configures alongside TEMPLATE.
  function parse(value: string) {
    return rpcHeaders({ RPC_URL_TEMPLATE: TEMPLATE, RPC_HEADERS: value });
  }

  test('one entry', () => {
    expect(parse('["x-api-key: abc"]')).toEqual({
      origin: 'https://gateway.example',
      headers: { 'x-api-key': 'abc' },
    });
  });

  test('two entries', () => {
    expect(parse('["x-api-key: abc", "x-team: seatbelt"]')?.headers).toEqual({
      'x-api-key': 'abc',
      'x-team': 'seatbelt',
    });
  });

  test('a value containing a colon keeps everything after the first colon', () => {
    expect(parse('["authorization: Basic a:b:c"]')?.headers).toEqual({
      authorization: 'Basic a:b:c',
    });
  });

  test('whitespace around name and value is trimmed', () => {
    expect(parse('["  x-api-key \\t:   abc  "]')?.headers).toEqual({ 'x-api-key': 'abc' });
  });

  test('unset gives no headers, with or without RPC_URL_TEMPLATE', () => {
    expect(rpcHeaders({ RPC_URL_TEMPLATE: TEMPLATE })).toBeUndefined();
    expect(rpcHeaders({})).toBeUndefined();
  });

  test('empty string gives no headers', () => {
    expect(parse('')).toBeUndefined();
  });

  test('RPC_HEADERS without RPC_URL_TEMPLATE throws an error naming both, without the value', () => {
    const message = errorMessage(() => rpcHeaders({ RPC_HEADERS: '["x-api-key: sentinel-4b1d"]' }));
    expect(message).toContain('RPC_HEADERS');
    expect(message).toContain('RPC_URL_TEMPLATE');
    expect(message).not.toContain('sentinel-4b1d');
  });

  // Each input carries a sentinel, so an error message that echoes the input shows it.
  const malformed = {
    'not JSON': 'x-api-key: sentinel-4b1d',
    'JSON that is not an array': '{"x-api-key": "sentinel-4b1d"}',
    'a non-string entry': '["x-api-key: sentinel-4b1d", 42]',
    'an entry with no colon': '["x-api-key sentinel-4b1d"]',
    'an empty name': '["  : sentinel-4b1d"]',
    // Fetch refuses these two after parsing, so the parser must refuse them first.
    'a name that is not an HTTP header name': '["x api key: sentinel-4b1d"]',
    'a value with a line break': '["x-api-key: sentinel-4b1d\\nx-other: 1"]',
  };
  for (const [shape, value] of Object.entries(malformed)) {
    test(`${shape} throws an error naming RPC_HEADERS without the input`, () => {
      const message = errorMessage(() => parse(value));
      expect(message).toContain('RPC_HEADERS');
      expect(message).not.toContain('sentinel-4b1d');
    });
  }
});

type RecordedRequest = {
  method: string;
  params: unknown[];
  headers: Headers;
  headerNames: string[];
};

// Each subprocess sends its requests to its own path on one local JSON-RPC server, which records them.
// A path under /redirect/ answers HTTP 307 to the same path on `elsewhere`, a server of another
// origin, which records each request it receives.
const recorded = new Map<string, RecordedRequest[]>();
const rateLimited = new Set<string>();
const reachedElsewhere: { path: string; apiKey: string | null }[] = [];
let server: ReturnType<typeof Bun.serve>;
let elsewhere: ReturnType<typeof Bun.serve>;

// The last block of the eth_getLogs range the CLI requests, a range of 25,001 blocks from block 0.
const LAST_BLOCK = 25_000;

beforeAll(() => {
  elsewhere = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      reachedElsewhere.push({
        path: new URL(request.url).pathname,
        apiKey: request.headers.get('x-api-key'),
      });
      const { id } = (await request.json()) as { id: number };
      return Response.json({ jsonrpc: '2.0', id, result: '0x1' });
    },
  });
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      const run = new URL(request.url).pathname;
      const { id, method, params } = (await request.json()) as {
        id: number;
        method: string;
        params: unknown[];
      };
      const headerNames: string[] = [];
      request.headers.forEach((_, name) => headerNames.push(name));
      recorded.set(run, [
        ...(recorded.get(run) ?? []),
        { method, params, headers: request.headers, headerNames: headerNames.sort() },
      ]);
      if (run.startsWith('/redirect/')) {
        return new Response(null, {
          status: 307,
          headers: { location: `${elsewhere.url}${run.slice(1)}` },
        });
      }
      // Inject HTTP 429 for the first eth_gasPrice of each run, so simulationRpc retries it. The
      // status is injected, not a capture of a provider's rate-limit answer.
      if (method === 'eth_gasPrice' && !rateLimited.has(run)) {
        rateLimited.add(run);
        return new Response(null, { status: 429, headers: { 'retry-after': '0' } });
      }
      const results: Record<string, unknown> = {
        eth_blockNumber: '0x61a8',
        eth_getLogs: [],
        eth_chainId: '0x1',
        eth_gasPrice: '0x1',
      };
      if (!(method in results)) return new Response('unexpected method', { status: 500 });
      return Response.json({ jsonrpc: '2.0', id, result: results[method] });
    },
  });
});

afterAll(() => {
  server.stop(true);
  elsewhere.stop(true);
});

// Returns an RPC_URL_TEMPLATE on `server` whose chain URLs fall under the path `/<run>/`.
function templateFor(run: string): string {
  return `${server.url}${run}/{chainId}`;
}

// Runs Bun with `args` in a fresh process with only `env` set, without loading any .env file,
// so the client modules read this test's configuration and no developer's.
async function runBun(args: string[], env: Record<string, string>) {
  const child = Bun.spawn([process.execPath, '--no-env-file', ...args], {
    cwd: REPO_ROOT,
    env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { code, output: stdout + stderr };
}

// A script that sends each kind of CLI request: a client read, an eth_getLogs range of 25,001 blocks
// that rpcTransport splits into several requests, a simulationRpc request, and one answered by
// HTTP 429.
const CLI_REQUESTS = `
  import { getClientForChain } from './utils/clients/client.ts';
  import { simulationRpc } from './utils/clients/rpc-simulation.ts';
  const client = getClientForChain(1);
  await client.getBlockNumber();
  await client.getLogs({ fromBlock: 0n, toBlock: ${LAST_BLOCK}n });
  await simulationRpc(1, 'eth_chainId', []);
  await simulationRpc(1, 'eth_gasPrice', []);
`;

const CONFIGURED_HEADERS = { 'x-api-key': 'key-7e21', 'x-team': 'seatbelt' };

describe('the CLI sends RPC_HEADERS on every request to a URL from RPC_URL_TEMPLATE', () => {
  let configured: RecordedRequest[];
  let unset: RecordedRequest[];
  let baseline: RecordedRequest[];

  beforeAll(async () => {
    const runs = await Promise.all([
      runBun(['-e', CLI_REQUESTS], {
        RPC_URL_TEMPLATE: templateFor('configured'),
        RPC_HEADERS: '["x-api-key: key-7e21", "x-team: seatbelt"]',
      }),
      runBun(['-e', CLI_REQUESTS], { QUICKNODE_RPC_URL: `${server.url}unset` }),
    ]);
    for (const run of runs) expect(run).toMatchObject({ code: 0 });
    // Send the request both CLI send points sent before RPC_HEADERS existed: a JSON POST whose
    // only header of its own is the content type.
    await fetch(`${server.url}baseline`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
    });
    configured = recorded.get('/configured/1') ?? [];
    unset = recorded.get('/unset') ?? [];
    baseline = recorded.get('/baseline') ?? [];
  });

  function expectConfiguredHeaders(requests: RecordedRequest[]) {
    expect(requests.length).toBeGreaterThan(0);
    for (const request of requests) {
      for (const [name, value] of Object.entries(CONFIGURED_HEADERS)) {
        expect(request.headers.get(name)).toBe(value);
      }
    }
  }

  function requestsFor(method: string) {
    return configured.filter((request) => request.method === method);
  }

  test('a viem client read through getClientForChain', () => {
    expect(requestsFor('eth_blockNumber')).toHaveLength(1);
    expectConfiguredHeaders(requestsFor('eth_blockNumber'));
  });

  test('each request of an eth_getLogs range that rpcTransport splits', () => {
    const requests = requestsFor('eth_getLogs');
    expect(requests.length).toBeGreaterThan(1);
    expectConfiguredHeaders(requests);
  });

  test('a simulationRpc request', () => {
    expect(requestsFor('eth_chainId')).toHaveLength(1);
    expectConfiguredHeaders(requestsFor('eth_chainId'));
  });

  test('a simulationRpc request retried after HTTP 429', () => {
    // Expect the request answered by HTTP 429 and its retry.
    expect(requestsFor('eth_gasPrice')).toHaveLength(2);
    expectConfiguredHeaders(requestsFor('eth_gasPrice'));
  });

  test('with RPC_HEADERS unset, requests carry only the headers they carried before RPC_HEADERS', () => {
    expect(unset.map((request) => request.method)).toEqual(
      configured.map((request) => request.method),
    );
    expect(baseline).toHaveLength(1);
    for (const request of unset) {
      expect(request.headerNames).toEqual(baseline[0].headerNames);
      expect(request.headers.get('content-type')).toBe('application/json');
    }
  });
});

// RPC_HEADERS can name the content type in either spelling, as a provider's header list can. The
// value differs from the CLI's default, so a send that replaced it would show.
for (const spelling of ['Content-Type', 'content-type']) {
  test(`with ${spelling} in RPC_HEADERS, every CLI request carries the configured content type`, async () => {
    const run = `content-type-${spelling}`;
    const result = await runBun(['-e', CLI_REQUESTS], {
      RPC_URL_TEMPLATE: templateFor(run),
      RPC_HEADERS: JSON.stringify([
        `${spelling}: application/json; charset=utf-8`,
        'x-api-key: key-7e21',
      ]),
    });
    expect(result).toMatchObject({ code: 0 });
    const requests = recorded.get(`/${run}/1`) ?? [];
    expect(new Set(requests.map((request) => request.method))).toEqual(
      new Set(['eth_blockNumber', 'eth_getLogs', 'eth_chainId', 'eth_gasPrice']),
    );
    for (const request of requests) {
      expect(request.headers.get('content-type')).toBe('application/json; charset=utf-8');
      expect(request.headers.get('x-api-key')).toBe('key-7e21');
    }
  });
}

// A script that sends a client read and a simulationRpc request, each of which may fail.
const CLI_REDIRECTED_REQUESTS = `
  import { getClientForChain } from './utils/clients/client.ts';
  import { simulationRpc } from './utils/clients/rpc-simulation.ts';
  await getClientForChain(1).getBlockNumber().catch(() => {});
  await simulationRpc(1, 'eth_chainId', []).catch(() => {});
`;

describe('when a configured RPC URL redirects to another origin', () => {
  // Assert that both of CLI_REDIRECTED_REQUESTS' requests reached the configured URL at `run`.
  function expectBothReachedConfiguredUrl(run: string) {
    expect(new Set((recorded.get(run) ?? []).map((request) => request.method))).toEqual(
      new Set(['eth_blockNumber', 'eth_chainId']),
    );
  }

  test('the CLI follows no redirect with RPC_HEADERS set', async () => {
    const result = await runBun(['-e', CLI_REDIRECTED_REQUESTS], {
      RPC_URL_TEMPLATE: templateFor('redirect/keyed'),
      RPC_HEADERS: '["x-api-key: key-7e21"]',
    });
    expect(result).toMatchObject({ code: 0 });
    expectBothReachedConfiguredUrl('/redirect/keyed/1');
    expect(reachedElsewhere.filter((request) => request.path === '/redirect/keyed/1')).toEqual([]);
  });

  test('the CLI follows the redirect with RPC_HEADERS unset', async () => {
    const result = await runBun(['-e', CLI_REDIRECTED_REQUESTS], {
      RPC_URL_TEMPLATE: templateFor('redirect/unkeyed'),
    });
    expect(result).toMatchObject({ code: 0 });
    expectBothReachedConfiguredUrl('/redirect/unkeyed/1');
    expect(reachedElsewhere.filter((request) => request.path === '/redirect/unkeyed/1')).toEqual([
      { path: '/redirect/unkeyed/1', apiKey: null },
      { path: '/redirect/unkeyed/1', apiKey: null },
    ]);
  });
});

// A script that reads Ethereum, Arbitrum and Base, each through a client and simulationRpc.
const CLI_THREE_CHAIN_REQUESTS = `
  import { getClientForChain } from './utils/clients/client.ts';
  import { simulationRpc } from './utils/clients/rpc-simulation.ts';
  for (const chainId of [1, 42161, 8453]) {
    await getClientForChain(chainId).getBlockNumber();
    await simulationRpc(chainId, 'eth_chainId', []);
  }
`;

test("the CLI sends RPC_HEADERS only to RPC_URL_TEMPLATE's origin", async () => {
  // Take Ethereum from the template on `server`. Point Arbitrum's own URL at the same origin, and
  // Base's at `elsewhere`, another origin, as when one chain uses another provider.
  const result = await runBun(['-e', CLI_THREE_CHAIN_REQUESTS], {
    RPC_URL_TEMPLATE: templateFor('template'),
    ARBITRUM_RPC_URL: `${server.url}same-origin`,
    BASE_RPC_URL: `${elsewhere.url}other-provider`,
    RPC_HEADERS: '["x-api-key: key-7e21"]',
  });
  expect(result).toMatchObject({ code: 0 });
  for (const run of ['/template/1', '/same-origin']) {
    const requests = recorded.get(run) ?? [];
    expect(requests.map((request) => request.method)).toEqual(['eth_blockNumber', 'eth_chainId']);
    for (const request of requests) expect(request.headers.get('x-api-key')).toBe('key-7e21');
  }
  expect(reachedElsewhere.filter((request) => request.path === '/other-provider')).toEqual([
    { path: '/other-provider', apiKey: null },
    { path: '/other-provider', apiKey: null },
  ]);
});

test('RPC_URL_TEMPLATE alone selects direct-provider mode, so the CLI asks for no access code', async () => {
  // Give the subprocess an empty config directory, so no saved access code can satisfy managed
  // mode, and no TTY, so managed mode's prompt would fail.
  const config = await mkdtemp(path.join(tmpdir(), 'seatbelt-config-'));
  const result = await runBun(
    [
      '-e',
      `import { prepareManagedAccess, usesManagedAccess } from './utils/clients/managed-access.ts';
       await prepareManagedAccess();
       console.log('managed:', usesManagedAccess());`,
    ],
    { RPC_URL_TEMPLATE: templateFor('mode'), HOME: config, XDG_CONFIG_HOME: config },
  );
  await rm(config, { recursive: true, force: true });
  expect(result).toMatchObject({ code: 0 });
  expect(result.output).toContain('managed: false');
});

test('the CLI stops before its first RPC request when RPC_HEADERS is malformed', async () => {
  const sentinel = 'cli-sentinel-3d9a';
  const run = await runBun(['run', 'index.ts'], {
    RPC_URL_TEMPLATE: templateFor('cli'),
    RPC_HEADERS: `["x-api-key ${sentinel}"]`,
    // Name a governor, so a CLI that ignored the malformed value would send RPC requests.
    DAO_NAME: 'Uniswap',
    GOVERNOR_ADDRESS: '0x408ED6354d4973f66138C91495F2f2FCbd8724C3',
  });
  expect(run.code).not.toBe(0);
  expect(run.output).toContain('RPC_HEADERS');
  expect(run.output).not.toContain(sentinel);
  expect(recorded.get('/cli/1')).toBeUndefined();
});
