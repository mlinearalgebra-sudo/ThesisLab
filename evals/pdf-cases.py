"""Exercise synthetic page geometry and byte/page limits via the real Ruby/PDFKit/Vision bridge."""
import json
from pathlib import Path
import re
import runpy
import sys
from tempfile import TemporaryDirectory

import pymupdf as pdf

here = Path(__file__).resolve().parent
bridge = runpy.run_path(str(here / "document-import.py"))
mode = sys.argv[1]
case = here / "cases/pdf-layout" / ("PDF-02" if mode == "layout" else "PDF-03")
expected = json.loads((case / "expected.json").read_text())
scenario = json.loads((case / "input/scenario.json").read_text())


def draw_text(page, x, y, text, size=16, **kwargs):
    font = {"fontname":"helv"}
    if not text.isascii():
        font = {"fontname":"STHeiti", "fontfile":"/System/Library/Fonts/STHeiti Medium.ttc"}
    page.insert_text((x,y), text, fontsize=size, **font, **kwargs)


def page_fixture():
    with pdf.open() as native, pdf.open() as doc:
        p = native.new_page(width=600, height=800)
        draw_text(p, 45, 24, "Synthetic header", 11)
        draw_text(p, 45, 778, "Synthetic folio", 11)
        draw_text(p, 45, 110, "1. 样本")
        draw_text(p, 45, 150, "证据与执行需要逐项核对。")
        draw_text(p, 45, 204, "Observed margins")
        draw_text(p, 45, 230, "FY27   1.5%   -2.75   +3.25")
        draw_text(p, 45, 325, "Financial data remain stable.")
        draw_text(p, 45, 360, "Quarterly results are pending.")
        for ch,x,y in [("证",280,340),("执",328,395)]:
            pivot=pdf.Point(x,y)
            draw_text(p,x,y,ch,32,color=(.72,.72,.72),morph=(pivot,pdf.Matrix(16)))
        for ch,y in [("证",458),("执",497)]:
            draw_text(p,45,y,ch)
        draw_text(p,45,564,"End of synthetic observations.")
        native.subset_fonts()
        png = p.get_pixmap(matrix=pdf.Matrix(2,2)).tobytes("png")
        doc.insert_pdf(native)
        p = doc.new_page(width=600,height=800)
        p.insert_image(p.rect,stream=png)
        p = doc.new_page(width=600,height=800)
        p.insert_image(p.rect,stream=png)
        draw_text(p,45,645,"Native appendix label")
        # Another mixed page exposes native diagonal glyphs to merging with supplemental OCR.
        doc.insert_pdf(native)
        p=doc[-1]
        with pdf.open() as supplement:
            label=supplement.new_page(width=300,height=45)
            draw_text(label,8,29,"Raster appendix label",20)
            p.insert_image(pdf.Rect(45,620,345,665),stream=label.get_pixmap().tobytes("png"))
        # The mixed page's native glyph is hidden by the scanned layer. It must not mask
        # the middle of a fully visible OCR line. Include the unoccluded scan as a control.
        with pdf.open() as bitmap:
            body=bitmap.new_page(width=600,height=800)
            for y,line in [(205,"Imports remain unchanged."),(250,"Quarterly Margin growth remains stable."),
                           (288,"Exports remain unchanged.")]:
                draw_text(body,50,y,line,18)
            ink=body.get_pixmap(matrix=pdf.Matrix(3,3)).tobytes("png")
            control=doc.new_page(width=600,height=800)
            control.insert_image(control.rect,stream=ink)
            occluded=doc.new_page(width=600,height=800)
            pivot=pdf.Point(154,259)
            draw_text(occluded,*pivot,"证",40,color=(.8,.8,.8),morph=(pivot,pdf.Matrix(20)))
            occluded.insert_image(occluded.rect,stream=ink)
        doc.subset_fonts()
        return doc.tobytes(deflate=True)


def status_fixture():
    with pdf.open() as doc:
        for state in scenario["states"]:
            p=doc.new_page(width=600,height=800)
            draw_text(p,45,110,"Synthetic classification report",17)
            draw_text(p,45,300,"The center label is the only final status:",18)
            draw_text(p,300,346,state["text"],36,color=(state["gray"],)*3)
            draw_text(p,45,392,"The status above must be retained with the finding.",18)
            draw_text(p,45,540,"Metrics remain unchanged.",17)
            pivot=pdf.Point(350,560)
            draw_text(p,*pivot,scenario["watermark"],36,color=(.75,)*3,morph=(pivot,pdf.Matrix(-18)))
            draw_text(p,45,590,"Full report complete.",17)
        doc.subset_fonts()
        return doc.tobytes(deflate=True)


with TemporaryDirectory(prefix="thesislab-pdf-case-") as temp, bridge["server"](Path(temp)) as (port,_):
    call = bridge["call"]
    route = bridge["PREFIX"]
    code,session = call(port,"GET",route+"session",headers={"X-ThesisLab-Client":"1"})
    assert code == 200
    headers = {"Origin":f"http://127.0.0.1:{port}","Content-Type":"application/octet-stream","X-ThesisLab-Token":session["token"]}

    def extract(raw):
        return call(port,"POST",route+"pdf",raw,headers)

    if mode == "layout":
        code, result = extract(page_fixture())
        assert code == 200, result
        text = result["text"]
        pages = re.split(r"(?:^|\n\n)【第 \d+ 页】\n\n",text)[1:]
        print("Extracted synthetic layout",repr(text),flush=True)
        assert result["pages"] == len(pages) == 6 and result["ocrPages"] == 5
        assert result["characters"] == sum(len("".join(p.split())) for p in pages)
        for page in pages:
            assert not any(label.lower() in page.lower() for label in expected["remove"]),page
        for page in (pages[0],pages[3]):
            for label in expected["retain"]:
                assert label in page,label
            assert page.count("证") == page.count("执") == 2,page
            assert re.search(r"1\. 样本\n+证据",page)
        assert "Native appendix label" in pages[2] and "Raster appendix label" in pages[3]
        assert pages[4]==pages[5] and "Quarterly Margin growth remains stable." in pages[5]
        for page in pages[1:3]:
            # A scan may omit pale background ink entirely. No isolated glyph between body anchors.
            middle=page.lower().split("financial data remain stable.")[1].split("quarterly results are ")[0]
            assert not middle.strip(),middle
        code,result=extract(status_fixture())
        assert code==200 and result["pages"]==2 and result["ocrPages"]==0,result
        states=re.split(r"【第 \d+ 页】",result["text"])[1:]
        for body,state in zip(states,scenario["states"],strict=True):
            assert body.count(state["text"])==1 and scenario["watermark"] not in body,body
            assert body.index("only final status:")<body.index(state["text"])<body.index("The status above")
        print("Horizontal status by page",repr(result["text"]),flush=True)
    elif mode == "limits":
        with pdf.open() as doc:
            for i in range(1,102):
                p=doc.new_page()
                draw_text(p,50,150,"Synthetic page %03d"%i)
                if i in scenario["pages"]:
                    code,result=extract(doc.tobytes())
                    assert code==expected["pages"][scenario["pages"].index(i)],(i,code,result)
                    if code==200:
                        assert [int(n) for n in re.findall(r"【第 (\d+) 页】",result["text"])] == list(range(1,101))
                    else:
                        assert "100" in result["error"]
        with pdf.open() as doc:
            p=doc.new_page()
            draw_text(p,45,145,"Synthetic byte limit")
            raw=doc.tobytes()
        for size,status in zip(scenario["bytes"],expected["bytes"],strict=True):
            # PDF comments before the final EOF preserve a parseable exact-size document.
            pos=raw.rindex(b"%%EOF")
            padded=raw[:pos]+b"%"+b"x"*(size-len(raw)-2)+b"\n"+raw[pos:]
            assert len(padded)==size
            if status==413:
                # A server that refuses Content-Length can close before the client writes a byte.
                request_headers={**headers,"Content-Length":str(len(padded)),"Expect":"100-continue"}
                code,result=call(port,"POST",route+"pdf",None,request_headers)
            else:
                code,result=extract(padded)
            assert code==status and (code!=200 or "Synthetic byte limit" in result["text"]),(size,code,result)
    else:
        raise ValueError(mode)
print("PASS",mode)
