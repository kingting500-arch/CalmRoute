// Real wx.login and production API; no mocks, no printed or persisted credentials.
import { connect } from '../qa/weapp-automator.mjs';
import { writeFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
const app = await connect();
const output = resolve('docs/releases/v2-20260923');
await mkdir(output, { recursive: true });
try {
  // A fresh DevTools automation launch has no mocks. Restoring an API that was
  // never mocked can replace it with undefined in SDK 0.12.1.
  await app.reLaunch('/pages/index/index');
  const result = await app.evaluate(async () => {
    const request = (path, method, data, token) => new Promise((resolve, reject) => wx.request({
      url:'https://example.com/api'+path, method, data, timeout:12000,
      header:{'Content-Type':'application/json', ...(token ? {Authorization:'Bearer '+token} : {})},
      success:resolve, fail:()=>reject(new Error('WeChat network request failed')),
    }));
    const login=await new Promise((resolve,reject)=>wx.login({timeout:8000,success:resolve,fail:()=>reject(new Error('wx.login failed'))}));
    const auth=await request('/auth/wx-login','POST',{code:login.code});
    if(auth.statusCode!==201 || !auth.data?.token) return {wxLoginStatus:auth.statusCode,passed:false};
    const home=await request('/planning/home','GET',undefined,auth.data.token);
    const checks={wxLoginStatus:auth.statusCode,planningHomeStatus:home.statusCode,passed:home.statusCode===200,existingShare:'not_available'};
    // Read an already-shared trip only; do not create, renew or rotate the user's links.
    for(const item of (home.data?.trips || []).slice(0,3)) {
      const detail=await request('/trips/'+item.id,'GET',undefined,auth.data.token);
      const share=detail.data?.trip?.shareToken;
      if(!share) continue;
      const publicTrip=await request('/share/'+share,'GET');
      if(publicTrip.statusCode!==200) continue;
      checks.existingShare='public_read_200';
      await new Promise((resolve,reject)=>wx.reLaunch({url:'/pages/share/view/index?token='+encodeURIComponent(share),success:resolve,fail:()=>reject(new Error('Share route failed'))}));
      break;
    }
    return checks;
  });
  assert.equal(result.passed,true,'real WeChat login and planning home');
  if(result.existingShare==='public_read_200') {
    let visible=false;
    for(let i=0;i<40;i++) {
      visible=await app.evaluate(()=>{
        const root=getCurrentPages().slice(-1)[0]?.data?.root;
        const check=n=>Boolean(n && (String(n.cl||'').split(' ').includes('share-v2__content') || (n.cn||[]).some(check)));
        return check(root);
      });
      if(visible) break;
      await new Promise(resolve=>setTimeout(resolve,300));
    }
    assert.equal(visible,true,'production share UI leaves loading');
    result.shareRendered=true;
    await app.screenshot({path:resolve(output,'production-share.png')});
  }
  const report={mode:'real WeChat simulator login and production API, no mocked network; not a second physical phone',...result};
  await writeFile(resolve(output,'wechat-live.json'),JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify(report));
} finally {app.disconnect();}
