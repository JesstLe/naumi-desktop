"""Run the pinned middle-platform service and desktop probe without host ports or external routes."""
import hashlib
import os
from pathlib import Path
import secrets
import subprocess
import sys
import time

import bcrypt


HERE = Path(__file__).resolve().parent
JAR_SHA = '603852ad82aa018c7124ec5ba52c3b078917e393c1f92fec6ac16a818a329908'
JRE = 'eclipse-temurin@sha256:29a28010cbba870b62ada5c495c258393aef8476c9ba886059de4901024bbd6b'


def docker(*args, env=None, stdin=None, timeout=45):
    result = subprocess.run(['docker', *args], env={**os.environ, **(env or {})},
                            input=stdin, capture_output=True, timeout=timeout)
    if result.returncode:
        raise RuntimeError(f'docker {args[0]} failed ({result.returncode})')
    return result.stdout.decode().strip()


def check(condition, label):
    if not condition:
        raise RuntimeError(label)


def run(jar):
    check(hashlib.sha256(jar.read_bytes()).hexdigest() == JAR_SHA, 'Unexpected backend artifact')
    check(not os.getenv('DOCKER_HOST') and docker('context', 'inspect', '--format',
          '{{.Endpoints.docker.Host}}').startswith(('unix://', 'npipe://')), 'Local Docker required')
    name = 'employee-pilot-' + secrets.token_hex(6)
    containers = []
    db_password = secrets.token_hex(24)
    admin = secrets.token_hex(24)

    def create(alias, image, *command, options=(), env=None):
        network = ['--network', name, '--network-alias', alias, '--dns', '127.0.0.1']
        if alias == 'probe':
            network = ['--network', 'container:' + api]
        flags = [flag for key in env or {} for flag in ('-e', key)]
        container = docker('create', '--pull=never', '--name', name + '-' + alias,
                           *network, *options, *flags, image, *command, env=env)
        containers.append(container)
        return container

    def sql(query):
        return docker('exec', '-i', '-e', 'MYSQL_PWD', db, 'mysql', '-uroot', '-NB', 'pilot',
                      env={'MYSQL_PWD': db_password}, stdin=query.encode())

    docker('network', 'create', '--internal', name)
    try:
        db = create('db', 'mysql:8.0', options=['--tmpfs', '/var/lib/mysql'],
                    env={'MYSQL_ROOT_PASSWORD': db_password, 'MYSQL_DATABASE': 'pilot'})
        cache = create('cache', 'redis:7-alpine', options=['--tmpfs', '/data'])
        docker('start', db, cache)
        for _ in range(60):
            if docker('exec', db, 'sh', '-c', 'mysqladmin ping -h127.0.0.1 >/dev/null 2>&1 && echo up || :'):
                break
            time.sleep(0.5)
        else:
            raise RuntimeError('MySQL not ready')
        api = create('api', JRE, 'java', '-jar', '/api.jar', env={
            'ZT_DB_HOST': 'db', 'ZT_DB_NAME': 'pilot', 'ZT_DB_USER': 'root',
            'ZT_DB_PASSWORD': db_password, 'ZT_REDIS_HOST': 'cache', 'ZT_REDIS_PASSWORD': '',
            'ZT_JWT_SECRET': secrets.token_hex(48), 'ZT_DINGTALK_MODE': 'SANDBOX',
            'ZHONGTAI_DINGTALK_AUTOSYNCENABLED': 'false',
        })
        docker('cp', str(jar), api + ':/api.jar')
        docker('start', api)
        for _ in range(100):
            if docker('inspect', '-f', '{{.State.Running}}', api) != 'true':
                raise RuntimeError('API stopped during startup')
            if docker('exec', api, 'bash', '-c', '(: >/dev/tcp/127.0.0.1/8080) 2>/dev/null && echo up || :'):
                break
            time.sleep(0.5)
        else:
            raise RuntimeError('API not ready')
        hashed = bcrypt.hashpw(admin.encode(), bcrypt.gensalt(prefix=b'2a')).decode()
        sql(f"""UPDATE sys_user SET status='1',password='!';
                UPDATE sys_user SET status='0',password='{hashed}' WHERE username='admin' AND user_id=1;""")
        check(sql("SELECT COUNT(*),SUM(status='0') FROM sys_user") == '8\t1', 'Seed mismatch')
        print('Ready: isolated backend, one active admin', flush=True)
        probe = create('probe', 'node:22-alpine', 'node', '/probe.mjs', options=['-i'])
        for path in [HERE / 'probe.mjs', *(HERE.parents[1] / 'desktop/app' / file
                                          for file in ['middle-platform.cjs', 'deep-link.cjs'])]:
            docker('cp', str(path), probe + ':/' + path.name)
        result = subprocess.run(['docker', 'start', '-ai', probe], input=admin.encode(),
                                timeout=80, stderr=subprocess.PIPE)
        check(result.returncode == 0, 'Probe failed')
        check(sql("SELECT COUNT(*) FROM sys_user WHERE ding_user_id='810001'") == '1',
              'Duplicate pilot identity')
        check(sql("""SELECT COUNT(*) FROM sys_user u JOIN ai_credit_account a USING(user_id)
                     WHERE u.ding_user_id='810001' AND a.balance=17 AND a.monthly_quota=17
                     AND a.total_granted=17 AND a.total_consumed=0""") == '1', 'Unexpected credit delta')
        print('Verified single identity, grant=17, consumed=0')
        roles = sql("""SELECT r.role_key,COUNT(*) FROM sys_user u
                       JOIN sys_user_role ur USING(user_id) JOIN sys_role r USING(role_id)
                       JOIN ai_credit_account a ON a.user_id=u.user_id
                       WHERE u.ding_user_id REGEXP '^82000[0-9]$' AND u.status='0'
                       AND a.balance=1000 AND a.monthly_quota=1000
                       GROUP BY r.role_key ORDER BY r.role_key""")
        check(roles == 'operator\t9\nops_lead\t1', 'Unexpected auto-grant')
        print('BLOCKER: 10 active accounts with 1000 each, 9 operators and 1 ops_lead')
    finally:
        try:
            if containers:
                docker('rm', '-fv', *reversed(containers))
        finally:
            docker('network', 'rm', name)
        print('Removed fixture:', name)


if __name__ == '__main__':
    run(Path(sys.argv[1]).resolve(strict=True))
