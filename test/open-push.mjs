// Does the phone's part of a notification: has its own keys, and unlocks what was sent to it (RFC 8291).
import { createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto';

export function fakePhone(endpoint) {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = randomBytes(16);
  const hkdf = (secret, salt, info, size) => Buffer.from(hkdfSync('sha256', secret, salt, info, size));
  return {
    subscription: { endpoint, expirationTime: null, keys: { p256dh: ecdh.getPublicKey('base64url'), auth: auth.toString('base64url') } },
    open(body) {
      const salt = body.subarray(0, 16);
      const end = 21 + body[20];
      const sender = body.subarray(21, end);
      const secret = hkdf(ecdh.computeSecret(sender), auth, Buffer.concat([Buffer.from('WebPush: info\0'), ecdh.getPublicKey(), sender]), 32);
      const d = createDecipheriv('aes-128-gcm', hkdf(secret, salt, 'Content-Encoding: aes128gcm\0', 16), hkdf(secret, salt, 'Content-Encoding: nonce\0', 12));
      d.setAuthTag(body.subarray(-16));
      const text = Buffer.concat([d.update(body.subarray(end, -16)), d.final()]);
      if (text.at(-1) !== 2) throw new Error('The end of the message is missing.');
      return JSON.parse(text.subarray(0, -1));
    },
  };
}
