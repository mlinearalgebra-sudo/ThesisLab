"""Exercise document import at both allowed origins on loopback, without DNS, Node, or a model call."""
from contextlib import contextmanager
from http.client import HTTPConnection
from io import BytesIO
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import time
from zipfile import ZipFile
from urllib.parse import urlsplit
from workbench import chrome, settings, done
from history_compat import historical_source
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
PUBLIC = "https://research.example.org"
IMPORT = "/_thesislab/import/"
HEALTH = "/_thesislab/health"


def exercise_image_connection():
    # Stub the resolver and socket to check the actual connection without network access.
    subprocess.run(["/usr/bin/ruby", "-r./mac/base_bridge", "-r./mac/document_import", "-e", """
      def Addrinfo.getaddrinfo(host, port, *_args)
        raise 'unexpected DNS lookup' unless host == 'images.example.org' && port == 443
        [Addrinfo.tcp('93.184.216.34', 443)]
      end
      def TCPSocket.open(host, port, *_args)
        raise 'connection did not use the validated address' unless host == '93.184.216.34' && port == 443
        throw :destination, true
      end
      ENV['https_proxy'] = 'http://proxy.example.org:8080'
      connected = catch(:destination) do
        DocumentImport.new([]).fetch_remote_image('https://images.example.org/example.png')
        false
      end
      abort 'missing pinned connection' unless connected
    """], cwd=ROOT, check=True, timeout=5)


def request(port, path, headers=None, data=None):
    conn = HTTPConnection("127.0.0.1", port, timeout=12)
    try:
        conn.request("GET" if data is None else "POST", path, data, headers or {})
        res = conn.getresponse()
        return res.status, res.headers, res.read()
    finally:
        conn.close()


def denied_post(port,path,headers,data):
    # A header rejection closes the connection before the server reads the upload.
    # Advertise the real size and wait for its decision, without racing that close.
    headers={**headers,"Content-Length":str(len(data)),"Expect":"100-continue","Connection":"close"}
    return request(port,path,headers,b"")[0]


def environment(home, port):
    # WEBrick formats the full workspace path even when access logging is off.
    return {"HOME": str(home), "PATH": "/usr/bin:/bin", "LANG": "en_US.UTF-8", "THESISLAB_EXPERIMENT_PORT": str(port),
            "TMPDIR": os.getenv("TMPDIR", "/tmp")}


@contextmanager
def service(home, *, launcher=None, **settings):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    env = {**environment(home, port), **settings}
    argv = ["/usr/bin/ruby", "-EUTF-8", str(ROOT/"mac/serve.rb")]
    if launcher:
        env["PATH"] = str(home) + ":/usr/bin:/bin"
        argv = [str(ROOT/launcher)]
    proc = subprocess.Popen(argv, cwd=home if launcher else ROOT, env=env)
    try:
        for _ in range(100):
            assert proc.poll() is None, "server exited"
            try:
                if request(port, HEALTH)[0] == 200:
                    break
            except OSError:
                pass
            time.sleep(.05)
        else:
            raise AssertionError("startup timeout")
        yield port
    finally:
        proc.terminate()
        proc.wait(timeout=8)


def exercise(port):
    local = f"http://127.0.0.1:{port}"
    public = {"Host": PUBLIC[8:]}
    access = {**public, "Cf-Access-Jwt-Assertion": "synthetic-fixture"}
    for path in ("/", "/ui.mjs", HEALTH, IMPORT+"session"):
        status, _, body = request(port, path, public)
        assert status == 403 and "Cloudflare Access" in body.decode(), path
    assert request(port, HEALTH, {"Host": "unlisted.invalid"})[0] == 403
    assert request(port, HEALTH, {**public, "Cf-Access-Authenticated-User-Email": "test@example.org"})[0] == 200
    for headers in ({**access, "Origin":local}, {**access,"Origin":"https://different.invalid"},
                    {"Origin":PUBLIC}, {**access, "Sec-Fetch-Site":"cross-site"}):
        assert request(port, IMPORT+"session", {**headers,"X-ThesisLab-Client":"1"})[0] == 403
    assert request(port, IMPORT+"session", access)[0] == 403
    pkg = BytesIO()
    with ZipFile(pkg, "w") as z:
        z.writestr("word/document.xml", '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>SAMPLE</w:t></w:r></w:p></w:body></w:document>')
    assert json.loads(request(port, HEALTH)[2]) == {"runtime":"local-import-v1"}
    previous = None
    for origin, entry in ((local, {}), (PUBLIC, access)):
        headers = {**entry, "Origin":origin, "X-ThesisLab-Client":"1"}
        code, _, data = request(port, IMPORT+"session", headers)
        assert code == 200
        token = json.loads(data)["token"]
        upload = {**headers, "Content-Type":"application/octet-stream", "X-ThesisLab-Token":token}
        for bad in ({k:v for k,v in upload.items() if k!="Origin"},
                    {**upload, "Origin":local if origin==PUBLIC else PUBLIC},
                    {**upload, "X-ThesisLab-Token":"invalid"}):
            assert denied_post(port, IMPORT+"docx", bad, pkg.getvalue()) == 403
        if previous:
            assert denied_post(port, IMPORT+"docx", {**upload,"X-ThesisLab-Token":previous}, pkg.getvalue()) == 403
        previous = token
        code, _, data = request(port, IMPORT+"docx", upload, pkg.getvalue())
        assert code == 200 and json.loads(data)["text"] == "SAMPLE"
        image = {**upload, "Content-Type": "application/json"}
        path = IMPORT+"fetch-image"
        body = b'{"url":"http://127.0.0.1/image.png"}'
        assert denied_post(port, path, {**image, "X-ThesisLab-Token": "invalid"}, body) == 403
        assert denied_post(port, path, upload, body) == 415
        assert request(port, path, image, b"{")[0] == 400
        for url in ("http://127.0.0.1/image.png", "http://[::1]/image.png", "http://[::ffff:127.0.0.1]/image.png"):
            assert request(port, path, image, json.dumps({"url": url}).encode())[0] == 403, url
        for action in ("session", "audit", "audit-stream", "cancel"):
            for body in (None, b"{}"):
                code, response, data = request(port, "/_thesislab/codex/"+action, upload, body)
                assert code == 404 and response["Content-Type"].startswith("application/json")
                assert json.loads(data)["error"]


def browser_session(port):
    # The browser sees an HTTPS site. Every request is intercepted before DNS
    # and forwarded to the disposable loopback origin, with fixture identity.
    with sync_playwright() as tools:
        browser = chrome(tools)
        ctx = browser.new_context(service_workers="block")
        ctx.add_cookies([{"name":"CF_Authorization", "value":"fixture-only", "url":PUBLIC,
                          "httpOnly":True, "secure":True}])
        seen = set()

        def relay(route):
            req = route.request
            if not req.url.startswith(PUBLIC + "/"):
                return route.abort()
            path = urlsplit(req.url).path
            headers = req.all_headers()
            if path.startswith("/_thesislab/"):
                assert "CF_Authorization=fixture-only" in headers.get("cookie",""), path
                seen.add(path)
            headers.update({"Host":PUBLIC[8:], "Cf-Access-Jwt-Assertion":"synthetic-fixture"})
            code, res_headers, data = request(port,path,headers,req.post_data_buffer)
            route.fulfill(status=code,headers={"Content-Type":res_headers["Content-Type"]},body=data)

        ctx.route("**/*",relay)
        page = ctx.new_page()
        page.goto(PUBLIC + "/")
        settings(page)
        assert page.locator("#provider option").count() == 2
        done(page)
        assert seen == set(), seen
        page.evaluate("""async () => {
          const {readNative} = await import('./document-import.mjs');
          try { await readNative(new Blob(['fixture']), 'png'); }
          catch (err) { if (err.message.includes('422')) return; throw err; }
          throw Error('invalid image accepted');
        }""")
        assert seen == {IMPORT+"session",IMPORT+"png"}
        historical_source(browser, f"http://127.0.0.1:{port}/", seed=True)
        print("PASS historical reuse on local import service")
        browser.close()


exercise_image_connection()
with tempfile.TemporaryDirectory() as tmp:
    home = Path(tmp)
    for bad in ("", "http://example.org", PUBLIC+"/", PUBLIC+"/path", PUBLIC+"?a", PUBLIC+"#a",
                "https://user@example.org", PUBLIC+":65536", "https://bad..host"):
        result = subprocess.run(["/usr/bin/ruby","-EUTF-8","mac/serve.rb"], cwd=ROOT, env={**environment(home,0),"THESISLAB_PUBLIC_ORIGIN":bad},
                                capture_output=True, timeout=5)
        assert result.returncode and b"THESISLAB_PUBLIC_ORIGIN" in result.stderr, bad
    with service(home, THESISLAB_PUBLIC_ORIGIN=PUBLIC) as port:
        exercise(port)
        browser_session(port)
    with service(home) as port:
        assert request(port,HEALTH,{"Host":PUBLIC[8:]})[0] == 403
    with service(home, launcher="mac/run-service.sh", THESISLAB_PUBLIC_ORIGIN=PUBLIC+":9443", THESISLAB_REQUIRE_CF_ACCESS="0") as port:
        assert request(port,HEALTH,{"Host":PUBLIC[8:]+":9443","Origin":PUBLIC+":9443"})[0] == 200
        assert request(port,HEALTH,{"Host":PUBLIC[8:]})[0] == 403
    # Exercise the double-click launcher on a disposable port, capturing its browser handoff.
    opener = home/"open"
    opener.write_text('#!/bin/sh\necho "$1" > "$HOME/opened-url"\n')
    opener.chmod(0o700)
    with service(home, launcher="打开审核实验.command") as port:
        for _ in range(100):
            if (home/"opened-url").exists():
                break
            time.sleep(.05)
        assert (home/"opened-url").read_text().strip() == f"http://127.0.0.1:{port}/"
        assert request(port, "/")[0] == 200
print("PASS import origins, Access, tokens, DOCX, retired route GET/POST, both launchers")
