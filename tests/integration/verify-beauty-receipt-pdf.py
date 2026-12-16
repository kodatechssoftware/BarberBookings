import json
import re
import sys
from pathlib import Path
from urllib.parse import unquote

from pypdf import PdfReader
from pypdf.generic import ByteStringObject, DictionaryObject, IndirectObject


def compact(value):
    return re.sub(r"[\s\u200b\u00ad]", "", unquote(value))


def strings(value, visited):
    if isinstance(value, IndirectObject):
        key = (value.idnum, value.generation)
        if key in visited:
            return
        visited.add(key)
        yield from strings(value.get_object(), visited)
    elif isinstance(value, DictionaryObject):
        for item in value.values():
            yield from strings(item, visited)
    elif isinstance(value, list):
        for item in value:
            yield from strings(item, visited)
    elif isinstance(value, (bytes, ByteStringObject)):
        yield value.decode("utf-8", errors="ignore")
    elif isinstance(value, str):
        yield value


def verify():
    pdf_path = Path(sys.argv[1])
    expected = json.loads(sys.stdin.buffer.read().decode("utf-8"))
    private_token = expected["token"]
    reader = PdfReader(pdf_path)
    text = compact("".join(page.extract_text() or "" for page in reader.pages))
    for label in expected["labels"]:
        assert compact(label) in text, f"Missing printable content: {label}"
    for label in ("Copiar ligação", "Atualizar estado", "Imprimir ou guardar em PDF", "Voltar ao início"):
        assert compact(label) not in text, f"Screen-only control in PDF: {label}"
    assert ("/consultar-marcacao" in text) == expected["headers"], "Browser URL footer check failed"

    def assert_private(values, section):
        for value in values:
            assert private_token not in compact(value), f"Private code in PDF {section}"
            assert "#ref=" not in compact(value), f"Private fragment in PDF {section}"

    assert_private([text], "text")
    for page in reader.pages:
        annotations = page.get("/Annots", [])
        assert_private(strings(annotations, set()), "link annotations")
    assert_private(strings(reader.metadata, set()), "metadata")
    root = reader.trailer["/Root"]
    if root.get("/Metadata"):
        xmp_bytes = root["/Metadata"].get_object().get_data()
        assert_private([xmp_bytes.decode("utf-8", errors="ignore")], "XMP metadata")
    for key in ("/OpenAction", "/AA", "/Names"):
        assert_private(strings(root.get(key), set()), "document actions")
    assert_private([pdf_path.read_bytes().decode("latin-1")], "raw bytes")


if __name__ == "__main__":
    verify()
