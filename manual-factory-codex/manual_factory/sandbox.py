"""Opt-in, offline build verification. Never falls back to executing on the host.

Images must be administrator-prepared with dependencies and /factory/build already
installed. No package installation or network access is performed by this module.
"""
import argparse
import json
import re
import shutil
import subprocess
import tempfile
import uuid
from pathlib import Path

from .errors import FactoryError
from .storage import read_archive


def build_command(engine, image, source, name):
    if not re.fullmatch(r'[a-zA-Z0-9./:_-]+@sha256:[0-9a-f]{64}', image):
        raise FactoryError('BUILD_IMAGE_INVALID', 'Use an administrator image pinned by SHA256 digest')
    return [engine, 'run', '--name', name, '--rm', '--pull=never', '--network=none',
            '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges',
            '--pids-limit=128', '--memory=2g', '--memory-swap=2g', '--cpus=2',
            '--user=65534:65534', '--log-driver=none',
            '--tmpfs=/tmp:rw,nosuid,nodev,size=64m',
            '--tmpfs=/work:rw,nosuid,nodev,size=1g',
            '--mount', 'type=bind,source='+str(source)+',target=/input,readonly',
            '--workdir=/work', '--entrypoint=/factory/build', image]


def verify(archive, image, engine='docker', timeout=180):
    if not 1 <= timeout <= 600:
        raise FactoryError('BUILD_TIMEOUT_INVALID', 'Build deadline must be 1 to 600 seconds')
    executable = shutil.which(engine)
    if not executable:
        raise FactoryError('BUILD_SANDBOX_UNAVAILABLE', 'Container engine is unavailable; host execution is disabled')
    name = 'manual-build-'+uuid.uuid4().hex
    # Validate options before creating the work directory or contacting the engine.
    build_command(executable, image, Path('input'), name)
    files = read_archive(archive)
    with tempfile.TemporaryDirectory(prefix='manual-build-') as temporary:
        source = Path(temporary).resolve()
        if ',' in str(source):
            raise FactoryError('BUILD_PATH_INVALID', 'Container mount path cannot contain commas')
        for key, data in files.items():
            target = source / key
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
        try:
            # Imported build output can contain confidential data: never capture or log it.
            result = subprocess.run(build_command(executable, image, source, name),
                                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                    timeout=timeout)
            if result.returncode:
                raise FactoryError('BUILD_FAILED', 'Isolated build failed; no host fallback was attempted')
        except subprocess.TimeoutExpired:
            raise FactoryError('BUILD_TIMEOUT', 'Isolated build exceeded its deadline') from None
        finally:
            # Killing docker CLI alone does not stop its container. Remove by our random name.
            try:
                subprocess.run([executable, 'rm', '--force', name], stdout=subprocess.DEVNULL,
                               stderr=subprocess.DEVNULL, timeout=15)
            except (OSError, subprocess.TimeoutExpired):
                # Explicit failure prevents a false successful verification if cleanup fails.
                raise FactoryError('BUILD_CLEANUP_FAILED', 'Container cleanup could not be confirmed') from None
    return {'state':'succeeded', 'image':image, 'network':'none', 'timeout_seconds':timeout}


def main():
    parser = argparse.ArgumentParser(description='Verify a ZIP in an administrator prepared offline container')
    parser.add_argument('archive', type=Path)
    parser.add_argument('--image', required=True)
    parser.add_argument('--timeout', type=int, default=180)
    args = parser.parse_args()
    try:
        print(json.dumps(verify(args.archive, args.image, timeout=args.timeout)))
    except FactoryError as exc:
        print(json.dumps(exc.as_dict()))
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
