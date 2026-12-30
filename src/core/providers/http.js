export class ProviderError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

const wait = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); reject(signal.reason); }, { once: true });
});

/** Sends a request, trying again when the service is busy. Turns failures into readable errors. */
export async function request(fetch, url, { key, body, signal, name, tries = 3 }) {
  for (let i = 1; ; i++) {
    let res;
    try {
      res = await fetch(url, {
        method: body ? 'POST' : 'GET',
        headers: { ...(body && { 'content-type': 'application/json' }), ...(key && { authorization: `Bearer ${key}` }) },
        body: body && JSON.stringify(body),
        signal,
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      throw new ProviderError(`Could not reach ${name} at ${new URL(url).origin}. Is it running, and is the address right?`);
    }
    if (res.ok) return res;
    if (i < tries && (res.status === 429 || res.status >= 500)) {
      const after = Number(res.headers.get('retry-after'));
      await res.body?.cancel();
      await wait(Math.min(after > 0 ? after * 1000 : 1000 * 2 ** (i - 1), 30000), signal);
      continue;
    }
    const raw = await res.text();
    let detail = raw;
    try { const j = JSON.parse(raw); detail = j.error?.message ?? j.error ?? j.message ?? raw; } catch { /* not JSON */ }
    if (typeof detail !== 'string') detail = JSON.stringify(detail);
    if (res.status === 401) throw new ProviderError(`${name} did not accept the API key. Check it in Settings.`, 401);
    throw new ProviderError(`${name} answered ${res.status}: ${detail.slice(0, 600)}`, res.status);
  }
}

/** Yields the lines of a streamed answer, however the network split them. */
export async function* lines(res) {
  const decoder = new TextDecoder();
  let rest = '';
  for await (const chunk of res.body) {
    rest += decoder.decode(chunk, { stream: true });
    const parts = rest.split('\n');
    rest = parts.pop();
    yield* parts;
  }
  rest += decoder.decode();
  if (rest) yield rest;
}

/** The pictures among a message's tool results, for services whose results can only hold text. */
export function picturesOf(m) {
  const images = m.results.flatMap((r) => r.images ?? []);
  return images.length ? { images, text: `[From the app: ${images.length === 1 ? 'the picture' : 'the pictures'} from the results above, ${images.map((i) => i.name).join(', ')}]` } : null;
}

/** Older tool results are the first thing to go when a chat outgrows a model's memory. */
export function fit(history, budgetChars) {
  // A picture takes roughly as much room as 4,500 letters.
  const size = (m) => (m.text?.length ?? 0) + (m.images?.length ?? 0) * 4500 + (m.calls ? JSON.stringify(m.calls).length : 0) + (m.results?.reduce((n, r) => n + r.output.length + (r.images?.length ?? 0) * 4500, 0) ?? 0);
  let msgs = history.filter((m) => !m.omit);
  let total = msgs.reduce((n, m) => n + size(m), 0);
  if (total <= budgetChars) return msgs;
  const gone = '[Older result removed to save space. Run the tool again if it is needed.]';
  msgs = msgs.map((m, i) => {
    if (total <= budgetChars || m.role !== 'tool' || i >= msgs.length - 4) return m;
    const next = { ...m, results: m.results.map((r) => (r.images || r.output.length > gone.length ? { ...r, images: undefined, output: gone } : r)) };
    total -= size(m) - size(next);
    return next;
  });
  // Then whole exchanges, oldest first. The newest question always stays.
  while (total > budgetChars) {
    const next = msgs.findIndex((m, i) => i > 0 && m.role === 'user');
    if (next === -1) break;
    total -= msgs.slice(0, next).reduce((n, m) => n + size(m), 0);
    msgs = msgs.slice(next);
  }
  return msgs;
}
