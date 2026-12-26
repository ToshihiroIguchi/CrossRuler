"""Start CrossRuler on this computer: python serve.py

Needs Python 3.8 or newer and nothing else. Only this computer can reach the server.
"""
import argparse
import functools
import http.server
import os
import sys
import webbrowser

ROOT = os.path.dirname(os.path.abspath(__file__))


class Handler(http.server.SimpleHTTPRequestHandler):
    # Python takes file types from the system, where they can be wrong; browsers then refuse to run the scripts.
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".html": "text/html",
        ".css": "text/css",
        ".js": "text/javascript",
        ".svg": "image/svg+xml",
        ".wasm": "application/wasm",
    }

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")  # an updated copy is used at once
        super().end_headers()

    def log_request(self, code="-", size="-"):
        pass  # errors are still shown


class Server(http.server.ThreadingHTTPServer):
    # On Windows this option would let two programs share one port.
    allow_reuse_address = os.name != "nt"


def start(port, tries):
    handler = functools.partial(Handler, directory=ROOT)
    for p in range(port, min(port + tries, 65536)):
        try:
            return Server(("127.0.0.1", p), handler)
        except OSError:
            continue
    sys.exit(f"Port {port} cannot be used. Choose another one with --port.")


def main():
    parser = argparse.ArgumentParser(description="Start CrossRuler on this computer.")
    parser.add_argument("--port", type=int, help="port to use (default: the first free one from 8000 to 8019)")
    parser.add_argument("--no-browser", action="store_true", help="do not open the browser")
    args = parser.parse_args()
    if args.port is not None and not 1 <= args.port <= 65535:
        parser.error("the port must lie between 1 and 65535")
    server = start(args.port or 8000, 1 if args.port else 20)
    url = f"http://localhost:{server.server_port}/"
    print(f"CrossRuler is running at {url}\nPress Ctrl+C to stop.", flush=True)
    if not args.no_browser:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
