#!/usr/bin/env python3
"""Cache-busting: stamps styles.css and app.js with a short content hash in index.html. Run before committing."""
import hashlib, re, pathlib
root = pathlib.Path(__file__).parent
html = (root / 'index.html').read_text()
for name in ('styles.css', 'app.js'):
    h = hashlib.sha1((root / name).read_bytes()).hexdigest()[:8]
    html = re.sub(rf'{re.escape(name)}\?v=[0-9a-f]+', f'{name}?v={h}', html)
(root / 'index.html').write_text(html)
print('stamped')
