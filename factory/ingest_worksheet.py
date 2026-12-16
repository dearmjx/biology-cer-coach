#!/usr/bin/env python3
"""Zero-Hardcode Content Factory: Extract open-ended CER prompts from .docx worksheets."""
import argparse
import json
import pathlib
import re
from typing import Iterable

CER_KEYWORDS = (
    "เพราะเหตุใด",
    "อธิบาย",
    "ส่งผลอย่างไร",
    "แตกต่างกันอย่างไร",
    "ควรทำอย่างไร",
    "มีความสัมพันธ์อย่างไร",
    "จงวิเคราะห์",
)

VALID_CYCLES = {"Cycle 1", "Cycle 2", "Cycle 3"}


def extract_candidates_from_texts(texts: Iterable[str]) -> list[str]:
    """Filter and deduplicate open-ended CER question candidates from raw text lines."""
    candidates: list[str] = []
    seen: set[str] = set()
    for raw in texts:
        text = re.sub(r"\s+", " ", raw or "").strip()
        if len(text) >= 20 and any(k in text for k in CER_KEYWORDS) and text not in seen:
            seen.add(text)
            candidates.append(text)
    return candidates


def extract_candidates(docx_path: pathlib.Path) -> list[str]:
    """Extract open-ended CER prompts from both paragraphs and tables in a .docx worksheet."""
    from docx import Document  # Lazy import so pure-text helpers work without python-docx

    doc = Document(str(docx_path))
    raw_texts: list[str] = [p.text for p in doc.paragraphs]
    for table in doc.tables:
        for row in table.rows:
            for cell in row.cells:
                raw_texts.append(cell.text)
    return extract_candidates_from_texts(raw_texts)


def build_question_stubs(
    prompts: list[str],
    *,
    source_name: str,
    cycle: str = "Cycle 1",
    unit: str = "9.1",
) -> list[dict]:
    """Build schema-compliant CER question stub objects."""
    if cycle not in VALID_CYCLES:
        raise ValueError(f"Invalid cycle: {cycle}. Must be one of {sorted(VALID_CYCLES)}")
    unit_code = re.sub(r"[^0-9A-Za-z]", "", unit)
    stubs = []
    for idx, q_text in enumerate(prompts, start=1):
        stubs.append({
            "question_id": f"BIO4-{unit_code}-Q{idx}",
            "cycle": cycle,
            "sub_unit": unit,
            "is_active": False,
            "source_worksheet": source_name,
            "scenario": "[ตรวจสอบและคัดลอกสถานการณ์ประกอบจากใบงาน]",
            "prompt_text": q_text,
            "cer_rubric": {
                "claim": "[กรอกแนวคำตอบ Claim]",
                "evidence": "[กรอกหลักฐานจากตาราง/กราฟในใบงาน]",
                "reasoning": "[กรอกกลไกทางชีววิทยาเชื่อมโยง]",
                "counter_argument_focus": "[กรอกประเด็นคำถามแย้งสำหรับ AI Coach]",
            },
            "peer_quick_chips": [
                "ระบุข้อกล่าวอ้างชัดเจนแล้ว แต่ควรอ้างอิงหลักฐานจากใบงานเพิ่ม",
                "ควรอธิบายกลไกทางชีววิทยาเชื่อมโยงเหตุผลให้ชัดเจนขึ้น",
            ],
        })
    return stubs


def validate_question_stub(stub: dict) -> list[str]:
    """Validate a single question object against research-config/questions.schema.json contract."""
    errors: list[str] = []
    required = (
        "question_id",
        "cycle",
        "sub_unit",
        "is_active",
        "scenario",
        "prompt_text",
        "cer_rubric",
        "peer_quick_chips",
    )
    for field in required:
        if field not in stub:
            errors.append(f"Missing required field: {field}")
    if stub.get("cycle") not in VALID_CYCLES:
        errors.append(f"Invalid cycle: {stub.get('cycle')}")
    if not isinstance(stub.get("is_active"), bool):
        errors.append("is_active must be boolean")
    rubric = stub.get("cer_rubric")
    if not isinstance(rubric, dict):
        errors.append("cer_rubric must be dict")
    else:
        for k in ("claim", "evidence", "reasoning", "counter_argument_focus"):
            if not isinstance(rubric.get(k), str):
                errors.append(f"cer_rubric.{k} must be str")
    if not isinstance(stub.get("peer_quick_chips"), list):
        errors.append("peer_quick_chips must be list")
    return errors


def merge_into_question_bank(bank_path: pathlib.Path, stubs: list[dict]) -> int:
    """Append new question stubs into an existing research-config/questions.json without duplicating IDs."""
    bank = json.loads(bank_path.read_text(encoding="utf-8"))
    existing_ids = {q["question_id"] for q in bank.get("questions", [])}
    added = 0
    for stub in stubs:
        errs = validate_question_stub(stub)
        if errs:
            raise ValueError(f"Invalid stub {stub.get('question_id')}: {errs}")
        if stub["question_id"] not in existing_ids:
            bank.setdefault("questions", []).append(stub)
            existing_ids.add(stub["question_id"])
            added += 1
    bank_path.write_text(json.dumps(bank, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return added


def main():
    parser = argparse.ArgumentParser(description="Extract CER question stubs from a .docx worksheet")
    parser.add_argument("docx_file", type=pathlib.Path)
    parser.add_argument("--cycle", default="Cycle 1", choices=["Cycle 1", "Cycle 2", "Cycle 3"])
    parser.add_argument("--unit", default="9.1")
    parser.add_argument("--out", type=pathlib.Path, default=None)
    parser.add_argument("--merge", type=pathlib.Path, default=None, help="Merge stubs into questions.json")
    args = parser.parse_args()

    prompts = extract_candidates(args.docx_file)
    stubs = build_question_stubs(prompts, source_name=args.docx_file.name, cycle=args.cycle, unit=args.unit)

    for s in stubs:
        errs = validate_question_stub(s)
        if errs:
            raise SystemExit(f"Schema validation failed: {errs}")

    if args.merge:
        added = merge_into_question_bank(args.merge, stubs)
        print(f"Merged {added} new question stub(s) into {args.merge} (total extracted: {len(stubs)})")
        return

    output = json.dumps(stubs, indent=2, ensure_ascii=False)
    if args.out:
        args.out.write_text(output + "\n", encoding="utf-8")
        print(f"Exported {len(stubs)} question stub(s) to {args.out}")
    else:
        print(output)


if __name__ == "__main__":
    main()
