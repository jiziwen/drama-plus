import hashlib
import os
import tarfile
import tempfile
import unittest
from pathlib import Path

from application_layers import pack, summary


class ApplicationLayersTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.stage = self.root / 'stage'
        self.files = {
            'app/backend/src/routes/home.ts': 'route',
            'app/backend/src/services/video.ts': 'service',
            'app/workspace-template/技能/提示词.md': '模板',
            'app/frontend-dist/site-login/index.html': 'login',
            'app/frontend-dist/studio/vendor/font.ttf': 'font',
            'app/frontend-dist/_nuxt/view.js': 'bundle',
            'app/backend/node_modules/sdk/index.js': 'sdk',
            'app/backend/node_modules/sdk/.wh..wh..opq': '',
            'app/backend/node_modules/.wh..package-lock.json': '',
            'usr/local/bin/updream': 'cli',
        }
        for name, data in self.files.items():
            p = self.stage / name
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(data, encoding='utf-8')

    def hashes(self, run):
        return {p.name: hashlib.sha256(p.read_bytes()).hexdigest()
                for p in pack(self.stage, self.root / run)}

    def test_clean_checkout_and_single_edit(self):
        first = self.hashes('first')
        for p in self.stage.rglob('*'):
            os.utime(p, (1234567890, 1234567890))
        self.assertEqual(self.hashes('again'), first)
        (self.stage / 'app/backend/src/routes/home.ts').write_bytes(b'changed')
        second = self.hashes('edit')
        self.assertGreaterEqual(len(first), 5)
        self.assertEqual(sum(first[name] != second[name] for name in first), 1)
        (self.stage / 'app/frontend-dist/_nuxt/view.js').write_bytes(b'new')
        third = self.hashes('frontend')
        self.assertEqual(sum(second[name] != third[name] for name in second), 1)

    def test_old_files_are_hidden_before_new_ones_and_transitions_survive(self):
        roots = ('app/backend/src', 'app/frontend-dist', 'app/workspace-template')
        actual = {r + '/stale': b'old' for r in roots}
        seen = set()
        for layer in pack(self.stage, self.root / 'layers'):
            with tarfile.open(layer) as tar:
                for item in tar:
                    if item.isdir():
                        continue
                    name = item.name
                    self.assertNotIn(name, seen)
                    seen.add(name)
                    if name in (r + '/.wh..wh..opq' for r in roots):
                        prefix = name.rsplit('/', 1)[0] + '/'
                        actual = {k: v for k, v in actual.items() if not k.startswith(prefix)}
                    else:
                        actual[name] = tar.extractfile(item).read()
        self.assertEqual(actual, {k: v.encode() for k, v in self.files.items()})

    def test_no_credentials(self):
        (self.stage / 'app/frontend-dist/media-cos.json').touch()
        with self.assertRaises(ValueError):
            pack(self.stage, self.root / 'blocked')

    def test_summary_counts_only_identified_application_blobs(self):
        layers = [self.root / (k + '.tar.gz') for k in ('routes', 'static', 'vendor')]
        for i, layer in enumerate(layers, 1):
            layer.write_bytes(b'x' * 1024 * i)
        report = summary(layers, [
            'existing blob: sha256:' + hashlib.sha256(layers[0].read_bytes()).hexdigest(),
            'pushed blob: sha256:' + hashlib.sha256(layers[1].read_bytes()).hexdigest(),
            'pushed blob: sha256:' + '0' * 64,
        ])
        self.assertIn('复用 **1.0 KiB**，新上传 **2.0 KiB**', report)
        self.assertIn('第三方前端资源 | 3.0 | 未识别', report)

    def test_optional_agents_template_layer_and_whiteout(self):
        agents_file = self.stage / 'app/agents-template/skills/drama-plus-bridge/runtime/drama-bridge.mjs'
        agents_file.parent.mkdir(parents=True, exist_ok=True)
        agents_file.write_text('export default 1\n', encoding='utf-8')
        layers = {p.name: p for p in pack(self.stage, self.root / 'with-agents')}
        self.assertIn('agents.tar.gz', layers)
        with tarfile.open(layers['00-reset.tar.gz']) as reset_tar:
            self.assertIn('app/agents-template/.wh..wh..opq', reset_tar.getnames())
        with tarfile.open(layers['agents.tar.gz']) as agents_tar:
            self.assertIn('app/agents-template/skills/drama-plus-bridge/runtime/drama-bridge.mjs', agents_tar.getnames())


if __name__ == '__main__':
    unittest.main()
