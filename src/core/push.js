// Notifications for phones, sent the standard way (Web Push). Only the phone can read them; Google, Apple or Mozilla just pass them on.
import { createCipheriv, createECDH, createHmac, createPrivateKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto';

/** The services that phones and browsers get their notifications from. A phone can't make this computer visit anything else. */
const SERVICES = /^(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*notify\.windows\.com)$/;
const CONTACT = 'https://github.com/ninjactrl/harness';

const b64 = (b) => Buffer.from(b).toString('base64url');
const hmac = (key, ...parts) => { const h = createHmac('sha256', key); for (const p of parts) h.update(p); return h.digest(); };
const derive = (salt, secret, info, size) => hmac(hmac(salt, secret), info, Buffer.from([1])).subarray(0, size);

/** This computer's own key pair, which shows the services that every notification comes from the same sender. */
export function newKeys() {
  const jwk = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ format: 'jwk' });
  return { jwk, open: b64(Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')])) };
}

/** Checks what a phone says about where its notifications go. */
export function checkSubscription(s) {
  let url;
  try { url = new URL(s.endpoint); } catch { /* refused below */ }
  const size = (k) => (typeof s?.keys?.[k] === 'string' ? Buffer.from(s.keys[k], 'base64url').length : 0);
  if (url?.protocol !== 'https:' || url.port || url.username || !SERVICES.test(url.hostname) || url.href.length > 2000 || size('p256dh') !== 65 || size('auth') !== 16) throw new Error('This browser\'s notifications don\'t work with the app. Try Chrome on Android, or Safari on an iPhone.');
  return { endpoint: url.href, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth } };
}

/** Locks a message for one phone (RFC 8291). */
function seal(text, { p256dh, auth }) {
  const salt = randomBytes(16);
  const phone = Buffer.from(p256dh, 'base64url');
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const mine = ecdh.getPublicKey();
  const secret = derive(Buffer.from(auth, 'base64url'), ecdh.computeSecret(phone), Buffer.concat([Buffer.from('WebPush: info\0'), phone, mine]), 32);
  const cipher = createCipheriv('aes-128-gcm', derive(salt, secret, 'Content-Encoding: aes128gcm\0', 16), derive(salt, secret, 'Content-Encoding: nonce\0', 12));
  const body = Buffer.concat([cipher.update(text), cipher.update(Buffer.from([2])), cipher.final(), cipher.getAuthTag()]);
  return Buffer.concat([salt, Buffer.from([0, 0, 16, 0, mine.length]), mine, body]);
}

/** Sends one notification. Returns the service's answer: 201 is good, and 404 or 410 means the phone no longer wants them. */
export async function push(fetch, { jwk, open }, { endpoint, keys }, notice) {
  const part = (o) => b64(JSON.stringify(o));
  const claim = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: CONTACT })}`;
  const proof = b64(sign('sha256', Buffer.from(claim), { key: createPrivateKey({ key: jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' }));
  const res = await fetch(endpoint, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000), body: seal(JSON.stringify(notice), keys),
    headers: { authorization: `vapid t=${claim}.${proof}, k=${open}`, 'content-type': 'application/octet-stream', 'content-encoding': 'aes128gcm', ttl: '86400', urgency: 'high' },
  });
  return res.status;
}

const ENDED = { done: 'The job is done.', paused: 'Paused. It needs a word from you to go on.', error: 'It stopped because of a problem.' };
/** What a phone should hear about an event, or null. Jobs you stopped and answers with a next message waiting stay quiet. */
export function noticeOf(event, chats) {
  if (event.type === 'lowBalance') return { title: `${event.name} is running low`, body: `${event.text}.` };
  const body = event.type === 'ask' ? 'It needs your OK to go on.' : event.type === 'done' && !event.more ? ENDED[event.ended] : null;
  const chat = body && chats().find((c) => c.id === event.chat);
  return chat ? { title: chat.title, body, chat: chat.id } : null;
}
