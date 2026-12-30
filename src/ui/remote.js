// In the app, the window talks to the engine directly. On a phone, this does the same job over the web.
const stopHere = (title, text) => {
  document.body.innerHTML = '<main class="alone"><div class="brand"><img src="wordmark.png" alt="NinjaCtrl"><span>Harness</span></div><h1></h1><p></p></main>';
  document.querySelector('h1').textContent = title;
  document.querySelector('p').textContent = text;
  return new Promise(() => {});
};
const AWAY = 'Can\'t reach your computer. Check that it is on and awake, and that NinjaCtrl Harness is running.';

async function post(url, body) {
  let res;
  try { res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); } catch { throw new Error(AWAY); }
  let reply;
  try { reply = await res.json(); } catch { throw new Error(AWAY); }
  return { status: res.status, ...reply };
}

if (!window.harness) {
  document.head.append(Object.assign(document.createElement('link'), { rel: 'manifest', href: '/manifest.json' }));
  const secret = location.hash.slice(1);
  if (secret) {
    history.replaceState(null, '', '/');
    const r = await post('/api/pair', { secret }).catch((err) => ({ error: err.message }));
    if (r.error) await stopHere('This phone wasn\'t added', r.error);
  }
  const first = await post('/api/call', { name: 'state' }).catch((err) => ({ error: err.message }));
  if (first.status === 401) {
    const waiting = stopHere('Link this phone', 'On your computer, open NinjaCtrl Harness, then Settings, Phone, Add a phone, and scan the code with this phone\'s camera.');
    // The app on an iPhone's home screen can't be opened by scanning, so a code can be pasted too.
    const form = document.createElement('form');
    form.innerHTML = '<input aria-label="Code" placeholder="Or paste a code" autocomplete="off" autocapitalize="off" spellcheck="false" required><button class="primary">Link</button>';
    const wrong = Object.assign(document.createElement('p'), { className: 'error' });
    form.onsubmit = async (e) => {
      e.preventDefault();
      const r = await post('/api/pair', { secret: form.querySelector('input').value.trim().split('#').at(-1) }).catch((err) => ({ error: err.message }));
      if (r.error) wrong.textContent = r.error; else location.replace('/');
    };
    document.querySelector('.alone').append(form, wrong);
    await waiting;
  }
  if (first.error) await stopHere('Your computer isn\'t answering', first.error);

  let tell = () => {};
  let source;
  let lost = false;
  const connect = () => {
    source?.close();
    source = new EventSource('/api/events');
    source.onmessage = (e) => tell(JSON.parse(e.data));
    source.onopen = () => { if (lost) { lost = false; tell({ type: 'back' }); } };
    source.onerror = () => { lost = true; if (source.readyState === EventSource.CLOSED) setTimeout(connect, 5000); };
  };
  connect();
  document.addEventListener('visibilitychange', () => { if (!document.hidden && source.readyState !== EventSource.OPEN) { lost = true; connect(); } });

  window.harness = {
    async call(name, ...args) {
      if (name === 'openLink') { if (/^https:\/\//i.test(args[0])) window.open(args[0], '_blank', 'noopener'); return {}; }
      try {
        const r = await post('/api/call', { name, args });
        if (r.status === 401) location.reload();
        return r;
      } catch (err) { return { error: err.message }; }
    },
    onEvent: (fn) => { tell = fn; },
  };
}
