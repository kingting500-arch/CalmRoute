"""Read-only share ingress diagnosis. No raw URLs containing tokens or response bodies are printed."""
import json, subprocess, urllib.request, urllib.error, re
script = """const{PrismaClient}=require('@prisma/client');const p=new PrismaClient();(async()=>{const t=await p.trip.findFirst({where:{shareExpiresAt:{gt:new Date()}},select:{shareToken:true}});if(!t)return console.log('{}');const r=await fetch('http://127.0.0.1:3000/api/share/'+t.shareToken);const d=await r.json();console.log(JSON.stringify({token:t.shareToken,internal:{status:r.status,keys:Object.keys(d),nodes:d.trip?.nodes?.length}}));})().catch(()=>console.log('{"error":"internal_check_failed"}')).finally(()=>p.$disconnect());"""
raw = subprocess.check_output(['docker','exec','huaixu-candidate-api-1','node','/usr/local/bin/run-with-secrets.mjs','node','-e',script],timeout=15,stderr=subprocess.PIPE)
data = json.loads(raw)
checks=[]
opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
for label,path in [('live','health/live'),('share','share/'+data.get('token','invalid')),('invalid','share/invalid')]:
    for agent in ['Mozilla/5.0','MicroMessenger/8.0']:
        try:
            response=opener.open(urllib.request.Request('https://example.com/api/'+path,headers={'User-Agent':agent}),timeout=15)
        except urllib.error.HTTPError as error:
            response=error
        body=response.read(20000).decode(errors='replace')
        title=re.search(r'<title>([^<]+)</title>',body)
        checks.append({'pathKind':label,'agent':agent,'status':response.status,'server':response.headers.get('server'),'mitigated':response.headers.get('cf-mitigated'),'contentType':response.headers.get('content-type'),'pageTitle':title.group(1) if title else None,'jsonContract':body.startswith('{')})
print(json.dumps({'internal':data.get('internal'), 'checks':checks},ensure_ascii=False))
