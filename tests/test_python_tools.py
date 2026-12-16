#!/usr/bin/env python3
"""Automated test suite for Read-Only MCP Research Analyzer and Zero-Hardcode Content Factory."""
import importlib.util
import json
import pathlib
import sqlite3
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent


def load_module(name: str, rel_path: str):
    spec = importlib.util.spec_from_file_location(name, ROOT / rel_path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


mcp_srv = load_module("mcp_research_analyzer", "mcp-research-analyzer/server.py")
factory = load_module("factory_ingest", "factory/ingest_worksheet.py")


class TestReadOnlyMcpAnalyzer(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db_path = pathlib.Path(self.tmp.name) / "test_car.sqlite"
        schema_sql = (ROOT / "backend/db/schema.sql").read_text(encoding="utf-8")
        conn = sqlite3.connect(self.db_path)
        conn.executescript(schema_sql)

        conn.execute(
            "INSERT INTO students (student_id, student_code, room, student_no) VALUES (?, ?, ?, ?)",
            ("stu_1", "S1-01", "ม.4 วช1", 1),
        )
        conn.execute(
            "INSERT INTO students (student_id, student_code, room, student_no) VALUES (?, ?, ?, ?)",
            ("stu_2", "S1-02", "ม.4 วช1", 2),
        )
        conn.execute(
            """INSERT INTO sessions
            (session_id, student_id, question_id, draft_1, final_draft, ai_turns, critique_source, current_step, paper_synced, completed_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                "ses_1",
                "stu_1",
                "BIO4-92-Q1",
                "คิดว่าเป็นป่าดิบชื้นในภาคใต้",
                "สรุปว่าเป็นไบโอมป่าดิบชื้นภาคใต้ อ้างอิงตารางน้ำฝน 2500 มม. เพราะความชื้นสูงตลอดปีพืชจึงไม่ต้องผลัดใบ",
                2,
                "peer_human",
                4,
                1,
                "2027-01-15T09:30:00Z",
            ),
        )
        conn.execute(
            """INSERT INTO sessions
            (session_id, student_id, question_id, draft_1, final_draft, ai_turns, critique_source, current_step, paper_synced, completed_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                "ses_2",
                "stu_2",
                "BIO4-92-Q1",
                "พื้นที่นี้คือป่าดิบชื้นภาคใต้เพราะต้นไม้ไม่ผลัดใบ",
                "พื้นที่นี้คือป่าดิบชื้นภาคใต้เพราะต้นไม้ไม่ผลัดใบ",
                1,
                "ai_peer_sim",
                4,
                0,
                "2027-01-15T09:35:00Z",
            ),
        )
        conn.execute(
            """INSERT INTO telemetry_qc
            (session_id, edit_distance_ratio, qc_flags, traffic_light)
            VALUES (?, ?, ?, ?)""",
            ("ses_1", 0.72, "[]", "green"),
        )
        conn.execute(
            """INSERT INTO telemetry_qc
            (session_id, edit_distance_ratio, qc_flags, traffic_light)
            VALUES (?, ?, ?, ?)""",
            ("ses_2", 0.0, '["FLAG_NO_REV"]', "red"),
        )
        conn.commit()
        conn.close()

    def tearDown(self):
        self.tmp.cleanup()

    def test_owasp_mcp_readonly_blocks_writes(self):
        with mcp_srv.connect_readonly(self.db_path) as conn:
            with self.assertRaises(sqlite3.OperationalError):
                conn.execute("DELETE FROM sessions")

    def test_level1_product_summary_and_transition_matrix(self):
        summary = mcp_srv.get_cer_cycle_summary(self.db_path)
        self.assertEqual(summary["status"], "ok")
        self.assertEqual(summary["completed_sessions"], 2)
        self.assertEqual(summary["revision_operations"]["Elaborating Reasoning"], 1)
        self.assertEqual(summary["revision_operations"]["No Revision"], 1)

        tm = mcp_srv.compute_transition_matrix([1, 1, 2, 2], [2, 3, 3, 2])
        self.assertEqual(tm["improved"], 3)
        self.assertEqual(tm["unchanged"], 1)
        self.assertEqual(tm["improved_pct"], 75.0)

    def test_level2_feedback_uptake_and_level3_spc_irr(self):
        uptake = mcp_srv.get_feedback_uptake_summary(self.db_path)
        self.assertEqual(uptake["by_critique_source"]["peer_human"]["mean_edit_ratio"], 0.72)
        self.assertEqual(uptake["by_critique_source"]["ai_peer_sim"]["mean_edit_ratio"], 0.0)

        spc = mcp_srv.get_spc_qc_report(self.db_path)
        self.assertEqual(spc["traffic_lights"]["green"], 1)
        self.assertEqual(spc["traffic_lights"]["red"], 1)
        self.assertEqual(spc["spc_sensitivity_check"]["qc_clean_mean_edit_ratio"], 0.72)

        irr = mcp_srv.sample_irr_coding_set(self.db_path, fraction=0.20, seed=2569)
        self.assertEqual(irr["sample_size"], 1)

        kappa = mcp_srv.compute_cohens_kappa([1, 2, 3, 2, 3], [1, 2, 3, 2, 2])
        self.assertEqual(kappa["percent_agreement"], 80.0)
        self.assertTrue(kappa["meets_80pct_threshold"])
        self.assertGreater(kappa["cohens_kappa"], 0.65)

    def test_export_coding_sheet_csv(self):
        csv_path = pathlib.Path(self.tmp.name) / "export.csv"
        out = mcp_srv.export_coding_sheet_csv(str(csv_path), self.db_path)
        content = pathlib.Path(out).read_text(encoding="utf-8-sig")
        self.assertIn("Revision_Op_Auto", content)
        self.assertIn("S1-01", content)


class TestContentFactory(unittest.TestCase):
    def test_extract_validate_and_merge(self):
        raw_lines = [
            "หัวข้อใบกิจกรรมสั้นๆ",
            "นักเรียนคิดว่าการเปลี่ยนแปลงแทนที่แบบปฐมภูมิและทุติยภูมิแตกต่างกันอย่างไร จงอธิบายพร้อมหลักฐาน",
            "นักเรียนคิดว่าการเปลี่ยนแปลงแทนที่แบบปฐมภูมิและทุติยภูมิแตกต่างกันอย่างไร จงอธิบายพร้อมหลักฐาน",  # duplicate
            "เพราะเหตุใดประชากรผู้ล่าและเหยื่อจึงมีกราฟเปลี่ยนแปลงเป็นวัฏจักร ส่งผลอย่างไรต่อสมดุลระบบนิเวศ",
        ]
        prompts = factory.extract_candidates_from_texts(raw_lines)
        self.assertEqual(len(prompts), 2)

        stubs = factory.build_question_stubs(prompts, source_name="15.succession.docx", cycle="Cycle 3", unit="9.3")
        for s in stubs:
            self.assertEqual(factory.validate_question_stub(s), [])

        with tempfile.TemporaryDirectory() as tmpdir:
            bank_path = pathlib.Path(tmpdir) / "questions.json"
            bank_path.write_text(json.dumps({"unit": "Unit 9", "cycles": ["Cycle 1", "Cycle 2", "Cycle 3"], "questions": []}), encoding="utf-8")
            added1 = factory.merge_into_question_bank(bank_path, stubs)
            added2 = factory.merge_into_question_bank(bank_path, stubs)
            self.assertEqual(added1, 2)
            self.assertEqual(added2, 0)  # idempotent merge


if __name__ == "__main__":
    unittest.main()
