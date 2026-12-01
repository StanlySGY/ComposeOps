// One-time, source-aware Vue copy migration. Product boundaries only; no DOM rewriting.
import { parse as parseSfc } from '@vue/compiler-sfc';
import { parse as parseTemplate } from '@vue/compiler-dom';
import { parseExpression } from '@babel/parser';
import { readdirSync, readFileSync, writeFileSync, renameSync, statSync, chmodSync } from 'node:fs';
import path from 'node:path';
const root = path.resolve('frontend/src');
const copy = new Set(), editsReport = [];
const han = /[\u3400-\u9fff]/;
const attributes = new Set(['title','placeholder','aria-label','aria-description','alt','label','description','message','confirm-text','cancel-text','empty-text','loading-text','subtitle','content','help','sub','action-label','reason','data-label','aria-valuetext','unit','hint','prefix','suffix','lane-titles','return-label']);
const forbidden = new Set(['pre','code','textarea']);
function quote(s) { return JSON.stringify(s).replace(/</g, '\\u003c').replace(/>/g, '\\u003e'); }
function call(s, args) { copy.add(s); return `tUi(${quote(s)}${args ? `, [${args.join(', ')}]` : ''})`; }
function replace(source, edits) { for (const e of edits.sort((a,b)=>b.start-a.start)) source=source.slice(0,e.start)+e.value+source.slice(e.end); return source; }
function expression(source) {
  let ast; try { ast=parseExpression(source, {plugins:['typescript']}); } catch { return source; }
  const edits=[];
  function visit(n,p) {
    if(!n || typeof n!=='object')return;
    if(n.type==='CallExpression' && ['tUi','includes','startsWith','endsWith','match','replace','test'].includes(n.callee?.name || n.callee?.property?.name)) return;
    if(n.type==='StringLiteral' && han.test(n.value) && !(p?.type==='ObjectProperty' && p.key===n) && !(p?.type==='BinaryExpression' && p.operator!=='+') && p?.type!=='SwitchCase') {edits.push({start:n.start,end:n.end,value:call(n.value)});return;}
    if(n.type==='TemplateLiteral' && n.quasis.some(q=>han.test(q.value.cooked))){
      const text=n.quasis.map((q,i)=>q.value.cooked+(i<n.expressions.length?`{${i}}`:'')).join('');
      edits.push({start:n.start,end:n.end,value:call(text,n.expressions.map(e=>expression(source.slice(e.start,e.end))))});return;
    }
    for(const[k,v] of Object.entries(n)) if(k!=='loc'&&k!=='extra')Array.isArray(v)?v.forEach(c=>visit(c,n)):visit(v,n);
  }
  visit(ast);let out=replace(source,edits);
  // Legacy, known presentation values. Names/IDs/logs/configuration stay untouched.
  if(!out.includes('tUi(') && /(?:\b(?:\w*Labels|\w*Label|\w*Text|\w*Message|\w*Notice|error|notice|message|confirmText|cancelText|title)\b|\.(?:label|hint|note|managementReason)\b|\b(?:statusLabel|phaseLabel|actionLabel|runtimeLabel|reasonLabel)\()/.test(out) && !/(?:\.name\b|\.displayName\b|\.projectName\b|\.logs?\b|\.content\b|\.command\b)/.test(out))out=`tUi(${out})`;
  return out;
}
function processFile(file) {
  let source=readFileSync(file,'utf8');const {descriptor:d}=parseSfc(source);if(!d.template)return;
  const raw=d.template.content,offset=d.template.loc.start.offset,edits=[];
  const ast=parseTemplate(raw);
  function visit(n,skip=false) {
    skip=skip||n.props?.some(p=>p.name==='v-pre'||p.name==='data-i18n-raw');if(skip)return;
    for(const p of n.props||[]){
      if(p.type===6&&p.value&&han.test(p.value.content)&&attributes.has(p.name))edits.push({start:p.loc.start.offset,end:p.loc.end.offset,value:`:${p.name}='${call(p.value.content).replace(/'/g,'&#39;')}'`});
      if(p.type===7&&p.name==='bind'&&p.exp&&attributes.has(p.arg?.content)){
        const updated=expression(p.exp.content);if(updated!==p.exp.content)edits.push({start:p.exp.loc.start.offset,end:p.exp.loc.end.offset,value:updated.replace(/"/g,'&quot;')});
      }
    }
    if(forbidden.has(n.tag)) return;
    const children=n.children||[];
    for(let i=0;i<children.length;){
      const child=children[i];if(child.type!==2&&child.type!==5){visit(child,skip);i++;continue;}
      let j=i;while(j<children.length&&[2,5].includes(children[j].type))j++;
      const group=children.slice(i,j);
      if(group.some(c=>c.type===2&&han.test(c.content))){
        const args=[];let text=group.map(c=>c.type===2?c.content.replace(/\s+/g,' '):`{${args.push(expression(c.content.content))-1}}`).join('');
        const leading=text.startsWith(' ')?' ':'';const trailing=text.endsWith(' ')?' ':'';text=text.trim();
        edits.push({start:group[0].loc.start.offset,end:group.at(-1).loc.end.offset,value:leading+'{{ '+call(text,args.length?args:null)+' }}'+trailing});
      }else for(const c of group)if(c.type===5){const updated=expression(c.content.content);if(updated!==c.content.content)edits.push({start:c.content.loc.start.offset,end:c.content.loc.end.offset,value:updated});}
      i=j;
    }
  }
  visit(ast);if(!edits.length)return;
  const updated=replace(raw,edits);source=source.slice(0,offset)+updated+source.slice(offset+raw.length);
  let relative=path.relative(path.dirname(file),path.join(root,'i18n/index.js')).replaceAll('\\','/');if(!relative.startsWith('.'))relative='./'+relative;
  const imp=`\nimport { msg as tUi } from '${relative}';\n`;
  if(source.includes('msg as tUi')) {}
  else if(d.scriptSetup)source=source.replace(/<script\s+setup[^>]*>/,m=>m+imp);
  else if(!d.script)source+='\n<script setup>'+imp+'</script>\n';
  else throw Error('Options API component needs manual migration: '+file);
  const tmp=file+'.i18n-tmp';writeFileSync(tmp,source);chmodSync(tmp,statSync(file).mode);renameSync(tmp,file);editsReport.push({file:path.relative(process.cwd(),file),edits:edits.length});
}
function walk(dir){for(const e of readdirSync(dir,{withFileTypes:true})){if(e.name==='__tests__')continue;const p=path.join(dir,e.name);if(e.isDirectory())walk(p);else if(e.name.endsWith('.vue'))processFile(p);}}
walk(root);
console.log(JSON.stringify({files:editsReport.length,edits:editsReport.reduce((n,x)=>n+x.edits,0),messages:[...copy],changes:editsReport},null,2));
