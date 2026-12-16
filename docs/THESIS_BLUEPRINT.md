# Dual-Track Thesis & Publication Blueprint
## AI Socratic Writing Coach & Anonymous Peer-Critique Web App for Grade 10 Biology Scientific Explanation (CER)

> **Purpose:** Ready-to-present advisor/committee blueprint covering **Track A (Thai M.Ed./B.Ed. 5-Chapter Classroom Action Research Thesis)** and **Track B (Scopus Q1 / TCI Tier 1 Empirical Journal Manuscript)**, aligned 1:1 with the `biology-cer-coach` v2.5 3-Draft CER Pipeline (`Draft 1 → Draft 2 → Draft 3`).

---

## 1. Proposed Titles

### Track A — Thai Classroom Action Research Thesis (วิจัยในชั้นเรียน 5 บท)
**การพัฒนาความสามารถในการเขียนคำอธิบายเชิงวิทยาศาสตร์ตามกรอบ CER ของนักเรียนชั้นมัธยมศึกษาปีที่ 4 เรื่อง ระบบนิเวศและประชากร โดยใช้เว็บแอปพลิเคชันโค้ชการเขียนแบบ Socratic ด้วยปัญญาประดิษฐ์ร่วมกับการวิจารณ์งานเพื่อนแบบนิรนามในรูปแบบ Mini-ADI**

### Track B — English Scopus Q1 / TCI Tier 1 Manuscript
**Disentangling AI Socratic Coaching and Anonymous Peer Critique in Grade 10 Biology: A Three-Draft Classroom Action Research Study on Scientific Explanation (CER) Using Mini-ADI**

---

## 2. Research Questions (Mapped to the 3-Draft Pipeline)

Why the **Draft 1 → Draft 2 → Draft 3** architecture is a major methodological advantage:
Instead of conflating AI coaching and peer critique inside a single pre/post gap, locking **Draft 1** before AI responds and capturing **Draft 2** (with explicit `revised` vs. `kept_as_is` choice) before the Anonymous Peer Queue allows rigorous causal separation:

| RQ | Focus | Measured In-App & Analyzed Via |
|---|---|---|
| **RQ1 (Product — 3-Draft Growth)** | How do Grade 10 students' CER scientific explanation levels (Claim, Evidence, Reasoning) progress across **Draft 1 (baseline) → Draft 2 (post-AI Socratic Coach) → Draft 3 (post-Peer Critique)**? | `cer_scores` (Levels 1–3), 3×3 Transition Matrix, Friedman Test + Wilcoxon signed-rank post-hoc ($\Delta_{1\to2}$ vs. $\Delta_{2\to3}$), 4 Revision Operations. |
| **RQ2 (Episode — Feedback Uptake)** | How does students' feedback uptake (`Accept-as-is`, `Selective acceptance`, `Modified acceptance`, `Rejection`) differ between the **AI Socratic Coach** (1–2 turns) and **Anonymous Peers** (`peer_human` vs. `ai_peer_sim`)? | `draft2_action`, `edit_ratio_d1_d2`, `edit_ratio_d2_d3`, `ai_chat_log`, `critique_received` qualitative episode coding. |
| **RQ3 (Longitudinal PAOR)** | How do students' independent baseline (`Draft 1`) and final (`Draft 3`) CER abilities evolve across **3 continuous PAOR Cycles** (`9.1` → `9.2` → `9.3/9.4`) as scaffolding is iteratively refined? | Cross-cycle `paorCycles` SQLite aggregation across `BIO4-91-Q1`, `BIO4-92-Q1`, `BIO4-93-Q1`, `BIO4-94-Q1`. |
| **RQ4 (Data Integrity & SPC Sensitivity)** | To what extent do Statistical Process Control (SPC) quality-control filters (speeding, paste attempts, tab-blur, non-revision, Thai 3-gram Jaccard duplicate clusters $\ge 0.80$) affect observed CER learning gains? | `telemetry_qc` sensitivity analysis comparing **All Sessions** vs. **QC-Clean (Green) Sessions**. |

---

## 3. Conceptual Framework

```mermaid
flowchart TD
    A["50-Min Mini-ADI Biology Inquiry<br/>Physical Worksheet + Data Tables/Graphs"] --> B["Draft 1 (Locked Baseline)<br/>Human-First >= 40 chars · Paste Disabled"]
    B --> C["AI Socratic Coach (Max 2 Turns)<br/>Dialogic Partner · Zero Spoilers<br/>1 Praise + 1-2 Counter-Argument Questions"]
    C --> D["Draft 2 (Hybrid Optional)<br/>Revise into Draft 2 OR Keep Draft 1<br/>Isolates AI Gain Δ1→2"]
    D --> E["Deadlock-Free Anonymous Peer Queue<br/>Rolling FIFO · 15s Fallback · 30s AI Peer-Sim"]
    E --> F["Split-View Draft 3 (Final CER)<br/>Isolates Peer Incremental Gain Δ2→3"]
    F --> G["Paper Sync<br/>Transfer Final CER to Mini-ADI Worksheet"]
    B -.-> QC["Industrial QC (SPC) Telemetry<br/>LCL/UCL · Levenshtein · Jaccard >= 0.80"]
    D -.-> QC
    F -.-> QC
    QC --> OUT["3-Level CAR Outcomes<br/>1. CER Product & Transition Matrix<br/>2. AI vs. Peer Feedback Uptake<br/>3. Longitudinal PAOR Cycle 1→2→3 + IRR"]
```

### Core Theoretical Pillars
1. **CER Scientific Explanation Framework** (McNeill & Krajcik, 2011): Structures biological writing into Claim, Evidence, and Reasoning.
2. **Argument-Driven Inquiry / Mini-ADI** (Sampson, Grooms, & Walker, 2011): Grounds writing in empirical tables/graphs and peer argumentation within a 50-minute Thai high-school period.
3. **Dialogic Teaching & ZPD** (Vygotsky, 1978; Alexander, 2020): Justifies the **No-Spoiler Socratic AI** (max 2 turns) that scaffolds reasoning rather than generating answers.
4. **Student Feedback Literacy & Uptake** (Carless & Boud, 2018; Winstone et al., 2017): Frames the comparison between AI Socratic prompts and Anonymous Peer Critiques.
5. **Kemmis & McTaggart PAOR Spiral** (Plan–Act–Observe–Reflect): Structures iterative pedagogical and prompt refinements across 3 continuous cycles in Unit 9.

---

## 4. Dual-Track Structure: Thai 5-Chapter Thesis vs. Scopus Q1 Manuscript

| Thai CAR Thesis (วิจัยในชั้นเรียน 5 บท) | Scopus Q1 / TCI Tier 1 Section | Key Deliverables & Evidence |
|---|---|---|
| **บทที่ 1 บทนำ** (ความเป็นมา, คำถามวิจัย, วัตถุประสงค์, ขอบเขต, นิยามศัพท์) | **1. Introduction & Theoretical Background** | Gap: Students copy LLM outputs (cognitive offloading) or skip Reasoning in Biology CER; Innovation: Guardrailed Socratic AI + Deadlock-Free Peer Critique + 3-Draft isolation. |
| **บทที่ 2 เอกสารและงานวิจัยที่เกี่ยวข้อง** | **2. Literature Review** | CER in Biology, Mini-ADI, Socratic AI Coaching vs. Generative Writing, Anonymous Peer Critique, Feedback Uptake, Learning Analytics / SPC in classrooms. |
| **บทที่ 3 วิธีดำเนินการวิจัย** | **3. Methodology** | Participants (`ม.4 วช1` & `ม.4 วช2`, $N \approx 57$), 3 PAOR Cycles (Unit 9), Zero-Hardcode App Architecture, OWASP/PDPA safeguards, 3-Level CER Rubric + IOC, 20% IRR ($\kappa \ge 0.80$). |
| **บทที่ 4 ผลการวิเคราะห์ข้อมูล** | **4. Results (3-Level Analysis)** | Level 1 (CER Frequencies, 3×3 Transition Matrix, Friedman/Wilcoxon across D1→D2→D3), Level 2 (Feedback Uptake AI vs. Peer + `peer_human` vs. `ai_peer_sim`), Level 3 (PAOR Cycle 1→2→3 + SPC Sensitivity Check). |
| **บทที่ 5 สรุป อภิปรายผล และข้อเสนอแนะ** | **5. Discussion, Limitations & Implications** | Why AI scaffolds initial Evidence/Claim gaps while Peer Critique reinforces audience clarity; Classroom Action Reflections across Cycles 1–3; Limitations & Future Work. |

---

## 5. Three-Cycle PAOR Schedule & 50-Minute Mini-ADI Lesson Protocol

### Longitudinal PAOR Calendar (Semester 2, Academic Year 2569 — Jan–Feb 2027)

| PAOR Cycle | Unit / Sub-Unit | Config Question ID | Primary Action / Refinement Focus |
|---|---|---|---|
| **Pre-Deploy** | Dev & QA Freeze (Dec 2026) | All JSON validated | IOC review (3–5 experts), pilot load test, Google Sheets webhook verification. |
| **Cycle 1** | `9.1 ระบบนิเวศและการถ่ายทอดพลังงาน` | `BIO4-91-Q1` | Baseline deployment: introduce CER + 3-Draft workflow; observe Step 1–2 pacing and `draft2_action` habits. |
| **Cycle 2** | `9.2 ไบโอม` | `BIO4-92-Q1` | **Reflect & Refine 1:** Tune `counter_argument_focus` and `peer_quick_chips` based on Cycle 1 Reasoning gaps and SPC timing bounds. |
| **Cycle 3** | `9.3 การเปลี่ยนแปลงแทนที่` & `9.4 ประชากร` | `BIO4-93-Q1`, `BIO4-94-Q1` | **Reflect & Refine 2:** Evaluate transfer and autonomy (higher Draft 1 baseline CER level + sustained Level 3 Proficient mastery). |

### 50-Minute Classroom Mini-ADI Pacing
| Minutes | Phase | Medium | Activity & Data Captured |
|---|---|---|---|
| **0–12** | Investigation & Data Table | Physical Paper Worksheet | Students analyze biological scenario, graphs, and tables in small groups. |
| **12–22** | **Step 1: Draft 1 → AI Coach → Draft 2** | Web App (`Step1Coach`) | Independent Draft 1 ($\ge 40$ chars, paste blocked) locked → 1–2 Socratic AI turns → explicit Draft 2 (`revised` or `kept_as_is`). |
| **22–31** | **Step 2: Anonymous Peer Critique** | Web App (`Step2PeerCritique`) | Rolling FIFO queue pulls a peer's Draft 2 (15s fallback); student writes Strength + Gap using Quick Chips. |
| **31–36** | **Step 3: Feedback Synthesis** | Web App (`Step3FeedbackReview`) | Read AI Coach questions + Human Peer critique (or 30s AI Peer-Simulator fallback). |
| **36–45** | **Step 4: Split-View Draft 3** | Web App (`Step4FinalRevision`) | Side-by-side Draft 1/2 + Feedback → write Draft 3 Final CER. |
| **45–50** | **Paper Sync & Wrap-Up** | Paper Worksheet + Teacher iPad | Copy Draft 3 onto physical Mini-ADI sheet (`paper_synced = 1`); teacher reviews Traffic-Light QC on iPad & Google Sheets. |

---

## 6. Three-Level Analytic CER Rubric & IOC Protocol

| Component | Level 1 — Beginning (เริ่มต้น) | Level 2 — Developing (กำลังพัฒนา) | Level 3 — Proficient (ชำนาญ) |
|---|---|---|---|
| **Claim (ข้อกล่าวอ้าง)** | Missing, incorrect, or ambiguous answer to the prompt. | Partially accurate answer or missing secondary part of the prompt (e.g., biome named without Thai region). | Complete, scientifically accurate, and directly answers all parts of the prompt. |
| **Evidence (หลักฐาน)** | No empirical data cited or cites irrelevant/fabricated information. | Cites qualitative observations or partial data from the worksheet without specific figures/details. | Cites accurate, sufficient quantitative/qualitative evidence directly from worksheet tables, graphs, or scenario. |
| **Reasoning (เหตุผลทางชีววิทยา)** | Repeats evidence without biological explanation, or uses flawed logic. | Mentions a biological concept/term but link between Evidence and Claim is incomplete. | Explicitly connects Evidence to Claim using accurate Grade 10 biological mechanisms (e.g., transpiration, 10% rule, biomagnification, pioneer species, density-dependent resistance). |

### IOC (Index of Item-Objective Congruence) Validation Checklist
- Submit `research-config/questions.json` (scenarios, prompts, 3-level CER rubrics, Socratic `counter_argument_focus`, and `peer_quick_chips`) + `prompts/ai_coach_system.txt` to **3–5 experts** (Biology Education professors + Senior Biology teachers).
- Retention threshold: $\text{IOC} = \frac{\sum R}{N} \ge 0.50$ (target $\ge 0.80$).

---

## 7. Statistical & Qualitative Data Analysis Plan

1. **Level 1 — Product Analysis (Quantitative):**
   - Descriptive frequencies & percentages of CER Levels 1–3 across **Draft 1**, **Draft 2**, and **Draft 3** (overall and by C / E / R sub-score).
   - **3×3 Transition Matrices** (`Draft 1 → Draft 2`, `Draft 2 → Draft 3`, and `Draft 1 → Draft 3`) showing exact upward mobility (`L1→L2`, `L1→L3`, `L2→L3`).
   - **Non-parametric Repeated-Measures Inference:** **Friedman Test** across ordinal CER levels (`Draft 1`, `Draft 2`, `Draft 3`), followed by **Wilcoxon Signed-Rank Post-Hoc Tests** with Holm–Bonferroni correction and rank-biserial effect size ($r = Z / \sqrt{N}$) to test whether both AI Socratic Coaching ($\Delta_{1\to2}$) and Peer Critique ($\Delta_{2\to3}$) yield statistically significant gains.
   - **4 Revision Operations** coded on `Draft 1 → Draft 2` and `Draft 2 → Draft 3`: `Adding Evidence`, `Elaborating Reasoning`, `Clarifying/Paraphrasing`, `No Revision` (`edit_ratio < 0.05`).
2. **Level 2 — Episode Analysis (Mixed Methods):**
   - Code **Feedback Uptake** (`Accept-as-is`, `Selective acceptance`, `Modified acceptance`, `Rejection`) comparing AI Coach episodes vs. Human Peer episodes (`peer_human`) and verifying equivalence/differences against the deadlock-prevention `ai_peer_sim` subgroup.
3. **Level 3 — Quality Control (SPC) & Inter-Rater Reliability (IRR):**
   - **SPC Sensitivity Check:** Re-run primary Level 1 metrics excluding Red-flagged sessions (`FLAG_DUP`, `FLAG_PASTE`, `FLAG_NO_REV`) via `mcp-research-analyzer/server.py --report spc` to prove conclusions are robust to speeding or copying.
   - **Inter-Rater Reliability:** Draw a deterministic stratified **20% blind sample** via `sample_irr_coding_set(fraction=0.20, seed=2569)` into Google Sheets `CER_Scoring_Sheet`; two independent raters score C/E/R Levels 1–3; compute **Percent Agreement ($\ge 80\%$)** and **Cohen's Kappa ($\kappa \ge 0.80$)** via `compute_cohens_kappa()`.

---

## 8. Research Ethics, PDPA Thailand & Validity Mitigations

- **PDPA Pseudonymization:** Every student interacts under a room-number code (`S1-01`..`S2-28`). Full names stay strictly offline/local and are **never transmitted** to Gemini API, Google Sheets, or CSV exports.
- **Informed Consent & Assent:** Parent/guardian consent forms + student assent forms prior to Cycle 1; students who opt out of research still receive identical classroom instruction without data inclusion.
- **Algorithmic Guardrails:** Server-side SQLite 2-turn AI limit, `<student_draft>` prompt-injection delimiters, paste-disabled editors, and Read-Only (`?mode=ro`) MCP research analytics guarantee data integrity.

---

## 9. 5-Minute Live Demo Script for Your Professor Meeting

1. **Open Student View (`http://localhost:5173`)**: Show zero-hardcode active prompt (`9.2 ไบโอม`), PDPA anonymous entry (`S1-10`), and paste-blocked **Draft 1**.
2. **Demonstrate Draft 1 Lock → AI Socratic Coach → Draft 2**: Submit Draft 1 → show that Draft 1 locks permanently while AI responds with praise + Socratic counter-arguments (no spoilers, max 2 turns) → revise into **Draft 2** (or show the explicit "Keep Draft 1" button).
3. **Demonstrate Deadlock-Free Peer Queue & Split-View Draft 3**: Show anonymous peer Draft 2 critique with Quick Chips, 30s AI Peer-Simulator safety net, and Split-View **Draft 3** with **Paper Sync** confirmation.
4. **Switch to Teacher iPad Admin (`/#admin`, PIN `2569`)**:
   - Click **"จำลองข้อมูล 3 Cycles (Demo)"** to load realistic 3-cycle data.
   - Open **Tab 1** (Traffic-Light QC + isolated `AI Δ1→2` vs. `Peer Δ2→3` KPIs).
   - Open **Tab 2** (**Draft 1 → Draft 2 → Draft 3 Diff Inspector**, **3×3 Transition Matrix**, **3-PAOR-Cycle Progression Table**, and live **CER 3-Level Rubric Scorer**).
   - Open **Tab 3** (`DUP-01` Thai 3-gram Jaccard $\ge 80\%$ duplicate cluster detection).
   - Open **Tab 5** (**Google Sheets Backend Review** — 1-click Push / Copy TSV / 4-tab `Code.gs` workbook).
