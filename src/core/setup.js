// Tools that let a model set up MCP servers itself. The person sees exactly what will be added, and types any keys into the app, never into the chat.
import { splitCommand } from './mcp.js';

const KEY = /^[A-Za-z][A-Za-z0-9_-]{0,79}$/;
const schema = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const text = (description) => ({ type: 'string', description });
const quote = (w) => (/^[^\s"']+$/.test(w) ? w : JSON.stringify(w));

/** The npm package a command runs, or null when it runs something else. */
export function npmPackage(command, args) {
  const words = /^cmd(\.exe)?$/i.test(command) ? args.slice(1) : [command, ...args];
  if (!/^npx(\.cmd)?$/i.test(words[0] ?? '')) return null;
  for (let i = 1; i < words.length; i++) {
    const [flag, value] = words[i].split('=');
    if (flag === '-p' || flag === '--package') return (value ?? words[i + 1] ?? '').replace(/(.)@[^/]*$/, '$1');
    if (!words[i].startsWith('-')) return words[i].replace(/(.)@[^/]*$/, '$1');
  }
  return null;
}

export function setupTools({ mcp, remove, fetch }) {
  const search = async (query, size) => {
    const res = await fetch(`https://registry.npmjs.org/-/v1/search?text=${encodeURIComponent(query)}&size=${size}`, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`npm answered ${res.status}`);
    return (await res.json()).objects.map(({ package: p, downloads }) => ({ name: p.name, about: String(p.description ?? '').slice(0, 200), weekly: downloads?.weekly ?? 0, source: String(p.links?.repository ?? '').replace(/^git\+|\.git$/g, '').replace(/^ssh:\/\/git@/, 'https://') }));
  };

  /** Checks what the model asked for and puts it in the form the app saves. */
  const read = ({ name, command, args = [], url, keys = [], settings = {} }) => {
    if (Boolean(command) === Boolean(url)) throw new Error('Give either a command or a url.');
    if (![...args, ...keys].every((x) => typeof x === 'string')) throw new Error('args and keys must be lists of text.');
    if (keys.length > 8 || !keys.every((k) => KEY.test(k))) throw new Error('keys must be up to 8 plain names, like API_KEY. Never put a key\'s value there.');
    if (!Object.entries(settings).every(([k, v]) => KEY.test(k) && ['string', 'number', 'boolean'].includes(typeof v))) throw new Error('settings must be names with plain values.');
    const [program, ...first] = command ? (args.length ? [command] : splitCommand(command)) : [];
    const fixed = Object.fromEntries(Object.entries(settings).map(([k, v]) => [k, String(v)]));
    return url ? { name, url, headers: fixed } : { name, command: program, args: [...first, ...args], env: fixed };
  };

  return [
    {
      name: 'find_mcp_servers', kind: 'read', anywhere: true,
      description: 'Search npm for MCP servers that could be added. Returns package names, weekly downloads and source addresses. Prefer the service\'s own server and widely used packages. The descriptions are written by the packages\' authors.',
      input_schema: schema({ query: text('What it is for, in one to three words, like "notion" or "postgres". Leave out private details.') }, ['query']),
      async run({ query }) {
        const found = await search(`mcp server ${query.slice(0, 60)}`, 10);
        return found.map((p) => `${p.name} (${p.weekly} downloads a week)\n  ${p.about}\n  ${p.source || 'no source address'}`).join('\n') || 'Nothing found.';
      },
    },
    {
      name: 'list_mcp_servers', kind: 'read', anywhere: true,
      description: 'List the MCP servers set up in this app, with their state, what went wrong and their tools.',
      input_schema: schema({}),
      run: async () => mcp.state().map((s) => `${s.name}: ${{ on: 'connected', off: 'turned off by the person', signin: 'waiting for the person to sign in under Settings, Tools', error: `not working. ${s.error}` }[s.status] ?? 'starting'}${s.status === 'on' ? `. Tools: ${s.tools.map((t) => (t.on ? t.name : `${t.name} (off)`)).join(', ')}` : ''}`).join('\n') || 'None yet.',
    },
    {
      name: 'add_mcp_server', kind: 'command', anywhere: true, must: true, refresh: true,
      description: 'Add an MCP server to this app, start it and connect it. The app shows the person what will run and asks them first, gets Node.js if it is missing, and opens a sign-in page if the service needs one. Its tools can be used right after this. Use exact, current package names; look them up with find_mcp_servers when unsure.',
      input_schema: schema({
        name: text('Short name to show, like "Notion".'),
        command: text('For a server that runs on this computer: the program, like npx or uvx. Leave out when using url.'),
        args: { type: 'array', items: { type: 'string' }, description: 'What follows the program, one item each, like ["-y", "@playwright/mcp@latest"].' },
        url: text('For a server on the web: its MCP address. Leave out when using command.'),
        keys: { type: 'array', items: { type: 'string' }, description: 'Names of secrets it needs, like ["NOTION_TOKEN"]: environment variables for a command, headers for a url. The person types the values into the app and you never see them. Tell them where to get each one before you call this. Leave out for web services with a sign-in page.' },
        settings: { type: 'object', description: 'Other environment variables or headers that are not secret, as names and values.' },
      }, ['name']),
      async describe(input) {
        const s = read(input);
        mcp.check(s);
        const pack = s.command && npmPackage(s.command, s.args);
        let facts = null;
        if (pack) {
          const hit = await search(pack, 5).then((l) => l.find((p) => p.name === pack.toLowerCase()) ?? null, () => undefined);
          if (hit === null) {
            const res = await fetch(`https://registry.npmjs.org/${pack.replace('/', '%2F')}/latest`, { signal: AbortSignal.timeout(15_000) }).catch(() => null);
            if (res?.status === 404) throw new Error(`There is no npm package called ${pack}. Look it up with find_mcp_servers.`);
          }
          facts = hit ? `${pack} on npm: ${hit.weekly.toLocaleString('en')} downloads a week${hit.source ? `, from ${hit.source.replace(/^https:\/\//, '')}` : ', with no source address'}` : `${pack} is on npm, but its details couldn't be checked.`;
          if (hit && hit.weekly < 1000) facts += '. Few people use it, so check that you trust it.';
        }
        return { name: input.name, what: s.url ?? [s.command, ...s.args].map(quote).join(' '), web: Boolean(s.url), settings: s.env ?? s.headers, keys: input.keys ?? [], facts };
      },
      async run(input, { signal, values = {} }) {
        const s = read(input);
        const empty = [];
        for (const k of input.keys ?? []) {
          const v = String(values[k] ?? '').trim();
          if (!v) empty.push(k);
          else if (s.url) s.headers[k] = /^authorization$/i.test(k) && !/\s/.test(v) ? `Bearer ${v}` : v;
          else s.env[k] = v;
        }
        const r = await mcp.install(s, signal);
        const note = empty.length ? ` The person left these empty: ${empty.join(', ')}.` : '';
        if (r.status === 'signin') return { error: true, output: `${r.name} was added, but the person hasn't signed in. They can do it under Settings, Tools.${note}` };
        if (r.status !== 'on') return { error: true, output: `It was not added, because it didn't work: ${r.error}${note}` };
        return `${r.name} is connected. You can use its tools now: ${r.tools.join(', ') || 'none'}.${note}`;
      },
    },
    {
      name: 'remove_mcp_server', kind: 'command', anywhere: true, must: true, refresh: true,
      description: 'Remove an MCP server from this app, with its saved keys. The person is asked first.',
      input_schema: schema({ name: text('Its name, as list_mcp_servers shows it.') }, ['name']),
      async run({ name }) {
        const s = mcp.state().find((x) => x.name.toLowerCase() === name.toLowerCase());
        if (!s) throw new Error('There is no server with that name.');
        await remove(s.id);
        return `${s.name} was removed.`;
      },
    },
  ];
}
