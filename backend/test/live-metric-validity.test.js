import './helpers/isolated-db.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseContainerStat } from '../src/services/stats.js';
import { containerMetricValues } from '../src/lib/container-metric-values.js';

test('实时空采样保持未知，不将缺失 CPU、内存与 IO 变成零值', () => {
  const stat = parseContainerStat({});
  for (const field of ['cpuPercent', 'memUsage', 'memLimit', 'memUsageMB', 'memLimitMB', 'memPercent']) assert.equal(stat[field], null, field);
  assert.equal(stat.cpuReady, false); assert.equal(stat.memReady, false);
  assert.deepEqual(stat.netIO, { rxBytes: null, txBytes: null });
  assert.deepEqual(stat.blockIO, { readBytes: null, writeBytes: null });
});

test('实时指标保留明确报告的零值，CPU 无增量表示真正空闲', () => {
  const stat = parseContainerStat({ cpu_stats: { cpu_usage: { total_usage: 10 }, system_cpu_usage: 200, online_cpus: 2 },
    precpu_stats: { cpu_usage: { total_usage: 10 }, system_cpu_usage: 100 },
    memory_stats: { usage: 0, limit: 100 }, networks: { eth0: { rx_bytes: 0, tx_bytes: 0 } },
    blkio_stats: { io_service_bytes_recursive: [] } });
  assert.equal(stat.cpuPercent, 0); assert.equal(stat.cpuReady, true);
  assert.equal(stat.memUsageMB, 0); assert.equal(stat.memPercent, 0); assert.equal(stat.memReady, true);
  assert.deepEqual(stat.netIO, { rxBytes: 0, txBytes: 0 }); assert.deepEqual(stat.blockIO, { readBytes: 0, writeBytes: 0 });
});

test('只缺内存上限时仍保留可信用量，不推测占用比例', () => {
  const raw = { memory_stats: { usage: 2 * 1024 ** 2, stats: { inactive_file: 1024 ** 2 } } };
  assert.equal(containerMetricValues(raw).memoryUsed, 1024 ** 2);
  const stat = parseContainerStat(raw);
  assert.equal(stat.memUsageMB, 1); assert.equal(stat.memReady, true); assert.equal(stat.memPercent, null); assert.equal(stat.memLimit, null);
});

test('非法计数器、CPU 重置和部分网卡缺项不会产生可信实时数值', () => {
  for (const usage of [null, '', true, '42', -1, Infinity, NaN]) assert.equal(parseContainerStat({ memory_stats: { usage, limit: 100 } }).memUsageMB, null);
  const stat = parseContainerStat({ cpu_stats: { cpu_usage: { total_usage: 1 }, system_cpu_usage: 200, online_cpus: 2 },
    precpu_stats: { cpu_usage: { total_usage: 10 }, system_cpu_usage: 100 },
    networks: { eth0: { rx_bytes: 15, tx_bytes: 20 }, eth1: { rx_bytes: 10 } },
    blkio_stats: { io_service_bytes_recursive: [{ op: 'Read', value: -1 }, { op: 'Write', value: 10 }] } });
  assert.equal(stat.cpuPercent, null); assert.equal(stat.cpuReady, false);
  assert.deepEqual(stat.netIO, { rxBytes: 25, txBytes: null }); assert.deepEqual(stat.blockIO, { readBytes: null, writeBytes: 10 });
});
