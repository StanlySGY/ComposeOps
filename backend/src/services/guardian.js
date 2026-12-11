/**
 * 守护模式(Guardian):告警事件驱动的 AI 自动诊断。
 *
 * 定位是"半自动自愈"的第一环:告警产生 → AI 自动读取容器状态/日志给出根因假设
 * 与带风险标注的处置建议 → 结果随事件持久化到事件中心,由人决定是否执行。
 * 刻意不让模型直接动手:处置动作的执行走既有确认门/操作锁体系。
 *
 * 触发:recordAlertEventAndNotify 之后 fire-and-forget(带 key 级冷却,防止
 * 告警抖动期反复调用 LLM);也可在事件中心对单条事件手动触发。
 */

import { getSetting, setSetting } from '../lib/db.js';
import { getActivityDocker } from './docker-hosts.js';
import { scanProjects } from './scanner.js';
import { readContainerLogs } from '../lib/docker-exec.js';
import { getAiConfig, callOpenAI, fenceUntrusted, newFenceNonce, UNTRUSTED_GUARD } from './ai.js';
import { harvestSecretValues, redactSecrets } from '../lib/secret-redactor.js';

const DIAGNOSIS_COOLDOWN_MS = 10 * 60 * 1000;
const cooldowns = new Map(); // key -> ts

export function isGuardianEnabled() {
  return getSetting('guardian.enabled', '0') === '1';
}

export function setGuardianEnabled(enabled) {
  setSetting('guardian.enabled', enabled ? '1' : '0');
  return isGuardianEnabled();
}

/** 从事件 key 提取容器 id(alert-monitor: `${containerId}:agent:${metric}`;health-alerter 类似)。 */
function extractContainerId(key = '') {
  const match = /^([0-9a-f]{12,64}):/i.exec(String(key || ''));
  return match ? match[1] : '';
}

function underCooldown(key) {
  const now = Date.now();
  const last = cooldowns.get(key) || 0;
  if (now - last < DIAGNOSIS_COOLDOWN_MS) return true;
  cooldowns.set(key, now);
  // 冷却表防膨胀:超过 256 条时丢弃最早一半
  if (cooldowns.size > 256) {
    for (const entry of [...cooldowns.entries()].sort((a, b) => a[1] - b[1]).slice(0, 128)) cooldowns.delete(entry[0]);
  }
  return false;
}

/** 事件入库后的自动触发入口:静默失败,绝不影响告警主链路。 */
export function maybeDiagnose(event) {
  try {
    if (!isGuardianEnabled()) return;
    if (!event?.id || !event.key) return;
    if (!getAiConfig().apiKey) return;
    if (underCooldown(event.key)) return;
    void diagnoseAlertEvent(event).catch((error) => {
      console.warn(`[guardian] 自动诊断失败(${event.key}):`, error.message);
    });
  } catch { /* 守护模式任何异常都不允许影响告警链路 */ }
}

/** 对单条告警事件执行 AI 诊断,委托给 InvestigatorAgent 使用完整 Agent 引擎。 */
export async function diagnoseAlertEvent(event) {
  const cfg = getAiConfig();
  if (!cfg.apiKey) throw Object.assign(new Error('未配置 AI API Key,守护模式不可用'), { statusCode: 400 });
  if (typeof event === 'number' || typeof event === 'string') {
    throw Object.assign(new Error('事件不存在'), { statusCode: 404 });
  }

  // Phase 1: Delegate to InvestigatorAgent which uses the full agent engine
  const { getInvestigator } = await import('./agent/investigator.js');
  const investigator = getInvestigator();
  return investigator.investigate(event);
}
