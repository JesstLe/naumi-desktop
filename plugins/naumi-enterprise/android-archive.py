"""Bounded, traversal/symlink-free extraction. Runs with bundled isolated Python."""
import hashlib, json, os, pathlib, stat, sys, zipfile

def main():
    spec = json.load(sys.stdin)
    archive, target = spec['archive'], pathlib.Path(spec['target']).resolve()
    target.mkdir(parents=True, exist_ok=False)
    total, entries = 0, []
    with zipfile.ZipFile(archive) as z:
        for item in z.infolist():
            name = item.filename
            parts = pathlib.PurePosixPath(name).parts
            if not parts or '\\' in name or ':' in name or name.startswith('/') or '..' in parts or stat.S_ISLNK(item.external_attr >> 16):
                raise ValueError('ANDROID_ARCHIVE_PATH')
            total += item.file_size
            if total > spec['maxBytes'] or len(entries) > 20000:
                raise ValueError('ANDROID_ARCHIVE_BUDGET')
            dest = target.joinpath(*parts)
            if item.is_dir():
                dest.mkdir(parents=True, exist_ok=True)
                continue
            dest.parent.mkdir(parents=True, exist_ok=True)
            h = hashlib.sha256()
            with z.open(item) as src, dest.open('xb') as out:
                while chunk := src.read(1024 * 1024):
                    out.write(chunk)
                    h.update(chunk)
            entries.append({'path':name, 'bytes':item.file_size, 'sha256':h.hexdigest()})
    print(json.dumps({'files':entries, 'bytes':total}))

if __name__ == '__main__':
    main()
