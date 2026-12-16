"""Tiny static server for the Phase 0 browser spike.

Serves spike/ plus the browser builds of Mediabunny and transformers.js from node_modules, with the
COOP/COEP headers needed for SharedArrayBuffer (threaded WASM).

  python serve.py                          # http://127.0.0.1:8790
  python serve.py --port 8791 --node-modules C:\\Users\\Temp\\dev\\rhenium-spike-deps\\node_modules
"""
import argparse, http.server, os, posixpath, socketserver, sys, urllib.parse

HERE = os.path.dirname(os.path.abspath(__file__))
VENDOR = {
    '/vendor/mediabunny.mjs': ('mediabunny', 'dist', 'bundles', 'mediabunny.min.mjs'),
    '/vendor/transformers.js': ('@huggingface', 'transformers', 'dist', 'transformers.min.js'),
}
MIME = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
        '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
        '.json': 'application/json; charset=utf-8', '.wasm': 'application/wasm',
        '.mp4': 'video/mp4', '.wav': 'audio/wav', '.png': 'image/png', '.jpg': 'image/jpeg'}


class Handler(http.server.BaseHTTPRequestHandler):
    node_modules = ''
    quiet = False
    protocol_version = 'HTTP/1.1'

    def log_message(self, fmt, *args):
        if not self.quiet:
            sys.stderr.write('%s %s\n' % (self.address_string(), fmt % args))

    def _send(self, code, body, ctype='text/plain; charset=utf-8', extra=None):
        self.send_response(code)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Cross-Origin-Opener-Policy', 'same-origin')
        self.send_header('Cross-Origin-Embedder-Policy', 'require-corp')
        self.send_header('Cross-Origin-Resource-Policy', 'same-origin')
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(body)

    def _file(self, path, download_name=None):
        if not os.path.isfile(path):
            return self._send(404, b'not found')
        with open(path, 'rb') as fh:
            body = fh.read()
        ctype = MIME.get(os.path.splitext(path)[1].lower(), 'application/octet-stream')
        extra = {'Content-Disposition': f'inline; filename="{download_name}"'} if download_name else {}
        self._send(200, body, ctype, extra)

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        p = urllib.parse.unquote(u.path)
        if p == '/':
            p = '/index.html'
        if p in VENDOR and self.node_modules:
            return self._file(os.path.join(self.node_modules, *VENDOR[p]))
        if p == '/health':
            return self._send(200, b'ok')
        # Only files inside spike/ (fixtures, JS, HTML); never node_modules or parent folders.
        rel = posixpath.normpath(p).lstrip('/')
        if rel.startswith('..') or rel.startswith('node_modules'):
            return self._send(403, b'forbidden')
        return self._file(os.path.join(HERE, *rel.split('/')))

    do_HEAD = do_GET


class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--port', type=int, default=8790)
    ap.add_argument('--node-modules', default=os.environ.get('RHENIUM_SPIKE_NODE_MODULES') or os.path.join(HERE, 'node_modules'))
    ap.add_argument('--quiet', action='store_true')
    a = ap.parse_args()
    Handler.node_modules = a.node_modules
    Handler.quiet = a.quiet
    srv = Server(('127.0.0.1', a.port), Handler)
    print(f'http://127.0.0.1:{a.port}/', flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main()
