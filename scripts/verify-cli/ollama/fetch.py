#!/usr/bin/env python3
"""Fetch an Ollama release for Windows without installing it.

    python -I fetch.py <version> <dest-dir> [list]

Takes only `ollama.exe` and the CPU libraries out of the release zip, by HTTP
range requests: the whole zip is 1.8 GB, mostly CUDA. `list` prints the members
and fetches nothing. The result runs on the CPU only, which is enough for the
HTTP API and `ollama launch`, and says nothing about GPU discovery.
"""
import io
import pathlib
import sys
import urllib.request
import zipfile

CHUNK = 4 << 20


class Remote(io.RawIOBase):
    """A seekable file over HTTP ranges, read in CHUNK pieces."""

    def __init__(self, url):
        with urllib.request.urlopen(urllib.request.Request(url, method="HEAD")) as r:
            self.url, self.size = r.url, int(r.headers["Content-Length"])
        self.pos, self.start, self.buf = 0, 0, b""

    def seekable(self):
        return True

    def readable(self):
        return True

    def tell(self):
        return self.pos

    def seek(self, off, whence=0):
        self.pos = off + (0, self.pos, self.size)[whence]
        return self.pos

    def readinto(self, out):
        if self.pos >= self.size:
            return 0
        if not self.start <= self.pos < self.start + len(self.buf):
            end = min(self.pos + CHUNK, self.size) - 1
            req = urllib.request.Request(self.url, headers={"Range": f"bytes={self.pos}-{end}"})
            with urllib.request.urlopen(req) as r:
                if r.status != 206:
                    raise OSError(f"no range support: HTTP {r.status}")
                self.start, self.buf = self.pos, r.read()
        part = self.buf[self.pos - self.start:][:len(out)]
        out[:len(part)] = part
        self.pos += len(part)
        return len(part)


def wanted(name):
    low = name.lower()
    gpu = any(k in low for k in ("cuda", "rocm", "vulkan", "mlx"))
    return not name.endswith("/") and not gpu


def main():
    version, dest = sys.argv[1], pathlib.Path(sys.argv[2]).resolve()
    url = f"https://github.com/ollama/ollama/releases/download/v{version}/ollama-windows-amd64.zip"
    z = zipfile.ZipFile(io.BufferedReader(Remote(url), CHUNK))
    for m in z.infolist():
        take = wanted(m.filename)
        if "list" in sys.argv[3:]:
            print("*" if take else " ", m.file_size, m.filename)
        elif take:
            target = (dest / m.filename).resolve()
            if dest not in target.parents:
                sys.exit(f"refused member path {m.filename!r}")
            z.extract(m, dest)
            print(m.file_size, m.filename)


main()
