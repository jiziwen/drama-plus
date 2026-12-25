"""为 crane 生成有序、可按内容复用的应用层，始终从固定运行时覆盖。"""
import gzip
import hashlib
import re
import sys
import tarfile
from pathlib import Path

ROOTS = ('app/backend/src', 'app/frontend-dist', 'app/workspace-template')
OPTIONAL_ROOTS = ('app/agents-template',)


MEDIA = {'.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif', '.svg', '.mp4',
         '.mov', '.wav', '.mp3', '.pdf', '.zip', '.woff', '.woff2', '.ttf'}


def agent_group(name):
    path = Path(name).relative_to('app/agents-template')
    if path.suffix.lower() in MEDIA:
        # Stable buckets independent of checkout order, additions and deletions.
        bucket = hashlib.sha256(path.as_posix().encode()).digest()[0] % 4
        return f'agents-media-{bucket}'
    parts = path.parts
    if len(parts) < 3 or parts[0] != 'skills':
        return 'agents'
    index = 2 if re.match(r'^\d+-', parts[1]) else 1
    if len(parts) <= index + 1:
        return 'agents'
    skill = parts[index]
    if not re.fullmatch(r'[a-z0-9][a-z0-9-]{0,63}', skill):
        return 'agents'
    suffix = '-refs' if parts[index + 1] == 'references' else ''
    return f'agents-skill-{skill}{suffix}'


def group(name):
    if name.startswith('app/backend/src/'):
        if name.startswith('app/backend/src/routes/'):
            return 'routes'
        if name.startswith('app/backend/src/services/script-video'):
            return 'script-video'
        return 'backend'
    if name.startswith('app/workspace-template/'):
        return 'workspace'
    if name.startswith('app/agents-template/'):
        return agent_group(name)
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

    # Bound layer growth when adding new skills. Overflow stays in the template.
    for key in sorted(k for k in groups if k.startswith('agents-skill-'))[48:]:
        groups.setdefault('agents', []).extend(groups.pop(key))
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
                active_roots = (*ROOTS, *(r for r in OPTIONAL_ROOTS if (stage / r).is_dir()))
                for root in active_roots:
                    tar.addfile(tarfile.TarInfo(root + '/.wh..wh..opq'))
        layers.append(target)
    return layers


LABELS = {
    '00-reset': '目录与旧文件清理标记', 'routes': '后端接口', 'backend': '后端通用服务',
    'script-video': '剧本视频服务', 'workspace': '工作区模板', 'agents': '创作技能与桥接器',
    'nuxt-js': '前端脚本', 'nuxt-assets': '前端样式及资源', 'vendor': '第三方前端资源',
    'static': '静态素材', 'pages': '页面入口', 'runtime-delta': '运行时增量',
}


def summary(layers, log):
    # 只统计本次打包的应用层，不把基础镜像或每次必变的版本配置算进去。
    states = {}
    for line in log:
        if 'existing blob: sha256:' in line:
            states.setdefault(line.split()[-1], '复用')
        elif 'pushed blob: sha256:' in line:
            states[line.split()[-1]] = '上传'
    rows = []
    uploaded = reused = 0
    for layer in layers:
        data = layer.read_bytes()
        state = states.get('sha256:' + hashlib.sha256(data).hexdigest(), '未识别')
        if state == '上传':
            uploaded += len(data)
        elif state == '复用':
            reused += len(data)
        key = layer.name.removesuffix('.tar.gz')
        label = LABELS.get(key) or key.replace('agents-media-', '参考素材 ').replace('agents-skill-', '技能 ')
        rows.append(f'| {label} | {len(data) / 1024:.1f} | {state} |')
    return '\n'.join([
        '### 应用镜像层', '',
        f'复用 **{reused / 1024:.1f} KiB**，新上传 **{uploaded / 1024:.1f} KiB**。'
        '按已识别的压缩层统计，不含运行时基础镜像和版本配置。', '',
        '| 内容 | 压缩大小（KiB） | 处理方式 |', '| --- | ---: | --- |', *rows,
    ])


if __name__ == '__main__':
    if sys.argv[1] == '--summary':
        with open(sys.argv[3], encoding='utf-8', errors='replace') as log:
            print(summary(sorted(Path(sys.argv[2]).glob('*.tar.gz')), log))
    else:
        for layer in pack(Path(sys.argv[1]), Path(sys.argv[2])):
            print(layer.name, layer.stat().st_size, hashlib.sha256(layer.read_bytes()).hexdigest())
