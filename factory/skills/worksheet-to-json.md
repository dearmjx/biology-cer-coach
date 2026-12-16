# Skill: Biology Worksheet-to-JSON Content Factory (Zero-Hardcode)

## Purpose
แปลงไฟล์ใบกิจกรรม `.docx` (หน่วยที่ 9 หรือหน่วยอื่นๆ) ให้เป็นก้อนข้อมูล JSON มาตรฐาน (`research-config/questions.json`) พร้อมสร้างแม่แบบ CER Rubric 3 ระดับ, Socratic Counter-Argument Prompt และ Peer Quick Chips โดยไม่ต้องแก้โค้ดเว็บแอป

## Factory Workflow
1. รัน `python3 factory/ingest_worksheet.py <file.docx> --cycle "Cycle X" --unit "9.X"`
2. ตรวจสอบคำถามปลายเปิด (ที่มีคำสำคัญ: "เพราะเหตุใด", "อธิบาย", "ส่งผลอย่างไร", "แตกต่างกันอย่างไร")
3. เติม `cer_rubric` (Claim / Evidence / Reasoning / Counter-Argument Focus) ให้ผ่าน IOC 3 ผู้เชี่ยวชาญ
4. อัปโหลดเข้าหน้า Teacher Admin (Hot-Reload) หรือบันทึกใน `research-config/questions.json`
