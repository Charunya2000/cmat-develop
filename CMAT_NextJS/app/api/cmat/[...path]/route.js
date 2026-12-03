/**
 * Catch-all proxy for CMAT Azure backend.
 * All LLM calls from the browser hit /api/cmat/<endpoint>
 * and this route forwards them to the real backend with the server-side API key.
 *
 * Environment variables (set in .env.local):
 *   CMAT_API_BASE_URL  — Azure backend base, no trailing slash
 *   CMAT_API_KEY       — Bearer token for the backend (never sent to browser)
 */

import { NextResponse } from 'next/server';

const BACKEND_BASE = (
  process.env.CMAT_API_BASE_URL ||
  'https://cmatwebapi-d4axezcbbtd6fvb9.canadacentral-01.azurewebsites.net'
).replace(/\/$/, '');

const BACKEND_KEY = process.env.CMAT_API_KEY || '';

async function handler(req, context) {
  const segments = await context.params.path;
  const backendUrl = `${BACKEND_BASE}/${segments.join('/')}`;

  const upstreamHeaders = {};
  if (BACKEND_KEY) upstreamHeaders['Authorization'] = `Bearer ${BACKEND_KEY}`;

  const accept = req.headers.get('accept');
  if (accept) upstreamHeaders['Accept'] = accept;

  const contentType = req.headers.get('content-type') || '';
  let bodyInit;

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    if (contentType.startsWith('multipart/form-data')) {
      // Pass raw body through with original content-type (preserves boundary)
      upstreamHeaders['Content-Type'] = contentType;
      bodyInit = req.body;
    } else if (contentType.includes('application/json')) {
      upstreamHeaders['Content-Type'] = 'application/json';
      bodyInit = await req.text();
    } else {
      bodyInit = req.body;
    }
  }

  let upstream;
  try {
    upstream = await fetch(backendUrl, {
      method: req.method,
      headers: upstreamHeaders,
      body: bodyInit,
      // Required for streaming request bodies in Node.js fetch
      duplex: 'half',
    });
  } catch (err) {
    return NextResponse.json(
      { error: `Proxy fetch failed: ${err?.message || err}` },
      { status: 502 }
    );
  }

  const responseHeaders = new Headers();
  const ct = upstream.headers.get('content-type');
  if (ct) responseHeaders.set('content-type', ct);

  // Stream the response body (works for both SSE and JSON)
  return new NextResponse(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
}

export const GET = handler;
export const POST = handler;
export const DELETE = handler;
