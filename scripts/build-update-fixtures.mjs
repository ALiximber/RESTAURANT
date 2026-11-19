import { build, Platform, Arch } from 'electron-builder';
// Keep an existing previous-version installer when exercising a schema upgrade.
for (const number of process.argv.includes('--target-only') ? [2] : [1, 2]) {
  await build({ targets: Platform.WINDOWS.createTarget(['nsis'], Arch.x64), publish: 'never', config: {
    extends: './electron-builder.yml', appId: 'mx.mesacloud.local.updatetest', productName: 'MesaCloud Update Test',
    directories: { output: `artifacts/update-versions/v${number}` },
    extraMetadata: { version: `0.2.1-test.${number}` },
    win: { artifactName: 'MesaCloud-Update-Test-${version}-Setup.${ext}' },
    nsis: { createDesktopShortcut: false, createStartMenuShortcut: false, runAfterFinish: false },
    publish: null,
  } });
}
