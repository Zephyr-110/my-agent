import json
import os
import stat
import sys
from pathlib import PurePosixPath
from zipfile import BadZipFile, ZipFile

MAX_TEXT = 6000
MAX_ARCHIVE_ENTRIES = 10000
MAX_OFFICE_EXPANDED_BYTES = 128 * 1024 * 1024


class InvalidArchive(ValueError):
    pass


def safe_members(archive):
    members = archive.infolist()
    if len(members) > MAX_ARCHIVE_ENTRIES:
        raise InvalidArchive("Archive has too many members")
    for member in members:
        # Inspect the original name before zipfile's platform and NUL normalization.
        name = member.orig_filename
        parts = name.removesuffix("/").split("/")
        if ("\\" in name or ":" in name or "\x00" in name
                or any(part in ("", ".", "..") for part in parts)):
            raise InvalidArchive("Archive contains an unsafe member path")
        kind = stat.S_IFMT(member.external_attr >> 16) if member.create_system == 3 else 0
        if kind not in (0, stat.S_IFREG, stat.S_IFDIR):
            raise InvalidArchive("Archive contains an unsupported member type")
    return members


def zip_lines(archive, members):
    for member in members:
        if member.is_dir():
            continue
        yield member.filename
        if PurePosixPath(member.filename).suffix.lower() in (".txt", ".md", ".csv", ".log", ".json"):
            if not member.flag_bits & 1:
                # Preview in memory. Member names are never used as filesystem paths.
                with archive.open(member) as stream:
                    yield stream.read(1024).decode("utf-8", errors="replace")


def docx_lines(file):
    from docx import Document

    doc = Document(file)
    for paragraph in doc.paragraphs:
        yield paragraph.text
    for table in doc.tables:
        for row in table.rows:
            yield " | ".join(cell.text for cell in row.cells)


def xlsx_lines(file):
    from openpyxl import load_workbook

    workbook = load_workbook(file, read_only=True, data_only=True, keep_links=False)
    try:
        for sheet in workbook.worksheets:
            yield sheet.title
            for row in sheet.iter_rows(max_row=100, max_col=32, values_only=True):
                if any(value is not None for value in row):
                    yield " | ".join("" if value is None else str(value) for value in row).rstrip(" |")
    finally:
        workbook.close()


def pdf_lines(file):
    from pypdf import PdfReader

    reader = PdfReader(file)
    if reader.is_encrypted:
        raise ValueError("Encrypted PDF")
    for page in reader.pages[:20]:
        yield page.extract_text()


def preview(lines):
    parts = []
    remaining = MAX_TEXT
    for line in lines:
        if line:
            parts.append(line[:remaining])
            remaining -= len(parts[-1]) + 1
            if remaining <= 0:
                break
    return "\n".join(parts)


def inspect(mode, ext, filename):
    with open(filename, "rb") as file:
        if ext == ".pdf":
            return {"text": preview(pdf_lines(file))}
        with ZipFile(file) as archive:
            members = safe_members(archive)
            if ext in (".docx", ".xlsx"):
                if sum(member.file_size for member in members) > MAX_OFFICE_EXPANDED_BYTES:
                    raise InvalidArchive("Expanded Office document exceeds the size limit")
                required = "word/document.xml" if ext == ".docx" else "xl/workbook.xml"
                if required not in archive.namelist():
                    raise InvalidArchive("Archive does not contain the expected Office document")
            if mode == "check":
                return {}
            if ext == ".zip":
                return {"text": preview(zip_lines(archive, members))}
        file.seek(0)
        lines = docx_lines(file) if ext == ".docx" else xlsx_lines(file)
        try:
            return {"text": preview(lines)}
        finally:
            lines.close()


if __name__ == "__main__":
    if os.name == "posix":
        import resource

        resource.setrlimit(resource.RLIMIT_AS, (256 * 1024 * 1024,) * 2)
    try:
        result = inspect(*sys.argv[1:])
    except InvalidArchive as error:
        result = {"error": str(error)}
    except BadZipFile:
        result = {"error": "Invalid ZIP structure"}
    except Exception:
        result = {"error": "Unable to parse the attachment"}
    print(json.dumps(result, ensure_ascii=True))
