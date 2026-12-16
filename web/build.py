"""Builds web/dist: the browser-only Rhenium app served at rhenium.accurova.com (see wrangler.jsonc).

Published files: the guided shell (studio/app), its shared modules (studio/js), the fonts the page uses
and the vendored browser libraries (web/vendor). Processing and projects live in the visitor's browser;
nothing here pairs with studio.py.

  python web/build.py           # then: npx wrangler deploy (wrangler runs this build itself first)
"""
import os, re, shutil, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIST = os.path.join(ROOT, 'web', 'dist')
APP = os.path.join(ROOT, 'studio', 'app')
JS = os.path.join(ROOT, 'studio', 'js')
VENDOR = os.path.join(ROOT, 'web', 'vendor')
FONT_DIRS = (os.path.join(ROOT, 'fonts'), os.path.join(ROOT, 'fonts', 'ui'))
OLD_PAGE = os.path.join(ROOT, 'studio', 'index.html')   # legacy single-file studio, still served by studio.py

# The hosted page runs everything itself in the browser: no 127.0.0.1 pairing, no inline scripts.
CSP = ("default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; "
       "style-src 'self' 'unsafe-inline'; script-src 'self' 'wasm-unsafe-eval'; font-src 'self'; "
       "connect-src 'self'; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
HEADERS = f"""/*
  Content-Security-Policy: {CSP}
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy: require-corp
  Cross-Origin-Resource-Policy: same-origin
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
/
  Cache-Control: no-cache
/index.html
  Cache-Control: no-cache
/app.js
  Cache-Control: no-cache
/theme-init.js
  Cache-Control: no-cache
/js/*
  Cache-Control: no-cache
/fonts/*
  Cache-Control: public, max-age=604800
/vendor/*
  Cache-Control: public, max-age=604800
/sample/*
  Cache-Control: public, max-age=604800
"""


def _copy_tree(src, dst, skip_dirs=(), skip_files=()):
    for dirpath, dirs, files in os.walk(src):
        dirs[:] = [d for d in dirs if d not in skip_dirs]
        rel = os.path.relpath(dirpath, src)
        target = dst if rel == '.' else os.path.join(dst, rel)
        os.makedirs(target, exist_ok=True)
        for f in files:
            if f.lower() == 'desktop.ini' or f in skip_files:
                continue
            shutil.copyfile(os.path.join(dirpath, f), os.path.join(target, f))


def build():
    if not os.path.isfile(os.path.join(APP, 'index.html')):
        sys.exit('studio/app/index.html not found')
    if not os.path.isdir(JS):
        sys.exit('studio/js not found')
    with open(os.path.join(APP, 'index.html'), encoding='utf-8') as fh:
        page = fh.read()
    with open(os.path.join(APP, 'app.css'), encoding='utf-8') as fh:
        css = fh.read()
    used = re.findall(r'url\(/fonts/([^)]+\.ttf)\)', page + '\n' + css)
    fonts = sorted(set(used))
    if not fonts:
        sys.exit('No /fonts/ references found in studio/app/index.html or app.css')
    if os.path.isdir(DIST):
        shutil.rmtree(DIST)
    os.makedirs(os.path.join(DIST, 'fonts'))
    _copy_tree(APP, DIST)
    _copy_tree(JS, os.path.join(DIST, 'js'), skip_dirs=('tests', '__pycache__'), skip_files=('package.json', 'package-lock.json'))
    for name in fonts:
        src = next((os.path.join(d, name) for d in FONT_DIRS if os.path.isfile(os.path.join(d, name))), None)
        if not src:
            sys.exit(f'Font {name} (used by the page) not found in fonts/ or fonts/ui/')
        shutil.copyfile(src, os.path.join(DIST, 'fonts', name))
    for d in FONT_DIRS:                      # SIL OFL texts travel with the fonts
        if os.path.isdir(d):
            for f in os.listdir(d):
                if f.startswith('OFL') and f.endswith('.txt'):
                    shutil.copyfile(os.path.join(d, f), os.path.join(DIST, 'fonts', f))
    vendored = []
    if os.path.isdir(VENDOR):
        vdst = os.path.join(DIST, 'vendor')
        os.makedirs(vdst, exist_ok=True)
        for f in sorted(os.listdir(VENDOR)):
            p = os.path.join(VENDOR, f)
            if os.path.isfile(p) and f.lower() != 'desktop.ini':
                shutil.copyfile(p, os.path.join(vdst, f))
                vendored.append(f)
    with open(os.path.join(DIST, '_headers'), 'w', encoding='utf-8', newline='\n') as fh:
        fh.write(HEADERS)
    return fonts


if __name__ == '__main__':
    used = build()
    print(f'web/dist: app shell, js modules, {len(used)} fonts, vendor assets, _headers')
