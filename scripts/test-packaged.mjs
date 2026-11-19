import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { access } from 'node:fs/promises';
const executable = process.env.MESACLOUD_PACKAGED_EXE ?? resolve('release/win-unpacked/MesaCloud Local.exe');
await access(executable);
const child = spawn(process.execPath, ['node_modules/@playwright/test/cli.js', 'test'], {
  stdio: 'inherit', windowsHide: true,
  env: { ...process.env, MESACLOUD_PACKAGED_EXE: executable },
});
child.on('exit', code => process.exit(code ?? 1));
