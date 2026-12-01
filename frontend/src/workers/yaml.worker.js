// ESM development imports may receive Monaco's initial messages while the YAML
// module is still loading. Queue them before editor.worker installs its default
// handler, then deliver them to the fully initialized YAML worker in order.
const queued = [];
let ready = false;
self.addEventListener('message', event => {
  if (!ready) { event.stopImmediatePropagation(); queued.push(event); }
});
await import('monaco-yaml/yaml.worker');
ready = true;
for (const event of queued) self.onmessage?.(event);
queued.length = 0;
