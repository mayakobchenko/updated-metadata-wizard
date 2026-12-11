#!/usr/bin/env python3
"""Runs the skill's fill_word_template.py unchanged, except that the running header shows the short title
without quotation marks (Title: Short title | version: 1). Same arguments as fill_word_template.py."""
import sys

import fill_word_template as skill


def set_running_header_without_quotes(doc, descriptor):
    text = f"Title: {descriptor.short_title} | version: {descriptor.version}"
    replaced = False
    for section in doc.sections:
        for paragraph in section.header.paragraphs:
            if "version:" not in paragraph.text:
                continue
            runs = [run for run in paragraph.runs if run.text]
            runs[0].text = text
            for run in runs[1:]:
                run.text = ""
            replaced = True
    if not replaced:
        raise ValueError("the Word template has no running header with 'version:'")


skill.set_running_header = set_running_header_without_quotes


# Tables: python-docx writes the column widths into the cells only, and a grid of equal columns that is as wide as the whole
# text area. Word and LibreOffice then disagree, and with the cell margins the borders reach past the text on one side.
# Here the grid, the table width and the indent are set from the cell widths, and the table is a little narrower than the
# text area, so it stays between the margins in every viewer.
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Emu

TABLE_INSET_TWIPS = 108                       # 0.075 inch, the width of a cell margin
_original_render_table = skill.Renderer.render_table


def _render_table_inside_margins(self, block, anchor):
    _original_render_table(self, block, anchor)
    # the table that was just put before the anchor
    previous = anchor.getprevious()
    if previous is None or previous.tag != qn("w:tbl"):
        return
    tbl = previous
    rows = tbl.findall(qn("w:tr"))
    widths = [int(tc.find(qn("w:tcPr")).find(qn("w:tcW")).get(qn("w:w"))) for tc in rows[0].findall(qn("w:tc"))]
    total = sum(widths)
    allowed = int(skill.PAGE_TEXT_WIDTH.twips) - 2 * TABLE_INSET_TWIPS
    if total > allowed:
        widths = [w * allowed // total for w in widths]
        for tr in rows:
            for tc, w in zip(tr.findall(qn("w:tc")), widths):
                tc.find(qn("w:tcPr")).find(qn("w:tcW")).set(qn("w:w"), str(w))
    grid = tbl.find(qn("w:tblGrid"))
    for col, w in zip(grid.findall(qn("w:gridCol")), widths):
        col.set(qn("w:w"), str(w))
    pr = tbl.find(qn("w:tblPr"))
    for tag in ("w:tblW", "w:tblInd"):
        for old in pr.findall(qn(tag)):
            pr.remove(old)
    width = OxmlElement("w:tblW"); width.set(qn("w:w"), str(sum(widths))); width.set(qn("w:type"), "dxa")
    indent = OxmlElement("w:tblInd"); indent.set(qn("w:w"), str(TABLE_INSET_TWIPS)); indent.set(qn("w:type"), "dxa")
    style = pr.find(qn("w:tblStyle"))
    (style.addnext if style is not None else pr.insert)(width) if style is not None else pr.insert(0, width)
    width.addnext(indent)


skill.Renderer.render_table = _render_table_inside_margins

if __name__ == "__main__":
    sys.exit(skill.main())
