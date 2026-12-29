#!/usr/bin/env python3
"""Zero-dependency extractor for .xlsx (JSON tables) and .docx (Markdown).

Usage:
  office-extract.py xlsx <input.xlsx> <out.json> [max_rows]
  office-extract.py docx <input.docx> <out.md>
"""
import json
import os
import re
import sys
import xml.etree.ElementTree as ET
import zipfile

NS_MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
NS_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
NS_W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"


def calc_widths(headers, rows):
    col_count = max([len(headers)] + [len(r) for r in rows] + [0])
    widths = []
    sample = rows[:100]
    for c in range(col_count):
        max_len = len(str(headers[c])) if c < len(headers) else 0
        for r in sample:
            if c < len(r):
                max_len = max(max_len, len(str(r[c])))
        widths.append(max(72, min(280, round(max_len * 7.6 + 22))))
    return col_count, widths


def col_index_from_ref(ref):
    m = re.match(r"^([A-Za-z]+)", ref or "")
    if not m:
        return 0
    idx = 0
    for ch in m.group(1).upper():
        idx = idx * 26 + (ord(ch) - ord("A") + 1)
    return max(0, idx - 1)


def extract_xlsx_openpyxl(path, max_rows):
    import openpyxl  # type: ignore

    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    sheets = []
    try:
        for name in wb.sheetnames:
            ws = wb[name]
            all_rows = []
            total = 0
            for r in ws.iter_rows(values_only=True):
                vals = ["" if v is None else str(v) for v in r]
                while vals and vals[-1] == "":
                    vals.pop()
                if not vals:
                    continue
                total += 1
                if len(all_rows) < max_rows + 1:
                    all_rows.append(vals)
            headers = all_rows[0] if all_rows else []
            rows = all_rows[1:] if len(all_rows) > 1 else []
            col_count, col_widths = calc_widths(headers, rows)
            sheets.append({
                "name": name,
                "headers": headers,
                "rows": rows,
                "colCount": col_count,
                "colWidths": col_widths,
                "totalRows": max(0, total - 1),
                "truncated": max(0, total - 1) > max_rows,
                "delimiter": "XLSX",
            })
    finally:
        wb.close()
    return {"sheets": sheets}


def extract_xlsx_stdlib(path, max_rows):
    with zipfile.ZipFile(path, "r") as zf:
        names = set(zf.namelist())
        shared = []
        if "xl/sharedStrings.xml" in names:
            sroot = ET.fromstring(zf.read("xl/sharedStrings.xml"))
            for si in sroot.findall(f"{{{NS_MAIN}}}si"):
                parts = [t.text or "" for t in si.iter(f"{{{NS_MAIN}}}t")]
                shared.append("".join(parts))

        rels = {}
        if "xl/_rels/workbook.xml.rels" in names:
            rroot = ET.fromstring(zf.read("xl/_rels/workbook.xml.rels"))
            for rel in rroot:
                rid = rel.attrib.get("Id")
                target = rel.attrib.get("Target", "").lstrip("/")
                if rid and target:
                    if not target.startswith("xl/"):
                        target = f"xl/{target}"
                    rels[rid] = target

        wbroot = ET.fromstring(zf.read("xl/workbook.xml"))
        sheet_els = wbroot.findall(f".//{{{NS_MAIN}}}sheet")
        sheets = []
        for idx, sh in enumerate(sheet_els, 1):
            name = sh.attrib.get("name", f"Sheet {idx}")
            rid = sh.attrib.get(f"{{{NS_REL}}}id")
            target = rels.get(rid, f"xl/worksheets/sheet{idx}.xml")
            if target not in names:
                continue
            wsroot = ET.fromstring(zf.read(target))
            all_rows = []
            total = 0
            for row_el in wsroot.findall(f".//{{{NS_MAIN}}}sheetData/{{{NS_MAIN}}}row"):
                row_vals = {}
                max_col = -1
                for c_el in row_el.findall(f"{{{NS_MAIN}}}c"):
                    col_i = col_index_from_ref(c_el.attrib.get("r", ""))
                    ctype = c_el.attrib.get("t", "")
                    val = ""
                    if ctype == "inlineStr":
                        val = "".join(t.text or "" for t in c_el.iter(f"{{{NS_MAIN}}}t"))
                    else:
                        v_el = c_el.find(f"{{{NS_MAIN}}}v")
                        if v_el is not None and v_el.text is not None:
                            raw = v_el.text
                            if ctype == "s":
                                try:
                                    val = shared[int(raw)]
                                except (ValueError, IndexError):
                                    val = raw
                            elif ctype == "b":
                                val = "TRUE" if raw == "1" else "FALSE"
                            else:
                                val = raw
                    if val != "":
                        row_vals[col_i] = val
                        max_col = max(max_col, col_i)
                if max_col < 0:
                    continue
                vals = [row_vals.get(c, "") for c in range(max_col + 1)]
                total += 1
                if len(all_rows) < max_rows + 1:
                    all_rows.append(vals)
            headers = all_rows[0] if all_rows else []
            rows = all_rows[1:] if len(all_rows) > 1 else []
            col_count, col_widths = calc_widths(headers, rows)
            sheets.append({
                "name": name,
                "headers": headers,
                "rows": rows,
                "colCount": col_count,
                "colWidths": col_widths,
                "totalRows": max(0, total - 1),
                "truncated": max(0, total - 1) > max_rows,
                "delimiter": "XLSX",
            })
    return {"sheets": sheets}


def extract_xlsx(path, max_rows):
    try:
        return extract_xlsx_openpyxl(path, max_rows)
    except Exception:
        return extract_xlsx_stdlib(path, max_rows)


def para_text(p_el):
    parts = []
    for elem in p_el.iter():
        tag = elem.tag
        if tag == f"{{{NS_W}}}t" and elem.text:
            parts.append(elem.text)
        elif tag == f"{{{NS_W}}}tab":
            parts.append("\t")
        elif tag == f"{{{NS_W}}}br":
            parts.append("\n")
    return "".join(parts).strip()


def extract_docx(path):
    with zipfile.ZipFile(path, "r") as zf:
        root = ET.fromstring(zf.read("word/document.xml"))
    body = root.find(f"{{{NS_W}}}body")
    if body is None:
        return ""
    lines = []
    for child in list(body):
        tag = child.tag
        if tag == f"{{{NS_W}}}p":
            txt = para_text(child)
            if not txt:
                continue
            pstyle = child.find(f"{{{NS_W}}}pPr/{{{NS_W}}}pStyle")
            style_val = (pstyle.attrib.get(f"{{{NS_W}}}val", "") if pstyle is not None else "").lower()
            num_pr = child.find(f"{{{NS_W}}}pPr/{{{NS_W}}}numPr")
            m = re.match(r"heading(\d+)", style_val)
            if m:
                lvl = max(1, min(6, int(m.group(1))))
                lines.append(f"{'#' * lvl} {txt}")
            elif style_val == "title":
                lines.append(f"# {txt}")
            elif style_val == "subtitle":
                lines.append(f"## {txt}")
            elif num_pr is not None or "list" in style_val:
                lines.append(f"- {txt}")
            else:
                lines.append(txt)
        elif tag == f"{{{NS_W}}}tbl":
            trows = []
            for tr in child.findall(f"{{{NS_W}}}tr"):
                cells = []
                for tc in tr.findall(f"{{{NS_W}}}tc"):
                    cell_txt = " ".join(para_text(p) for p in tc.findall(f"{{{NS_W}}}p") if para_text(p))
                    cells.append(cell_txt.replace("|", "\\|").replace("\n", " "))
                if any(cells):
                    trows.append(cells)
            if trows:
                width = max(len(r) for r in trows)
                norm = [r + [""] * (width - len(r)) for r in trows]
                lines.append("| " + " | ".join(norm[0]) + " |")
                lines.append("| " + " | ".join(["---"] * width) + " |")
                for r in norm[1:]:
                    lines.append("| " + " | ".join(r) + " |")
    return "\n\n".join(lines) + "\n"


def main():
    if len(sys.argv) < 4:
        sys.stderr.write("Usage: office-extract.py <xlsx|docx> <input> <output> [max_rows]\n")
        sys.exit(1)
    mode, inp, out = sys.argv[1], sys.argv[2], sys.argv[3]
    os.makedirs(os.path.dirname(out), exist_ok=True)
    if mode == "xlsx":
        max_rows = int(sys.argv[4]) if len(sys.argv) >= 5 else 500
        data = extract_xlsx(inp, max_rows)
        with open(out, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False)
        print(out)
    elif mode == "docx":
        md = extract_docx(inp)
        with open(out, "w", encoding="utf-8") as f:
            f.write(md)
        print(out)
    else:
        sys.stderr.write(f"Unknown mode: {mode}\n")
        sys.exit(2)


if __name__ == "__main__":
    main()
