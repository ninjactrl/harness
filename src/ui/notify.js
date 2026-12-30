// The notifications switch on a phone.
import { el } from './markdown.js';

const able = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const bytes = (s) => Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));

/** Where this phone gets its notifications, asked anew when the computer has a new key. */
async function subscription(key) {
  const { pushManager } = await navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready);
  const want = bytes(key);
  let sub = await pushManager.getSubscription();
  const had = sub?.options?.applicationServerKey;
  if (had && String(new Uint8Array(had)) !== String(want)) { await sub.unsubscribe(); sub = null; }
  sub ??= await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: want });
  return sub.toJSON();
}

/** A phone can change its address for notifications by itself, so the computer gets the current one at every start. */
export async function keepNotifications(call) {
  if (!able() || Notification.permission !== 'granted') return;
  const { on, key } = await call('notifications');
  if (on) await call('notifyAddress', await subscription(key));
}

export async function drawNotifications(box, call, attempt, toast) {
  const say = (textContent, className = '') => el('p', { className, textContent });
  const parts = [el('h3', { textContent: 'Notifications on this phone' }), say('Hear it when a job is done, runs into a problem or needs your OK, even when your phone is locked.')];
  if (!able()) {
    if (navigator.maxTouchPoints > 0 && /iPhone|iPad|Macintosh/.test(navigator.userAgent)) parts.push(...homeScreen(call, attempt, toast));
    else parts.push(say('This browser can\'t show notifications. On Android, open the app in Chrome.', 'warn'));
    return box.replaceChildren(...parts);
  }
  const { on, key } = await call('notifications');
  const test = el('button', { type: 'button', className: 'quiet', textContent: 'Send a test', onclick: attempt(async () => { await call('notifyTest'); toast('Sent. It should arrive in a few seconds.'); }) });
  const sw = el('input', { type: 'checkbox', checked: on && Notification.permission === 'granted' });
  test.hidden = !sw.checked;
  sw.onchange = attempt(async () => {
    const want = sw.checked;
    sw.disabled = true;
    try {
      if (want) {
        // Phones only allow this question straight after a tap, so nothing may come before it.
        if (await Notification.requestPermission() !== 'granted') throw new Error('Your phone blocks notifications for this app. Allow them in your phone\'s settings, then try again.');
        await call('notifyAddress', await subscription(key));
      }
      await call('notifySet', want);
      test.hidden = !want;
    } catch (err) { sw.checked = !want; throw err; } finally { sw.disabled = false; }
  });
  parts.push(el('label', { className: 'choice' }, sw, 'Send notifications to this phone'), el('div', { className: 'row spaced' }, test),
    say('Your phone\'s own settings decide on the sound. Nothing sounds while you have the app open in front of you.'));
  box.replaceChildren(...parts);
}

/** An iPhone only gives notifications to apps on its home screen, and those start without this browser's link. */
function homeScreen(call, attempt, toast) {
  const code = el('div', {});
  const get = el('button', { type: 'button', className: 'primary', textContent: 'Get a code', onclick: attempt(async () => {
    const text = el('input', { value: await call('homeCode'), readOnly: true, ariaLabel: 'Code for the app on your home screen' });
    code.replaceChildren(el('div', { className: 'row spaced' }, text, el('button', { type: 'button', className: 'quiet', textContent: 'Copy', onclick: attempt(async () => { text.select(); await navigator.clipboard.writeText(text.value); toast('Copied'); }) })),
      el('p', { textContent: 'It works once, for 10 minutes. Don\'t share it.' }));
  }) });
  return [el('p', { textContent: 'An iPhone or iPad only allows this for apps on the home screen:' }),
    el('ol', {}, el('li', { textContent: 'In Safari, press Share, then Add to Home Screen.' }), el('li', { textContent: 'Get a code here and copy it.' }), el('li', { textContent: 'Open Harness from your home screen. If it asks for a link, paste the code. This moves the link, so use that app from then on.' }), el('li', { textContent: 'There, open Settings, Notifications and turn them on.' })),
    get, code];
}
