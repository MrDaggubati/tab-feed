"""Generate extension assets from the canonical server queue renderer."""
import sys
from pathlib import Path
import shutil
root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root / 'server'))
import tabfeed
out = Path(sys.argv[1])
tabfeed.ITEMS = {'https://example.invalid/': {'title':'Template', 'category':'Template', 'first_seen':0}}
html = tabfeed.build_queue('')
html = html.replace('<meta name=\'tabfeed-burn-api\' content=\'1\'>','').replace('<meta name=\'tabfeed-workspace-api\' content=\'1\'>','')
html = html.replace('href=\'tabfeed.svg\'', "href='icons/tabfeed.svg'").replace("src='tabfeed.svg'", "src='icons/tabfeed.svg'")
html = html.replace(f'<script>{tabfeed.QUEUE_SCRIPT}</script>', '<script src="local-queue.js"></script><script src="queue.js"></script><script src="queue-navigation.js"></script>')
(out / 'local-queue.html').write_text(html)
for name in ('queue.js','queue.css'):
    shutil.copyfile(root / 'server' / name, out / name)
