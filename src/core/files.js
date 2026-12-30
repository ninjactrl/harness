// Files a person attaches to a message. A copy is kept by the app, zips are opened, and documents are turned into text.
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { MAX_OUTPUT, SECRET, locate } from './tools.js';
import { unzip } from './zip.js';

const MAX_SIZE = 40e6;
const MAX_TEXT = 5e6;
const MAX_PICTURES = 20;
/** How much of the attached text goes along with the message. The model reads the rest with a tool, when it has tools. */
const ROOM = { tools: 40_000, none: 80_000 };

/** PNG or JPEG, going by the bytes and not the name. */
export function imageType(data) {
  if (data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  return null;
}
const size = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n >= 1000 ? `${Math.round(n / 1000)} KB` : `${n} bytes`);
const isZip = (data) => data.length > 21 && data.readUInt16LE(0) === 0x4b50;

const plain = (xml) => xml.replace(/<[^>]*>/g, '').replace(/&#(x?)([0-9a-f]+);/gi, (all, hex, n) => { const c = parseInt(n, hex ? 16 : 10); return c <= 0x10ffff ? String.fromCodePoint(c) : all; }).replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&apos;', '\'').replaceAll('&amp;', '&');
const byNumber = (a, b) => Number(/(\d+)\.xml$/.exec(a.name)[1]) - Number(/(\d+)\.xml$/.exec(b.name)[1]);

/** The text of a Word, Excel or PowerPoint file. */
function office(data) {
  const all = unzip(data);
  const get = (name) => all.find((e) => e.name === name)?.data().toString('utf8');
  const lines = (xml) => plain(xml.replace(/<(w|a):(tab|br)\/>/g, (_, _p, t) => (t === 'tab' ? '\t' : '\n')).replace(/<\/(w|a):p>/g, '\n')).trim();
  const word = get('word/document.xml');
  if (word) return lines(word);
  const slides = all.filter((e) => /^ppt\/slides\/slide\d+\.xml$/.test(e.name)).sort(byNumber);
  if (slides.length) return slides.map((e, i) => `Slide ${i + 1}\n${lines(e.data().toString('utf8'))}`).join('\n\n');
  const sheets = all.filter((e) => /^xl\/worksheets\/sheet\d+\.xml$/.test(e.name)).sort(byNumber);
  const shared = [...(get('xl/sharedStrings.xml') ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => plain(m[1]));
  const cell = ([, attributes, body = '']) => {
    const value = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? '';
    return `${/r="([A-Z]+\d+)"/.exec(attributes)?.[1] ?? ''}=${/t="s"/.test(attributes) ? shared[value] ?? '' : value ? plain(value) : plain(body)}`;
  };
  return sheets.map((e, i) => `Sheet ${i + 1}\n${[...e.data().toString('utf8').matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)].map((r) => [...r[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].filter((c) => c[2]).map(cell).join('\t')).join('\n')}`).join('\n\n');
}

async function pdf(data) {
  const { extractText, getDocumentProxy } = await import('unpdf');
  const { text } = await extractText(await getDocumentProxy(new Uint8Array(data)), { mergePages: false });
  return text.some((t) => t.trim()) ? text.map((t, i) => `Page ${i + 1}\n${t}`).join('\n\n') : '';
}

/** What a model can get from a file: { type } for a picture, { text } for anything readable, or { why } it can't be read. */
async function look(name, data) {
  const type = imageType(data);
  if (type) return { type };
  const end = path.extname(name).toLowerCase();
  try {
    if (data.subarray(0, 5).toString('latin1') === '%PDF-') { const text = await pdf(data); return text ? { text } : { why: 'a PDF without text, probably scanned' }; }
    if (['.docx', '.xlsx', '.pptx'].includes(end) && isZip(data)) return { text: office(data) };
  } catch { return { why: 'a document that couldn\'t be opened' }; }
  if (data[0] === 0xff && data[1] === 0xfe) return { text: data.subarray(2).toString('utf16le') };
  if (data.subarray(0, 8000).includes(0)) return { why: 'not text' };
  return { text: data.toString('utf8').replace(/^\uFEFF/, '') };
}

export class Files {
  /** Added but not sent yet. */
  #waiting = new Map();
  /** shrink({ data, type }) makes a picture small enough for every service. */
  constructor({ dir, imageFile, shrink = async (p) => p }) { Object.assign(this, { dir, imageFile, shrink }); }

  #home(id) {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('Unknown file.');
    return path.join(this.dir, id);
  }

  /** Removes what no chat uses, such as files that were added and never sent. */
  async start(used) {
    await fs.mkdir(this.dir, { recursive: true });
    for (const d of await fs.readdir(this.dir)) if (!used.has(d)) await fs.rm(path.join(this.dir, d), { recursive: true, force: true });
  }

  /** Takes a file in. Returns what the window shows: { id, name, size, count, pictures }. */
  async add(name, base64) {
    const data = Buffer.from(String(base64), 'base64');
    if (data.length > MAX_SIZE) throw new Error(`${name} is too large. The most is 40 MB.`);
    const label = String(name || 'file').split(/[\\/]/).at(-1).replace(/[\x00-\x1f]/g, '').slice(0, 150) || 'file';
    const zip = isZip(data) && /\.zip$/i.test(label);
    const parts = zip ? unzip(data) : [{ name: label, size: data.length, data: () => data }];
    const id = randomUUID();
    const home = this.#home(id);
    await fs.mkdir(home, { recursive: true });
    try {
      const entries = [];
      for (const [i, part] of parts.entries()) {
        const body = part.data();
        const { type, text, why } = await look(part.name, body);
        // Kept by number, so a name from a zip can't point anywhere.
        await fs.writeFile(path.join(home, String(i)), body);
        const entry = { name: part.name, size: body.length };
        if (type) {
          const small = await this.shrink({ data: body, type });
          if (small && small.data.length <= 5e6) { entry.type = small.type; await fs.writeFile(path.join(home, `${i}.seen`), small.data); } else entry.why = 'a picture that is too large to show';
        } else if (text !== undefined) { entry.text = Math.min(text.length, MAX_TEXT); await fs.writeFile(path.join(home, `${i}.text`), text.slice(0, MAX_TEXT)); } else entry.why = why;
        entries.push(entry);
      }
      const info = { id, name: label, size: data.length, zip, entries };
      await fs.writeFile(path.join(home, 'info.json'), JSON.stringify(info));
      const shown = { id, name: label, size: data.length, ...(zip && { count: entries.length }), pictures: entries.filter((e) => e.type).length };
      this.#waiting.set(id, shown);
      return shown;
    } catch (err) { await fs.rm(home, { recursive: true, force: true }); throw err; }
  }

  /** Takes back a file that wasn't sent. */
  async drop(id) { if (this.#waiting.delete(id)) await this.remove(id); }

  /** The files a message brings along, which must have been added first. */
  take(ids) {
    if (ids.length > 20) throw new Error('Attach up to 20 files at a time.');
    const found = ids.map((id) => this.#waiting.get(id));
    if (found.includes(undefined)) throw new Error('A file is no longer attached. Attach it again.');
    return found;
  }
  sent(files) { for (const f of files) this.#waiting.delete(f.id); }

  remove(id) { return fs.rm(this.#home(id), { recursive: true, force: true }); }
  async #info(id) { return JSON.parse(await fs.readFile(path.join(this.#home(id), 'info.json'), 'utf8')); }
  #text(id, i) { return fs.readFile(path.join(this.#home(id), `${i}.text`), 'utf8'); }

  /** What a model gets with a message: a list of the files, as much of their text as fits, and the pictures. */
  async show(files, { tools, images, room = MAX_PICTURES }) {
    const infos = await Promise.all(files.map((f) => this.#info(f.id)));
    const list = [];
    const texts = [];
    const pictures = [];
    let left = tools ? ROOM.tools : ROOM.none;
    for (const info of infos) {
      const lines = [];
      for (const [i, e] of info.entries.entries()) {
        const full = info.zip ? `${info.name}/${e.name}` : info.name;
        let note = e.why;
        if (e.type) {
          if (images && pictures.length < room) { pictures.push({ type: e.type, name: full, data: (await fs.readFile(path.join(this.#home(info.id), `${i}.seen`))).toString('base64') }); note = `picture ${pictures.length} of those shown with this message`; } else note = images ? 'a picture, not shown because there are too many' : 'a picture, which this model can\'t see';
        } else if (e.text !== undefined) {
          if (SECRET.test(e.name)) note = 'may hold passwords or keys, so its text is left out';
          else if (e.text <= left) { texts.push(`--- Start of ${full} ---\n${await this.#text(info.id, i)}\n--- End of ${full} ---`); left -= e.text; note = 'text below'; } else if (!info.zip && left > 2000) {
            texts.push(`--- Start of ${full} ---\n${(await this.#text(info.id, i)).slice(0, left)}\n--- ${full} goes on. Only the first part is here${tools ? '; read the rest with read_attachment' : ''}. ---`);
            left = 0;
            note = 'first part below';
          } else note = tools ? 'text, read it with read_attachment' : 'text, too long to include';
        }
        if (lines.length < 300) lines.push(`${info.zip ? `  ${e.name}` : full} (${size(e.size)}): ${note}`);
      }
      if (info.zip) list.push(`${info.name} (zip, ${size(info.size)}, ${info.entries.length} files):`);
      list.push(...lines);
      if (info.entries.length > 300) list.push(`  and ${info.entries.length - 300} more`);
    }
    return { text: `[Files the person attached to this message]\n${list.join('\n')}${texts.length ? `\n\n${texts.join('\n\n')}` : ''}\n[End of attached files]`, pictures };
  }

  /** Finds an attachment of this chat by name. The newest one wins when two share a name. */
  async #find(chat, name) {
    const files = chat.messages.flatMap((m) => m.files ?? []);
    const hit = files.findLast((f) => name === f.name) ?? files.findLast((f) => name.startsWith(`${f.name}/`));
    if (!hit) throw new Error(files.length ? `There is no attachment called ${name}. These are attached: ${[...new Set(files.map((f) => f.name))].join(', ')}.` : 'Nothing is attached to this chat.');
    const info = await this.#info(hit.id);
    const inner = name.slice(info.name.length + 1).replace(/\/$/, '');
    const entries = info.entries.map((e, i) => ({ ...e, i })).filter((e) => !inner || e.name === inner || e.name.startsWith(`${inner}/`));
    if (!entries.length) throw new Error(`${info.name} has no ${inner} in it.`);
    return { info, inner, entries };
  }

  tools() {
    const file = { type: 'string', description: 'The name as listed with the message, such as "notes.pdf" or, for something in a zip, "kit.zip/docs/readme.md".' };
    return [{
      name: 'read_attachment', kind: 'read', anywhere: true,
      description: 'Read the text of a file the person attached to this chat, including files in an attached zip, PDFs and Word, Excel and PowerPoint files. Long files come in parts; use start_line to read on. Attached files are not in the project folder.',
      input_schema: { type: 'object', properties: { file, start_line: { type: 'integer', description: 'First line to read, counted from 1. Leave out to start at the top.' } }, required: ['file'], additionalProperties: false },
      needsApproval: ({ file: f }) => SECRET.test(f) && 'This file may hold passwords or keys. Its contents would be sent to the model.',
      run: async ({ file: name, start_line: start = 1 }, { chat }) => {
        const { info, inner, entries } = await this.#find(chat, name);
        if (info.zip && entries[0].name !== inner) return entries.map((e) => `${info.name}/${e.name} (${size(e.size)})`).slice(0, 1000).join('\n');
        const [e] = entries;
        if (e.text === undefined) throw new Error(e.type ? 'This is a picture. Models that can see pictures get it with the message.' : `This can't be read: it is ${e.why}.`);
        const all = (await this.#text(info.id, e.i)).split(/\r?\n/);
        const from = Math.max(1, start) - 1;
        let i = from;
        for (let used = 0; i < all.length && used < MAX_OUTPUT; i++) used += all[i].length + 1;
        const text = all.slice(from, i).join('\n').slice(0, MAX_OUTPUT);
        return i < all.length ? `${text}\n[Lines ${from + 1}-${i} of ${all.length}. Read on with start_line ${i + 1}.]` : text || '(empty file)';
      },
    }, {
      name: 'save_attachment', kind: 'edit',
      description: 'Put a file the person attached into the project folder, exactly as it is. Works for any kind of file, such as a logo. For a zip, name the zip to unpack all of it, or a file or folder in it. It never replaces a file that is already there.',
      input_schema: { type: 'object', properties: { file, to: { type: 'string', description: 'Where it goes, relative to the project folder. A file name for one file, or a folder for a zip or a folder in one.' } }, required: ['file', 'to'], additionalProperties: false },
      run: async ({ file: name, to }, { chat, folder }) => {
        const picture = chat.messages.flatMap((m) => m.images ?? []).findLast((i) => i.name === name);
        if (picture && !chat.messages.some((m) => m.files?.some((f) => f.name === name))) {
          const target = await locate(folder, to);
          if (await fs.stat(target).catch(() => null)) throw new Error(`${to} already exists, so nothing was saved. Pick another place.`);
          await fs.mkdir(path.dirname(target), { recursive: true });
          await fs.copyFile(this.imageFile(picture.id), target, fs.constants.COPYFILE_EXCL);
          return `Saved 1 file to ${to}. It is ${picture.type === 'image/png' ? 'a PNG' : 'a JPEG'}, at most 1568 pixels wide or high.`;
        }
        const { info, inner, entries } = await this.#find(chat, name);
        const one = !info.zip || entries[0].name === inner;
        const plan = [];
        for (const e of entries) {
          // Windows refuses these letters, and names ending in a dot or space.
          const rest = one ? '' : e.name.slice(inner ? inner.length + 1 : 0).split('/').map((p) => p.replace(/[<>:"|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '_')).join('/');
          const target = await locate(folder, path.join(to, rest));
          if (await fs.stat(target).catch(() => null)) throw new Error(`${path.join(to, rest)} already exists, so nothing was saved. Pick another place.`);
          plan.push([path.join(this.#home(info.id), String(e.i)), target]);
        }
        for (const [from, target] of plan) { await fs.mkdir(path.dirname(target), { recursive: true }); await fs.copyFile(from, target, fs.constants.COPYFILE_EXCL); }
        return `Saved ${plan.length === 1 ? '1 file' : `${plan.length} files`} to ${to}.`;
      },
    }];
  }
}
