"""Run via the existing SSH identity; prints no keys, tokens, personal trip text or credentials."""
import json, pathlib, subprocess, time, urllib.request, urllib.error
import yaml

opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
def check(url, body=None, key=None):
    headers = {'Content-Type': 'application/json'}
    if key:
        headers['Authorization'] = 'Bearer ' + key
    req = urllib.request.Request(url, data=json.dumps(body).encode() if body else None, headers=headers)
    started = time.monotonic()
    try:
        with opener.open(req, timeout=45) as response:
            data = json.loads(response.read(512000))
            return {'status': response.status, 'seconds': round(time.monotonic()-started, 2)}, data
    except urllib.error.HTTPError as error:
        return {'status': error.code, 'seconds': round(time.monotonic()-started, 2)}, None
    except Exception as error:
        return {'error': type(error).__name__, 'seconds': round(time.monotonic()-started, 2)}, None

script = """const {PrismaClient}=require('@prisma/client');const p=new PrismaClient();p.trip.findMany({where:{shareToken:{not:null}},select:{shareToken:true,shareExpiresAt:true},take:3,orderBy:{updatedAt:'desc'}}).then(x=>console.log(JSON.stringify(x))).finally(()=>p.$disconnect());"""
raw = subprocess.check_output(['docker','exec','huaixu-candidate-api-1','node','/usr/local/bin/run-with-secrets.mjs','node','-e',script], timeout=15, stderr=subprocess.PIPE)
shares = []
for item in json.loads(raw):
    result, payload = check('https://example.com/api/share/' + item['shareToken'])
    result['expiresAt'] = item['shareExpiresAt']
    result['publicContract'] = bool(payload and isinstance(payload.get('trip'), dict) and isinstance(payload.get('analysis'), dict))
    result['nodes'] = len(payload.get('trip',{}).get('nodes',[])) if payload else None
    shares.append(result)
cfg = yaml.safe_load(pathlib.Path('/home/docker/CLIProxyAPI/config.yaml').read_text())
key = cfg['api-keys'][0]
models_result, models = check('https://api.example.com/v1/models', key=key)
model = 'gpt-5.6-luna'
models_result['selectedModelListed'] = any(x.get('id') == model for x in (models or {}).get('data', []))
body = {'model': model, 'max_completion_tokens': 256, 'messages': [{'role':'system','content':'Return only JSON: {"days":[{"candidateIds":["a"]}],"rationale":"轻松慢游"}. Do not add fields.'},{'role':'user','content':'One day, use candidate a.'}]}
inference, payload = check('https://api.example.com/v1/chat/completions', body, key)
if payload:
    inference['usage'] = payload.get('usage')
    try:
        value = json.loads(payload['choices'][0]['message']['content'])
        inference['structuredOutputValid'] = value.get('days') == [{'candidateIds':['a']}]
    except Exception:
        inference['structuredOutputValid'] = False
print(json.dumps({'shares':shares,'modelDirectory':models_result,'inference':inference},ensure_ascii=False))
