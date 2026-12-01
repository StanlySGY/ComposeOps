import {createHash} from 'node:crypto';
import db,{getAgentPlan,getAgentBackgroundTask,getBackgroundJob,getWorkflowInstance} from '../lib/db.js';
import {redactSecretValue} from '../lib/secret-redactor.js';
const readers={'agent-plan':getAgentPlan,'agent-task':getAgentBackgroundTask,'batch-job':getBackgroundJob,workflow:getWorkflowInstance};
const fail=(message,statusCode=409)=>Object.assign(new Error(message),{statusCode});
export function taskReviewContext(source,id) {
  const read=readers[source];if(!read)throw fail('不支持此任务来源',400);
  const task=read(id);if(!task)throw fail('任务不存在',404);
  const fingerprint=createHash('sha256').update(JSON.stringify({source,id,task})).digest('hex');
  const review=db.prepare('SELECT reason,actor,created_at AS reviewedAt FROM task_review_notes WHERE task_key=? AND fingerprint=? ORDER BY id DESC LIMIT 1').get(source+':'+id,fingerprint)||null;
  return {source,id,status:task.status,fingerprint,review};
}
export function listTaskReviews() {
  const rows=db.prepare('SELECT task_key,source,source_id FROM task_review_notes GROUP BY task_key ORDER BY max(id) DESC LIMIT 500').all();
  return rows.flatMap(row=>{try{const context=taskReviewContext(row.source,row.source_id);return context.review?[{taskKey:row.task_key,...context.review}]:[];}catch{return [];}});
}
export function reviewUnknownTask(source,id,body,actor='administrator') {
  if(body?.confirmation!=='REVIEWED_NO_REPLAY'||String(body.reason||'').trim().length<8)throw fail('请明确确认并填写核对依据',400);
  return db.transaction(()=>{
    const context=taskReviewContext(source,id);
    if(context.status!=='outcome_unknown'||context.fingerprint!==body.fingerprint)throw fail('任务状态已变化，请重新核对');
    if(!context.review)db.prepare('INSERT INTO task_review_notes(task_key,source,source_id,fingerprint,reason,actor) VALUES(?,?,?,?,?,?)').run(source+':'+id,source,id,body.fingerprint,redactSecretValue(String(body.reason).trim().slice(0,2000)),actor);
    // This acknowledgement is evidence only. It never rewrites execution state,
    // clears executor locks, grants approval, or schedules a retry.
    return {...taskReviewContext(source,id),replayed:false,executionStatusUnchanged:true};
  })();
}
