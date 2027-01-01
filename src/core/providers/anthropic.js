import Anthropic from '@anthropic-ai/sdk';
import { claudeCost } from '../prices.js';

// On a refusal, these models can hand the request to another Claude model inside the same call.
const HAS_FALLBACK = /^claude-(opus-5|sonnet-5-[56]|fable-5)/;

/** After a fallback, the declined model's thinking and tool calls must not be sent back. */
export function echoable(content) {
  const last = content.findLastIndex((b) => b.type === 'fallback');
  return content.filter((b, i) => {
    if (b.type === 'text') return b.text !== '';
    return i >= last || b.type === 'fallback';
  });
}

export function toMessages(history) {
  const out = [];
  for (const m of history) {
    if (m.omit) continue;
    if (m.role === 'user') {
      out.push({ role: 'user', content: m.images ? [...m.images.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.type, data: i.data } })), ...(m.text.trim() ? [{ type: 'text', text: m.text }] : [])] : m.text });
    }
    else if (m.role === 'tool') {
      out.push({
        role: 'user',
        content: m.results.map((r) => ({ type: 'tool_result', tool_use_id: r.id, content: r.images ? [{ type: 'text', text: r.output || '(no output)' }, ...r.images.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.type, data: i.data } }))] : r.output || '(no output)', is_error: Boolean(r.error) })),
      });
    } else if (m.raw?.type === 'anthropic') out.push({ role: 'assistant', content: m.raw.content });
    else {
      const content = [];
      if (m.text?.trim()) content.push({ type: 'text', text: m.text });
      for (const c of m.calls ?? []) content.push({ type: 'tool_use', id: c.id, name: c.name, input: c.input ?? {} });
      if (content.length) out.push({ role: 'assistant', content });
    }
  }
  return out;
}

export function anthropicProvider({ key, baseURL }) {
  // Without a saved key the SDK looks for one itself: ANTHROPIC_API_KEY or an `ant auth login` sign-in.
  const client = new Anthropic({ ...(key && { apiKey: key }), ...(baseURL && { baseURL }) });

  return {
    async models() {
      const list = [];
      for await (const m of client.models.list()) {
        const caps = m.capabilities;
        list.push({
          id: m.id,
          name: m.display_name,
          context: m.max_input_tokens ?? null,
          maxOutput: m.max_tokens ?? null,
          tools: true,
          images: caps?.image_input?.supported ?? true,
          efforts: ['low', 'medium', 'high', 'xhigh', 'max'].filter((e) => caps?.effort?.[e]?.supported),
          adaptive: Boolean(caps?.thinking?.types?.adaptive?.supported),
        });
      }
      return list;
    },

    async turn({ model, system, tools, history, effort, cache, signal, onText, onThinking }) {
      const fallback = HAS_FALLBACK.test(model.id);
      const params = {
        model: model.id,
        max_tokens: Math.min(model.maxOutput ?? 16000, 64000),
        system,
        messages: toMessages(history),
        ...(cache && { cache_control: { type: 'ephemeral' } }),
        ...(tools.length && {
          tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema, eager_input_streaming: true })),
        }),
        ...(model.adaptive && { thinking: { type: 'adaptive', display: 'summarized' } }),
        ...(model.efforts?.includes(effort) && { output_config: { effort } }),
        ...(fallback && { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }),
      };

      let message;
      for (let attempt = 0; ; attempt++) {
        let shown = false;
        try {
          const stream = client.beta.messages.stream(params, { signal });
          for await (const e of stream) {
            if (e.type !== 'content_block_delta') continue;
            if (e.delta.type === 'text_delta') { shown = true; onText(e.delta.text); }
            else if (e.delta.type === 'thinking_delta') onThinking(e.delta.thinking);
          }
          message = await stream.finalMessage();
          break;
        } catch (err) {
          // Broken tool input or a dropped connection is worth one more try. A real API error is not.
          if (signal?.aborted || shown || err instanceof Anthropic.APIError || attempt >= 2) throw err;
        }
      }

      const content = echoable(message.content);
      const usage = {
        input: message.usage.input_tokens + (message.usage.cache_read_input_tokens ?? 0) + (message.usage.cache_creation_input_tokens ?? 0),
        output: message.usage.output_tokens,
        cost: claudeCost(message.model, message.usage),
      };
      const text = content.filter((b) => b.type === 'text').map((b) => b.text).join('');
      if (message.stop_reason === 'refusal') {
        return { text, calls: [], stop: 'refusal', usage };
      }
      return {
        text,
        calls: content.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, input: b.input })),
        raw: content.length ? { type: 'anthropic', content } : undefined,
        stop: { tool_use: 'tools', max_tokens: 'length', model_context_window_exceeded: 'length' }[message.stop_reason] ?? 'end',
        usage,
        servedBy: message.model !== model.id ? message.model : undefined,
      };
    },

    explain(err) {
      if (err instanceof Anthropic.AuthenticationError) return 'Claude did not accept the API key. Check it in Settings.';
      if (err instanceof Anthropic.PermissionDeniedError) return `This API key is not allowed to do that: ${err.message}`;
      if (err instanceof Anthropic.RateLimitError) return 'Claude is limiting how fast this key can send requests. Wait a minute and try again.';
      if (err instanceof Anthropic.APIConnectionError) return 'Could not reach Claude. Check the internet connection.';
      if (/authentication method|apiKey/i.test(err.message)) return 'Add a Claude API key in Settings first.';
      return err.message;
    },
  };
}
