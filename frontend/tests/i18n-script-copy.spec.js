// script 区块中文文案泄漏审计:ratchet 测试,新增未豁免泄漏即失败。
// 豁免清单(scripts/i18n/script-copy-exemptions.json)只允许内部文案:模型提示词、
// 导出文档正文、终端式执行输出、搜索关键词、以本语言显示的语言名称等。
import { collectScriptCopy } from '../../scripts/i18n/script-copy.mjs';
import exemptions from '../../scripts/i18n/script-copy-exemptions.json';
import catalog from '../src/locales/en.json';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../src');

describe('script 中文文案泄漏审计', () => {
  it('未收录进翻译目录的中文脚本字面量必须落在豁免清单内', () => {
    const exempt = new Set(exemptions.map(e => `${e.file}::${e.text}`));
    const leaked = [];
    for (const hit of collectScriptCopy(root)) {
      if (catalog[hit.text]) continue;
      if (!exempt.has(`${hit.file}::${hit.text}`)) leaked.push(`${hit.file}:${hit.line} ${hit.text.slice(0, 60)}`);
    }
    expect(leaked).toEqual([]);
  });

  it('豁免条目不得腐化:既非审计命中也不在目录中的条目应被清理', () => {
    const hits = new Set(collectScriptCopy(root).map(h => `${h.file}::${h.text}`));
    const stale = exemptions.filter(e => !hits.has(`${e.file}::${e.text}`) && !catalog[e.text]);
    expect(stale).toEqual([]);
  });
});