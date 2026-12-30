import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { Harness, PROVIDERS } from '../src/core/harness.js';
import { phoneCalls } from '../src/core/remote.js';
import { noticeOf } from '../src/core/push.js';

const lock = { available: () => true, encrypt: (s) => Buffer.from(s).toString('base64'), decrypt: (s) => Buffer.from(s, 'base64').toString() };

/** answers maps an address to what it says: an object, or [status, object]. */
async function setup(t, answers, keys) {
  const asked = [];
  const events = [];
  const fetch = async (url, o) => {
    asked.push({ url: String(url), method: o.method, key: o.headers.authorization });
    const a = answers[url] ?? [404, { error: 'no' }];
    return Array.isArray(a) ? Response.json(a[1], { status: a[0] }) : Response.json(a);
  };
  const options = { dataDir: await fs.mkdtemp(path.join(os.tmpdir(), 'balance-')), lock, fetch, presets: PROVIDERS, emit: (e) => events.push(e) };
  const h = new Harness(options);
  t.after(() => h.close());
  await h.start();
  for (const k of keys) await h.setKey(k, `${k}-key`);
  return { h, asked, events, options };
}
/** Lets the next look happen at once, as if a minute had passed. */
const later = (t, ms = 61_000) => t.mock.timers.tick(ms);

test('every service that tells shows what is left, with its own key only', async (t) => {
  const { h, asked } = await setup(t, {
    'https://ollama.com/api/balance': { included: { balance_usd: 72.5, allowance_usd: 100, period: { from: '2026-09-15T09:30:00Z', until: '2026-10-15T09:30:00Z' } }, purchased: { balance_usd: 25 } },
    'https://api.nano-gpt.com/api/check-balance': { usd_balance: '129.46956147', nano_balance: '26.7', nanoDepositAddress: 'nano_private' },
    'https://api.nano-gpt.com/api/subscription/v1/usage': { active: true, dailyInputTokens: null, weeklyInputTokens: { used: 1, remaining: 3, percentUsed: 0.25, resetAt: 1788739200000 } },
    'https://api.deepseek.com/user/balance': { is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '110.00' }, { currency: 'USD', total_balance: '0.00' }] },
    'https://openrouter.ai/api/v1/credits': { data: { total_credits: 100.5, total_usage: 25.75 } },
  }, ['ollamacloud', 'nanogpt', 'deepseek', 'openrouter', 'claude']);
  const b = await h.checkBalance();
  assert.deepEqual(Object.fromEntries(Object.entries(b).map(([id, x]) => [id, x.text])), { ollamacloud: '$97.50 left', nanogpt: '$129.47 and 75% of plan left', deepseek: 'CN¥110.00 left', openrouter: '$74.75 left' });
  assert.deepEqual(b.ollamacloud.details, [{ text: '$72.50 of $100.00 in your plan', resets: '2026-10-15T09:30:00Z' }, { text: '$25.00 in credit you bought' }]);
  for (const a of asked) assert.equal(a.key, `Bearer ${a.url.includes('ollama') ? 'ollamacloud' : a.url.includes('nano') ? 'nanogpt' : a.url.includes('deepseek') ? 'deepseek' : 'openrouter'}-key`);
  assert.equal(asked.find((a) => a.url.endsWith('check-balance')).method, 'POST');
  assert.doesNotMatch(JSON.stringify(h.state()), /nano_private|-key"/);
  assert.ok(h.state().providers.find((p) => p.id === 'claude').billing.startsWith('https://'));
  // Asked again straight away, nobody is bothered. A removed key takes its balance along.
  const n = asked.length;
  await h.checkBalance();
  assert.equal(asked.length, n);
  await h.setKey('nanogpt', null);
  assert.equal(h.state().balances.nanogpt, undefined);
});

test('older plans, small keys and services that don\'t answer are explained', async (t) => {
  const answers = {
    'https://ollama.com/api/balance': { included: { session: { remaining_percent: 75, resets_at: 'x' }, weekly: { remaining_percent: 4, resets_at: 'y' } }, purchased: { balance_usd: 0 } },
    'https://openrouter.ai/api/v1/credits': [403, { error: { message: 'Only management keys' } }],
    'https://openrouter.ai/api/v1/key': { data: { limit: null, limit_remaining: null, usage_monthly: 4.2 } },
    'https://api.nano-gpt.com/api/check-balance': [401, { message: 'no' }],
    'https://api.deepseek.com/user/balance': { balance_infos: [] },
  };
  const { h } = await setup(t, answers, ['ollamacloud', 'openrouter', 'nanogpt', 'deepseek']);
  const b = await h.checkBalance();
  assert.deepEqual([b.ollamacloud.text, b.ollamacloud.low], ['4% left', true]);
  assert.deepEqual([b.openrouter.text, b.openrouter.low], ['$4.20 used this month', false]);
  assert.match(b.nanogpt.error, /did not accept the API key/);
  assert.deepEqual([b.nanogpt.text, b.nanogpt.low], [null, false]);
  assert.match(b.deepseek.error, /no balance/);
});

test('a low balance warns once below your own amount, and again after topping up', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const url = 'https://openrouter.ai/api/v1/credits';
  const answers = { [url]: { data: { total_credits: 10, total_usage: 0 } } };
  const { h, events, options } = await setup(t, answers, ['openrouter']);
  const low = () => events.filter((e) => e.type === 'lowBalance').length;
  const left = async (n, on = h) => { answers[url] = { data: { total_credits: n, total_usage: 0 } }; later(t); await on.checkBalance('openrouter'); };
  await left(6);
  assert.equal(low(), 0);
  await left(4.5);
  await left(4);
  assert.equal(low(), 1);
  assert.deepEqual(noticeOf(events.find((e) => e.type === 'lowBalance'), () => []), { title: 'OpenRouter is running low', body: '$4.50 left.' });
  // Not again after a restart.
  const again = new Harness(options);
  t.after(() => again.close());
  await again.start();
  await left(3, again);
  assert.equal(low(), 1);
  await left(50, again);
  await left(2, again);
  assert.equal(low(), 2);
  // Another amount counts at once, and 0 turns it off.
  await again.set({ lowBalance: 1 });
  assert.equal(again.state().balances.openrouter.low, false);
  await again.set({ lowBalance: 0 });
  await left(0, again);
  assert.equal(low(), 2);
  for (const bad of [-1, NaN, '5', null]) await assert.rejects(again.set({ lowBalance: bad }), /Type an amount/);
  // A plan with room left is fine while the cash is gone, and an error keeps the last known amount.
  answers[url] = [500, {}];
  later(t);
  await again.checkBalance('openrouter');
  assert.deepEqual([again.state().balances.openrouter.text, /answered 500/.test(again.state().balances.openrouter.error)], ['$0.00 left', true]);
});

test('balances stay off the phones when you want that', async (t) => {
  const { h, events, asked } = await setup(t, { 'https://openrouter.ai/api/v1/credits': { data: { total_credits: 2, total_usage: 0 } } }, ['openrouter']);
  const phone = phoneCalls(h);
  await phone.checkBalance('openrouter');
  assert.equal(phone.state().balances.openrouter.text, '$2.00 left');
  assert.equal(events.find((e) => e.type === 'lowBalance').local, false);
  await phone.set({ lowBalance: 1 });
  assert.equal(h.state().settings.lowBalance, 1);
  await phone.set({ balancePhone: true });
  await h.set({ balancePhone: false });
  await phone.set({ balancePhone: true });
  assert.equal(h.state().settings.balancePhone, false);
  assert.deepEqual([phone.state().balances, await phone.checkBalance(null, true), asked.length], [{}, {}, 1]);
  await h.set({ lowBalance: 5 });
  assert.equal(events.findLast((e) => e.type === 'lowBalance').local, true);
});
