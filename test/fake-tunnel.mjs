// Stands in for Cloudflare's tunnel program: signs in at once, and writes down what it was asked to do.
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(3);
const { HOME, FAKE_LOG, FAKE_FAIL, TUNNEL_ORIGIN_CERT, TUNNEL_CRED_CONTENTS } = process.env;
if (FAKE_LOG) appendFileSync(FAKE_LOG, `${JSON.stringify({ args, cert: Boolean(TUNNEL_ORIGIN_CERT), credentials: TUNNEL_CRED_CONTENTS })}\n`);
const ID = '11111111-2222-4333-8444-555555555555';
if (args[0] === 'login') {
  console.error('Please open the following URL and log in with your Cloudflare account:\n\nhttps://dash.cloudflare.com/argotunnel?x=1\n');
  if (FAKE_FAIL === 'login') setInterval(() => {}, 1000);
  else setTimeout(() => { mkdirSync(path.join(HOME, '.cloudflared'), { recursive: true }); writeFileSync(path.join(HOME, '.cloudflared', 'cert.pem'), `-----BEGIN ARGO TUNNEL TOKEN-----\n${Buffer.from(JSON.stringify({ zoneID: process.env.FAKE_ZONE ?? 'zone-1', apiToken: 'CERT' })).toString('base64')}\n-----END ARGO TUNNEL TOKEN-----\n`); }, 300);
} else if (args[0] === 'create') writeFileSync(args[2], JSON.stringify({ AccountTag: 'a', TunnelSecret: 'tunnel-secret', TunnelID: ID }));
else if (args[0] === 'route') {
  if (FAKE_FAIL === 'route' && args[2] !== '--overwrite-dns') { console.error('Failed to add route: code: 1003, reason: An A, AAAA, or CNAME record with that host already exists.'); process.exit(1); }
  console.error(`2026-12-29T00:00:00Z INF Added CNAME ${args.at(-1)}.example.com which will route to this tunnel tunnelID=${ID}`);
} else if (args.includes('run')) {
  setTimeout(() => console.error('2026-12-29T00:00:00Z INF Registered tunnel connection connIndex=0'), 100);
  setInterval(() => {}, 1000);
}
