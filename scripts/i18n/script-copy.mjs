// 审计 <script> 区块中含中文、但未包在 tUi()/msg() 调用内的字符串字面量。
// 这类字符串若被模板原样渲染,EN 模式下会漏翻译;渲染点包了 tUi 的只需目录条目。
// 供 tests/i18n-script-copy.spec.js 做 ratchet 校验:缺失条目必须落在豁免清单内。
import { parse as parseSfc } from '@vue/compiler-sfc';
import { parse } from '@babel/parser';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const HAN = /[\u3400-\u9fff]/;

export function collectScriptCopy(root) {
  const out = [];
  const scanScript = (source, file) => {
    let ast;
    try { ast = parse(source, { sourceType: 'module' }); } catch { return; }
    const walk = (n, inTui) => {
      if (!n || typeof n !== 'object') return;
      let next = inTui;
      if (n.type === 'CallExpression' && ['tUi', 'msg', 't', 'translate'].includes(n.callee?.name)) next = true;
      if (n.type === 'StringLiteral' && HAN.test(n.value)) {
        if (!next) out.push({ file, line: n.loc?.start.line, text: n.value });
      }
      if (n.type === 'TemplateLiteral' && n.quasis.some(q => HAN.test(q.value.raw))) {
        if (!next) {
          let pattern = '';
          n.quasis.forEach((q, i) => { pattern += q.value.raw + (i < n.quasis.length - 1 ? `{${i}}` : ''); });
          out.push({ file, line: n.loc?.start.line, text: pattern });
        }
        for (const e of n.expressions) walk(e, next);
        return;
      }
      for (const [key, val] of Object.entries(n)) {
        if (['loc', 'extra', 'comments'].includes(key)) continue;
        Array.isArray(val) ? val.forEach(v => walk(v, next)) : walk(val, next);
      }
    };
    walk(ast, false);
  };
  const scanDir = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (['node_modules', '__tests__', 'locales', 'i18n', 'workers'].includes(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) scanDir(full);
      else if (/\.(vue|js)$/.test(full)) {
        const content = readFileSync(full, 'utf8');
        const rel = path.relative(root, full);
        if (full.endsWith('.js')) { scanScript(content, rel); continue; }
        const { descriptor } = parseSfc(content);
        for (const block of [descriptor.script, descriptor.scriptSetup]) if (block) scanScript(block.content, rel);
      }
    }
  };
  scanDir(root);
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(collectScriptCopy(path.resolve(process.argv[2] || 'frontend/src')), null, 1));
}