// Many MCP servers and projects need Node.js. When this computer has none, the app gets its own copy.
import path from 'node:path';
import { Program } from './programs.js';

const VERSION = 'v24.24.0';
/** From https://nodejs.org/dist/v24.24.0/SHASUMS256.txt */
const SHA256 = {
  x64: '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc',
  arm64: 'e182bd1026a6811c5ef22d8380dcc0bbb78006f752ee911f830f9b418e0da22f',
};

/** Whether a server's command is one of the programs that come with Node.js, also when it is started through cmd /c. */
export function needsNode(command, args) {
  const name = (w) => w?.split(/[\\/]/).at(-1).toLowerCase().replace(/\.(exe|cmd|bat)$/, '');
  const real = name(command) === 'cmd' && /^\/c$/i.test(args[0] ?? '') ? args[1] : command;
  return ['node', 'npm', 'npx'].includes(name(real)) && !/[\\/]/.test(real) ? name(real) : null;
}

export class Node extends Program {
  constructor({ dataDir, fetch }) {
    super({
      name: 'Node.js', dir: path.join(dataDir, 'node'), file: 'node.exe', fetch,
      arch: (a) => ({ url: `https://nodejs.org/dist/${VERSION}/node-${VERSION}-win-${a}.zip`, sha256: SHA256[a], inner: `node-${VERSION}-win-${a}` }),
    });
  }
}
