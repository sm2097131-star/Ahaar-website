#!/usr/bin/env python3
"""Tiny static dev server with caching disabled (so edits show up on reload).
Listens on loopback only, on BOTH IPv4 (127.0.0.1) and IPv6 (::1), so http://localhost:PORT works
whichever address your browser resolves "localhost" to.
Usage: python3 serve.py [port]   -> http://localhost:5173"""
import os
import socket
import sys
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer


class NoCache(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store, max-age=0")
        super().end_headers()

    def log_message(self, fmt, *args):  # keep the console quiet
        pass


class V6Server(ThreadingHTTPServer):
    address_family = socket.AF_INET6


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 5173
    os.chdir(os.path.dirname(os.path.abspath(__file__)))
    v4 = ThreadingHTTPServer(("127.0.0.1", port), NoCache)
    try:
        v6 = V6Server(("::1", port), NoCache)
        threading.Thread(target=v6.serve_forever, daemon=True).start()
    except OSError:
        pass  # IPv6 loopback not available: IPv4 only
    print(f"Serving on http://localhost:{port}  (also http://127.0.0.1:{port})", flush=True)
    v4.serve_forever()
