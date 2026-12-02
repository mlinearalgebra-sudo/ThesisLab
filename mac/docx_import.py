"""Read only Word's main text part. Relationships and embedded objects stay unopened."""
import json
from pathlib import Path
import sys
from xml.parsers import expat
from zipfile import ZipFile

WORD = {
    "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    "http://purl.oclc.org/ooxml/wordprocessingml/main",
}
MAX_XML = 12 * 1024 * 1024


def extract(path):
    with ZipFile(path) as doc:
        entries = doc.infolist()
        if len(entries) > 8192:
            raise ValueError("Word 的压缩条目超过 8192 个，请拆分文件。")
        parts = [entry for entry in entries if entry.filename == "word/document.xml"]
        if len(parts) != 1 or parts[0].file_size > MAX_XML:
            raise ValueError("DOCX 缺少唯一正文，或正文 XML 超过 12 MiB。")
        media = sum(e.filename.startswith("word/media/") and not e.is_dir() for e in entries)
        with doc.open(parts[0]) as stream:
            xml = stream.read(MAX_XML + 1)
        if len(xml) > MAX_XML:
            raise ValueError("Word 正文 XML 超过 12 MiB，请拆分文件。")

    stack, chunks = [], []
    size = 0

    def append(text):
        nonlocal size
        size += len(text.encode())
        if size > 1024 * 1024:
            raise ValueError("提取正文超过 1 MiB，请拆分后重试。")
        chunks.append(text)

    def start(name, attrs):
        ns, _, tag = name.rpartition("|")
        stack.append(tag if ns in WORD else "")
        if len(stack) > 128:
            raise ValueError("Word XML 嵌套超过 128 层。")
        if stack[:2] == ["document", "body"] and stack[-1] in ("tab", "br", "cr"):
            append("\t" if stack[-1] == "tab" else "\n")

    def end(name):
        if stack[:2] == ["document", "body"]:
            tag = stack[-1]
            if tag == "p":
                append("\n")
            if tag in ("tc", "tr") and chunks:
                if chunks[-1] in ("\t", "\n"):
                    chunks.pop()
                append("\t" if tag == "tc" else "\n")
        stack.pop()

    def characters(text):
        if stack[:2] == ["document", "body"] and stack[-1] == "t":
            append(text)

    def reject_doctype(*args):
        raise ValueError("无法读取含 DTD 的 Word 文件，请重新另存为 DOCX。")

    parser = expat.ParserCreate(namespace_separator="|")
    parser.buffer_text = True
    parser.StartDoctypeDeclHandler = reject_doctype
    parser.StartElementHandler = start
    parser.EndElementHandler = end
    parser.CharacterDataHandler = characters
    parser.Parse(xml, True)
    return {"text": "".join(chunks).strip(),
            "detail": f"已提取 Word 主文档段落和表格。包内媒体 {media} 项，内嵌图、页眉页脚及批注未读取。"}


if __name__ == "__main__":
    try:
        result = extract(Path(sys.argv[1]))
    except ValueError as error:
        result = {"error": str(error)}
    except Exception:
        result = {"error": "无法读取 DOCX，请检查是否损坏或加密。"}
    print(json.dumps(result, ensure_ascii=False))
