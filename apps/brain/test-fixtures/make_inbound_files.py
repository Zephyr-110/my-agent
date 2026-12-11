import sys
from pathlib import Path
from zipfile import ZipFile

from docx import Document
from openpyxl import Workbook
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

root = Path(sys.argv[1])

doc = Document()
doc.add_paragraph("DOCX fixture paragraph")
doc.add_table(rows=1, cols=1).cell(0, 0).text = "DOCX fixture table"
doc.save(root / "sample.docx")

book = Workbook()
book.active.title = "Stock"
book.active.append(["XLSX fixture cell", 42])
book.save(root / "sample.xlsx")

pdf = PdfWriter()
page = pdf.add_blank_page(width=400, height=300)
page[NameObject("/Resources")] = DictionaryObject({
    NameObject("/Font"): DictionaryObject({
        NameObject("/F1"): DictionaryObject({
            NameObject("/Type"): NameObject("/Font"),
            NameObject("/Subtype"): NameObject("/Type1"),
            NameObject("/BaseFont"): NameObject("/Helvetica"),
        })
    })
})
content = DecodedStreamObject()
content.set_data(b"BT /F1 14 Tf 50 250 Td (PDF fixture text) Tj ET")
page[NameObject("/Contents")] = content
pdf.write(root / "sample.pdf")

with ZipFile(root / "sample.zip", "w") as archive:
    archive.writestr("reports/summary.txt", "ZIP fixture text")

for index, name in enumerate(("../summary.txt", "reports\\..\\summary.txt", "/summary.txt", "C:/summary.txt")):
    with ZipFile(root / f"invalid-{index}.zip", "w") as archive:
        archive.writestr(name, "Rejected member")
