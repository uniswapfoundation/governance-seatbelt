import { rpcHeaders, sendRpc } from '@/lib/rpc-headers';
import { NextResponse } from 'next/server';

/**
 * Forwards a JSON-RPC request to `QUICKNODE_RPC_URL` with the headers `RPC_HEADERS` configures,
 * so the browser reaches the RPC provider without receiving its URL or key.
 */
export async function POST(request: Request): Promise<Response> {
  const url = process.env.QUICKNODE_RPC_URL?.trim();
  if (!url) {
    return NextResponse.json({ error: 'RPC is not configured' }, { status: 503 });
  }

  // Require a JSON content type: a cross-site page cannot send one without a CORS preflight,
  // and this route grants no CORS permission, so such a page cannot spend the key.
  const mediaType = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (mediaType !== 'application/json') {
    return NextResponse.json({ error: 'Content type must be application/json' }, { status: 415 });
  }

  let headers: Record<string, string>;
  try {
    headers = rpcHeaders(process.env);
  } catch (error) {
    return NextResponse.json({ error: (error as Error).message }, { status: 500 });
  }

  try {
    // sendRpc follows no redirect when headers are configured, so an upstream 3xx comes back
    // here. Answer it with 502 and drop its body, which can quote the upstream URL.
    const upstream = await sendRpc(
      url,
      { method: 'POST', body: await request.arrayBuffer() },
      headers,
    );
    if (upstream.status >= 300 && upstream.status < 400) {
      await upstream.body?.cancel();
      return NextResponse.json({ error: 'RPC upstream redirected' }, { status: 502 });
    }
    const contentType = upstream.headers.get('content-type');
    // Keep a null body null: a status such as 204 admits no body, not even an empty one.
    return new Response(upstream.body && (await upstream.arrayBuffer()), {
      status: upstream.status,
      headers: contentType ? { 'content-type': contentType } : {},
    });
  } catch {
    // Drop the fetch error: its message can quote the upstream URL, which can carry credentials.
    return NextResponse.json({ error: 'RPC upstream request failed' }, { status: 502 });
  }
}
