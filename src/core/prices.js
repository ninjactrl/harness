// What Claude charges, in US dollars for a million tokens: [input, output, cache write, cache read]. Claude reports tokens, not money.
// From https://platform.claude.com/docs/en/about-claude/pricing. A model that isn't listed shows no cost, rather than a guess.
const PRICES = {
  'fable-5-2': [8, 40, 10, 0.2], 'mythos-5-2': [8, 40, 10, 0.2],
  'fable-5-1': [10, 50, 12.5, 0.25], 'mythos-5-1': [10, 50, 12.5, 0.25],
  'fable-5': [10, 50, 12.5, 1], 'mythos-5': [10, 50, 12.5, 1],
  'opus-5-6': [4, 20, 5, 0.2], 'opus-5-5': [4, 20, 5, 0.2], 'opus-5': [5, 25, 6.25, 0.5],
  'opus-4-8': [5, 25, 6.25, 0.5], 'opus-4-7': [5, 25, 6.25, 0.5], 'opus-4-6': [5, 25, 6.25, 0.5], 'opus-4-5': [5, 25, 6.25, 0.5],
  'opus-4-1': [15, 75, 18.75, 1.5], 'opus-4': [15, 75, 18.75, 1.5],
  'sonnet-5-6': [2, 10, 2.5, 0.1], 'sonnet-5-5': [2, 10, 2.5, 0.1], 'sonnet-5': [2, 10, 2.5, 0.2],
  'sonnet-4-6': [3, 15, 3.75, 0.3], 'sonnet-4-5': [3, 15, 3.75, 0.3], 'sonnet-4': [3, 15, 3.75, 0.3],
  'haiku-5-5': [0.1, 0.5, 0.125, 0.01], 'haiku-4-5': [1, 5, 1.25, 0.1],
};
/** Haiku 5.5 costs more for a long request. */
const LONG = { 'haiku-5-5': [0.5, 2.5, 0.625, 0.05] };

/** The cost of one Claude request in dollars, or undefined for a model without a known price. */
export function claudeCost(model, u) {
  const name = String(model).replace(/^claude-/, '').replace(/-\d{8}$/, '');
  const read = u.cache_read_input_tokens ?? 0;
  const write = u.cache_creation_input_tokens ?? 0;
  const price = (u.input_tokens + read + write > 100_000 && LONG[name]) || PRICES[name];
  if (!price) return undefined;
  return (u.input_tokens * price[0] + u.output_tokens * price[1] + write * price[2] + read * price[3]) / 1e6;
}
