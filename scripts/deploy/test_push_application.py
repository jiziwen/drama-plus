import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from push_application import push, transfer


class TransferTests(unittest.TestCase):
    def test_sustained_progress_can_exceed_idle_limit(self):
        with tempfile.TemporaryFile() as log:
            code = 'import time\nfor _ in range(8): print("progress",flush=True); time.sleep(.2)'
            self.assertEqual(transfer([sys.executable, '-c', code], log, 1), 0)
            log.seek(0)
            self.assertEqual(len(log.readlines()), 8)

    def test_stall_terminates_child(self):
        with tempfile.TemporaryFile() as log:
            self.assertEqual(transfer([sys.executable, '-c', 'import time;time.sleep(30)'], log, .3), 124)

    @patch('push_application.time.sleep')
    def test_retry_preserves_target_and_both_logs(self, sleep):
        def fake(cmd, log, idle):
            log.write(b'pushed blob: sha256:abc\nconnection reset\n' if idle == 240 else b'existing blob: sha256:abc\n')
            return int(idle == 240)
        with tempfile.TemporaryDirectory() as tmp, patch('push_application.transfer', side_effect=fake) as run:
            path = Path(tmp) / 'push.log'
            self.assertEqual(push(path, ['base', '--tag', 'same']), 0)
            self.assertEqual([c.args[0] for c in run.call_args_list], [['crane','mutate','base','--tag','same']] * 2)
            self.assertEqual(len(path.read_text().splitlines()), 3)

    def test_denied_not_retried(self):
        def denied(cmd, log, idle):
            log.write(b'DENIED')
            return 1
        with tempfile.TemporaryDirectory() as tmp, patch('push_application.transfer', side_effect=denied) as run:
            self.assertEqual(push(Path(tmp) / 'push.log', ['base']), 1)
            run.assert_called_once()


if __name__ == '__main__':
    unittest.main()
