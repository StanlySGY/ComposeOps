import * as monaco from 'monaco-editor/esm/vs/editor/editor.api';
import { configureMonacoYaml } from 'monaco-yaml';
import { composeYamlOptions } from '../../src/lib/compose-schema.js';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import YamlWorker from '../../src/workers/yaml.worker.js?worker';
import 'monaco-editor/esm/vs/basic-languages/yaml/yaml.contribution.js';
import 'monaco-editor/esm/vs/editor/contrib/format/browser/formatActions.js';
self.MonacoEnvironment={getWorker:(_,label)=>label==='yaml'?new YamlWorker():new EditorWorker()};
configureMonacoYaml(monaco,composeYamlOptions());
const editor=monaco.editor.create(document.getElementById('editor'),{language:'yaml',automaticLayout:true,minimap:{enabled:false}});
// Test-only entry, never imported by the application bundle.
window.schemaAcceptance={set:value=>editor.setValue(value),markers:()=>monaco.editor.getModelMarkers({resource:editor.getModel().uri}).map(({message,severity,startLineNumber})=>({message,severity,line:startLineNumber})),format:()=>editor.getAction('editor.action.formatDocument').run(),value:()=>editor.getValue()};
