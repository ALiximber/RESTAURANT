import { spawn } from 'node:child_process';
import electron from 'electron';
// Tests run on Electron's bundled Node and SQLite, identical to the installed app.
const child = spawn(electron, ['node_modules/vitest/vitest.mjs', 'run', ...process.argv.slice(2)], {
  stdio: 'inherit', windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
});
child.on('exit', code => process.exit(code ?? 1));
