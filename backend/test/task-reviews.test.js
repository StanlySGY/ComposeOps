import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
const root=mkdtempSync(path.join(os.tmpdir(),'task-reviews-'));process.env.DB_PATH=path.join(root,'fixture.db');
const {default:db,createAgentPlan,updateAgentPlan,getAgentPlan}=await import('../src/lib/db.js');
const {taskReviewContext,reviewUnknownTask,listTaskReviews}=await import('../src/services/task-reviews.js');
after(()=>{db.close();rmSync(root,{recursive:true,force:true});});
test('manual review binds to the exact unknown snapshot, retains original state and cannot replay',()=>{
 const id=createAgentPlan(1,'fixture review',{});updateAgentPlan(id,{status:'outcome_unknown'});
 const original=JSON.stringify(getAgentPlan(id)),context=taskReviewContext('agent-plan',id);
 assert.throws(()=>reviewUnknownTask('agent-plan',id,{fingerprint:context.fingerprint,confirmation:'',reason:'checked all actual resources'}));
 const body={fingerprint:context.fingerprint,confirmation:'REVIEWED_NO_REPLAY',reason:'Checked actual resources and retained uncertainty TOKEN=fixture-secret'};
 const reviewed=reviewUnknownTask('agent-plan',id,body,'fixture-admin');assert.equal(reviewed.status,'outcome_unknown');assert.equal(reviewed.replayed,false);assert.equal(JSON.stringify(getAgentPlan(id)),original);
 assert(!reviewed.review.reason.includes('fixture-secret'));assert.equal(listTaskReviews().length,1);
 reviewUnknownTask('agent-plan',id,body);assert.equal(db.prepare('SELECT count(*) AS n FROM task_review_notes').get().n,1);
 updateAgentPlan(id,{status:'success'});assert.throws(()=>reviewUnknownTask('agent-plan',id,body));assert.equal(listTaskReviews().length,0);
 assert.equal(db.prepare('SELECT count(*) AS n FROM task_review_notes').get().n,1);
});

test('HTTP review requires administrator, trusted origin and exact immutable task snapshot', async () => {
  process.env.DISABLE_BACKGROUND_JOBS='1';process.env.SERVE_FRONTEND='0';
  const {buildApp}=await import('../src/app.js');
  const {saveAccount}=await import('../src/lib/accounts.js');
  const app=await buildApp({logger:false});
  try {
    const setup=await app.inject({method:'POST',url:'/api/v1/auth/setup',payload:{password:'isolated-review-password'}});
    assert.equal(setup.statusCode,200,setup.body);
    const cookie=setup.headers['set-cookie'].split(';')[0];
    const id=createAgentPlan(1,'HTTP isolated task',{});updateAgentPlan(id,{status:'outcome_unknown'});
    const url='/api/v1/events/task-reviews/agent-plan/'+id;
    assert.equal((await app.inject({url})).statusCode,401);
    const context=(await app.inject({url,headers:{cookie}})).json();
    const body={fingerprint:context.fingerprint,confirmation:'REVIEWED_NO_REPLAY',reason:'Checked isolated HTTP fixture status'};
    assert.equal((await app.inject({method:'POST',url,headers:{cookie,origin:'https://untrusted.example'},payload:body})).statusCode,403);
    const viewer=saveAccount({username:'reviewviewer',password:'isolated-viewer-password',role:'viewer',grants:[]},'admin');
    const login=await app.inject({method:'POST',url:'/api/v1/auth/login',payload:{username:viewer.username,password:'isolated-viewer-password'}});
    assert.equal((await app.inject({method:'POST',url,headers:{cookie:login.headers['set-cookie'].split(';')[0]},payload:body})).statusCode,403);
    assert.equal((await app.inject({method:'POST',url,headers:{cookie},payload:{...body,fingerprint:'0'.repeat(64)}})).statusCode,409);
    const saved=await app.inject({method:'POST',url,headers:{cookie},payload:body});
    assert.equal(saved.statusCode,200,saved.body);assert.equal(saved.json().replayed,false);
    assert.equal(getAgentPlan(id).status,'outcome_unknown');
  } finally {await app.close();}
});
