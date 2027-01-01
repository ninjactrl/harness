import { randomUUID } from 'node:crypto';
import { request, lines, fit, picturesOf, ProviderError } from './http.js';

// OpenAI's own list doesn't say which models see images.
const OPENAI_SEES = /^(gpt-4o|gpt-4\.1|gpt-4-turbo|gpt-5|chatgpt-4o|o1$|o1-20|o3$|o3-20|o3-pro|o4-mini)/;
const NOT_CHAT = /embed|whisper|tts|dall-e|image|audio|moderation|transcribe|realtime|sora|rerank/i;

export function toMessages(system, history, keepReasoning) {
  const out = [{ role: 'system', content: system }];
  for (const m of history) {
    if (m.role === 'user') {
      out.push({ role: 'user', content: m.images ? [...(m.text ? [{ type: 'text', text: m.text }] : []), ...m.images.map((i) => ({ type: 'image_url', image_url: { url: `data:${i.type};base64,${i.data}` } }))] : m.text });
    }
    else if (m.role === 'tool') {
      for (const r of m.results) out.push({ role: 'tool', tool_call_id: r.id, content: r.output || '(no output)' });
      // Results can only hold text here, so their pictures follow in a message.
      const made = picturesOf(m);
      if (made) out.push({ role: 'user', content: [{ type: 'text', text: made.text }, ...made.images.map((i) => ({ type: 'image_url', image_url: { url: `data:${i.type};base64,${i.data}` } }))] });
    }
    else if (m.text || m.calls?.length) {
      out.push({
        role: 'assistant',
        content: m.text || null,
        ...(m.calls?.length && { tool_calls: m.calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.input ?? {}) } })) }),
        ...(keepReasoning && m.raw?.type === 'openai' && { reasoning_content: m.raw.reasoning }),
      });
    }
  }
  return out;
}

/** Claude only caches when asked. NanoGPT and OpenRouter each have their own way of asking. */
function caching(id, model, messages) {
  if (!/(^|\/)claude-|^~?anthropic\//.test(model.id)) return {};
  if (id === 'openrouter') return { cache_control: { type: 'ephemeral' } };
  // On NanoGPT, asking is paid for by the request, which would take a model out of the person's subscription.
  if (id === 'nanogpt' && !model.subscription) return { prompt_caching: { enabled: true, cut_after_message_index: messages.length - 1 } };
  return {};
}

/** NanoGPT, OpenAI, OpenRouter, DeepSeek, LM Studio and anything else that speaks the same language. */
export function openaiProvider({ id, name, baseURL, key, fetch }) {
  const base = baseURL.replace(/\/+$/, '');
  return {
    async models() {
      const url = id === 'nanogpt' ? `${base}/models?detailed=true` : `${base}/models`;
      const res = await request(fetch, url, { key, name, signal: AbortSignal.timeout(20000) });
      const { data = [] } = await res.json();
      return data.filter((m) => !NOT_CHAT.test(m.id)).map((m) => ({
        id: m.id,
        name: m.name ?? m.id,
        context: m.context_length ?? null,
        maxOutput: null,
        // Only trust a clear "no". Most services don't say.
        tools: m.capabilities?.tool_calling !== false && (!m.supported_parameters || m.supported_parameters.includes('tools')),
        images: Boolean(m.capabilities?.vision ?? (m.architecture?.input_modalities?.includes('image') || (id === 'openai' && OPENAI_SEES.test(m.id)))),
        efforts: [],
        ...(m.subscription?.included && { subscription: true }),
      })).sort((a, b) => a.name.localeCompare(b.name));
    },

    async turn({ model, system, tools, history, cache, signal, onText, onThinking }) {
      const budget = ((model.context ?? 128000) * 0.8 - 4000) * 3 - system.length;
      const messages = toMessages(system, fit(history, budget), id === 'deepseek');
      const res = await request(fetch, `${base}/chat/completions`, {
        key, name, signal,
        body: {
          model: model.id,
          messages,
          ...(cache && caching(id, model, messages)),
          stream: true,
          stream_options: { include_usage: true },
          ...(model.maxOutput && { [id === 'openai' ? 'max_completion_tokens' : 'max_tokens']: model.maxOutput }),
          ...(tools.length && { tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } })) }),
        },
      });

      let text = '';
      let reasoning = '';
      let finish = null;
      let ended = false;
      let usage = { input: 0, output: 0 };
      const parts = [];
      // Only these two say what a request cost, in dollars.
      const priced = id === 'nanogpt' || id === 'openrouter';
      let cost;
      for await (const line of lines(res)) {
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') { ended = true; break; }
        let j;
        try { j = JSON.parse(data); } catch { continue; }
        if (j.error) throw new ProviderError(`${name}: ${j.error.message ?? JSON.stringify(j.error)}`);
        if (j.usage) usage = { input: j.usage.prompt_tokens ?? 0, output: j.usage.completion_tokens ?? 0 };
        if (priced) {
          const bill = j.x_nanogpt_pricing;
          const dollars = (amount, currency) => (typeof amount === 'number' && amount >= 0 && (currency ?? 'USD') === 'USD' ? amount : undefined);
          cost = dollars(bill?.amount, bill?.currency) ?? dollars(j.usage?.cost, j.usage?.currency) ?? cost;
        }
        const choice = j.choices?.[0];
        if (!choice) continue;
        const d = choice.delta ?? {};
        const think = d.reasoning_content ?? d.reasoning;
        if (typeof think === 'string' && think) { reasoning += think; onThinking(think); }
        if (d.content) { text += d.content; onText(d.content); }
        for (const c of d.tool_calls ?? []) {
          // Some services leave the index out and send each call whole.
          const i = c.index ?? (c.id ? parts.length : parts.length - 1);
          const p = (parts[i] ??= { id: '', name: '', args: '' });
          if (c.id) p.id = c.id;
          if (c.function?.name) p.name = c.function.name;
          p.args += c.function?.arguments ?? '';
        }
        if (choice.finish_reason) finish = choice.finish_reason;
      }
      if (!ended && !finish) throw new ProviderError(`The connection to ${name} dropped before the answer was finished.`);

      const calls = parts.filter((p) => p?.name).map((p) => {
        let input;
        try { input = p.args.trim() ? JSON.parse(p.args) : {}; } catch { input = { INVALID_JSON: p.args }; }
        return { id: /^[\w-]{1,64}$/.test(p.id) ? p.id : `call_${randomUUID().slice(0, 12)}`, name: p.name, input };
      });
      return {
        text, calls, usage: { ...usage, cost },
        raw: reasoning ? { type: 'openai', reasoning } : undefined,
        stop: finish === 'length' ? 'length' : finish === 'content_filter' ? 'refusal' : calls.length ? 'tools' : 'end',
      };
    },
    explain: (err) => err.message,
  };
}
