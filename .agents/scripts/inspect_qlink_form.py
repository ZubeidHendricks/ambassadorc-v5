from pathlib import Path
import fitz

source = Path("attached_assets/BUS-PAY-0016-Q_LINK_Client_Reg_Form_Additional_Services_V6_1_1793273246143.pdf")
doc = fitz.open(source)
for i, page in enumerate(doc):
    page.get_pixmap(matrix=fitz.Matrix(1.5, 1.5)).save(f"/tmp/qlink-form-{i+1}.png")
    print("PAGE", i + 1, page.rect)
    print("FIELDS", [(w.field_name, str(w.rect)) for w in page.widgets()])
