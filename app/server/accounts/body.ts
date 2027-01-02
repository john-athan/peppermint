// Owned by oss-kit (templates/shared/accounts). Change it there and run `oss sync-tooling`, never in a copy.
//
// A body read that cannot grow past its limit. Anyone can reach the sign-in routes, and req.text() would hold up to
// the server's own ceiling before a length check could refuse it. Content-Length is only a hint (absent on chunked
// bodies), so the bytes are counted as they arrive.

/** The body as text, or null as soon as it is longer than `max` bytes. */
export async function readText(req: Request, max: number): Promise<string | null> {
  if (Number(req.headers.get("content-length")) > max) return null;
  if (!req.body) return "";
  const reader = req.body.getReader(), utf8 = new TextDecoder();
  let size = 0, text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + utf8.decode();
    size += value.byteLength;
    if (size > max) { await reader.cancel().catch(() => {}); return null; }
    text += utf8.decode(value, { stream: true });
  }
}
