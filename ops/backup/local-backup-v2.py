#!/usr/bin/env python3
"""Local production backup fallback. No COS claims, no credentials in output."""
import datetime, fcntl, hashlib, json, os, pathlib, re, subprocess, sys, time

ROOT = pathlib.Path('/opt/huaixu/backups/automatic-v2')
SECRET = pathlib.Path('/opt/huaixu/candidate/deploy/secrets/postgres_password')
DB = 'huaixu-candidate-db-1'

def run(args, **kwargs): return subprocess.run(args, check=True, **kwargs)
def digest(path): return hashlib.sha256(path.read_bytes()).hexdigest()
def sqlcmd(container, operation, database='"$POSTGRES_DB"'):
    return ['docker','exec','-i',container,'sh','-c','export PGPASSWORD="$(cat /run/secrets/postgres_password)"; exec '+operation+' -h 127.0.0.1 -U "$POSTGRES_USER" -d '+database]

def backup():
    now=datetime.datetime.now(datetime.timezone.utc)
    directories={name:ROOT/name for name in ['daily','weekly','monthly']}
    for directory in directories.values(): directory.mkdir(parents=True,exist_ok=True,mode=0o700)
    name=now.strftime('%Y%m%dT%H%M%SZ')+'.dump'
    path=directories['daily']/name
    with path.open('xb') as destination: run(sqlcmd(DB,'pg_dump -Fc --no-owner'),stdout=destination)
    path.chmod(0o600)
    with path.open('rb') as source: run(['docker','exec','-i',DB,'pg_restore','--list'],stdin=source,stdout=subprocess.DEVNULL)
    checksum=digest(path)
    path.with_suffix('.sha256').write_text(checksum+'\n')
    for category,label in [('weekly',now.strftime('%G-W%V')),('monthly',now.strftime('%Y-%m'))]:
        target=directories[category]/(label+'.dump')
        if not target.exists():
            os.link(path,target)
            target.with_suffix('.sha256').write_text(checksum+'\n')
    removed=0
    for category,keep in [('daily',7),('weekly',4),('monthly',6)]:
        owned=[p for p in directories[category].glob('*.dump') if re.fullmatch(r'[0-9TWZ-]+\.dump',p.name) and p.is_file() and not p.is_symlink()]
        for old in sorted(owned,reverse=True)[keep:]:
            if old.resolve().parent != directories[category].resolve(): raise RuntimeError('Invalid retention target')
            old.unlink(); old.with_suffix('.sha256').unlink(missing_ok=True); removed+=1
    print(json.dumps({'localBackup':str(path),'bytes':path.stat().st_size,'sha256':checksum,'retentionPruned':removed,'cos':'not configured'}))

def verify():
    path=sorted((ROOT/'daily').glob('*.dump'))[-1]
    if digest(path)!=path.with_suffix('.sha256').read_text().strip(): raise RuntimeError('Backup checksum mismatch')
    command=['docker','run','-d','--rm','--name','huaixu-local-backup-verify','--label','huaixu.task=local-backup-verify',
        '--network','none','--read-only','--user','70:70','--group-add',str(SECRET.stat().st_gid),
        '--cap-drop','ALL','--security-opt','no-new-privileges:true',
        '--mount',f'type=bind,src={SECRET},dst=/run/secrets/postgres_password,readonly',
        '--tmpfs','/tmp:uid=70,gid=70,mode=1777','--tmpfs','/var/run/postgresql:uid=70,gid=70,mode=0775',
        '--tmpfs','/var/lib/postgresql/data:uid=70,gid=70,mode=0700',
        '-e','POSTGRES_USER=huaixu','-e','POSTGRES_DB=restore_verify','-e','POSTGRES_PASSWORD_FILE=/run/secrets/postgres_password',
        '-e','POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256 --auth-local=scram-sha-256 --data-checksums',
        '-e','PGDATA=/var/lib/postgresql/data/pgdata','postgres:15-alpine']
    container=subprocess.check_output(command,text=True).strip()
    if not re.fullmatch('[a-f0-9]{64}',container): raise RuntimeError('Invalid verification container identity')
    try:
        for _ in range(30):
            if subprocess.run(sqlcmd(container,'psql -tAc "SELECT 1"'),stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode==0: break
            time.sleep(2)
        else: raise RuntimeError('Disposable verification database not ready')
        with path.open('rb') as source: run(sqlcmd(container,'pg_restore --exit-on-error --no-owner --no-privileges'),stdin=source)
        value=subprocess.check_output(sqlcmd(container,'psql -tAc "SELECT count(*) FROM information_schema.tables WHERE table_schema=\'public\'"'),text=True).strip()
        if int(value)<1: raise RuntimeError('Restored database contains no tables')
        print(json.dumps({'restoreVerified':True,'tables':int(value),'source':str(path),'network':'none','cos':'not configured'}))
    finally:
        # Only the exact disposable container created above; no named production volumes.
        run(['docker','rm','-f',container],stdout=subprocess.DEVNULL)

os.umask(0o077)
ROOT.mkdir(parents=True,exist_ok=True,mode=0o700)
with (ROOT/'.lock').open('a') as lock:
    fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    if sys.argv[1:] == ['verify']: verify()
    elif sys.argv[1:] == ['backup']: backup()
    else: raise RuntimeError('Specify backup or verify')
