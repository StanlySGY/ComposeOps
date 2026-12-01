import { parse as parseSfc } from '@vue/compiler-sfc';
import { parse as parseTemplate } from '@vue/compiler-dom';
import { parseExpression, parse } from '@babel/parser';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const HAN = /[\u3400-\u9fff]/;
export function collectUiCopy(root) {
  const messages = new Map(), violations = [];
  function js(source, file, program = false) {
    let ast;
    try { ast = program ? parse(source, { sourceType: 'module' }) : parseExpression(source); } catch { return; }
    function walk(n) {
      if (!n || typeof n !== 'object') return;
      if (n.type === 'CallExpression' && ['tUi', 'msg'].includes(n.callee?.name)) {
        function copy(value) {
          if (!value) return;
          if (value.type === 'StringLiteral' && HAN.test(value.value)) messages.set(value.value, [...new Set([...(messages.get(value.value) || []), file])]);
          if (value.type === 'ConditionalExpression') { copy(value.consequent); copy(value.alternate); }
          if (value.type === 'LogicalExpression') { copy(value.left); copy(value.right); }
          if (value.type === 'MemberExpression' && value.object.type === 'ObjectExpression') for (const p of value.object.properties) copy(p.value);
        }
        copy(n.arguments[0]);
      }
      for (const [key, val] of Object.entries(n)) if (!['loc','extra','comments'].includes(key)) Array.isArray(val) ? val.forEach(walk) : walk(val);
    }
    walk(ast);
  }
  function file(filename) {
    const content = readFileSync(filename, 'utf8'), relative = path.relative(root, filename);
    if (filename.endsWith('.js')) { js(content, relative, true); return; }
    const { descriptor } = parseSfc(content);
    for (const block of [descriptor.script, descriptor.scriptSetup]) if (block) js(block.content, relative, true);
    if (!descriptor.template) return;
    function walk(n, raw = false) {
      raw ||= ['pre','code','textarea'].includes(n.tag) || n.props?.some(p => ['data-i18n-raw','v-pre','lang'].includes(p.name));
      if (raw && n.type === 5) js(n.content.content, relative);
      if (!raw && n.type === 2 && HAN.test(n.content)) violations.push({ file: relative, text: n.content.trim(), kind: 'text' });
      if (!raw && n.type === 5) { js(n.content.content, relative); if (HAN.test(n.content.content) && !/\b(?:tUi|msg)\(/.test(n.content.content)) violations.push({file:relative,text:n.content.content,kind:'expression'}); }
      for (const p of n.props || []) {
        if (p.type === 6 && p.value && HAN.test(p.value.content) && !['key','value','id','class','data-testid'].includes(p.name)) violations.push({ file: relative, text: p.value.content, kind: p.name });
        if (p.type === 7 && p.exp) {
          js(p.exp.content, relative);
          if (p.name === 'bind' && !['class','style','key','value','id','data-testid'].includes(p.arg?.content) && HAN.test(p.exp.content) && !p.exp.content.includes('tUi(') && !p.exp.content.includes('msg(')) violations.push({ file: relative, text: p.exp.content, kind: ':' + p.arg?.content });
        }
      }
      for (const c of n.children || []) walk(c, raw);
    }
    walk(parseTemplate(descriptor.template.content));
  }
  function scan(dir) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (['__tests__', 'locales', 'i18n'].includes(e.name)) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) scan(p); else if (/\.(vue|js)$/.test(p)) file(p);
    }
  }
  scan(root);
  return { messages: Object.fromEntries(messages), violations };
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  console.log(JSON.stringify(collectUiCopy(path.resolve('frontend/src')), null, 2));
}
