"""Run python3 evals/document-import.py; add --process-timeout to exercise the 100s deadline."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from http.client import HTTPConnection
from io import BytesIO
import json
import base64
import re
import os
from pathlib import Path
import signal
import unicodedata
import socket
from subprocess import Popen, run
import sys
from tempfile import TemporaryDirectory
import time
from zipfile import ZipFile, ZIP_DEFLATED

import fitz
from PIL import Image, ImageDraw, ImageFont
from workbench import URL, chrome, done, custom, settings
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
PREFIX = "/_thesislab/import/"


# Coordinates are top-origin. Two boundaries put text directly across a crop edge,
# the others include complete lines in the overlap. Equal labels recur in two columns.
LONG_LINES = [
    (48, 50, "年度经营报告"), (48, 260, "营业收入增长 42.9%"),
    (48, 780, "本期数据"), (48, 1982, "第一季度收入 203.71"),
    (48, 2110, "利润增长 12.5%"), (48, 2180, "期末数量 109.34"),
    (48, 4080, "中期利润 56.78"), (48, 4800, "风险提示"),
    (48, 6080, "库存规模 3500"), (760, 6080, "库存规模 3500"),
    (48, 8180, "现金增长 18.6%"), (48, 9100, "本期数据"),
    (48, 9900, "报告结束 987.65")
]

# Inner lists are physical lines of one expected paragraph. Adjacent groups
# exercise short titles, vertical spacing, numbering, indentation and columns.
WRAPPED_PARAGRAPHS = [
    [(48, 1900, "经营情况")],
    [(48, 1950, "本期报告说明市场变化需要结合实际情况进行分析"),
     (48, 2000, "观察主要行业销售情况以及库存变化可以帮助判断"),
     (48, 2050, "需求的变化方向。")],
    [(48, 2180, "经营预算需要根据不同市场的实际情况进行调整")],
    [(48, 2300, "本期报告说明市场变化需要结合实际情况进行分析")],
    [(48, 2350, "一、风险提示")],
    [(48, 2440, "观察主要行业销售情况以及库存变化可以帮助判断")],
    [(124, 2490, "这是缩进后的新段。")],
    [(48, 2620, "本期报告说明市场变化需要结合实际情况进行分析")],
    [(48, 2670, "核心业务")], [(680, 2670, "投资收益")],
    [(48, 2720, "分别核对两列。")],
]

def normalized(text):
    return "".join(unicodedata.normalize("NFKC", text).split())


def fixtures(work):
    img = Image.new("RGB", (1100, 220), "white")
    ImageDraw.Draw(img).text((25, 60), "SCANNED SAMPLE 429", font=ImageFont.truetype("Arial.ttf", 64), fill="black")
    for ext in ("png", "jpeg"):
        img.save(work / ("scan." + ext))
    chinese = Image.new("RGB", (1000, 200), "white")
    font = ImageFont.truetype("/System/Library/Fonts/STHeiti Medium.ttc", 74)
    ImageDraw.Draw(chinese).text((20, 35), "合成报告 收入 42.9", font=font, fill="black")
    chinese.save(work / "chinese.jpg", quality=94)
    for fmt in ("webp", "tiff", "gif"):
        img.save(work / ("scan." + fmt))
    run(["sips", "-s", "format", "heic", work / "scan.png", "--out", work / "scan.heic"],
        check=True, capture_output=True)
    # A generic HEIF (mif1) major brand with HEIC-compatible HEVC payload.
    heif = bytearray((work / "scan.heic").read_bytes())
    assert heif[4:12] == b"ftypheic" and b"mif1" in heif[16:36]
    heif[8:12] = b"mif1"
    (work / "generic.heif").write_bytes(heif)
    assert "public.heif" in run(["sips", "-g", "typeIdentifier", work / "generic.heif"],
                                check=True, capture_output=True, text=True).stdout
    img.save(work / "animated.gif", save_all=True, append_images=[Image.new("RGB", img.size, "black")])
    exif = Image.Exif()
    exif[274] = 6
    img.transpose(Image.Transpose.ROTATE_90).save(work / "oriented.jpg", exif=exif)
    tall = Image.new("RGB", (1080, 10100), "white")
    pen = ImageDraw.Draw(tall)
    font = ImageFont.truetype("/System/Library/Fonts/STHeiti Medium.ttc", 38)
    for x, y, label in LONG_LINES:
        pen.text((x, y), label, font=font, fill="black", anchor="lt")
    tall.save(work / "long.png")
    tall.transpose(Image.Transpose.ROTATE_90).save(work / "long-rotated.jpg", exif=exif, quality=94)
    tall.resize((82, 2000), Image.Resampling.LANCZOS).save(work / "compressed.jpg", quality=45)
    wrapped = Image.new("RGB", (1080, 4200), "white")
    pen = ImageDraw.Draw(wrapped)
    for group in WRAPPED_PARAGRAPHS:
        for x, y, label in group:
            pen.text((x, y), label, font=font, fill="black", anchor="lt")
    wrapped.save(work / "wrapped.png")
    # The same typeset lines travel through PDFKit, Vision and mixed-page extraction.
    with fitz.open() as layout:
        page = layout.new_page(width=500, height=650)
        cn = "/System/Library/Fonts/STHeiti Medium.ttc"
        samples = [(32, 44, "行业观察", 21), (32, 80, "市场最关心的问题", 16),
                   (32, 100, "集中于三点。", 16), (32, 125, "We expect stronger demand", 16),
                   (32, 145, "through the interna-", 16), (32, 165, "tional recovery.", 16),
                   (32, 205, "1. First item", 16), (32, 225, "（一）市场", 16),
                   (32, 245, "一、需求", 16), (32, 265, "- Growth", 16), (32, 285, "• Margin", 16),
                   (32, 325, "[Table_1]", 16), (32, 345, "FY25  14%  36%", 16),
                   (32, 365, "FY26  15%  38%", 16), (32, 415, "Left column signals", 16),
                   (32, 435, "stable demand.", 16), (270, 415, "Right column shows", 16),
                   (270, 435, "lower costs.", 16)]
        for x, y, line, size in samples:
            cjk = any(ord(c) > 255 for c in line)
            page.insert_text((x, y), line, fontsize=size, fontname="STHeiti" if cjk else "helv",
                             fontfile=cn if cjk else None)
        # Subset the CJK font to stay below the normal upload size limit.
        layout.subset_fonts()
        pix = page.get_pixmap(matrix=fitz.Matrix(2, 2))
        png = pix.tobytes("png")
        (work / "layout.png").write_bytes(png)
        scanned = layout.new_page(width=500, height=650)
        scanned.insert_image(scanned.rect, stream=png)
        hybrid = layout.new_page(width=500, height=650)
        hybrid.insert_text((32, 32), "Native heading", fontsize=18)
        hybrid.insert_image(fitz.Rect(0, 45, 450, 630), stream=png)
        layout.save(work / "layout.pdf", deflate=True)
    Image.new("1", (8000, 6500), 1).save(work / "oversize.png")
    pdf = fitz.open()
    page = pdf.new_page(width=620, height=800)
    page.insert_text((50, 90), "NATIVE START 203.71", fontsize=28)
    page.insert_text((50, 680), "NATIVE END 109.34", fontsize=28)
    pdf.save(work / "native.pdf")
    area = fitz.Rect(36, 250, 586, 360)
    page.insert_image(area, filename=str(work / "scan.png"))
    pdf.save(work / "hybrid.pdf")
    with fitz.open() as rotated:
        view = rotated.new_page(width=800, height=620)
        view.show_pdf_page(view.rect, pdf, 0, rotate=90)
        view.set_rotation(90)
        rotated.save(work / "rotated.pdf")
    page = pdf.new_page(width=620, height=800)
    page.insert_image(area, filename=str(work / "scan.png"))
    pdf.new_page()
    pdf.save(work / "mixed.pdf")
    with fitz.open() as scan:
        scan.insert_pdf(pdf, from_page=1, to_page=1)
        scan.save(work / "scan.pdf")
    with fitz.open() as empty:
        empty.new_page()
        empty.save(work / "empty.pdf")
        empty.save(work / "locked.pdf", encryption=fitz.PDF_ENCRYPT_AES_256, user_pw="test", owner_pw="fixture")
        for _ in range(100):
            empty.new_page()
        empty.save(work / "large.pdf")
    for ext in ("docx", "doc"):
        run(["/usr/bin/textutil", "-stdin", "-format", "txt", "-convert", ext, "-output", work / ("sample." + ext)],
            input="WORD SAMPLE\n第二段内容".encode(), check=True)
    word = BytesIO()
    with ZipFile(word, "w", ZIP_DEFLATED) as z:
        z.writestr("word/document.xml", '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
                   '<w:body><w:p><w:r><w:t>BODY</w:t></w:r></w:p><w:tbl><w:tr>'
                   + ''.join(f'<w:tc><w:p><w:r><w:t>{s}</w:t></w:r></w:p></w:tc>' for s in ("A", "B"))
                   + '</w:tr></w:tbl></w:body></w:document>')
        z.writestr("word/media/image1.png", (work / "scan.png").read_bytes())
    (work / "table.docx").write_bytes(word.getvalue())


@contextmanager
def server(work):
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    scratch = work / "service-tmp"
    scratch.mkdir()
    env = dict(os.environ, THESISLAB_EXPERIMENT_PORT=str(port), TMPDIR=str(scratch))
    with (work / "service.log").open("w") as log:
        process = Popen(["/usr/bin/ruby", "mac/serve.rb"], cwd=ROOT, env=env, stdout=log, stderr=log)
        try:
            for _ in range(120):
                try:
                    if call(port, "GET", "/_thesislab/health")[0] == 200:
                        break
                except OSError:
                    pass
                assert process.poll() is None, "test server exited"
                time.sleep(.1)
            else:
                raise RuntimeError("test server unavailable")
            yield port, process.pid
        finally:
            process.terminate()
            process.wait(timeout=12)
        assert not list(scratch.glob("thesislab-import-*")), "leaked document temporary directory"


def call(port, method, path, body=None, headers=None):
    conn = HTTPConnection("127.0.0.1", port, timeout=125)
    try:
        conn.request(method, path, body, headers or {})
        res = conn.getresponse()
        raw = res.read()
        return res.status, json.loads(raw) if res.headers.get_content_type() == "application/json" else {}
    finally:
        conn.close()


def bridge(port, work):
    client = {"X-ThesisLab-Client": "1"}
    assert call(port, "GET", PREFIX + "session")[0] == 403
    assert call(port, "GET", PREFIX + "session", headers=dict(client, Origin="null"))[0] == 403
    assert call(port, "GET", PREFIX + "session", headers=dict(client, Host="other.invalid"))[0] == 403
    status, session = call(port, "GET", PREFIX + "session", headers=client)
    assert status == 200
    headers = {"Origin": f"http://127.0.0.1:{port}", "Content-Type": "application/octet-stream",
               "X-ThesisLab-Token": session["token"]}

    def post(fmt, data, h=headers):
        return call(port, "POST", PREFIX + fmt, data, h)

    # Probe header-only rejection before writing a body, as an Expect/continue client would.
    # Writing after an early close can reset the TCP stream before the JSON reply is read.
    def rejected(fmt, h):
        return post(fmt, None, {"Content-Length":"1", "Expect":"100-continue", **h})

    for key in ("Origin", "X-ThesisLab-Token"):
        assert rejected("pdf", {k: v for k, v in headers.items() if k != key})[0] == 403
    for change, code in [({"X-ThesisLab-Token": "bad"}, 403), ({"Origin": "http://other.invalid"}, 403),
                         ({"Sec-Fetch-Site": "cross-site"}, 403), ({"Content-Type": "text/plain"}, 415),
                         ({"Content-Length": str(16*1024*1024+1)}, 413)]:
        assert rejected("pdf", dict(headers, **change))[0] == code
    assert post("pdf", b"")[0] == 413
    assert post("pdf", None, dict(headers, **{"Transfer-Encoding":"chunked", "Expect":"100-continue"}))[0] == 413
    assert rejected("html", headers)[0] == 404
    print("PASS loopback host, session, POST origin/token, content type, empty/oversize, route", flush=True)

    for name in ["native.pdf", "scan.pdf", "hybrid.pdf", "mixed.pdf", "rotated.pdf", "scan.png", "scan.jpeg", "chinese.jpg",
                 "sample.docx", "table.docx", "sample.doc"]:
        fmt = name.split(".")[-1]
        status, data = post(fmt, (work / name).read_bytes())
        assert status == 200, (name, status, data)
        text = data["text"]
        if fmt == "pdf":
            body = re.sub(r"【第 \d+ 页】", "", text)
            totals = {"native.pdf": (1, 0), "scan.pdf": (1, 1), "hybrid.pdf": (1, 1),
                      "rotated.pdf": (1, 1), "mixed.pdf": (3, 2)}
            assert (data["pages"], data["ocrPages"]) == totals[name]
            assert data["characters"] == len("".join(body.split()))
        if name in ("hybrid.pdf", "mixed.pdf", "native.pdf", "rotated.pdf"):
            assert text.count("NATIVE START 203.71") == text.count("NATIVE END 109.34") == 1, data
        if name in ("hybrid.pdf", "mixed.pdf", "rotated.pdf"):
            assert text.index("NATIVE START") < text.index("SCANNED SAMPLE 429") < text.index("NATIVE END"), data
            assert "文字层＋OCR页 1" in data["detail"], data
        if name == "mixed.pdf":
            assert "OCR页 2" in data["detail"] and "无正文页 3" in data["detail"], data
            assert text.count("SCANNED SAMPLE 429") == 2 and text.count("【第 ") == 3, data
        if name.startswith("scan"):
            assert "SCANNED SAMPLE 429" in text, data
        if name == "chinese.jpg":
            assert "收入" in text.replace(" ", "") and "42.9" in text, data
        if name.startswith("sample"):
            assert "WORD SAMPLE" in text and "第二段内容" in text, data
        if name == "table.docx":
            assert "BODY\nA\tB" == text and "媒体 1 项" in data["detail"], data
        print("PASS", name, data["detail"], flush=True)

    for fmt in ("pdf", "png"):
        status, result = post(fmt, (work / ("layout." + fmt)).read_bytes())
        assert status == 200, result
        contents = [result["text"]]
        if fmt == "pdf":
            assert (result["pages"], result["ocrPages"]) == (3, 2), result
            contents = re.split(r"(?:^|\n\n)【第 \d+ 页】\n\n", result["text"])[1:]
            assert len(contents) == 3 and contents[2].startswith("Native heading\n\n")
            assert result["characters"] == sum(len("".join(body.split())) for body in contents)
        else:
            assert result["characters"] == len(result["text"].replace("\n", ""))
        for index, body in enumerate(contents):
            # Normalize typography for the OCR comparison only, retaining every line break.
            rendered = unicodedata.normalize("NFKC", body).lower()
            if fmt == "png" or index > 0:
                # These two spellings also occur on the unmodified baseline with macOS Vision.
                rendered = rendered.replace("市场最关心问题", "市场最关心的问题").replace("left column signas", "left column signals")
            assert "行业观察\n\n市场最关心的问题集中于三点。\n\n" in rendered, body
            assert "we expect stronger demand through the international recovery.\n\n" in rendered
            assert re.search(r"1\. first item\n\(一\)市场\n一、需求\n- *growth\n• *margin", rendered)
            assert re.search(r"\[table_1\]\nfy25 +14% +36%\nfy26 +15% +38%", rendered)
            assert "left column signals stable demand.\n\nright column shows lower costs." in rendered
        print("PASS paragraph layout", fmt, result["characters"], "characters", result["detail"], flush=True)

    for fmt, filename in [("webp", "scan.webp"), ("gif", "scan.gif"), ("tiff", "scan.tiff"),
                          ("tif", "scan.tiff"), ("heic", "scan.heic"), ("heif", "scan.heic"), ("heif", "generic.heif"),
                          ("gif", "animated.gif"), ("jpg", "oriented.jpg")]:
        code, data = post(fmt, (work / filename).read_bytes())
        assert code == 200 and "SCANNED SAMPLE 429" in data["text"], (fmt, data.get("error"))
        assert (data["width"], data["height"], data["slices"]) == (1100, 220, 1)
        if fmt in ("tif", "tiff", "heic", "heif") or filename == "animated.gif":
            with Image.open(BytesIO(base64.b64decode(data["previewJPEG"]))) as preview:
                assert preview.format == "JPEG" and preview.size == (1100, 220)
        print("PASS", fmt, filename, data["detail"], flush=True)
    for name in ("long.png", "long-rotated.jpg"):
        code, data = post(name.split(".")[-1], (work / name).read_bytes())
        assert code == 200 and (data["width"], data["height"], data["slices"]) == (1080, 10100, 5), data
        actual = [line for line in data["text"].splitlines() if line]
        print("Vision", name, "1080×10100 / 5 slices:", actual, flush=True)
        assert list(map(normalized, actual)) == [normalized(label) for _, _, label in LONG_LINES], actual
    code, data = post("png", (work / "wrapped.png").read_bytes())
    assert code == 200 and data["slices"] == 2, data
    actual = [line for line in data["text"].splitlines() if line]
    expected = ["".join(label for _, _, label in group) for group in WRAPPED_PARAGRAPHS]
    assert len(actual) == len(expected), (actual, expected)
    # Vision on macOS 27.2 sometimes omits 的 in these two labels. The test
    # checks paragraph boundaries and order; keep every other character exact.
    variants = {"经营预算需要根据不同市场的实际情况进行调整": "经营预算需要根据不同市场实际情况进行调整",
                "这是缩进后的新段。": "这是缩进后新段。"}
    for observed, label in zip(actual, expected):
        assert normalized(observed) in {normalized(label), normalized(variants.get(label, label))}, (observed, label)
    print("Vision wrapped paragraph transcription:", actual, flush=True)
    print("PASS Vision 1080×4200 overlapping tiles, wrapped paragraph, heading, gap, list, indent and columns", flush=True)
    code, data = post("jpg", (work / "compressed.jpg").read_bytes())
    assert code == 422 and all(s in data["error"] for s in ("82×2000", "聊天", "原图")), (code, data)
    print("PASS 82×2000", data["error"], flush=True)

    for name, body in [("pdf", b"invalid"), ("pdf", (work / "empty.pdf").read_bytes()),
                       ("pdf", (work / "locked.pdf").read_bytes()), ("png", (work / "oversize.png").read_bytes()),
                       ("pdf", (work / "large.pdf").read_bytes()), ("docx", b"invalid"),
                       ("doc", b"invalid"), ("png", (work / "scan.jpeg").read_bytes())]:
        assert post(name, body)[0] == 422, name
    for fmt in ("png", "jpeg", "webp", "heic"):
        raw = (work / ("scan." + fmt)).read_bytes()
        assert post(fmt, raw[:-8])[0] == 422, fmt
    print("PASS truncated PNG/JPEG/WebP/HEIC containers")
    print("PASS corrupt formats, blank/locked PDF, PDF page and image pixel limits, image type mismatch", flush=True)

    for xml, reason in [(b" " * (12 * 1024 * 1024 + 1), "12 MiB"),
                        (b"<!DOCTYPE document><document/>", "DTD")]:
        raw = BytesIO()
        with ZipFile(raw, "w", ZIP_DEFLATED) as archive:
            archive.writestr("word/document.xml", xml)
        code, data = post("docx", raw.getvalue())
        assert code == 422 and reason in data["error"], (code, data)
    print("PASS DOCX expanded XML limit and DTD rejection", flush=True)

    # Hold an authenticated upload open without providing its last byte.
    slow = HTTPConnection("127.0.0.1", port, timeout=30)
    try:
        slow.request("POST", PREFIX + "pdf", body=b"x", headers=dict(headers, **{"Content-Length": "2"}))
        scratch = work / "service-tmp"
        for _ in range(100):
            if list(scratch.glob("thesislab-import-*")):
                break
            time.sleep(.02)
        assert call(port, "GET", PREFIX + "session", headers=client)[1]["busy"]
        assert rejected("pdf", headers)[0] == 409
        assert slow.getresponse().status == 408
        assert not list(scratch.glob("thesislab-import-*"))
    finally:
        slow.close()
    print("PASS simultaneous import 409, upload deadline 408, temporary file cleanup", flush=True)


def browser_test(port, work):
    origin = f"http://127.0.0.1:{port}"
    with sync_playwright() as p:
        browser = chrome(p)
        page = browser.new_page()
        forbidden = []

        def guard(route):
            req = route.request
            if not req.url.startswith(origin + "/") or (req.method == "POST" and PREFIX not in req.url):
                forbidden.append(req.url)
                route.abort()
            else:
                route.continue_()

        page.route("**/*", guard)
        page.goto(origin)
        # This suite asserts OCR text in the draft. Direct image attachments are tested separately.
        settings(page)
        page.locator("#imageMode").select_option("ocr")
        done(page)
        picker = page.locator("#textFile")
        draft = page.locator("#report")
        trace = draft.evaluate_handle("""report => {
            const events = [];
            const record = e => events.push({
                type: e.type, target: e.target.tagName + '#' + e.target.id,
                value: e.target.value, detail: e instanceof CustomEvent ? e.detail : null,
                status: document.querySelector('#fileStatus').textContent,
            });
            report.addEventListener('input', record);
            document.addEventListener('documentimported', record);
            return events;
        }""")

        def choose(name, data):
            picker.set_input_files({"name": name, "mimeType": "application/octet-stream", "buffer": data})

        def status_contains(text):
            page.wait_for_function("s => document.querySelector('#fileStatus').textContent.includes(s)", arg=text,
                                   timeout=130000)

        def events():
            return trace.evaluate("records => records.splice(0)")

        def check_replacement(name, marker):
            status_contains("已读入「" + name + "」")
            records = events()
            assert [r["type"] for r in records] == ["input", "documentimported"], records
            value = draft.input_value()
            assert marker in value and all(r["value"] == value and r["target"] == "TEXTAREA#report" for r in records), records
            detail = records[1]["detail"]
            summary = detail["summary"]
            assert summary and detail == {"name": name, "summary": summary}, records
            assert records[1]["status"] == page.locator("#fileStatus").text_content() == (
                f"已读入「{name}」。{summary} 请核对正文后开始审核。"), records
            print("PASS event", name, "input -> documentimported", records[1]["target"],
                  json.dumps({"text": value, "detail": detail}, ensure_ascii=False), flush=True)

        for name, text, codec in [("safe.md", "# 草稿 <img src=x>", "utf-8"),
                                  ("safe.txt", "合成 UTF-16", "utf-16"),
                                  ("other.markdown", "\ufeff合成\nUTF-16BE", "utf-16be")]:
            if draft.input_value():
                page.once("dialog", lambda d: d.accept())
            choose(name, text.encode(codec))
            check_replacement(name, text.lstrip("\ufeff"))
        original = draft.input_value()
        for newline in ("\n", "\r\n", "\r"):
            choose("unchanged.txt", original.replace("\n", newline).encode())
            status_contains("文件正文与当前草稿相同")
            assert draft.input_value() == original and events() == []
        page.once("dialog", lambda d: d.dismiss())
        choose("cancel.txt", b"replacement")
        status_contains("已取消替换")
        assert draft.input_value() == original and events() == []

        for name, data, expected in [("empty.txt", b"  \n", "没有可用正文"), ("bad.md", b"\xff", "解码失败"),
                                     ("big.txt", b"a" * (1024*1024+1), "超过 1 MiB"),
                                     ("bad.pdf", b"invalid pdf", "草稿已保留")]:
            choose(name, data)
            status_contains(expected)
            assert draft.input_value() == original and events() == []
        page.evaluate("""() => {
            const transfer = new DataTransfer();
            transfer.items.add(new File([new Uint8Array(16 * 1024 * 1024 + 1)], 'oversize.pdf'));
            const input = document.querySelector('#textFile');
            input.files = transfer.files;
            input.dispatchEvent(new Event('change'));
        }""")
        status_contains("超过 16 MiB")
        assert draft.input_value() == original and events() == []

        # A delayed File read must lose to edits, a newer selection and chooser cancellation.
        page.evaluate("""() => { const read = File.prototype.arrayBuffer;
            File.prototype.arrayBuffer = async function() {
                const bytes = await read.call(this);
                if (this.name === 'slow.txt') await new Promise(r => window.finishRead = r);
                return bytes;
            }; }""")
        for scenario in ("edit", "new", "cancel"):
            page.evaluate("window.finishRead = undefined")
            choose("slow.txt", b"stale")
            page.wait_for_function("typeof finishRead === 'function'")
            if scenario == "edit":
                draft.fill("keep my edits")
                # Edit and restore the previous value, which a string comparison alone would miss.
                draft.fill(original)
                edits = events()
                assert edits and all(r["type"] == "input" for r in edits) and edits[-1]["value"] == original, edits
            if scenario == "new":
                page.once("dialog", lambda d: d.accept())
                choose("latest.txt", b"LATEST")
                check_replacement("latest.txt", "LATEST")
                original = "LATEST"
            if scenario == "cancel":
                picker.dispatch_event("cancel")
            page.evaluate("finishRead()")
            assert draft.input_value() == original and events() == []
        print("PASS no import event for identical text (LF/CRLF/CR), cancellation, failure, oversize or stale read")
        for name, marker in [("hybrid.pdf", "SCANNED SAMPLE 429"), ("table.docx", "BODY\nA\tB"),
                             ("scan.png", "SCANNED SAMPLE 429"), ("sample.doc", "WORD SAMPLE"),
                             ("scan.jpeg", "SCANNED SAMPLE 429"), ("chinese.jpg", "42.9")]:
            page.once("dialog", lambda d: d.accept())
            picker.set_input_files(work / name)
            check_replacement(name, marker)
        page.once("dialog", lambda d: d.accept())
        picker.set_input_files(work / "mixed.pdf")
        check_replacement("mixed.pdf", "SCANNED SAMPLE 429")
        count = len("".join(re.sub(r"【第 \d+ 页】", "", draft.input_value()).split()))
        assert page.locator("#materialSummary").text_content() == f"1 份 PDF · 3 页 · {count} 字"
        assert "含 2 页 OCR" in page.locator("#sourceChips").text_content()
        assert "mixed.pdf" in page.locator("#sparseWarning").inner_text()
        print("PASS real sparse PDF bridge-to-browser counts", count, "characters, 3 pages, 2 OCR pages")
        image_workflow(page, work, origin, events)
        assert not forbidden, forbidden
        print("PASS Chrome", "integrated page",
              "TXT/MD encodings, confirm/cancel, races, failed/oversize draft retention, PDF OCR, local-only requests")
        browser.close()


def image_workflow(page, work, origin, events):
    report = page.locator("#report")
    images = page.locator("#imageFiles")
    read_requests = []
    page.on("request", lambda r: read_requests.append(r.url) if PREFIX in r.url else None)
    png = base64.b64encode((work / "scan.png").read_bytes()).decode()
    page.evaluate("""encoded => {
        const png = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
        window.transferFiles = (names, text = '', selector = '#report', type = 'paste', filesOnly = false) => {
            const transfer = new DataTransfer();
            if (text) transfer.setData('text/plain', text);
            for (const name of names) transfer.items.add(new File([png], name, {type:'image/png'}));
            const event = type === 'paste' ? new ClipboardEvent(type, {clipboardData:transfer, bubbles:true, cancelable:true})
                : new DragEvent(type, {dataTransfer:transfer, bubbles:true, cancelable:true});
            if (filesOnly) Object.defineProperty(event, 'clipboardData', {value:{getData:() => '', files:transfer.files}});
            document.querySelector(selector).dispatchEvent(event);
            return event.defaultPrevented;
        };
        window.created = []; window.revoked = [];
        for (const [method, log] of [['createObjectURL',created],['revokeObjectURL',revoked]]) {
            const original = URL[method].bind(URL);
            URL[method] = value => {
                const result = original(value); log.push(result || value); return result;
            };
        }
    }""", png)
    page.context.grant_permissions(["clipboard-read", "clipboard-write"], origin=origin)
    for mixed in [False, True]:
        # Headless Chrome's clipboard and a trusted paste shortcut exercise real default insertion.
        plain = "原生图文" if mixed else "原生文字"
        report.fill("")
        page.evaluate("""async ([text, encoded, mixed]) => {
            const parts = {'text/plain':new Blob([text], {type:'text/plain'})};
            if (mixed) parts['image/png'] = new Blob([Uint8Array.from(atob(encoded), c=>c.charCodeAt(0))], {type:'image/png'});
            await navigator.clipboard.write([new ClipboardItem(parts)]);
        }""", [plain, png, mixed])
        report.focus()
        page.keyboard.press("Meta+v")
        page.wait_for_function("text => document.querySelector('#report').value === text", arg=plain)
        if mixed:
            page.wait_for_function("document.querySelector('#report').value.includes('SCANNED SAMPLE 429')")
            assert len(read_requests) == 2
        else:
            assert not read_requests
        events()
        read_requests.clear()
    print("PASS Chrome native text and mixed clipboard text insertion and exactly one OCR for mixed clipboard", flush=True)

    report.fill("")
    events()
    page.evaluate("""async encoded => {
        const blob = new Blob([Uint8Array.from(atob(encoded), c=>c.charCodeAt(0))], {type:'image/png'});
        await navigator.clipboard.write([new ClipboardItem({'image/png':blob})]);
    }""", png)
    report.focus()
    page.keyboard.press("Meta+v")
    page.wait_for_function("document.querySelector('#report').value === 'SCANNED SAMPLE 429'")
    assert [r["type"] for r in events()] == ["input", "documentimported"]
    assert len(read_requests) == 2
    read_requests.clear()
    print("PASS trusted Chrome image-only paste on empty draft with exactly one OCR", flush=True)
    page.once("dialog", lambda dialog: dialog.accept())
    page.locator("#textFile").set_input_files({"name":"start.txt", "mimeType":"text/plain", "buffer":b"PREFACE"})
    # File selection above prompts for replacement. This test uses a fresh source for provenance.
    page.wait_for_function("document.querySelector('#report').value === 'PREFACE'")
    events()
    assert page.evaluate("""() => [
        transferFiles(['', 'second'], '   '),
        transferFiles(['third.png'], '', '#form'),
        transferFiles(['fourth.png'], '', '#report','paste',true),
        transferFiles(['fifth.png'])
    ].every(Boolean)""")
    page.wait_for_function("document.querySelectorAll('#previewList button').length === 5 && !document.querySelector('#previewList').textContent.includes('等待 OCR')", timeout=65000)
    batch = events()
    names = [r["detail"]["name"] for r in batch if r["type"] == "documentimported"]
    assert re.fullmatch(r"剪贴板图片 \d{2}:\d{2}:\d{2}\.png", names[0]), names
    assert names[1:] == ["second.png", "third.png", "fourth.png", "fifth.png"], names
    assert [r["type"] for r in batch] == ["input", "documentimported"] * 5
    assert len(read_requests) == 10 and report.input_value().startswith("PREFACE\n\n")
    for i, name in enumerate(names, 2):
        assert f"【来源 {i} · {name}】\nSCANNED SAMPLE 429" in report.input_value()

    for count in [7, 9]:
        images.set_input_files([work / "scan.webp", work / "scan.tiff"])
        page.wait_for_function("n => document.querySelectorAll('#previewList button').length === n && !document.querySelector('#previewList').textContent.includes('等待 OCR')", arg=count)
        assert [r["detail"]["name"] for r in events() if r["type"] == "documentimported"] == ["scan.webp", "scan.tiff"]
    assert page.evaluate("transferFiles(['dropped.png'], '', '#report','dragover')")
    assert "file-over" in page.locator('#dropZone').get_attribute('class')
    assert page.evaluate("transferFiles(['dropped.png'], '', '#report','drop')")
    page.wait_for_function("document.querySelectorAll('#previewList button').length === 10 && !document.querySelector('#previewList').textContent.includes('等待 OCR')")
    assert "file-over" not in page.locator('#dropZone').get_attribute('class')
    names += ["scan.webp", "scan.tiff"] * 2 + ["dropped.png"]
    assert len(read_requests) == 20
    preview = page.locator("#previewList button").nth(8)
    assert "scan.tiff · 1100×220 · 1 片 · 18 字" in preview.text_content()
    preview.click()
    page.wait_for_function("document.querySelector('#previewDialog').open && document.querySelector('#previewImage').naturalWidth === 1100")
    page.locator("#previewZoom").select_option("2")
    assert page.locator("#previewImage").evaluate("img=>img.offsetWidth") == 2200
    page.locator("#closePreview").click()
    assert not page.locator("#previewDialog").is_visible()
    value = report.input_value()

    model_payload = []
    def mock_model(route):
        model_payload.append(route.request.post_data_json)
        route.fulfill(status=503, body="offline synthetic test")
    page.route(origin + "/mock/chat/completions", mock_model)
    custom(page, base=origin + "/mock")
    page.locator("#start").click()
    page.wait_for_function("!document.querySelector('#start').disabled && document.querySelector('#runCount').textContent === '1'")
    assert len(model_payload) == 1
    assert json.loads(model_payload[0]["messages"][1]["content"])["report"] == value
    backup = page.evaluate("""async () => {
        const {snapshot} = await import('./storage.mjs');
        const {exportBackup,readBackup} = await import('./backup.mjs');
        const backup = exportBackup(...await snapshot());
        function check(x) {
            if (!x || typeof x !== 'object') return;
            if (!Array.isArray(x) && Object.getPrototypeOf(x) !== Object.prototype) throw Error('non-JSON persisted');
            Object.values(x).forEach(check);
        }
        check(backup); readBackup(backup); return backup;
    }""")
    run_record, = backup["runs"]
    source = run_record["documentSource"]
    assert run_record["report"] == value and source["name"] == "、".join(["start.txt", *names]), source
    assert source["summary"].count("1100×220") == len(names) and "经手工编辑" not in source["summary"]
    assert source["name"] in page.locator(".dossier-title").text_content()
    payload = json.dumps([backup, model_payload])
    assert len(payload) < 30000 and all(s not in payload for s in ("blob:", "base64", "previewJPEG", png[:64]))
    page.locator(".report-more summary").first.click()
    page.locator(".more-body").get_by_role("button",name="用此原文新建审核").click()
    page.locator("#clearPreviews").evaluate("button => button.click()")
    assert not page.locator("#imagePreviews").is_visible() and report.input_value() == value
    assert page.evaluate("created.length >= 11 && created.every(url => revoked.includes(url))")
    events()
    page.evaluate("""() => {
        const fetchReal = window.fetch;
        window.fetch = async (...args) => {
            const result = await fetchReal(...args);
            if (args[1]?.body?.name === 'delayed.png') await new Promise(done => window.releaseOCR = done);
            return result;
        };
    }""")
    assert page.evaluate("transferFiles(['delayed.png','discard.png'])")
    page.wait_for_function("typeof window.releaseOCR === 'function'")
    report.fill("保留刚刚编辑的正文")
    assert page.evaluate("transferFiles(['after-edit.png'])")
    page.evaluate("releaseOCR()")
    page.wait_for_function("document.querySelectorAll('#previewList button').length === 1 && !document.querySelector('#previewList').textContent.includes('等待 OCR')")
    assert report.input_value().startswith("保留刚刚编辑的正文\n\n") and "delayed.png" not in report.input_value()
    assert [r["detail"]["name"] for r in events() if r["type"] == "documentimported"] == ["after-edit.png"]
    # Continue after a failed member, keeping only successful names and sections.
    images.set_input_files([{"name":"invalid.png","mimeType":"image/png","buffer":b"bad"},
                            {"name":"last.png","mimeType":"image/png","buffer":(work / "scan.png").read_bytes()}])
    page.wait_for_function("document.querySelectorAll('#previewList button').length === 2 && !document.querySelector('#previewList').textContent.includes('等待 OCR')")
    assert "invalid.png" in page.locator("#fileStatus").text_content() and "invalid.png" not in report.input_value()
    assert [r["detail"]["name"] for r in events() if r["type"] == "documentimported"] == ["last.png"]
    # Single document drop appends to the draft and preserves previews.
    page.once("dialog", lambda dialog: dialog.accept())
    page.evaluate("""() => {
        const dt = new DataTransfer(); dt.items.add(new File(['DROPPED TEXT'], 'report.md'));
        document.querySelector('#report').dispatchEvent(new DragEvent('drop', {dataTransfer:dt, bubbles:true, cancelable:true}));
    }""")
    page.wait_for_function("document.querySelector('#report').value.endsWith('DROPPED TEXT')")
    assert "保留刚刚编辑的正文" in report.input_value() and page.locator("#imagePreviews").is_visible()
    print("PASS delayed OCR loses to edits, queued stale files discarded, partial batch failure, document drop appends", flush=True)
    print("PASS Chrome ordered paste ×4, unnamed/files fallback, repeat multi-select, drag, TIFF dialog/zoom, URL cleanup, report header/IndexedDB/backup/model payload", flush=True)


def process_timeout(port, server_pid, work):
    # Pause only the native process group owned by this disposable server.
    # A real deadline must kill the group, release the slot and delete the file.
    _, session = call(port, "GET", PREFIX + "session", headers={"X-ThesisLab-Client": "1"})
    headers = {"Origin": f"http://127.0.0.1:{port}", "Content-Type": "application/octet-stream",
               "X-ThesisLab-Token": session["token"]}
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(call, port, "POST", PREFIX + "pdf", (work / "mixed.pdf").read_bytes(), headers)
        for _ in range(100):
            found = run(["/usr/bin/pgrep", "-P", str(server_pid)], capture_output=True, text=True)
            if found.returncode == 0:
                pid = int(found.stdout.strip())
                assert os.getpgid(pid) == pid
                os.killpg(pid, signal.SIGSTOP)
                break
            time.sleep(.02)
        else:
            raise AssertionError("native worker missing")
        status, _ = pending.result(timeout=110)
        assert status == 408
        try:
            os.killpg(pid, 0)
        except ProcessLookupError:
            pass
        else:
            raise AssertionError("converter group survived timeout")
    assert not list((work / "service-tmp").glob("thesislab-import-*"))
    assert call(port, "POST", PREFIX + "docx", (work / "sample.docx").read_bytes(), headers)[0] == 200
    print("PASS 100s native conversion deadline 408, process group reaped, temporary file cleanup, retry 200")


if __name__ == "__main__":
    with TemporaryDirectory(prefix="document-import-test-") as temp:
        work = Path(temp)
        fixtures(work)
        with server(work) as (port, server_pid):
            bridge(port, work)
            browser_test(port, work)
            run(["/usr/bin/swift", ROOT / "evals/document-import-webkit.swift",
                     f"http://127.0.0.1:{port}/", work / "hybrid.pdf"], check=True, timeout=165)
            if "--process-timeout" in sys.argv:
                process_timeout(port, server_pid, work)
    print("PASS temporary file cleanup")
