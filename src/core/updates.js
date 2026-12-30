// New versions come from the app's releases on GitHub. They download by themselves and go in when the person says so, or when the app is next closed.
import { pageText } from './web.js';

const DAY = 24 * 60 * 60 * 1000;

export class Updates {
  #s = { status: 'idle', version: null, notes: '', percent: 0, error: null };
  #asked = false;

  /** updater is electron-updater's, or null where the app can't replace itself. auto() says whether to look without being asked. password means the system asks for it to install. before() runs right before the app is replaced. */
  constructor({ updater, current, auto = () => true, changed = () => {}, password = false, before = () => {} }) {
    Object.assign(this, { updater, current, auto, changed, password, before });
    if (!updater) return;
    updater.autoDownload = true;
    // Closing the app shouldn't end in a question for a password.
    updater.autoInstallOnAppQuit = !password;
    updater.logger = null;
    updater.on('update-available', (i) => this.#to({ status: 'downloading', percent: 0, version: i.version, notes: this.#notes(i.releaseNotes) }));
    updater.on('download-progress', (p) => { const percent = Math.floor(p.percent); if (percent !== this.#s.percent) this.#to({ percent }); });
    updater.on('update-not-available', () => this.#to({ status: 'latest' }));
    updater.on('update-downloaded', (i) => this.#to({ status: 'ready', version: i.version, notes: this.#notes(i.releaseNotes) }));
    updater.on('error', (err) => this.#failed(err));
  }

  start() {
    if (!this.updater) return;
    const look = () => { if (this.auto()) this.#check(false); };
    this.first = setTimeout(look, 5000);
    this.daily = setInterval(look, DAY);
  }

  stop() { clearTimeout(this.first); clearInterval(this.daily); }

  state() { return { ...this.#s, current: this.current, possible: Boolean(this.updater), password: this.password }; }

  check() {
    if (!this.updater) throw new Error('Only the installed app can update itself.');
    return this.#check(true);
  }

  async #check(asked) {
    if (['checking', 'downloading', 'ready'].includes(this.#s.status)) return;
    this.#asked = asked;
    this.#to({ status: 'checking', error: null });
    try {
      const found = await this.updater.checkForUpdates();
      await found?.downloadPromise;
    } catch (err) { this.#failed(err); }
  }

  /** Closes the app, puts the new version in and opens it again. */
  install() {
    if (this.#s.status !== 'ready') throw new Error('There is no update to install yet.');
    // A phone that asked for this gets its answer before the app goes.
    this.#asked = true;
    setTimeout(() => { this.before(); this.updater.quitAndInstall(true, true); }, 500);
  }

  #failed(err) {
    // A look nobody asked for fails quietly, for example without internet. The next one tries again.
    if (this.#asked) this.#to({ status: 'error', error: /ENOTFOUND|ERR_INTERNET|ERR_NAME|ECONN|ETIMEDOUT|ERR_NETWORK/.test(`${err.code} ${err.message}`) ? 'GitHub can\'t be reached. Check your internet connection.' : `The update didn't work: ${String(err.message).split('\n')[0].slice(0, 200)}` });
    else this.#to({ status: 'idle' });
  }

  #notes(notes) { return pageText(typeof notes === 'string' ? notes : '').replace(/^#+ /gm, '').slice(0, 4000); }

  #to(changes) { Object.assign(this.#s, changes); this.changed(); }
}
