import { randomUUID } from 'node:crypto';
import { request, lines, fit, picturesOf, ProviderError } from './http.js';

export function toMessages(system, history) {
  const out = [{ role: 'system', content: system }];
  for (const m of history) {
    if (m.role === 'user') out.push({ role: 'user', content: m.text, ...(m.images && { images: m.images.map((i) => i.data) }) });
    else if (m.role === 'tool') {
      for (const r of m.results) out.push({ role: 'tool', content: r.output || '(no output)', tool_name: r.name });
      const made = picturesOf(m);
      if (made) out.push({ role: 'user', content: made.text, images: made.images.map((i) => i.data) });
    }
    else if (m.text || m.calls?.length) {
      out.push({
        role: 'assistant',
        content: m.text ?? '',
        ...(m.raw?.type === 'ollama' && { thinking: m.raw.thinking }),
        ...(m.calls?.length && { tool_calls: m.calls.map((c) => ({ function: { name: c.name, arguments: c.input ?? {} } })) }),
      });
    }
  }
  return out;
}

export function ollamaProvider({ name, baseURL, key, fetch, context, cloud }) {
  const base = baseURL.replace(/\/+$/, '');
  return {
    async models() {
      const signal = AbortSignal.timeout(15000);
      const { models = [] } = await (await request(fetch, `${base}/api/tags`, { key, name, signal, tries: 1 })).json();
      return Promise.all(models.map(async (m) => {
        const model = { id: m.name, name: m.name, context: null, maxOutput: null, tools: Boolean(cloud), images: false, efforts: [] };
        try {
          const show = await (await request(fetch, `${base}/api/show`, { key, name, signal, tries: 1, body: { model: m.name } })).json();
          model.context = Object.entries(show.model_info ?? {}).find(([k]) => k.endsWith('.context_length'))?.[1] ?? null;
          model.tools = show.capabilities?.includes('tools') ?? false;
          model.images = show.capabilities?.includes('vision') ?? false;
          model.chat = !show.capabilities || show.capabilities.includes('completion');
        } catch { model.chat = true; }
        return model;
      })).then((all) => all.filter((m) => m.chat));
    },

    async turn({ model, system, tools, history, signal, onText, onThinking }) {
      // Ollama's own default is small and cuts long chats off without saying so.
      // Ollama Cloud always gives a model its full size.
      const num_ctx = cloud ? model.context ?? 128000 : model.own?.context ?? Math.min(model.context ?? context, context);
      const res = await request(fetch, `${base}/api/chat`, {
        key, name, signal,
        body: {
          model: model.id,
          messages: toMessages(system, fit(history, (num_ctx * 0.75 - 1500) * 3 - system.length)),
          stream: true,
          options: { ...(!cloud && { num_ctx }), ...(model.maxOutput && { num_predict: model.maxOutput }) },
          ...(tools.length && { tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } })) }),
        },
      });
      let text = '';
      let thinking = '';
      let last = null;
      const calls = [];
      for await (const line of lines(res)) {
        if (!line.trim()) continue;
        const j = JSON.parse(line);
        if (j.error) throw new ProviderError(`${name}: ${j.error}`);
        if (j.message?.thinking) { thinking += j.message.thinking; onThinking(j.message.thinking); }
        if (j.message?.content) { text += j.message.content; onText(j.message.content); }
        for (const c of j.message?.tool_calls ?? []) {
          calls.push({ id: `call_${randomUUID().slice(0, 12)}`, name: c.function.name, input: c.function.arguments ?? {} });
        }
        if (j.done) last = j;
      }
      if (!last) throw new ProviderError(`The connection to ${name} dropped before the answer was finished.`);
      return {
        text, calls,
        raw: thinking ? { type: 'ollama', thinking } : undefined,
        stop: last.done_reason === 'length' ? 'length' : calls.length ? 'tools' : 'end',
        usage: { input: last.prompt_eval_count ?? 0, output: last.eval_count ?? 0 },
      };
    },
    explain: (err) => err.message,
  };
}
