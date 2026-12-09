#!/usr/bin/env python3
"""
Batch merger, validator, and multi-format exporter (.md / .txt / .docx / 全剧资产总表.md)
for `novel-to-standard-script`.
"""

from __future__ import annotations

import argparse
import re
import sys
import zipfile
from pathlib import Path
from xml.sax.saxutils import escape as xml_escape

from validate_script import (
    AssetRegistrySummary,
    EPISODE_LINE_RE,
    HEADER_FIELDS,
    HEADER_LINE_RE,
    SCENE_COUNT_RE,
    validate_text,
)

CONTENT_TYPES_XML = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>
"""

RELS_XML = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>
"""

DOC_RELS_XML = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>
"""

STYLES_XML = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="PingFang SC"/>
        <w:sz w:val="22"/>
        <w:szCs w:val="22"/>
      </w:rPr>
    </w:rPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:basedOn w:val="Normal"/>
    <w:rPr><w:b/><w:sz w:val="32"/></w:rPr>
  </w:style>
</w:styles>
"""


def natural_key(path: Path) -> list[int | str]:
    return [int(tok) if tok.isdigit() else tok.lower() for tok in re.split(r"(\d+)", path.name)]


def format_markdown_hard_breaks(clean_lines: list[str]) -> str:
    """Append two spaces on consecutive header/title lines so Markdown Preview renders 1 field per line."""
    out: list[str] = []
    total = len(clean_lines)
    for idx, ln in enumerate(clean_lines):
        nxt = clean_lines[idx + 1] if idx + 1 < total else ""
        is_ep = bool(EPISODE_LINE_RE.match(ln)) and bool(SCENE_COUNT_RE.match(nxt))
        hm = HEADER_LINE_RE.match(ln)
        is_hdr = bool(hm and hm.group(1) in HEADER_FIELDS and nxt)
        if is_ep or is_hdr:
            out.append(ln + "  ")
        else:
            out.append(ln)
    return "\n".join(out) + "\n"


def write_docx_from_lines(lines: list[str], out_path: Path) -> None:
    """Write valid OOXML .docx compatible with Word and drama-plus extractDocxXmlText."""
    para_xmls: list[str] = []
    for raw_line in lines:
        line = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", raw_line)
        if not line:
            para_xmls.append("<w:p></w:p>")
            continue
        t = xml_escape(line)
        if EPISODE_LINE_RE.match(line):
            para_xmls.append(
                f'<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>'
                f'<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">{t}</w:t></w:r></w:p>'
            )
        elif HEADER_LINE_RE.match(line):
            para_xmls.append(
                f'<w:p><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">{t}</w:t></w:r></w:p>'
            )
        else:
            para_xmls.append(f'<w:p><w:r><w:t xml:space="preserve">{t}</w:t></w:r></w:p>')

    doc_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">\n'
        "  <w:body>\n"
        + "\n".join(para_xmls)
        + "\n    <w:sectPr/>\n  </w:body>\n</w:document>\n"
    )
    with zipfile.ZipFile(out_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", CONTENT_TYPES_XML)
        zf.writestr("_rels/.rels", RELS_XML)
        zf.writestr("word/_rels/document.xml.rels", DOC_RELS_XML)
        zf.writestr("word/styles.xml", STYLES_XML)
        zf.writestr("word/document.xml", doc_xml)


def build_asset_report(title: str, reg: AssetRegistrySummary) -> str:
    ep_nums = sorted(reg.episode_scene_counts.keys())
    total_scenes = sum(reg.episode_scene_counts.values())
    sections: list[str] = [
        f"# 《{title}》全剧标准资产与锁定音色总表",
        "",
        f"- 总集数：{len(ep_nums)} 集",
        f"- 总正式场次数：{total_scenes} 场",
        f"- 人物资产数：{len(reg.characters)} 项｜场景资产数：{len(reg.scenes)} 项｜道具资产数：{len(reg.props)} 项｜生物资产数：{len(reg.creatures)} 项｜群众数：{len(reg.crowds)} 项｜锁定音色数：{len(reg.voices)} 项",
        "",
        "## 一、人物资产总表（人物名称_服装[_状态]）",
        "",
    ]
    for item in sorted(reg.characters):
        sections.append(f"- `{item}`")

    sections.extend(["", "## 二、场景资产总表（场景名称_方位_时间/天气）", ""])
    for sc, env in sorted(reg.scenes.items()):
        sections.append(f"- `{sc}`：{env}")

    sections.extend(["", "## 三、独立道具资产总表", ""])
    if reg.props:
        for item in sorted(reg.props):
            sections.append(f"- `{item}`")
    else:
        sections.append("- 无")

    sections.extend(["", "## 四、生物资产总表（含状态）", ""])
    if reg.creatures:
        for item in sorted(reg.creatures):
            sections.append(f"- `{item}`")
    else:
        sections.append("- 无")

    sections.extend(["", "## 五、群众资产总表", ""])
    if reg.crowds:
        for item in sorted(reg.crowds):
            sections.append(f"- `{item}`")
    else:
        sections.append("- 无")

    sections.extend(["", "## 六、全剧永久锁定音色总表", ""])
    for spk, v_str in sorted(reg.voices.items()):
        sections.append(f"- `{spk}＝{v_str}`")

    return "\n".join(sections) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description="Validate, merge batches, and export MD/TXT/DOCX + Asset Table.")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--input-dir", help="Directory containing batch .md/.txt files")
    group.add_argument("--input-file", help="Single .md/.txt script file")
    parser.add_argument("--output-dir", required=True, help="Directory for merged outputs")
    parser.add_argument("--title", required=True, help="Drama title for output filenames")
    parser.add_argument("--fix-word-count", action="store_true", help="Auto-recompute **【台词字数】** before export")
    args = parser.parse_args()

    if args.input_dir:
        in_dir = Path(args.input_dir)
        files = sorted(
            [p for p in in_dir.iterdir() if p.is_file() and p.suffix.lower() in {".md", ".txt"}],
            key=natural_key,
        )
        if not files:
            print(f"ERROR: No .md or .txt batch files found in {in_dir}")
            return 1
    else:
        files = [Path(args.input_file)]

    chunks: list[str] = []
    for fp in files:
        chunks.append(fp.read_text(encoding="utf-8").replace("\r\n", "\n").strip())

    merged_clean = "\n\n\n".join(chunks) + "\n"
    reg = AssetRegistrySummary()
    errors, merged_clean = validate_text(
        merged_clean,
        source_name="merged_bundle",
        summary=reg,
        fix_word_count=args.fix_word_count,
    )
    if errors:
        print(f"EXPORT ABORTED — {len(errors)} validation error(s):")
        for e in errors:
            print(f"  - {e}")
        return 1

    # Check sequential episode numbering without gaps
    ep_nums = sorted(reg.episode_scene_counts.keys())
    if ep_nums and ep_nums != list(range(ep_nums[0], ep_nums[0] + len(ep_nums))):
        print(f"EXPORT ABORTED — Episode numbers are not contiguous: {ep_nums}")
        return 1

    out_dir = Path(args.output_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    clean_lines = [ln.rstrip() for ln in merged_clean.rstrip("\n").split("\n")]

    md_path = out_dir / f"{args.title}_标准剧本汇总.md"
    txt_path = out_dir / f"{args.title}_标准剧本汇总.txt"
    docx_path = out_dir / f"{args.title}_标准剧本汇总.docx"
    asset_path = out_dir / "全剧资产总表.md"

    md_path.write_text(format_markdown_hard_breaks(clean_lines), encoding="utf-8")
    txt_path.write_text("\n".join(clean_lines) + "\n", encoding="utf-8")
    write_docx_from_lines(clean_lines, docx_path)
    asset_path.write_text(build_asset_report(args.title, reg), encoding="utf-8")

    print(f"EXPORT SUCCEEDED -> {out_dir}")
    print(f"  - {md_path.name} ({len(clean_lines)} lines)")
    print(f"  - {txt_path.name}")
    print(f"  - {docx_path.name}")
    print(f"  - {asset_path.name}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
