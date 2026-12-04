#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { runQuality, verifyQuality } from './lib/quality-runner.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const { values } = parseArgs({ options: { output: { type: 'string' }, verify: { type: 'boolean' }, report: { type: 'string' }, help: { type: 'boolean' } } });
if (values.help) {
  console.log('npm run quality -- [--output=/existing-parent/new-run]\nnpm run quality:verify -- --report=/outside/run/quality.json');
} else if (values.verify) {
  if (!values.report || values.output) throw new Error('校验需要 --report，不能指定 --output');
  const report = verifyQuality(repo, path.resolve(values.report));
  console.log(`代码验收证据有效：${report.source.revision}（不包含浏览器、镜像和长时观察）`);
} else {
  if (values.report) throw new Error('--report 仅用于 --verify');
  let output = values.output;
  if (!output) {
    const parent = path.join(os.homedir(), '.local/state/composeops/quality');
    fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
    output = path.join(parent, `${new Date().toISOString().replaceAll(':', '-')}-${randomUUID()}`);
  }
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.once('SIGINT', interrupt); process.once('SIGTERM', interrupt);
  try {
    const { file, report } = await runQuality({ repo, output, signal: controller.signal, onProgress: console.log });
    console.log(`${report.status}: ${file}`);
    if (report.source.dirty) console.log('工作区有未提交修改：结果仅用于开发，提交后需重新验收。');
    process.exitCode = report.status === 'passed' ? 0 : 1;
  } finally { process.removeListener('SIGINT', interrupt); process.removeListener('SIGTERM', interrupt); }
}
