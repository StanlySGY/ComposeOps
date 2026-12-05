#!/usr/bin/env node
import { mkdir, readFile, writeFile, rename, symlink, rm, chmod } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import { hash, run } from './common.mjs';
if (process.getuid() === 0) throw Error('请用需要管理服务的普通宿主用户执行，不要使用 sudo');
const files = [
  'common.mjs',
  'server.mjs',
  'systemd.mjs',
  'process.mjs',
  'pidfd_signal.py',
  'managed.mjs',
  'optional.mjs',
  'openvpn3.mjs',
  'health.mjs',
  'storage.mjs',
  'housekeeping.mjs',
  'docker-storage.mjs',
  'pm2-rpc.cjs',
];
const source = path.dirname(fileURLToPath(import.meta.url)),
  base = path.join(os.homedir(), '.local/lib/composeops-service-host'),
  stateDir = path.join(os.homedir(), '.local/state/composeops/service-host'),
  configDir = path.join(os.homedir(), '.config/composeops'),
  configPath = path.join(configDir, 'service-host.json'),
  socketDir = path.join(stateDir, 'socket');
const content = await Promise.all(files.map((f) => readFile(path.join(source, f), 'utf8')));
const redactors = ['secret-redactor', 'redaction'];
for (const name of redactors) {
  files.push(name + '.mjs');
  content.push(
    (await readFile(path.resolve(source, '../../backend/src/lib/' + name + '.js'), 'utf8')).replace(
      "'./redaction.js'",
      "'./redaction.mjs'",
    ),
  );
}
files.push('domain.mjs');
content.push(await readFile(path.resolve(source, '../../backend/src/services/service-platform/domain.js'), 'utf8'));
content[files.indexOf('server.mjs')] = content[files.indexOf('server.mjs')].replace("'../../backend/src/services/service-platform/domain.js'", "'./domain.mjs'");
content[0] = content[0].replace("'../../backend/src/lib/secret-redactor.js'", "'./secret-redactor.mjs'");
const revision = hash(content.join('\n')).slice(0, 16),
  release = path.join(base, 'releases', revision);
for (const dir of [base, release, stateDir, configDir, socketDir]) await mkdir(dir, { recursive: true, mode: 0o700 });
for (let i = 0; i < files.length; i++) {
  await writeFile(path.join(release, files[i]), content[i]);
  await chmod(path.join(release, files[i]), 0o600);
}
// Verify the packaged imports before switching the running service to this release.
await import(pathToFileURL(path.join(release, 'server.mjs')).href);
try {
  await writeFile(
    configPath,
    JSON.stringify(
      {
        socketPath: path.join(socketDir, 'service-host.sock'),
        stateDir,
        allowedUnits: [],
        allowEnrollment: true,
        allowProcessStop: true,
        allowRegistration: true,
      },
      null,
      2,
    ) + '\n',
    { mode: 0o600, flag: 'wx' },
  );
} catch (e) {
  if (e.code !== 'EEXIST') throw e;
}
const config = JSON.parse(await readFile(configPath, 'utf8'));
if (!path.isAbsolute(config.socketPath) || !path.isAbsolute(config.stateDir)) throw Error('已有配置路径无效');
await chmod(configPath, 0o600);
await rm(path.join(base, 'next'), { force: true });
await symlink(release, path.join(base, 'next'));
await rename(path.join(base, 'next'), path.join(base, 'current'));
const quote = (s) => '"' + s.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%') + '"';
const unitDir = path.join(os.homedir(), '.config/systemd/user');
await mkdir(unitDir, { recursive: true });
const unit = `[Unit]\nDescription=ComposeOps local service connector\nAfter=default.target\n[Service]\nType=simple\nExecStart=${quote(process.execPath)} ${quote(path.join(base, 'current/server.mjs'))}\nEnvironment=${quote('COMPOSEOPS_SERVICE_HOST_CONFIG=' + configPath)}\nRestart=on-failure\nRestartSec=3\nUMask=0077\nNoNewPrivileges=yes\n[Install]\nWantedBy=default.target\n`;
await writeFile(path.join(unitDir, 'composeops-service-host.service'), unit, { mode: 0o600 });
await run('systemctl', ['--user', 'daemon-reload']);
await run('systemctl', ['--user', 'enable', 'composeops-service-host.service']);
await run('systemctl', ['--user', 'restart', 'composeops-service-host.service']);
console.log(
  JSON.stringify({
    installed: true,
    revision,
    configPath,
    socketDirectory: path.dirname(config.socketPath),
    composeOverlay: 'docker-compose.service-host.yml',
  }),
);
