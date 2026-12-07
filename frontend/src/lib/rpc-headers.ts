const MALFORMED =
  'RPC_HEADERS must be a JSON array of "name: value" strings with valid HTTP header names and values, such as ["x-api-key: <key>"]';

/**
 * Returns the headers that `RPC_HEADERS` configures for every request to a configured RPC URL,
 * as a name-to-value map. An unset or empty `RPC_HEADERS` configures none.
 * Throws an error that names `RPC_HEADERS` and never quotes its value, which holds API keys.
 */
export function rpcHeaders(
  env: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const raw = env.RPC_HEADERS?.trim();
  if (!raw) return {};
  let entries: unknown;
  try {
    entries = JSON.parse(raw);
  } catch {
    // Drop the parser's error: its message quotes the input.
    throw new Error(MALFORMED);
  }
  if (!Array.isArray(entries)) throw new Error(MALFORMED);
  return Object.fromEntries(
    entries.map((entry) => {
      // Split at the first colon only, so a value keeps any colons of its own.
      const colon = typeof entry === 'string' ? entry.indexOf(':') : -1;
      if (colon < 0) throw new Error(MALFORMED);
      const name = entry.slice(0, colon).trim();
      const value = entry.slice(colon + 1).trim();
      // Validate the pair with the runtime's own Headers, which fetch uses to send it, so every
      // header this function returns can be sent. Drop the runtime's error: its message quotes
      // the name and the value.
      try {
        new Headers([[name, value]]);
      } catch {
        throw new Error(MALFORMED);
      }
      return [name, value];
    }),
  );
}

/**
 * Sends a JSON-RPC request to a configured RPC URL with `configured`, the headers `rpcHeaders`
 * returns. Every request to a configured RPC URL goes through this function, so one policy decides
 * its headers and where they may go.
 */
export function sendRpc(
  url: string | URL | Request,
  init: RequestInit,
  configured: Record<string, string>,
): Promise<Response> {
  const headers = new Headers(init.headers);
  for (const [name, value] of Object.entries(configured)) headers.set(name, value);
  // Send a JSON content type only when neither the caller nor RPC_HEADERS names one, so a
  // configured content type reaches the provider as written.
  if (!headers.has('content-type')) headers.set('content-type', 'application/json');
  // Follow no redirect when headers are configured: fetch keeps custom headers such as x-api-key
  // on a redirect to another origin. The caller receives the upstream 3xx response instead.
  // Without configured headers, keep fetch's default of following redirects.
  const redirect = Object.keys(configured).length > 0 ? 'manual' : init.redirect;
  return fetch(url, { ...init, headers, redirect });
}
