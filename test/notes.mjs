// Prints what's new in one version, for its release page: node test/notes.mjs 0.5.0
import { readFileSync } from 'node:fs';

const [, notes] = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8').split(`\n## ${process.argv[2]}\n`);
if (!notes) throw new Error(`CHANGELOG.md says nothing about ${process.argv[2]}.`);
console.log(notes.split('\n## ')[0].trim());
