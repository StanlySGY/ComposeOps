// These warnings describe secondary bookkeeping only. Never use this helper for
// authorization, project registration, command execution or the primary job result.
export function recordDeploymentCompletion({ warnings, invalidate, recordOperation, operation, onOutput = () => {} }) {
  const warn = message => {
    warnings.push(message);
    try { onOutput('stderr', '\n[警告] ' + message + '\n'); } catch { /* A failed observer cannot replace the command result. */ }
  };
  try { invalidate(); }
  catch { warn('项目列表缓存未刷新，请手动刷新列表；请勿仅因此重复部署。'); }
  try { recordOperation(operation); }
  catch { warn('操作历史未保存，请保留本次任务结果；请勿仅因此重复部署。'); }
}

export function isUncertainDeploymentExit(code) {
  return !Number.isInteger(code) || code < 0 || [124, 137, 143].includes(code);
}
