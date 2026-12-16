#!/usr/bin/env python3
"""
Read-Only Python MCP Server for CAR Research Analytics (OWASP MCP Least Privilege).

Enforces SQLite Read-Only URI mode (?mode=ro) so AI agents and analytics scripts
can NEVER alter, corrupt, or delete Classroom Action Research (CAR) data.

Supports 3-Level Research Extraction for the 3-Draft CER Pipeline (Draft 1 -> Draft 2 -> Draft 3):
- Level 1 (Product): Step distribution, isolated AI (Δ1->2) vs Peer (Δ2->3) edit ratios, 4 Revision Operations, 3x3 Transition Matrix
- Level 2 (Episode): Feedback Uptake comparison (draft2_action, AI Coach turns vs Human Peer vs AI Peer-Simulator)
- Level 3 (QC & Longitudinal PAOR): SPC sensitivity check (All vs QC-Clean), 20% IRR sampling & Cohen's Kappa
"""
from __future__ import annotations

import argparse
import csv
import json
import math
import os
import pathlib
import random
import re
import sqlite3
import statistics
from typing import Any

DEFAULT_DB_PATH = pathlib.Path(
    os.environ.get(
        "SQLITE_DB_PATH",
        str(pathlib.Path(__file__).resolve().parent.parent / "backend/data/biology_car.sqlite"),
    )
).resolve()

EVIDENCE_CUE_RE = re.compile(r"(\d+|ตาราง|กราฟ|ปริมาณน้ำฝน|มม\.|ยางนา|ตะเคียน|เฟิร์น|มอส|หวาย|สายใยอาหาร|หลักฐาน)")
REASONING_CUE_RE = re.compile(r"(เพราะ|เนื่องจาก|ส่งผล|ทำให้|กลไก|คายน้ำ|ความชื้น|อุณหภูมิ|ความหลากหลาย|ปรับตัว|จึง)")


def connect_readonly(db_path: pathlib.Path | str = DEFAULT_DB_PATH) -> sqlite3.Connection:
    """Open SQLite strictly in Read-Only URI mode (?mode=ro) — writes raise OperationalError."""
    resolved = pathlib.Path(db_path).resolve()
    uri = f"file:{resolved}?mode=ro"
    conn = sqlite3.connect(uri, uri=True)
    conn.row_factory = sqlite3.Row
    return conn


def classify_revision_operation(draft_a: str, draft_b: str, edit_ratio: float) -> str:
    """
    Heuristic classifier for the 4 Revision Operations (Level 1 Research Coding):
    - No Revision (edit_ratio < 0.05)
    - Adding Evidence (new empirical/numeric cues added)
    - Elaborating Reasoning (new causal/biological mechanism cues added)
    - Clarifying/Paraphrasing (substantive rewrite without new E/R cues)
    """
    d1 = (draft_a or "").strip()
    fin = (draft_b or "").strip()
    if not fin or edit_ratio < 0.05:
        return "No Revision"

    d1_ev = len(EVIDENCE_CUE_RE.findall(d1))
    fin_ev = len(EVIDENCE_CUE_RE.findall(fin))
    d1_re = len(REASONING_CUE_RE.findall(d1))
    fin_re = len(REASONING_CUE_RE.findall(fin))

    if fin_re > d1_re and fin_ev >= d1_ev:
        return "Elaborating Reasoning"
    if fin_ev > d1_ev:
        return "Adding Evidence"
    return "Clarifying/Paraphrasing"


def compute_transition_matrix(draft_levels: list[int], final_levels: list[int]) -> dict[str, Any]:
    """Compute 3x3 CER Level Transition Matrix (Level 1/2/3 Draft A -> Draft B)."""
    if len(draft_levels) != len(final_levels):
        raise ValueError("draft_levels and final_levels must have the same length")
    matrix = {f"L{i}": {f"L{j}": 0 for j in (1, 2, 3)} for i in (1, 2, 3)}
    improved = unchanged = regressed = 0
    for d, f in zip(draft_levels, final_levels):
        if d in (1, 2, 3) and f in (1, 2, 3):
            matrix[f"L{d}"][f"L{f}"] += 1
            if f > d:
                improved += 1
            elif f == d:
                unchanged += 1
            else:
                regressed += 1
    total = improved + unchanged + regressed
    return {
        "n": total,
        "matrix": matrix,
        "improved": improved,
        "unchanged": unchanged,
        "regressed": regressed,
        "improved_pct": round((improved / total) * 100, 1) if total else 0.0,
    }


def compute_cohens_kappa(rater_a: list[int], rater_b: list[int]) -> dict[str, Any]:
    """Compute Inter-Rater Reliability (IRR): Observed % Agreement (>= 80%) & Cohen's Kappa (κ)."""
    if len(rater_a) != len(rater_b) or len(rater_a) == 0:
        raise ValueError("Rater lists must be non-empty and equal length")
    n = len(rater_a)
    labels = sorted(set(rater_a) | set(rater_b))
    agree = sum(1 for a, b in zip(rater_a, rater_b) if a == b)
    p_o = agree / n
    p_e = sum((rater_a.count(lbl) / n) * (rater_b.count(lbl) / n) for lbl in labels)
    kappa = 1.0 if math.isclose(1.0 - p_e, 0.0) else (p_o - p_e) / (1.0 - p_e)
    return {
        "n": n,
        "percent_agreement": round(p_o * 100, 2),
        "meets_80pct_threshold": (p_o * 100) >= 80.0,
        "cohens_kappa": round(kappa, 4),
    }


def get_cer_cycle_summary(db_path: pathlib.Path | str = DEFAULT_DB_PATH) -> dict[str, Any]:
    """Level 1 (Product): Step funnel, 3-Draft isolated edit ratios, 4 Revision Operations & Transition Matrix."""
    resolved = pathlib.Path(db_path).resolve()
    if not resolved.exists():
        return {"status": "no_database_yet", "db_path": str(resolved)}

    with connect_readonly(resolved) as conn:
        step_rows = conn.execute(
            "SELECT current_step, COUNT(*) AS n FROM sessions GROUP BY current_step ORDER BY current_step"
        ).fetchall()
        sessions = conn.execute("""
            SELECT s.session_id, s.question_id, s.draft_1, s.draft_2, s.draft2_action,
                   s.final_draft, s.completed_at, s.paper_synced,
                   q.edit_ratio_d1_d2, q.edit_ratio_d2_d3, q.edit_distance_ratio
            FROM sessions s
            LEFT JOIN telemetry_qc q ON s.session_id = q.session_id
        """).fetchall()
        score_rows = conn.execute("""
            SELECT session_id, draft_stage, overall_level
            FROM cer_scores WHERE rater_id = 'rater_1'
        """).fetchall()

    completed = [r for r in sessions if r["completed_at"]]
    d1_d2 = [float(r["edit_ratio_d1_d2"] or 0.0) for r in completed]
    d2_d3 = [float(r["edit_ratio_d2_d3"] or 0.0) for r in completed]
    total_ratios = [float(r["edit_distance_ratio"] or 0.0) for r in completed]

    rev_ops = {
        "Adding Evidence": 0,
        "Elaborating Reasoning": 0,
        "Clarifying/Paraphrasing": 0,
        "No Revision": 0,
    }
    char_gains = []
    for r in completed:
        op = classify_revision_operation(r["draft_1"], r["final_draft"], float(r["edit_distance_ratio"] or 0.0))
        rev_ops[op] += 1
        char_gains.append(len((r["final_draft"] or "").strip()) - len((r["draft_1"] or "").strip()))

    # Build Transition Matrix from scored sessions if available
    scores_by_ses: dict[str, dict[str, int]] = {}
    for sc in score_rows:
        scores_by_ses.setdefault(sc["session_id"], {})[sc["draft_stage"]] = int(sc["overall_level"])
    d1_lvls, d3_lvls = [], []
    for stg_map in scores_by_ses.values():
        if "draft_1" in stg_map and "draft_3" in stg_map:
            d1_lvls.append(stg_map["draft_1"])
            d3_lvls.append(stg_map["draft_3"])

    return {
        "status": "ok",
        "total_sessions": len(sessions),
        "completed_sessions": len(completed),
        "paper_synced_sessions": sum(1 for r in completed if r["paper_synced"]),
        "step_distribution": [dict(r) for r in step_rows],
        "edit_ratio_d1_d2_ai_mean": round(statistics.mean(d1_d2), 3) if d1_d2 else 0.0,
        "edit_ratio_d2_d3_peer_mean": round(statistics.mean(d2_d3), 3) if d2_d3 else 0.0,
        "edit_ratio_mean": round(statistics.mean(total_ratios), 3) if total_ratios else 0.0,
        "edit_ratio_median": round(statistics.median(total_ratios), 3) if total_ratios else 0.0,
        "mean_char_gain": round(statistics.mean(char_gains), 1) if char_gains else 0.0,
        "revision_operations": rev_ops,
        "cer_transition_d1_to_d3": compute_transition_matrix(d1_lvls, d3_lvls),
    }


def get_feedback_uptake_summary(db_path: pathlib.Path | str = DEFAULT_DB_PATH) -> dict[str, Any]:
    """Level 2 (Episode): Compare AI uptake (draft2_action, AI turns) and Peer uptake (peer_human vs ai_peer_sim)."""
    resolved = pathlib.Path(db_path).resolve()
    if not resolved.exists():
        return {"status": "no_database_yet", "db_path": str(resolved)}

    with connect_readonly(resolved) as conn:
        rows = conn.execute("""
            SELECT s.critique_source, s.ai_turns, s.draft2_action,
                   q.edit_ratio_d1_d2, q.edit_ratio_d2_d3, q.edit_distance_ratio
            FROM sessions s
            LEFT JOIN telemetry_qc q ON s.session_id = q.session_id
            WHERE s.completed_at IS NOT NULL
        """).fetchall()

    by_source: dict[str, list[float]] = {}
    by_ai_turns: dict[str, list[float]] = {}
    by_draft2_action: dict[str, int] = {}
    for r in rows:
        src = r["critique_source"] or "pending"
        turns = f"{r['ai_turns']}_turns"
        act = r["draft2_action"] or "pending"
        by_source.setdefault(src, []).append(float(r["edit_distance_ratio"] or 0.0))
        by_ai_turns.setdefault(turns, []).append(float(r["edit_ratio_d1_d2"] or 0.0))
        by_draft2_action[act] = by_draft2_action.get(act, 0) + 1

    return {
        "status": "ok",
        "n_completed": len(rows),
        "draft2_action_counts": by_draft2_action,
        "by_critique_source": {
            k: {"n": len(v), "mean_edit_ratio": round(statistics.mean(v), 3)}
            for k, v in by_source.items()
        },
        "by_ai_turns_d1_d2": {
            k: {"n": len(v), "mean_ai_edit_ratio": round(statistics.mean(v), 3)}
            for k, v in sorted(by_ai_turns.items())
        },
    }


def get_spc_qc_report(db_path: pathlib.Path | str = DEFAULT_DB_PATH) -> dict[str, Any]:
    """Level 3 (QC): SPC Sensitivity Check (All vs QC-Clean Green) + Flag & Duplicate Cluster breakdown."""
    resolved = pathlib.Path(db_path).resolve()
    if not resolved.exists():
        return {"status": "no_database_yet", "db_path": str(resolved)}

    with connect_readonly(resolved) as conn:
        rows = conn.execute("""
            SELECT s.session_id, st.student_code, st.room, s.completed_at,
                   q.traffic_light, q.qc_flags, q.edit_distance_ratio,
                   q.similarity_cluster_id, q.max_similarity_score
            FROM sessions s
            JOIN students st ON s.student_id = st.student_id
            LEFT JOIN telemetry_qc q ON s.session_id = q.session_id
        """).fetchall()

    all_completed_ratios = []
    clean_completed_ratios = []
    flag_counts: dict[str, int] = {}
    lights = {"green": 0, "yellow": 0, "red": 0}
    clusters: dict[str, list[str]] = {}

    for r in rows:
        light = r["traffic_light"] or "green"
        lights[light] = lights.get(light, 0) + 1
        flags = json.loads(r["qc_flags"] or "[]")
        for fl in flags:
            flag_counts[fl] = flag_counts.get(fl, 0) + 1
        if r["similarity_cluster_id"]:
            clusters.setdefault(r["similarity_cluster_id"], []).append(r["student_code"])
        if r["completed_at"]:
            ratio = float(r["edit_distance_ratio"] or 0.0)
            all_completed_ratios.append(ratio)
            if light == "green":
                clean_completed_ratios.append(ratio)

    return {
        "status": "ok",
        "traffic_lights": lights,
        "flag_counts": flag_counts,
        "duplicate_clusters": clusters,
        "spc_sensitivity_check": {
            "all_completed_n": len(all_completed_ratios),
            "all_completed_mean_edit_ratio": round(statistics.mean(all_completed_ratios), 3) if all_completed_ratios else 0.0,
            "qc_clean_n": len(clean_completed_ratios),
            "qc_clean_mean_edit_ratio": round(statistics.mean(clean_completed_ratios), 3) if clean_completed_ratios else 0.0,
        },
    }


def sample_irr_coding_set(
    db_path: pathlib.Path | str = DEFAULT_DB_PATH,
    fraction: float = 0.20,
    seed: int = 2569,
) -> dict[str, Any]:
    """Draw a deterministic stratified 20% sample of completed sessions for blind 2-rater IRR coding."""
    resolved = pathlib.Path(db_path).resolve()
    if not resolved.exists():
        return {"status": "no_database_yet", "samples": []}

    with connect_readonly(resolved) as conn:
        rows = conn.execute("""
            SELECT s.session_id, st.room, st.student_code, s.question_id,
                   s.draft_1, s.draft_2, s.final_draft
            FROM sessions s
            JOIN students st ON s.student_id = st.student_id
            WHERE s.completed_at IS NOT NULL
            ORDER BY st.room ASC, st.student_code ASC
        """).fetchall()

    rng = random.Random(seed)
    by_room: dict[str, list[dict]] = {}
    for r in rows:
        by_room.setdefault(r["room"], []).append(dict(r))

    selected: list[dict] = []
    for room, items in sorted(by_room.items()):
        k = max(1, math.ceil(len(items) * fraction)) if items else 0
        chosen = rng.sample(items, min(k, len(items)))
        selected.extend(chosen)

    return {
        "status": "ok",
        "total_completed": len(rows),
        "sample_size": len(selected),
        "fraction_requested": fraction,
        "seed": seed,
        "samples": selected,
    }


def export_coding_sheet_csv(
    output_csv: str = "car_export_for_coding.csv",
    db_path: pathlib.Path | str = DEFAULT_DB_PATH,
) -> str:
    """Export anonymized UTF-8 BOM 3-Draft CSV coding sheet ready for SPSS / R / Excel."""
    resolved = pathlib.Path(db_path).resolve()
    if not resolved.exists():
        return "Database not found."
    with connect_readonly(resolved) as conn:
        rows = conn.execute("""
            SELECT s.session_id, st.room, st.student_code, s.question_id,
                   q.traffic_light, q.qc_flags, s.draft_1, s.draft2_action, s.draft_2, s.final_draft,
                   q.edit_ratio_d1_d2, q.edit_ratio_d2_d3, q.edit_distance_ratio,
                   s.ai_turns, s.critique_source, s.paper_synced
            FROM sessions s
            JOIN students st ON s.student_id = st.student_id
            LEFT JOIN telemetry_qc q ON s.session_id = q.session_id
            ORDER BY st.room ASC, st.student_code ASC
        """).fetchall()
    out_path = pathlib.Path(output_csv)
    with out_path.open("w", newline="", encoding="utf-8-sig") as f:
        writer = csv.writer(f)
        writer.writerow([
            "Record_ID", "Room", "Student_Code", "Question_ID", "Traffic_Light",
            "QC_Flags", "Draft_1", "Draft2_Action", "Draft_2", "Draft_3_Final",
            "Edit_D1_D2_AI", "Edit_D2_D3_Peer", "Edit_Total", "AI_Turns",
            "Critique_Source", "Paper_Synced", "Revision_Op_Auto",
        ])
        for r in rows:
            rev_op = classify_revision_operation(r["draft_1"], r["final_draft"], float(r["edit_distance_ratio"] or 0.0))
            writer.writerow([*list(r), rev_op])
    return str(out_path.resolve())


def build_mcp_server():
    """Register all read-only research tools with FastMCP when the official mcp SDK is installed."""
    from mcp.server.fastmcp import FastMCP

    mcp = FastMCP("biology-cer-research-analyzer")
    mcp.tool()(get_cer_cycle_summary)
    mcp.tool()(get_feedback_uptake_summary)
    mcp.tool()(get_spc_qc_report)
    mcp.tool()(sample_irr_coding_set)
    mcp.tool()(export_coding_sheet_csv)
    return mcp


def main():
    parser = argparse.ArgumentParser(description="Read-Only CAR Research Analyzer (CLI & MCP Server)")
    parser.add_argument("--mcp", action="store_true", help="Run as stdio MCP Server")
    parser.add_argument("--db", default=str(DEFAULT_DB_PATH), help="Path to SQLite DB (opened Read-Only)")
    parser.add_argument("--report", choices=["summary", "uptake", "spc", "irr", "all"], default="all")
    parser.add_argument("--export-csv", default=None, help="Optional CSV output path")
    args = parser.parse_args()

    if args.mcp:
        server = build_mcp_server()
        server.run()
        return

    if args.export_csv:
        print(export_coding_sheet_csv(args.export_csv, args.db))
        return

    if args.report == "summary":
        payload = get_cer_cycle_summary(args.db)
    elif args.report == "uptake":
        payload = get_feedback_uptake_summary(args.db)
    elif args.report == "spc":
        payload = get_spc_qc_report(args.db)
    elif args.report == "irr":
        payload = sample_irr_coding_set(args.db)
    else:
        payload = {
            "level1_product": get_cer_cycle_summary(args.db),
            "level2_episode": get_feedback_uptake_summary(args.db),
            "level3_spc_qc": get_spc_qc_report(args.db),
            "level3_irr_sample_20pct": sample_irr_coding_set(args.db),
        }

    print(json.dumps(payload, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
