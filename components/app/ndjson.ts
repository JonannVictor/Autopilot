// Browser side of the NDJSON progress streams (/api/brand/analysis,
// /api/strategy/generate). No React here.

/**
 * Reads an NDJSON body line by line. `onEvent` returns true for a final event
 * (result or error), which stops the reading; returns false when the stream
 * ended without one (connection cut, server crash).
 */
export async function readNdjson<Event>(body: ReadableStream<Uint8Array>, onEvent: (event: Event) => boolean): Promise<boolean> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    buffer += decoder.decode(value, { stream: !done });
    let newline: number;
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line && onEvent(JSON.parse(line) as Event)) {
        await reader.cancel().catch(() => {});
        return true;
      }
    }
    if (done) return false;
  }
}

/** Error body of a non-streamed answer (validation, permission…); null when it is not our JSON (e.g. the login page). */
export async function readJsonError<Body extends { message?: string }>(response: Response): Promise<Body | null> {
  if (!(response.headers.get('content-type') ?? '').includes('json')) return null;
  return (await response.json().catch(() => null)) as Body | null;
}
