#!/usr/bin/env node
// Stands in for Git with its credential manager. FAKE_GIT is a folder that holds its accounts and a log.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const dir = process.env.FAKE_GIT;
const file = path.join(dir, 'accounts.json');
let accounts = [];
try { accounts = JSON.parse(readFileSync(file, 'utf8')); } catch { /* nobody yet */ }
const save = () => writeFileSync(file, JSON.stringify(accounts));
const config = Object.fromEntries(Array.from({ length: Number(process.env.GIT_CONFIG_COUNT) || 0 }, (_, i) => [process.env[`GIT_CONFIG_KEY_${i}`], process.env[`GIT_CONFIG_VALUE_${i}`]]));
appendFileSync(path.join(dir, 'log'), `${JSON.stringify({ args, config, token: process.env.GH_TOKEN })}\n`);
const [a, b, c] = args;
if (a === 'credential-manager') {
  if (b === '--version') console.log('3.1.0');
  else if (b === 'get') { const user = /username=(.+)/.exec(readFileSync(0, 'utf8'))[1]; console.log(`protocol=https\nhost=github.com\nusername=${user}\npassword=gho_secret_${user}`); }
  else if (c === 'list') console.error(accounts.join('\n')); // the real one does this too
  else if (c === 'logout') { accounts = accounts.filter((x) => x !== args[3]); save(); }
  else if (c === 'login') {
    if (process.env.FAKE_SIGNIN === 'never') setInterval(() => {}, 1000);
    else setTimeout(() => { accounts.push(accounts.length ? 'second' : 'octo'); save(); }, Number(process.env.FAKE_SIGNIN) || 0);
  }
} else if (a === 'config') {
  if (b !== '--local' || !existsSync('.git/user')) process.exit(1);
  console.log(readFileSync('.git/user', 'utf8'));
} else if (a === 'remote') {
  if (!existsSync('.git/origin')) process.exit(1);
  console.log(readFileSync('.git/origin', 'utf8'));
} else if (a === 'clone') {
  if (args.at(-2).includes('missing')) { console.error('fatal: repository not found'); process.exit(128); }
  mkdirSync(path.join(args.at(-1), '.git'), { recursive: true });
  if (b === '-c') writeFileSync(path.join(args.at(-1), '.git', 'user'), c.split('=')[1]);
  writeFileSync(path.join(args.at(-1), '.git', 'origin'), args.at(-2));
  writeFileSync(path.join(args.at(-1), '.git', 'config'), `[remote "origin"]\n\turl = ${args.at(-2)}\n`);
}
else console.log(`git ran ${args.join(' ')}`);
