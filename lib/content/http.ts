// HTTP plumbing shared by the Content Engine routes (/api/content/*): JSON
// errors before the stream starts, then an NDJSON progress stream
// ({type:"stage"} … then {type:"result"} or {type:"error"}), like
// /api/strategy/generate.

import { NextResponse } from 'next/server';

export function contentErrorResponse(status: number, code: string, message: string, extra?: object) {
  return NextResponse.json({ type: 'error', code, message, ...extra }, { status, headers: { 'cache-control': 'no-store' } });
}

export type Send = (event: object) => void;

/** Runs `work` while streaming its events; `release` always runs at the end (disconnects included). */
export function ndjsonStream(work: (send: Send) => Promise<void>, release: () => void): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send: Send = (event) => {
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          // Client went away: nothing to send to.
        }
      };
      try {
        await work(send);
      } finally {
        release();
        try {
          controller.close();
        } catch {
          // Already closed by a disconnect.
        }
      }
    },
  });
  return new Response(stream, {
    headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' },
  });
}
