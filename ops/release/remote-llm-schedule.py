"""Prepared deployment controller; execute only after the user's deployment approval.

Run as root on the verified host. Phases: prepare, build, backup, cutover,
verify, activate, rollback, status. No database migration, new database, DNS change,
client upload or unrelated-container operation is performed by this controller.
Rollback restores both API and worker to the already-online AI release.
"""
import argparse
import hashlib
import json
import os
import pathlib
import re
import subprocess
import sys
import tarfile
import time

VERSION = 'v2-20261011-llm-schedule'
OLD_VERSION = 'v2-20261011-ai'
BASE = pathlib.Path('/opt/huaixu')
OLD = BASE / 'releases' / OLD_VERSION
ROOT = BASE / 'releases' / VERSION
CURRENT = BASE / 'current'
BACKUP = BASE / 'backups/manual' / VERSION
STATE = BACKUP / 'controller-state.json'
UPLOAD = pathlib.Path('/home/ubuntu/huaixu-llm-schedule-source.tar.gz')
SOURCE_SHA256 = '4eb5c971ef4fe25e7df08d1bc6dbc8561d08f432a514f4d0d2045d7e07fcb90e'
PROJECT = 'huaixu-candidate'
DB_VOLUME = 'huaixu-postgres-v2-candidate'
BACKUP_VOLUME = 'huaixu-backups-v2-candidate'
CONTAINERS = {name: f'{PROJECT}-{name}-1' for name in ['api', 'planning-worker', 'edge', 'db']}
IMAGE = f'huaixu-api:{VERSION}'
OLD_IMAGE = f'huaixu-api:{OLD_VERSION}'


def digest(path):
    result = hashlib.sha256()
    with path.open('rb') as source:
        for block in iter(lambda: source.read(1024 * 1024), b''):
            result.update(block)
    return result.hexdigest()


def run(args, *, stdout=None, stdin=None):
    # Never forward command output: Compose/parser errors can contain env values.
    result = subprocess.run(args, check=False, stdin=stdin, stdout=stdout if stdout is not None else subprocess.PIPE,
                            stderr=subprocess.PIPE)
    if result.returncode:
        raise RuntimeError(f'{args[0]} operation failed ({result.returncode}); output withheld')
    return result.stdout.decode('utf-8') if stdout is None else ''


def compose(root, *args):
    return ['docker', 'compose', '--project-name', PROJECT, '--env-file', str(root / 'deploy/.env.release'),
            '-f', str(root / 'docker-compose.yml'), '-f', str(root / 'deploy/compose.planning.yml'), *args]


def inspect(name):
    raw = json.loads(run(['docker', 'inspect', name]))[0]
    labels = raw['Config'].get('Labels') or {}
    return {'id': raw['Id'], 'image': raw['Config']['Image'], 'imageId': raw['Image'],
            'project': labels.get('com.docker.compose.project'), 'service': labels.get('com.docker.compose.service'),
            'running': raw['State']['Running'], 'startedAt': raw['State']['StartedAt'],
            'health': (raw['State'].get('Health') or {}).get('Status'),
            'volumes': [mount['Name'] for mount in raw.get('Mounts', []) if mount.get('Type') == 'volume']}


def image_id(name):
    return json.loads(run(['docker', 'image', 'inspect', name]))[0]['Id']


def require_paths():
    for path in [BASE, BASE / 'releases', OLD]:
        if not path.is_dir() or path.resolve() != path:
            raise RuntimeError('Unexpected release parent or previous release path')
    if not CURRENT.is_symlink() or CURRENT.resolve() not in [OLD, ROOT]:
        raise RuntimeError('Unexpected current release target')
    for path in [ROOT, BACKUP, STATE, UPLOAD]:
        if path.is_symlink():
            raise RuntimeError('Unexpected symlink at a controlled release path')
    if ROOT.resolve() != ROOT or BACKUP.resolve() != BACKUP:
        raise RuntimeError('A controlled release or backup parent resolves elsewhere')


def read_env(path):
    if not path.is_file() or path.is_symlink():
        raise RuntimeError('Previous release environment must be a regular file')
    values = {}
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith('#'):
            continue
        if '=' not in line:
            raise RuntimeError('Unsupported release environment syntax')
        key, value = line.split('=', 1)
        if not re.fullmatch(r'[A-Z][A-Z0-9_]*', key) or key in values:
            raise RuntimeError('Unexpected or duplicate environment key')
        if len(value) >= 2 and value[0] == value[-1] and value[0] in ['"', "'"]:
            value = value[1:-1]
        if any(char in value for char in ['\n', '\r', '\x00', '$', '"', "'"]):
            raise RuntimeError('Unsafe environment interpolation or quoting')
        secret_name = key in ['DATABASE_URL', 'TENCENT_MAP_KEY'] or re.search(r'(?:^|_)(?:PASSWORD|SECRET|TOKEN|API_KEY|PRIVATE_KEY)(?:$|_)', key)
        if secret_name and not key.endswith('_FILE') and key != 'SECRET_GID':
            raise RuntimeError(f'Inline credential key is forbidden: {key}')
        if key.endswith('_FILE') and value:
            value = str((OLD / value).resolve()) if not value.startswith('/') else value
            if not pathlib.Path(value).is_file():
                raise RuntimeError(f'Existing secret reference is unavailable: {key}')
        values[key] = value
    return values


def assert_model(root, *, new):
    # Include optional backup profiles for validation only; this starts no service.
    model = json.loads(run(compose(root, '--profile', '*', 'config', '--format', 'json')))
    if model.get('name') != PROJECT:
        raise RuntimeError('Unexpected Compose project')
    volumes = model.get('volumes') or {}
    if volumes.get('postgres-data', {}).get('name') != DB_VOLUME or volumes.get('backup-data', {}).get('name') != BACKUP_VOLUME:
        raise RuntimeError('Compose would select a different data or backup volume')
    expected_image = IMAGE if new else OLD_IMAGE
    for name in ['api', 'planning-worker']:
        service = model['services'][name]
        if service.get('image') != expected_image or service.get('ports'):
            raise RuntimeError('Unexpected backend image or public port')
        expected = {'CPA_MODEL': 'gpt-6-luna', 'PLANNING_QUOTA_MODE': 'testing', 'PLANNING_PROVIDER_DAILY_LIMIT': '0',
                    'PLANNING_MAX_ACTIVE_PER_USER': '2', 'PLANNING_MAX_ACTIVE_GLOBAL': '20',
                    'PLANNING_WORKER': 'true' if name == 'planning-worker' else 'false'}
        if any(str(service['environment'].get(key)) != value for key, value in expected.items()):
            raise RuntimeError('Backend planning configuration differs from the reviewed AI release')
    return model


def assert_schema_unchanged():
    relative = pathlib.Path('packages/server/prisma')
    def files(root):
        directory = root / relative
        if not directory.is_dir():
            raise RuntimeError('Missing Prisma source in release')
        result = {}
        for path in directory.rglob('*'):
            if path.is_symlink():
                raise RuntimeError('Prisma source contains a symlink')
            if path.is_file():
                result[str(path.relative_to(directory))] = digest(path)
        return result
    previous = files(OLD)
    if previous != files(ROOT):
        raise RuntimeError('Schema or migrations differ; this release does not authorize a database migration')
    return previous['schema.prisma']


def save(state):
    temporary = STATE.with_suffix('.next')
    if temporary.exists() or temporary.is_symlink():
        raise RuntimeError('Unexpected temporary state file')
    with temporary.open('x') as destination:
        json.dump(state, destination, indent=2)
        destination.write('\n')
    temporary.chmod(0o600)
    os.replace(temporary, STATE)


def source_hashes():
    result = {}
    for path in ROOT.rglob('*'):
        if path.is_symlink():
            raise RuntimeError('New release source contains an unexpected symlink')
        if path.is_file() and path != ROOT / 'deploy/.env.release':
            result[str(path.relative_to(ROOT))] = digest(path)
    return result


def load(*, rollback=False):
    state = json.loads(STATE.read_text())
    if state.get('version') != VERSION or state.get('previous') != str(OLD) or state.get('archiveSha256') != SOURCE_SHA256:
        raise RuntimeError('Unexpected release state')
    if digest(OLD / 'deploy/.env.release') != state['oldEnvironmentSha256']:
        raise RuntimeError('Previous deployment environment has changed')
    assert_model(OLD, new=False)
    if not rollback:
        if digest(ROOT / 'deploy/.env.release') != state['newEnvironmentSha256'] or source_hashes() != state['sourceFiles']:
            raise RuntimeError('New release source or environment changed after preparation')
        assert_schema_unchanged()
        if assert_compose_unchanged() != state['composeSourceSha256']:
            raise RuntimeError('Reviewed Compose source changed after preparation')
        assert_model(ROOT, new=True)
    return state


def protected_unchanged(state):
    for name in ['db', 'edge']:
        current = inspect(CONTAINERS[name])
        original = state['protected'][name]
        if any(current[key] != original[key] for key in ['id', 'imageId', 'startedAt']) or not current['running']:
            raise RuntimeError('Database or edge container changed outside the reviewed backend scope')
    if DB_VOLUME not in inspect(CONTAINERS['db'])['volumes']:
        raise RuntimeError('Database is mounted on an unexpected volume')


def backend_state(allowed, *, tag_match=True):
    for name in ['api', 'planning-worker']:
        current = inspect(CONTAINERS[name])
        if current['project'] != PROJECT or current['service'] != name or current['image'] not in allowed:
            raise RuntimeError('Unexpected active backend container or image')
        if tag_match and current['imageId'] != image_id(current['image']):
            raise RuntimeError('Backend image tag no longer matches the running reviewed image')


def ready(expected_image, seconds=120):
    deadline = time.monotonic() + seconds
    expected_id = image_id(expected_image)
    while time.monotonic() < deadline:
        states = [inspect(CONTAINERS[name]) for name in ['api', 'planning-worker']]
        if any(state['image'] != expected_image or state['imageId'] != expected_id or not state['running'] for state in states):
            raise RuntimeError('Backend image or process changed during readiness verification')
        if all(state['health'] == 'healthy' for state in states):
            run(['docker', 'exec', CONTAINERS['api'], 'node', '-e',
                 "fetch('http://127.0.0.1:3000/api/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"])
            return
        time.sleep(2)
    raise RuntimeError('API and worker did not both become healthy')


def reload_edge():
    run(['docker', 'exec', CONTAINERS['edge'], 'nginx', '-t'])
    run(['docker', 'exec', CONTAINERS['edge'], 'nginx', '-s', 'reload'])


def point_current(target):
    if not CURRENT.is_symlink() or CURRENT.resolve() not in [OLD, ROOT]:
        raise RuntimeError('Current release changed before pointer update')
    temporary = BASE / 'current-llm-schedule-next'
    if temporary.exists() or temporary.is_symlink():
        raise RuntimeError('Temporary current pointer already exists')
    temporary.symlink_to(target, target_is_directory=True)
    os.replace(temporary, CURRENT)



def require_reviewed_source_hash():
    if not re.fullmatch(r'[0-9a-f]{64}', SOURCE_SHA256):
        raise RuntimeError('Reviewed source SHA256 is pending; finalize the archive before deployment')


def hotfix_environment(values):
    expected = {'APP_VERSION': OLD_VERSION, 'COMPOSE_PROJECT_NAME': PROJECT,
                'POSTGRES_VOLUME_NAME': DB_VOLUME, 'BACKUP_VOLUME_NAME': BACKUP_VOLUME,
                'CPA_MODEL': 'gpt-6-luna', 'PLANNING_QUOTA_MODE': 'testing',
                'PLANNING_PROVIDER_DAILY_LIMIT': '0', 'PLANNING_MAX_ACTIVE_PER_USER': '2',
                'PLANNING_MAX_ACTIVE_GLOBAL': '20'}
    if any(values.get(key) != value for key, value in expected.items()):
        raise RuntimeError('Existing planning configuration differs from the reviewed AI release; no override is authorized')
    return {**values, 'APP_VERSION': VERSION}


def assert_compose_unchanged():
    hashes = {}
    for relative in ['docker-compose.yml', 'deploy/compose.planning.yml']:
        before, after = OLD / relative, ROOT / relative
        if not before.is_file() or not after.is_file() or before.is_symlink() or after.is_symlink():
            raise RuntimeError('Missing or unexpected Compose source in a controlled release')
        hashes[relative] = digest(before)
        if digest(after) != hashes[relative]:
            raise RuntimeError('Compose source differs; this hotfix retains existing deployment configuration')
    return hashes


def prepare():
    require_reviewed_source_hash()
    if CURRENT.resolve() != OLD or ROOT.exists() or STATE.exists():
        raise RuntimeError('Preparation requires the verified old release and a fresh destination')
    if not UPLOAD.is_file() or digest(UPLOAD) != SOURCE_SHA256:
        raise RuntimeError('Uploaded source does not match the locally reviewed SHA256')
    backend_state([OLD_IMAGE])
    assert_model(OLD, new=False)
    values = read_env(OLD / 'deploy/.env.release')
    values = hotfix_environment(values)
    required_files = ['POSTGRES_PASSWORD_FILE', 'JWT_SECRET_FILE', 'WX_SECRET_FILE', 'CPA_API_KEY_FILE']
    if any(not values.get(key) or not values[key].startswith('/') for key in required_files):
        raise RuntimeError('Existing absolute server-side credential references are required')
    with tarfile.open(UPLOAD, 'r:gz') as archive:
        members = archive.getmembers()
        if len(members) > 4096 or sum(item.size for item in members) > 256 * 1024 * 1024:
            raise RuntimeError('Source archive exceeds reviewed bounds')
        seen = set()
        for item in members:
            path = pathlib.PurePosixPath(item.name)
            if (path.is_absolute() or '..' in path.parts or '\\' in item.name or item.name in seen
                    or not (item.isdir() or item.isfile()) or item.size > 64 * 1024 * 1024
                    or any(part in ['secrets', '.git', 'node_modules'] or part.startswith('.env') for part in path.parts)):
                raise RuntimeError('Unsafe or credential-bearing source archive member')
            seen.add(item.name)
        ROOT.mkdir(mode=0o750)
        for item in members:
            target = ROOT.joinpath(*pathlib.PurePosixPath(item.name).parts)
            if not target.resolve().is_relative_to(ROOT):
                raise RuntimeError('Archive target escapes the new release')
            if item.isdir():
                target.mkdir(parents=True, exist_ok=True, mode=0o750)
            else:
                target.parent.mkdir(parents=True, exist_ok=True, mode=0o750)
                with archive.extractfile(item) as source, target.open('xb') as destination:
                    while block := source.read(1024 * 1024):
                        destination.write(block)
                target.chmod(0o644 | (item.mode & 0o111))
    compose_hashes = assert_compose_unchanged()
    environment = ROOT / 'deploy/.env.release'
    environment.write_text('\n'.join(f'{key}={value}' for key, value in values.items()) + '\n')
    environment.chmod(0o640)
    schema = assert_schema_unchanged()
    assert_model(ROOT, new=True)
    state = {'version': VERSION, 'previous': str(OLD), 'archiveSha256': SOURCE_SHA256, 'prepared': True,
             'oldEnvironmentSha256': digest(OLD / 'deploy/.env.release'), 'schemaSha256': schema, 'composeSourceSha256': compose_hashes,
             'newEnvironmentSha256': digest(environment), 'sourceFiles': source_hashes(),
             'oldImageId': image_id(OLD_IMAGE), 'protected': {name: inspect(CONTAINERS[name]) for name in ['db', 'edge']}}
    protected_unchanged(state)
    save(state)
    return state


def backup(state):
    if state.get('backupVerified') or state.get('cutover') or CURRENT.resolve() != OLD:
        raise RuntimeError('Backup phase is only available once before cutover')
    protected_unchanged(state)
    backend_state([OLD_IMAGE])
    dump = BACKUP / 'pre-llm-schedule.dump'
    # Authentication stays inside the existing database container; the controller
    # never reads credential file contents or puts credentials in argv/logs.
    command = 'export PGPASSWORD="$(cat /run/secrets/postgres_password)"; exec pg_dump -Fc --no-owner --no-privileges -h 127.0.0.1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
    with dump.open('xb') as destination:
        run(['docker', 'exec', '-i', CONTAINERS['db'], 'sh', '-c', command], stdout=destination)
    dump.chmod(0o600)
    with dump.open('rb') as source:
        run(['docker', 'exec', '-i', CONTAINERS['db'], 'pg_restore', '--list'], stdin=source)
    if dump.stat().st_size < 100:
        raise RuntimeError('Database backup is unexpectedly empty')
    with tarfile.open(BACKUP / 'previous-ai-configs.tar.gz', 'x:gz') as archive:
        for relative in ['docker-compose.yml', 'deploy/compose.planning.yml', 'deploy/.env.release']:
            archive.add(OLD / relative, arcname=relative, recursive=False)
    (BACKUP / 'previous-ai-configs.tar.gz').chmod(0o600)
    state.update(backupVerified=True, backupSha256=digest(dump), backupBytes=dump.stat().st_size)
    save(state)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('phase', choices=['prepare', 'build', 'backup', 'cutover', 'verify', 'activate', 'rollback', 'status'])
    args = parser.parse_args()
    if sys.platform != 'linux' or os.geteuid() != 0:
        raise RuntimeError('Execute only as root on the approved Linux host')
    require_paths()
    if args.phase == 'status':
        print(json.dumps({'version': VERSION, 'current': str(CURRENT.resolve()), 'stateExists': STATE.exists()}))
        return
    require_reviewed_source_hash()
    BACKUP.mkdir(parents=True, exist_ok=True, mode=0o700)
    if BACKUP.resolve() != BACKUP:
        raise RuntimeError('Unexpected backup directory target')
    import fcntl
    with (BACKUP / '.controller.lock').open('a') as lock:
        os.fchmod(lock.fileno(), 0o600)
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if args.phase == 'prepare':
            state = prepare()
        else:
            state = load(rollback=args.phase == 'rollback')
            protected_unchanged(state)
            if args.phase == 'build':
                if state.get('cutover') or CURRENT.resolve() != OLD:
                    raise RuntimeError('Build phase is only available before cutover')
                backend_state([OLD_IMAGE])
                run(compose(ROOT, 'build', 'api'))
                state.update(built=True, newImageId=image_id(IMAGE))
                save(state)
            elif args.phase == 'backup':
                backup(state)
            elif args.phase == 'cutover':
                if not state.get('built') or not state.get('backupVerified') or state.get('cutover') or CURRENT.resolve() != OLD:
                    raise RuntimeError('Cutover requires a built image, verified backup and the unchanged old pointer')
                if image_id(IMAGE) != state['newImageId'] or image_id(OLD_IMAGE) != state['oldImageId']:
                    raise RuntimeError('Reviewed new or rollback image changed')
                backend_state([OLD_IMAGE])
                state['cutover'] = 'started'; save(state)
                run(compose(ROOT, 'up', '-d', '--no-deps', '--no-build', '--pull', 'never', 'api', 'planning-worker'))
                ready(IMAGE); reload_edge(); protected_unchanged(state)
                state['cutover'] = 'healthy'; save(state)
            elif args.phase == 'verify':
                if state.get('cutover') not in ['started', 'healthy'] or state.get('rolledBack'):
                    raise RuntimeError('Verification requires a started new-backend cutover')
                if image_id(IMAGE) != state['newImageId']:
                    raise RuntimeError('Reviewed new image changed')
                ready(IMAGE); reload_edge(); protected_unchanged(state)
                state['cutover'] = 'healthy'; save(state)
            elif args.phase == 'activate':
                if state.get('cutover') != 'healthy' or state.get('rolledBack'):
                    raise RuntimeError('Activation requires both healthy new backend services')
                ready(IMAGE); point_current(ROOT)
                state['activated'] = True; save(state)
            elif args.phase == 'rollback':
                if not state.get('cutover') or image_id(OLD_IMAGE) != state['oldImageId']:
                    raise RuntimeError('Rollback requires the unchanged previous AI image and a started cutover')
                backend_state([OLD_IMAGE, IMAGE], tag_match=False)
                if any(inspect(CONTAINERS[name])['imageId'] not in [state['oldImageId'], state['newImageId']] for name in ['api', 'planning-worker']):
                    raise RuntimeError('A backend is running an unreviewed image outside this rollback scope')
                run(compose(OLD, 'up', '-d', '--no-deps', '--no-build', '--pull', 'never', 'api', 'planning-worker'))
                ready(OLD_IMAGE); reload_edge(); protected_unchanged(state); point_current(OLD)
                state['rolledBack'] = True; save(state)
        print(json.dumps({'phase': args.phase, 'version': VERSION, 'previous': OLD_VERSION,
                          'current': str(CURRENT.resolve()), 'databasePreserved': True,
                          'schemaUnchanged': state.get('schemaSha256'), 'backupVerified': state.get('backupVerified', False),
                          'cutover': state.get('cutover'), 'rolledBack': state.get('rolledBack', False)}))


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        # Controlled validation errors contain metadata only; no command stderr.
        print(json.dumps({'failed': True, 'error': str(error)}), file=sys.stderr)
        sys.exit(1)
