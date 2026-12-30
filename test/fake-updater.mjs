// Stands in for the updater: the first look finds nothing, later ones find 9.9.9. FAKE_LOG hears about installing.
import { EventEmitter } from 'node:events';
import { appendFileSync } from 'node:fs';

let looks = 0;
const updater = new EventEmitter();
updater.checkForUpdates = async () => {
  if (!looks++) { updater.emit('update-not-available', {}); return null; }
  updater.emit('update-available', { version: '9.9.9' });
  updater.emit('download-progress', { percent: 40 });
  return { downloadPromise: new Promise((r) => setTimeout(() => { updater.emit('update-downloaded', { version: '9.9.9' }); r(); }, 600)) };
};
updater.quitAndInstall = () => appendFileSync(process.env.FAKE_LOG, 'installed\n');
export default updater;
