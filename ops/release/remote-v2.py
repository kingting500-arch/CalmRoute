"""Scoped deployment controller. Run on the authorized host as root; never prints secrets."""
import hashlib, json, os, pathlib, subprocess, sys, tarfile, time

VERSION = 'v2-20260923-0130'
OLD = pathlib.Path('/opt/huaixu/candidate')
ROOT = pathlib.Path('/opt/huaixu/releases') / VERSION
BACKUP = pathlib.Path('/opt/huaixu/backups/manual') / VERSION
UPLOAD = pathlib.Path('/home/ubuntu/huaixu-v2-source-candidate.tar.gz')

def run(args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)

def output(args):
    return subprocess.check_output(args, text=True).strip()

def compose(candidate, *args):
    env = ROOT / ('deploy/.env.verify' if candidate else 'deploy/.env.release')
    return ['docker', 'compose', '--env-file', str(env), '-f', str(ROOT/'docker-compose.yml'), '-f', str(ROOT/'deploy/compose.planning.yml'), *args]

def environment(candidate):
    values = {}
    for line in (OLD/'deploy/.env.candidate').read_text().splitlines():
        if not line.strip() or line.lstrip().startswith('#') or '=' not in line: continue
        key, value = line.split('=', 1)
        values[key.strip()] = value.strip()
    if any(key in values for key in ['DATABASE_URL', 'JWT_SECRET', 'WX_SECRET', 'TENCENT_MAP_KEY', 'CPA_API_KEY']):
        raise RuntimeError('Unexpected inline secret in existing env; refusing to duplicate')
    for key, value in list(values.items()):
        if key.endswith('_FILE') and value and not value.startswith('/'):
            values[key] = str((OLD/value).resolve())
    for name, filename in {
        'POSTGRES_PASSWORD_FILE':'postgres_password', 'JWT_SECRET_FILE':'jwt_secret', 'WX_SECRET_FILE':'wx_secret',
        'TENCENT_MAP_KEY_FILE':'tencent_map_key', 'QWEATHER_PRIVATE_KEY_FILE':'qweather_private_key',
        'CLOUDFLARE_ORIGIN_CERTIFICATE_FILE':'cloudflare_origin_certificate.pem',
        'CLOUDFLARE_ORIGIN_PRIVATE_KEY_FILE':'cloudflare_origin_private_key.pem',
    }.items(): values[name] = str(OLD/'deploy/secrets'/filename)
    values.update(APP_VERSION=VERSION, CPA_BASE_URL='https://api.example.com', CPA_MODEL='gpt-5.6-luna',
        CPA_API_KEY_FILE='/home/docker/CLIProxyAPI/config.yaml', CPA_CREDENTIAL_FORMAT='cliproxy-yaml')
    if candidate:
        values.update(COMPOSE_PROJECT_NAME='huaixu-v2-verify', POSTGRES_VOLUME_NAME='huaixu-v2-verify-20260923', BACKUP_VOLUME_NAME='huaixu-v2-verify-backups-20260923', EDGE_HTTPS_PORT='19443', EDGE_BIND_ADDRESS='127.0.0.1')
    return '\n'.join(f'{key}={value}' for key, value in values.items())+'\n'

def db_command(action, candidate=False):
    container = 'huaixu-v2-verify-db-1' if candidate else 'huaixu-candidate-db-1'
    cmd = 'export PGPASSWORD="$(cat /run/secrets/postgres_password)"; exec '+action+' -h 127.0.0.1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
    return ['docker','exec','-i',container,'sh','-c',cmd]

def ready(candidate, seconds=60):
    container = 'huaixu-v2-verify-api-1' if candidate else 'huaixu-candidate-api-1'
    until = time.monotonic()+seconds
    while time.monotonic() < until:
        state = output(['docker','inspect',container,'--format','{{.State.Health.Status}}'])
        if state == 'healthy': return
        time.sleep(3)
    raise RuntimeError('API did not become healthy in the release window')

def point_current(target):
    current=pathlib.Path('/opt/huaixu/current')
    if not current.is_symlink() or current.resolve() not in [OLD, ROOT]: raise RuntimeError('Unexpected current release target')
    temporary=pathlib.Path('/opt/huaixu/current-v2-next')
    if temporary.exists() or temporary.is_symlink(): raise RuntimeError('Temporary release link already exists')
    temporary.symlink_to(target, target_is_directory=True)
    os.replace(temporary,current)

def main():
    phase = sys.argv[1]
    if phase == 'prepare':
        ROOT.mkdir(parents=True, exist_ok=True)
        with tarfile.open(UPLOAD) as archive:
            for item in archive.getmembers():
                target = (ROOT/item.name).resolve()
                if not target.is_relative_to(ROOT) or item.issym() or item.islnk(): raise RuntimeError('Unsafe release archive')
            archive.extractall(ROOT, filter='data')
        for candidate in [False, True]:
            path = ROOT/('deploy/.env.verify' if candidate else 'deploy/.env.release')
            path.write_text(environment(candidate)); path.chmod(0o640)
            run(compose(candidate,'config','--quiet'))
        print(json.dumps({'prepared':str(ROOT), 'sha256':hashlib.sha256(UPLOAD.read_bytes()).hexdigest()}))
    elif phase == 'build':
        run(compose(False,'build','api','migrate'))
    elif phase in ['backup','backup-final']:
        BACKUP.mkdir(parents=True, exist_ok=True, mode=0o700)
        stem = 'pre-cutover' if phase == 'backup-final' else 'pre-v2'
        path = BACKUP/(stem+'.dump')
        if path.exists(): raise RuntimeError('Backup exists; will not overwrite')
        with path.open('wb') as destination: run(db_command('pg_dump -Fc --no-owner'),stdout=destination)
        path.chmod(0o600)
        with path.open('rb') as source: run(['docker','exec','-i','huaixu-candidate-db-1','pg_restore','--list'],stdin=source,stdout=subprocess.DEVNULL)
        with tarfile.open(BACKUP/(stem+'-configs.tar.gz'),'w:gz') as archive:
            for relative in ['docker-compose.yml','deploy/compose.production.yml','deploy/.env.candidate']:
                archive.add(OLD/relative, arcname=relative)
        digest=hashlib.sha256(path.read_bytes()).hexdigest()
        (BACKUP/(stem+'.sha256')).write_text(digest+'  '+stem+'.dump\n')
        print(json.dumps({'backup':str(path),'bytes':path.stat().st_size,'sha256':digest,'catalogVerified':True}))
    elif phase == 'candidate':
        run(compose(True,'up','-d','db'))
        for _ in range(30):
            if output(['docker','inspect','huaixu-v2-verify-db-1','--format','{{.State.Health.Status}}']) == 'healthy': break
            time.sleep(2)
        else: raise RuntimeError('Candidate database startup failed')
        # pg_isready only tests a listening server. Verify the named database,
        # including recovery from a previously interrupted first initialization.
        probe = db_command('psql -tAc "SELECT 1"', True)
        if subprocess.run(probe, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode:
            run(['docker','exec','huaixu-v2-verify-db-1','sh','-c','export PGPASSWORD="$(cat /run/secrets/postgres_password)"; exec createdb -h 127.0.0.1 -U "$POSTGRES_USER" "$POSTGRES_DB"'])
        # Existing V1 data stays inside this private host, in a distinct non-public volume.
        with (BACKUP/'pre-v2.dump').open('rb') as source:
            run(db_command('pg_restore --exit-on-error --no-owner --no-privileges', True),stdin=source)
        run(compose(True,'run','--rm','--no-deps','migrate'))
        run(compose(True,'up','-d','--no-deps','api','planning-worker'))
        ready(True)
        print(json.dumps({'candidateReady':True,'restoredProductionBackup':True,'publicPorts':0}))
    elif phase == 'release':
        # Additive migration only; edge, PostgreSQL and all unrelated containers remain running.
        run(compose(False,'run','--rm','--no-deps','migrate'))
        run(compose(False,'up','-d','--no-deps','api','planning-worker'))
        ready(False)
        # Nginx resolves the upstream container address when its config is loaded.
        run(['docker','exec','huaixu-candidate-edge-1','nginx','-t'])
        run(['docker','exec','huaixu-candidate-edge-1','nginx','-s','reload'])
        print(json.dumps({'released':VERSION,'databasePreserved':True,'edgeConfigUnchanged':True,'upstreamAddressReloaded':True}))
    elif phase == 'rollback':
        run(compose(False,'stop','planning-worker'))
        run(['docker','compose','--env-file',str(OLD/'deploy/.env.candidate'),'-f',str(OLD/'docker-compose.yml'),'-f',str(OLD/'deploy/compose.production.yml'),'up','-d','--no-deps','api'])
        ready(False)
        run(['docker','exec','huaixu-candidate-edge-1','nginx','-s','reload'])
        point_current(OLD)
        print(json.dumps({'rolledBack':'c503962','additiveTablesPreserved':True}))
    elif phase == 'activate':
        ready(False)
        point_current(ROOT)
        print(json.dumps({'current':str(ROOT),'previous':str(OLD),'rollbackImage':'huaixu-api:c503962'}))
    elif phase == 'stop-candidate':
        run(compose(True,'stop','api','planning-worker','db'))
        print('Candidate stopped; recovery volume retained')
    else: raise RuntimeError('Unknown phase')

if __name__ == '__main__': main()
