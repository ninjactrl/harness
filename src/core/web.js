import { lookup } from 'node:dns/promises';
import net from 'node:net';
import { clip } from './tools.js';

const PRIVATE = new net.BlockList();
for (const [a, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16]]) PRIVATE.addSubnet(a, n);
for (const [a, n] of [['::', 127], ['fc00::', 7], ['fe80::', 10]]) PRIVATE.addSubnet(a, n, 'ipv6');

/** Whether an address leads to this computer or its own network. */
export async function isPrivate(url) {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
  const found = net.isIP(host) ? [{ address: host, family: net.isIP(host) }] : await lookup(host, { all: true }).catch(() => []);
  return found.some(({ address, family }) => PRIVATE.check(address, family === 6 ? 'ipv6' : 'ipv4'));
}

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ' };
/** The readable text of a page, with its links. */
export function pageText(html) {
  return html
    .replace(/<!--[\s\S]*?-->|<(script|style|noscript|svg|template|head)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<a\b[^>]*?href\s*=\s*["'](https?:[^"']+)["'][^>]*>([\s\S]*?)<\/a\s*>/gi, '$2 ($1)')
    .replace(/<li\b[^>]*>/gi, '\n- ').replace(/<h([1-6])\b[^>]*>/gi, (_, n) => `\n\n${'#'.repeat(Number(n))} `)
    .replace(/<(br|\/p|\/div|\/h[1-6]|\/tr|\/ul|\/ol|\/section|\/pre)\b[^>]*>/gi, '\n').replace(/<\/t[dh]\s*>/gi, ' | ')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x?[0-9a-f]+|\w+);/gi, (all, e) => {
      if (e[0] !== '#') return NAMED[e.toLowerCase()] ?? all;
      const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : all;
    })
    .replace(/[ \t\r]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

export const WEB = {
  name: 'read_web_page', kind: 'read', asks: true, anywhere: true,
  description: 'Read a public web page or text file from the internet, given its address. Returns the text of the page. It cannot search, sign in or run scripts.',
  input_schema: { type: 'object', properties: { url: { type: 'string', description: 'The full address, starting with https://' } }, required: ['url'], additionalProperties: false },
  needsApproval: async ({ url }) => (URL.canParse(url) && await isPrivate(url)) && 'This address is on your own computer or network, not the internet.',
  async run({ url }, { signal }) {
    const stop = AbortSignal.any([signal, AbortSignal.timeout(30_000)].filter(Boolean));
    if (!URL.canParse(url)) throw new Error('That is not a web address.');
    const local = await isPrivate(url);
    let res;
    for (let hops = 0; ; hops++) {
      if (!/^https?:$/.test(new URL(url).protocol)) throw new Error('Only http and https addresses can be read.');
      // The person agreed to a public address, so a page must not send the app into their network.
      if (hops && !local && await isPrivate(url)) throw new Error('The page leads to an address on this network, so it was not opened.');
      res = await fetch(url, { signal: stop, redirect: 'manual', headers: { accept: 'text/html,text/plain,application/json,*/*;q=0.5', 'user-agent': 'NinjaCtrl-Harness' } }).catch((err) => { throw signal?.aborted ? err : new Error('The page can\'t be reached.'); });
      const next = res.status >= 300 && res.status < 400 && res.headers.get('location');
      if (!next) break;
      if (hops === 5) throw new Error('The page redirects too many times.');
      await res.body?.cancel();
      url = new URL(next, url).href;
    }
    const type = res.headers.get('content-type') ?? '';
    if (type && !/text|json|xml|javascript/i.test(type)) { await res.body?.cancel(); throw new Error(`This is not a page of text (${type}).`); }
    const chunks = [];
    let size = 0;
    for await (const c of res.body ?? []) { chunks.push(c); size += c.length; if (size > 3e6) break; }
    const body = Buffer.concat(chunks).toString('utf8');
    const text = /html/i.test(type) || /^\s*<(!doctype html|html)/i.test(body) ? pageText(body) : body;
    return { output: `${url}\n\n${clip(text) || '(no text on this page)'}`, error: res.status >= 400 };
  },
};
