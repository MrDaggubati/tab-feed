import pathlib
import subprocess
import sys
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]

class LocalUI(unittest.TestCase):
    def test_shared_queue_assets(self):
        with tempfile.TemporaryDirectory() as folder:
            subprocess.run([sys.executable, str(ROOT / 'scripts/build-local-ui.py'), folder], check=True)
            target = pathlib.Path(folder)
            for name in ('queue.js', 'queue.css'):
                self.assertEqual((target / name).read_bytes(), (ROOT / 'server' / name).read_bytes())
            html = (target / 'local-queue.html').read_text()
            for marker in ('lifecycle-hero', 'group-filter', 'move-dialog', 'burn-all-form', 'view-mode', 'local-queue.js', 'queue.js', 'queue-navigation.js'):
                self.assertIn(marker, html)
            self.assertNotIn('<script> ', html)
