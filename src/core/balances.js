// What is left on the accounts behind the saved keys, for the services that tell.
import { request } from './providers/http.js';

const OFTEN = 60_000;
const ASKED = 10_000;
/** Plans that count in percent have no amount to compare, so they get a fixed line. */
const LOW_PERCENT = 10;

const money = (n, currency = 'USD') => new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(n);
const number = (v) => { const n = typeof v === 'string' && v.trim() ? Number(v) : v; if (typeof n !== 'number' || !Number.isFinite(n)) throw new Error('The answer had no balance in it.'); return n; };
const percent = (n) => Math.min(100, Math.max(0, Math.floor(n)));

/**
 * One reader per service. text is the short form, details are lines of { text, resets }, and sources is what can run out:
 * { amount } or { percent }. As long as one source is fine, work goes on.
 */
const READ = {
  async ollamacloud(get, base) {
    const { included = {}, purchased = {} } = await get(`${base}/api/balance`);
    const bought = number(purchased.balance_usd ?? 0);
    const more = bought > 0 ? [{ text: `${money(bought)} in credit you bought` }] : [];
    if (included.session && included.weekly) {
      const limits = [['this session', included.session], ['this week', included.weekly]].map(([when, l]) => ({ when, left: percent(number(l.remaining_percent)), resets: l.resets_at }));
      const left = Math.min(...limits.map((l) => l.left));
      return { text: bought > 0 ? `${left}% of plan and ${money(bought)} left` : `${left}% left`, details: [...limits.map((l) => ({ text: `${l.left}% left ${l.when}`, resets: l.resets })), ...more], sources: [{ percent: left }, ...(bought > 0 ? [{ amount: bought }] : [])] };
    }
    const plan = number(included.balance_usd);
    return { text: `${money(plan + bought)} left`, details: [{ text: `${money(plan)} of ${money(number(included.allowance_usd))} in your plan`, resets: included.period?.until }, ...more], sources: [{ amount: plan + bought }] };
  },

  async nanogpt(get, base) {
    const top = base.replace(/\/v1$/, '');
    const [{ usd_balance }, plan] = await Promise.all([get(`${top}/check-balance`, {}), get(`${top}/subscription/v1/usage`).catch(() => null)]);
    const usd = number(usd_balance);
    const quotas = plan?.active ? [['today', plan.dailyInputTokens], ['this week', plan.weeklyInputTokens]].filter(([, q]) => q && typeof q.percentUsed === 'number' && !q.degraded).map(([when, q]) => ({ when, left: percent(100 - q.percentUsed * 100), resets: q.resetAt })) : [];
    if (!quotas.length) return { text: `${money(usd)} left`, details: [], sources: [{ amount: usd }] };
    const left = Math.min(...quotas.map((q) => q.left));
    return { text: `${money(usd)} and ${left}% of plan left`, details: quotas.map((q) => ({ text: `${q.left}% of your plan's tokens left ${q.when}`, resets: q.resets })), sources: [{ amount: usd }, { percent: left }] };
  },

  async deepseek(get, base) {
    const all = ((await get(`${base}/user/balance`)).balance_infos ?? []).map((b) => ({ amount: number(b.total_balance), currency: b.currency === 'CNY' ? 'CNY' : 'USD' }));
    if (!all.length) throw new Error('The answer had no balance in it.');
    const some = all.filter((b) => b.amount > 0);
    const shown = some.length ? some : all.slice(0, 1);
    return { text: `${shown.map((b) => money(b.amount, b.currency)).join(' and ')} left`, details: [], sources: shown.map((b) => ({ amount: b.amount })) };
  },

  async openrouter(get, base) {
    try {
      const { data } = await get(`${base}/credits`);
      const amount = number(data?.total_credits) - number(data?.total_usage);
      return { text: `${money(amount)} left`, details: [], sources: [{ amount }] };
    } catch (err) { if (err.status !== 403) throw err; }
    // Most keys may only see their own spending.
    const { data } = await get(`${base}/key`);
    if (typeof data?.limit_remaining === 'number') return { text: `${money(data.limit_remaining)} left on this key`, details: [{ text: 'This key can\'t see the balance of the whole account.' }], sources: [{ amount: data.limit_remaining }] };
    return { text: `${money(number(data?.usage_monthly))} used this month`, details: [{ text: 'This key can\'t see your balance, only what it spent.' }], sources: [] };
  },
};
/** Services that don't tell an app what is left. */
export const BILLING = { claude: 'https://platform.claude.com/settings/billing', openai: 'https://platform.openai.com/settings/organization/billing/overview' };

export class Balances {
  #found = new Map();
  #jobs = new Map();
  #timers = new Map();

  /** service(id) gives { id, name, baseURL, key }, or null without a key. limit() is the amount to warn below, 0 for never. told remembers who was warned about. */
  constructor({ service, fetch, limit, told, changed = () => {}, low = () => {} }) { Object.assign(this, { service, fetch, limit, told, changed, low }); }

  #isLow({ sources = [] }) {
    const limit = this.limit();
    return limit > 0 && sources.length > 0 && sources.every((s) => ('percent' in s ? s.percent < LOW_PERCENT : s.amount < limit));
  }

  state() { return Object.fromEntries([...this.#found].map(([id, { sources, tried, ...b }]) => [id, { ...b, low: this.#isLow({ sources }) }])); }

  /** Asks a service what is left, at most once a minute, or every ten seconds when the person asks. */
  check(id, asked = false) {
    const p = READ[id] && this.service(id);
    if (!p) return Promise.resolve();
    if (this.#jobs.has(id)) return this.#jobs.get(id);
    if (Date.now() - (this.#found.get(id)?.tried ?? 0) < (asked ? ASKED : OFTEN)) return Promise.resolve();
    const job = this.#check(p).finally(() => { if (this.#jobs.get(id) === job) this.#jobs.delete(id); });
    this.#jobs.set(id, job);
    return job;
  }

  /** After a job: now, or as soon as a minute has passed. */
  after(id) {
    const left = OFTEN - (Date.now() - (this.#found.get(id)?.tried ?? 0));
    if (left <= 0) return this.check(id).catch(() => {});
    if (this.#timers.has(id)) return;
    const t = setTimeout(() => { this.#timers.delete(id); this.check(id).catch(() => {}); }, left + 100);
    t.unref?.();
    this.#timers.set(id, t);
  }

  async #check({ id, name, baseURL, key }) {
    const get = async (url, body) => (await request(this.fetch, url, { key, body, name, tries: 1, signal: AbortSignal.timeout(20_000) })).json();
    let next;
    try { next = { ...await READ[id](get, baseURL.replace(/\/+$/, '')), at: Date.now(), error: null }; } catch (err) {
      const old = this.#found.get(id);
      next = { text: null, details: [], sources: [], at: null, ...old, error: err.name === 'TimeoutError' ? `${name} took too long to answer.` : err.message };
    }
    // The key may have been changed or removed in the meantime.
    if (this.service(id)?.key !== key) return;
    this.#found.set(id, { ...next, tried: Date.now() });
    await this.judge();
    this.changed();
  }

  /** Warns once when a balance drops below the line, and again only after it was above it. */
  async judge() {
    for (const [id, b] of this.#found) {
      const low = this.#isLow(b);
      if (low === this.told.has(id)) continue;
      await this.told.set(id, low);
      if (low) this.low({ name: this.service(id)?.name ?? id, text: b.text });
    }
  }

  async forget(id) { this.#found.delete(id); this.#jobs.delete(id); await this.told.set(id, false); }

  stop() { for (const t of this.#timers.values()) clearTimeout(t); this.#timers.clear(); }
}
