// Connect directly to an existing PM2 RPC socket. Never call PM2.connect/CLI,
// which can start a daemon as a side effect when the old daemon disappears.
const path = require('node:path'),
  fs = require('node:fs'),
  { createRequire } = require('node:module');
const [root, home, action, target] = process.argv.slice(2),
  requirePm2 = createRequire(path.join(root, 'package.json'));
function dependency(local, names) {
  if (fs.existsSync(path.join(root, local))) return require(path.join(root, local));
  for (const name of names)
    try {
      return requirePm2(name);
    } catch {}
  throw Error('Unsupported PM2 RPC dependencies');
}
const axon = dependency('modules/pm2-axon', ['pm2-axon', '@pm2/axon']),
  rpc = dependency('modules/pm2-axon-rpc', ['pm2-axon-rpc', '@pm2/axon-rpc']);
const socket = axon.socket('req'),
  client = new rpc.Client(socket),
  timer = setTimeout(() => finish(Error('PM2 RPC timeout')), 8000);
let done = false;
function finish(error, value) {
  if (done) return;
  done = true;
  clearTimeout(timer);
  socket.close();
  if (error) {
    process.stderr.write('PM2 native request failed: ' + String(error.message || error));
    process.exitCode = 1;
  } else process.stdout.write(JSON.stringify(value));
}
function call(method, args) {
  return new Promise((resolve, reject) =>
    client.call(method, args, (error, result) => (error ? reject(error) : resolve(result))),
  );
}
socket.once('error', finish);
socket.once('connect', async () => {
  try {
    const list = await call('getMonitorData', {});
    if (action === 'list') {
      finish(
        null,
        list.map((p) => ({
          pm_id: p.pm_id,
          name: p.name,
          pid: p.pid,
          monit: p.monit,
          pm2_env: {
            status: p.pm2_env?.status,
            created_at: p.pm2_env?.created_at,
            pm_uptime: p.pm2_env?.pm_uptime,
            namespace: p.pm2_env?.namespace,
            restart_time: p.pm2_env?.restart_time,
          },
        })),
      );
      return;
    }
    const expected = JSON.parse(target),
      p = list.find(
        (p) =>
          String(p.pm_id) === expected.nativeId &&
          p.name === expected.name &&
          String(p.pm2_env?.created_at || '') === expected.createdAt,
      );
    if (!p || (p.pid || null) !== expected.pid) throw Error('PM2 identity changed');
    if (action === 'logs') {
      let text = '';
      for (const file of [p.pm2_env.pm_out_log_path, p.pm2_env.pm_err_log_path].filter(Boolean)) {
        const fd = fs.openSync(file, 'r');
        try {
          const stat = fs.fstatSync(fd);
          if (!stat.isFile() || stat.size > 1024 * 1024)
            throw Error('PM2 log exceeds bounded snapshot; use native log rotation');
          text += fs.readFileSync(fd, 'utf8') + '\n';
        } finally {
          fs.closeSync(fd);
        }
      }
      finish(null, { text });
      return;
    }
    if (!['start', 'stop', 'restart'].includes(action)) throw Error('Unsupported action');
    // PM2 uses restartProcessId to start a stopped entry. Recheck the daemon
    // state before that RPC so a stale start does not restart an online service.
    if (action === 'start' && !['stopped', 'errored'].includes(p.pm2_env?.status))
      throw Error('PM2 service is no longer stopped');
    await call(
      action === 'stop' ? 'stopProcessId' : 'restartProcessId',
      action === 'stop' ? Number(p.pm_id) : { id: Number(p.pm_id), env: {} },
    );
    finish(null, { sent: true });
  } catch (e) {
    finish(e);
  }
});
socket.connect(path.join(home, 'rpc.sock'));
