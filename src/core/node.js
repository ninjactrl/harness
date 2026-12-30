// Many MCP servers and projects need Node.js. When this computer has none, the app gets its own copy.
import path from 'node:path';
import { Program } from './programs.js';

const VERSION = 'v24.24.0';
/** From https://nodejs.org/dist/v24.24.0/SHASUMS256.txt */
const SHA256 = {
  'win-x64.zip': '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc',
  'win-arm64.zip': 'e182bd1026a6811c5ef22d8380dcc0bbb78006f752ee911f830f9b418e0da22f',
  'linux-x64.tar.gz': 'dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937',
  'linux-arm64.tar.gz': 'b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8',
};
const LINUX = process.platform === 'linux';

/** Whether a server's command is one of the programs that come with Node.js, also when it is started through cmd /c. */
export function needsNode(command, args) {
  const name = (w) => w?.split(/[\\/]/).at(-1).toLowerCase().replace(/\.(exe|cmd|bat)$/, '');
  const real = name(command) === 'cmd' && /^\/c$/i.test(args[0] ?? '') ? args[1] : command;
  return ['node', 'npm', 'npx'].includes(name(real)) && !/[\\/]/.test(real) ? name(real) : null;
}

export class Node extends Program {
  constructor({ dataDir, fetch }) {
    super({
      name: 'Node.js', dir: path.join(dataDir, 'node'), file: LINUX ? path.join('bin', 'node') : 'node.exe', fetch,
      arch: (a) => {
        const [name, end] = LINUX ? [`linux-${a}`, 'tar.gz'] : [`win-${a}`, 'zip'];
        return { url: `https://nodejs.org/dist/${VERSION}/node-${VERSION}-${name}.${end}`, sha256: SHA256[`${name}.${end}`], inner: `node-${VERSION}-${name}` };
      },
    });
  }
}
