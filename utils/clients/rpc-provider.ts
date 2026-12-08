import { configuredRpc } from '../chains/rpc-endpoints';

/** The headers `RPC_HEADERS` configures, and the one origin they may be sent to. */
export type RpcHeaders = { origin: string; headers: Record<string, string> } | undefined;

const MALFORMED_TEMPLATE =
  'RPC_URL_TEMPLATE must be an http or https URL containing {chainId}, such as https://rpc.example/{chainId}';
const MALFORMED_HEADERS =
  'RPC_HEADERS must be a JSON array of "name: value" strings with valid HTTP header names and values, such as ["x-api-key: <key>"]';
const HEADERS_WITHOUT_TEMPLATE =
  "RPC_HEADERS requires RPC_URL_TEMPLATE: Seatbelt sends the headers only to the template's origin";

/**
 * Returns the RPC URL for `chainId`: the chain's own `*_RPC_URL` when set, else `RPC_URL_TEMPLATE`
 * with the chain ID in place of `{chainId}`, else the empty string.
 * Throws an error that names `RPC_URL_TEMPLATE` and never quotes its value, which can hold a key.
 */
export function rpcUrl(chainId: number, env: Record<string, string | undefined> = process.env) {
  const own = configuredRpc(chainId, env);
  if (own) return own;
  const template = templateOf(env);
  return template ? template.replaceAll('{chainId}', String(chainId)) : '';
}

// Returns the validated RPC_URL_TEMPLATE, or the empty string when it is unset.
function templateOf(env: Record<string, string | undefined>): string {
  const template = env.RPC_URL_TEMPLATE?.trim() ?? '';
  if (!template) return '';
  if (!template.includes('{chainId}')) throw new Error(MALFORMED_TEMPLATE);
  let url: URL;
  try {
    url = new URL(template.replaceAll('{chainId}', '1'));
  } catch {
    // Drop the parser's error: its message quotes the input.
    throw new Error(MALFORMED_TEMPLATE);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error(MALFORMED_TEMPLATE);
  return template;
}

/**
 * Returns the headers `RPC_HEADERS` configures, with the origin of `RPC_URL_TEMPLATE` as the one
 * origin they may be sent to. An unset or empty `RPC_HEADERS` configures none.
 * Throws an error that names `RPC_HEADERS` and never quotes its value, which holds API keys.
 */
export function rpcHeaders(env: Record<string, string | undefined> = process.env): RpcHeaders {
  const raw = env.RPC_HEADERS?.trim();
  if (!raw) return undefined;
  const template = templateOf(env);
  if (!template) throw new Error(HEADERS_WITHOUT_TEMPLATE);
  let entries: unknown;
  try {
    entries = JSON.parse(raw);
  } catch {
    // Drop the parser's error: its message quotes the input.
    throw new Error(MALFORMED_HEADERS);
  }
  if (!Array.isArray(entries)) throw new Error(MALFORMED_HEADERS);
  return {
    origin: new URL(template.replaceAll('{chainId}', '1')).origin,
    headers: Object.fromEntries(entries.map(headerEntry)),
  };
}

// Returns the name and value of one "name: value" entry.
function headerEntry(entry: unknown): [string, string] {
  // Split at the first colon only, so a value keeps any colons of its own.
  const colon = typeof entry === 'string' ? entry.indexOf(':') : -1;
  if (typeof entry !== 'string' || colon < 0) throw new Error(MALFORMED_HEADERS);
  const name = entry.slice(0, colon).trim();
  const value = entry.slice(colon + 1).trim();
  // Validate the pair with the runtime's own Headers, which fetch uses to send it, so every
  // header this function returns can be sent. Drop the runtime's error: its message quotes
  // the name and the value.
  try {
    new Headers([[name, value]]);
  } catch {
    throw new Error(MALFORMED_HEADERS);
  }
  return [name, value];
}

/**
 * Sends a JSON-RPC request to a configured RPC URL, with the configured headers when the URL is on
 * their origin. Every request to a configured RPC URL goes through this function, so one policy
 * decides its headers and where they may go.
 */
export function sendRpc(
  url: string | URL | Request,
  init: RequestInit,
  configured: RpcHeaders,
): Promise<Response> {
  const origin = new URL(url instanceof Request ? url.url : url).origin;
  const keyed = configured !== undefined && configured.origin === origin;
  const headers = new Headers(init.headers);
  if (keyed)
    for (const [name, value] of Object.entries(configured.headers)) headers.set(name, value);
  // Send a JSON content type only when neither the caller nor RPC_HEADERS names one, so a
  // configured content type reaches the provider as written.
  if (!headers.has('content-type')) headers.set('content-type', 'application/json');
  // Follow no redirect when the request carries the configured headers: fetch keeps custom headers
  // such as x-api-key on a redirect to another origin. The caller receives the upstream 3xx
  // response instead. Otherwise keep fetch's default of following redirects.
  return fetch(url, { ...init, headers, redirect: keyed ? 'manual' : init.redirect });
}
