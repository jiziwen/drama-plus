"""为 crane 生成有序、可按内容复用的应用层，始终从固定运行时覆盖。"""
import gzip
import sys
import tarfile
from pathlib import Path

ROOTS = ('app/backend/src', 'app/frontend-dist', 'app/workspace-template')


def group(name):
    if name.startswith('app/backend/src/'):
        if name.startswith('app/backend/src/routes/'):
            return 'routes'
        if name.startswith('app/backend/src/services/script-video'):
            return 'script-video'
        return 'backend'
    if name.startswith('app/workspace-template/'):
        return 'workspace'
    if name.startswith('app/frontend-dist/'):
        if name.startswith('app/frontend-dist/_nuxt/'):
            return 'nuxt-js' if name.endswith('.js') else 'nuxt-assets'
        if name.startswith('app/frontend-dist/studio/vendor/'):
            return 'vendor'
        return 'pages' if name.endswith('.html') else 'static'
    # 仅运行时过渡路径会带入额外的 SDK、包删除标记或独立 CLI。
    return 'runtime-delta'


def canonical(info):
    info.uid = info.gid = info.mtime = 0
    info.uname = info.gname = ''
    info.pax_headers = {}
    return info


def pack(stage, dest):
    groups = {'00-reset': []}
    for root in ROOTS:
        if not (stage / root).is_dir():
            raise ValueError(f'缺失应用目录 {root}')
    for path in sorted(stage.rglob('*')):
        name = path.relative_to(stage).as_posix()
        if path.name == 'media-cos.json' or path.name.startswith('.env'):
            raise ValueError(f'禁止打包配置文件 {name}')
        if path.is_symlink() or not path.is_dir():
            groups.setdefault(group(name), []).append(name)
        else:
            groups['00-reset'].append(name)

    dest.mkdir()
    layers = []
    for key, names in sorted(groups.items()):
        target = dest / (key + '.tar.gz')
        # 固定归档顺序、文件时间以及 gzip 头，避免每次 checkout 的时间改变层摘要。
        with target.open('wb') as out, gzip.GzipFile(
            filename='', mode='wb', fileobj=out, mtime=0, compresslevel=9
        ) as gz, tarfile.open(fileobj=gz, mode='w|', dereference=False) as tar:
            for name in names:
                tar.add(stage / name, arcname=name, recursive=False, filter=canonical)
            if key == '00-reset':
                # 必须先清空旧目录，再叠加所有分组，不能让后续层遮住本次写入。
                for root in ROOTS:
                    tar.addfile(tarfile.TarInfo(root + '/.wh..wh..opq'))
        layers.append(target)
    return layers


if __name__ == '__main__':
    import hashlib

    for layer in pack(Path(sys.argv[1]), Path(sys.argv[2])):
        print(layer.name, layer.stat().st_size, hashlib.sha256(layer.read_bytes()).hexdigest())
