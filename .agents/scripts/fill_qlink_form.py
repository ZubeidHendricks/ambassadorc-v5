import json
import sys
import pymupdf

source, output, data = sys.argv[1:]
values = json.loads(data)
doc = pymupdf.open(source)
for page in doc:
    for widget in page.widgets():
        if widget.field_name in values:
            value = values[widget.field_name]
            widget.field_value = widget.on_state() if value is True else value
            if widget.field_type_string == "Text":
                widget.text_fontsize = 10
            widget.update()
    page.insert_text((30, 830), "DRAFT - incomplete; review before signing or submission", fontsize=8, color=(0.65, 0.15, 0.1))
doc.save(output, garbage=4, deflate=True)
check = pymupdf.open(output)
for n, page in enumerate(check):
    page.get_pixmap(matrix=pymupdf.Matrix(1.3, 1.3)).save(f"/tmp/qlink-filled-{n+1}.png")
    for widget in page.widgets():
        if widget.field_name in values:
            assert widget.field_value == ("Yes" if values[widget.field_name] is True else values[widget.field_name])
print("Saved and checked both pages; unfilled fields remain editable.")
