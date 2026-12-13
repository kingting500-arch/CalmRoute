// Run through the image entrypoint. No credentials, tokens or private user records are printed.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { PrismaClient } = require('@prisma/client');
const { JwtService } = require('@nestjs/jwt');
const db = new PrismaClient();
const base = 'http://127.0.0.1:3000/api';
const runId = `qa-v2-release-${randomUUID()}`;
let user, token;
async function request(path, method = 'GET', data, anonymous = false, expected = 200) {
  const response = await fetch(base + path, {
    method, headers: { 'Content-Type':'application/json', ...(anonymous ? {} : {Authorization:`Bearer ${token}`}) },
    ...(data === undefined ? {} : { body:JSON.stringify(data) }), signal:AbortSignal.timeout(10000),
  });
  assert.equal(response.status, expected, `${method} endpoint returned ${response.status}, expected ${expected}`);
  return response.json();
}
async function finished(id) {
  const stop = Date.now()+80000; let stage;
  while (Date.now()<stop) {
    const job = await request(`/planning/jobs/${id}`);
    if (job.stage !== stage) { stage=job.stage; console.log(JSON.stringify({stage:job.stage,status:job.status})); }
    if (!['queued','running'].includes(job.status)) return job;
    await new Promise(resolve=>setTimeout(resolve,1000));
  }
  throw new Error('Bounded planning job did not finish');
}
(async()=>{
  try {
    await request('/health/ready','GET',undefined,true);
    await request('/planning/home','GET',undefined,true,401);
    user = await db.user.create({data:{openId:runId,nickname:'发布验证（临时）'}});
    token = new JwtService({secret:process.env.JWT_SECRET}).sign({sub:user.id,openId:runId},{expiresIn:'10m'});
    let session = await request('/planning/sessions','POST',{prompt:'杭州两天，想轻松看风景，下午留时间休息',idempotencyKey:runId},false,201);
    let interpretationStatus='not_needed';
    if(session.job) {
      const understood=await finished(session.job.id); interpretationStatus=understood.status; session=understood.session;
      // Interpretation is optional: after an upstream failure, retained answers
      // and deterministic questions must still lead to a usable full plan.
      assert.ok(session.profile.notes.includes('杭州两天'),'original request retained');
    }
    const date = new Date(Date.now()+32*3600000).toISOString().slice(0,10);
    const answers={destination:'杭州',duration:'2',dates:date,mood:'slow',constraints:'[]'};
    for(let i=0;session.question && i<5;i++) {
      assert.ok(Object.hasOwn(answers,session.question.id),'known bounded question');
      session=await request(`/planning/sessions/${session.id}/answers`,'PATCH',{questionId:session.question.id,value:answers[session.question.id],expectedVersion:session.version});
    }
    assert.equal(session.ready,true);
    const start=Date.now();
    const job=await request(`/planning/sessions/${session.id}/generate`,'POST',{expectedVersion:session.version,idempotencyKey:`${runId}-generate`},false,201);
    const duplicate=await request(`/planning/sessions/${session.id}/generate`,'POST',{expectedVersion:session.version,idempotencyKey:`${runId}-generate`},false,201);
    assert.equal(duplicate.id,job.id);
    const result=await finished(job.id); session=result.session;
    assert.equal(result.status,'succeeded',`live generation status ${result.status}, code ${result.errorCode}`);
    assert.ok(session.draft.items.filter(item=>item.place?.source==='tencent_map').length>=2);
    const seconds=Number(((Date.now()-start)/1000).toFixed(2));
    const adopted=await request(`/planning/sessions/${session.id}/adopt`,'POST',{draftVersion:session.draftVersion},false,201);
    assert.ok(adopted.tripId);
    const again=await request(`/planning/sessions/${session.id}/adopt`,'POST',{draftVersion:session.draftVersion},false,201);
    assert.equal(again.tripId,adopted.tripId);
    const detail=await request(`/trips/${adopted.tripId}`);
    const before=detail.trip.nodes.map(node=>({id:node.id,startTime:node.startTime,endTime:node.endTime,title:node.title}));
    const proposal=await request(`/trips/${adopted.tripId}/adjustments`,'POST',{expectedRevision:detail.trip.revision,action:'relax',selectedDate:date,idempotencyKey:`${runId}-adjust`},false,201);
    await request(`/trips/${adopted.tripId}/adjustments/${proposal.id}/apply`,'POST',{expectedRevision:detail.trip.revision},false,201);
    await request(`/trips/${adopted.tripId}/changes/${proposal.id}/undo`,'POST',{},false,201);
    const restored=await request(`/trips/${adopted.tripId}`);
    assert.deepEqual(restored.trip.nodes.map(node=>({id:node.id,startTime:node.startTime,endTime:node.endTime,title:node.title})),before);
    const sharing=await request(`/trips/${adopted.tripId}/share`,'POST',{},false,201);
    const shared=await request(`/share/${sharing.shareToken}`,'GET',undefined,true);
    assert.equal(shared.trip.id,adopted.tripId);
    assert.ok(!JSON.stringify(shared).includes(runId));
    const records=await db.planningJob.findMany({where:{userId:user.id},select:{kind:true,status:true,model:true,usage:true}});
    const countBefore=records.length;
    await request('/planning/home'); await request(`/share/${sharing.shareToken}`,'GET',undefined,true);
    assert.equal(await db.planningJob.count({where:{userId:user.id}}),countBefore);
    console.log(JSON.stringify({passed:true,mode:'real Nest HTTP, independent worker, live CPA/Tencent/QWeather configuration; synthetic user, not real WeChat login',interpretationStatus,generationSeconds:seconds,quality:session.draft.quality,nodes:session.draft.items.length,verifiedPlaces:session.draft.items.filter(item=>item.place).length,weatherNotices:session.draft.notices.filter(text=>/^\d{4}-\d{2}-\d{2}：/.test(text)).length,externalJobs:records,checks:['idempotent generate','live plan','idempotent adoption','adjust apply undo','anonymous share','read-only does not generate']}));
  } finally {
    if(user) {
      const found=await db.user.findUnique({where:{id:user.id},select:{openId:true}});
      if(found?.openId===runId) await db.user.delete({where:{id:user.id}});
    }
    await db.$disconnect();
  }
})().catch(error=>{console.error(JSON.stringify({passed:false,error:error.message}));process.exitCode=1;});
