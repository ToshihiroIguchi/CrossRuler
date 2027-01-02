"""Start CrossRuler on this computer: python serve.py

Needs Python 3.8 or newer and nothing else. Only this computer can reach the server,
unless it is started with --lan.
"""
import argparse
import functools
import http.server
import os
import socket
import sys
import webbrowser

ROOT = os.path.dirname(os.path.abspath(__file__))
# What the app needs. Nothing else in this folder is served, such as .git or local images.
PUBLIC = {"index.html", "favicon.ico", "icon.svg", "css", "js", "samples"}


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

    timeout = 30  # seconds; a connection that sends nothing is closed then

    def send_head(self):
        full = self.translate_path(self.path)
        try:
            path = os.path.relpath(full, ROOT)
        except ValueError:  # a device name of Windows, such as NUL, lies outside every folder
            path = os.pardir
        if path != os.curdir and (path.split(os.sep)[0] not in PUBLIC or os.path.isdir(full)):
            self.send_error(404)
            return None
        return super().send_head()

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")  # an updated copy is used at once
        super().end_headers()

    def log_request(self, code="-", size="-"):
        pass  # errors are still shown

    def log_error(self, format, *args):
        # Browsers open connections in advance and may never use them; that is no error.
        if not format.startswith("Request timed out"):
            super().log_error(format, *args)


class Server(http.server.ThreadingHTTPServer):
    # On Windows this option would let two programs share one port.
    allow_reuse_address = os.name != "nt"

    def server_bind(self):
        # Without this, Windows lets one program use a port for all addresses and another one for localhost.
        if os.name == "nt":
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


def lan_addresses():
    """IPv4 addresses of this computer, the one of the default route first."""
    found = []
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("192.0.2.1", 9))  # only chooses a route; nothing is sent
            found.append(s.getsockname()[0])
    except OSError:
        pass
    try:
        found += socket.gethostbyname_ex(socket.gethostname())[2]
    except OSError:
        pass
    return [a for a in dict.fromkeys(found) if not a.startswith(("127.", "169.254.", "0."))]


def start(host, port, tries):
    handler = functools.partial(Handler, directory=ROOT)
    for p in range(port, min(port + tries, 65536)):
        try:
            return Server((host, p), handler)
        except OSError:
            continue
    sys.exit(f"Port {port} cannot be used. Choose another one with --port.")


def main():
    parser = argparse.ArgumentParser(description="Start CrossRuler on this computer.")
    parser.add_argument("--port", type=int, help="port to use (default: the first free one from 8000 to 8019)")
    parser.add_argument("--lan", action="store_true", help="let other computers in the local network open the app")
    parser.add_argument("--no-browser", action="store_true", help="do not open the browser")
    args = parser.parse_args()
    if args.port is not None and not 1 <= args.port <= 65535:
        parser.error("the port must lie between 1 and 65535")
    server = start("0.0.0.0" if args.lan else "127.0.0.1", args.port or 8000, 1 if args.port else 20)
    url = f"http://localhost:{server.server_port}/"
    print(f"CrossRuler is running at {url}")
    if args.lan:
        others = [f"  http://{a}:{server.server_port}/" for a in lan_addresses()]
        print("\n".join(["On other computers in the local network, open:", *others] if others else [
            "The address of this computer in the local network could not be determined.",
            f"Look it up with {'ipconfig' if os.name == 'nt' else 'ip addr or ifconfig'}, then open on other computers:",
            f"  http://<address>:{server.server_port}/"]))
    print("Press Ctrl+C to stop.", flush=True)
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
