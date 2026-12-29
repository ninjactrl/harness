export const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids.filter((k) => k !== null && k !== undefined && k !== false));
  return n;
};

const INLINE = /(`+)(.+?)\1|\*\*(.+?)\*\*|(?<![\w*])\*(?!\s)([^*]+?)\*(?!\w)|\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/;

function inline(text) {
  const out = [];
  for (let m; (m = INLINE.exec(text)); text = text.slice(m.index + m[0].length)) {
    if (m.index) out.push(text.slice(0, m.index));
    if (m[2] !== undefined) out.push(el('code', { textContent: m[2] }));
    else if (m[3] !== undefined) out.push(el('strong', {}, ...inline(m[3])));
    else if (m[4] !== undefined) out.push(el('em', {}, ...inline(m[4])));
    else out.push(el('a', { href: m[6], title: m[6], textContent: m[5] }));
  }
  if (text) out.push(text);
  return out;
}

/** Turns a model's Markdown into page elements. Nothing is ever read as HTML. */
export function markdown(source) {
  const root = document.createDocumentFragment();
  const rows = source.split('\n');
  const special = /^(\s*(```|~~~)|#{1,6}\s|\s*[-*+]\s|\s*\d+[.)]\s|>\s?|\|)/;
  const cells = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  for (let i = 0; i < rows.length;) {
    const row = rows[i];
    const fence = /^\s*(```|~~~)/.exec(row);
    let m;
    if (fence) {
      const code = [];
      for (i++; i < rows.length && !rows[i].trim().startsWith(fence[1]); i++) code.push(rows[i]);
      i++;
      root.append(codeBlock(code.join('\n')));
    } else if ((m = /^(#{1,6})\s+(.*)/.exec(row))) {
      root.append(el(`h${Math.min(m[1].length + 2, 6)}`, {}, ...inline(m[2]))); i++;
    } else if ((m = /^\s*([-*+]|\d+[.)])\s/.exec(row))) {
      const ordered = /\d/.test(m[1]);
      const list = el(ordered ? 'ol' : 'ul');
      if (ordered) list.start = parseInt(m[1], 10);
      for (; i < rows.length; i++) {
        const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)/.exec(rows[i]);
        if (item) {
          const li = el('li', {}, ...inline(item[3]));
          if (item[1].length >= 2) li.className = 'deep';
          list.append(li);
        } else if (rows[i].trim() && /^\s+/.test(rows[i]) && !/^\s*```/.test(rows[i])) list.lastChild.append(' ', ...inline(rows[i].trim()));
        else break;
      }
      root.append(list);
    } else if (row.startsWith('|') && /^\|?[\s:|-]+$/.test(rows[i + 1] ?? '') && rows[i + 1].includes('-')) {
      const table = el('table', {}, el('tr', {}, ...cells(row).map((c) => el('th', {}, ...inline(c)))));
      for (i += 2; i < rows.length && rows[i].startsWith('|'); i++) table.append(el('tr', {}, ...cells(rows[i]).map((c) => el('td', {}, ...inline(c)))));
      root.append(el('div', { className: 'scroll' }, table));
    } else if (row.startsWith('>')) {
      const quote = [];
      for (; i < rows.length && rows[i].startsWith('>'); i++) quote.push(rows[i].replace(/^>\s?/, ''));
      root.append(el('blockquote', {}, ...inline(quote.join(' '))));
    } else if (!row.trim()) i++;
    else {
      const para = [row];
      for (i++; i < rows.length && rows[i].trim() && !special.test(rows[i]); i++) para.push(rows[i]);
      root.append(el('p', {}, ...inline(para.join('\n'))));
    }
  }
  return root;
}

function codeBlock(code) {
  const copy = el('button', { type: 'button', className: 'copy', textContent: 'Copy' });
  copy.onclick = async () => { await navigator.clipboard.writeText(code); copy.textContent = 'Copied'; setTimeout(() => { copy.textContent = 'Copy'; }, 1500); };
  return el('div', { className: 'code' }, copy, el('pre', {}, el('code', { textContent: code })));
}
