PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS students (
  student_id TEXT PRIMARY KEY,
  student_code TEXT UNIQUE NOT NULL, -- Pseudonymized ID for LLM & Research (PDPA)
  room TEXT NOT NULL,
  student_no INTEGER NOT NULL,
  display_name TEXT,
  preregistered_at TEXT DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(room, student_no)
);

CREATE TABLE IF NOT EXISTS questions (
  question_id TEXT PRIMARY KEY,
  cycle TEXT NOT NULL,
  sub_unit TEXT NOT NULL,
  is_active INTEGER DEFAULT 0,
  config_json TEXT NOT NULL,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS sessions (
  session_id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL,
  question_id TEXT NOT NULL,
  draft_1 TEXT DEFAULT '',
  draft_1_locked_at TEXT,
  draft_2 TEXT DEFAULT '',
  draft2_action TEXT DEFAULT 'pending', -- 'pending' | 'revised' | 'kept_as_is'
  ai_chat_log TEXT DEFAULT '[]',
  ai_turns INTEGER DEFAULT 0,
  peer_target_session_id TEXT,
  critique_given TEXT,
  critique_received TEXT,
  critique_source TEXT DEFAULT 'pending', -- 'pending' | 'peer_human' | 'ai_peer_sim'
  final_draft TEXT DEFAULT '', -- Draft 3 (Post-Peer Critique Final Revision)
  step_timestamps TEXT DEFAULT '{}',
  current_step INTEGER DEFAULT 1,
  paper_synced INTEGER DEFAULT 0,
  sheets_synced_at TEXT,
  completed_at TEXT,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(student_id, question_id),
  FOREIGN KEY (student_id) REFERENCES students(student_id)
);

CREATE TABLE IF NOT EXISTS peer_queue (
  queue_id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT UNIQUE NOT NULL,
  author_id TEXT NOT NULL,
  question_id TEXT NOT NULL,
  status TEXT DEFAULT 'waiting', -- 'waiting' | 'locked' | 'completed'
  reviewer_id TEXT,
  locked_at INTEGER,
  enqueued_at INTEGER NOT NULL,
  review_count INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS telemetry_qc (
  event_id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT UNIQUE NOT NULL,
  paste_blocked INTEGER DEFAULT 0,
  tab_blur_count INTEGER DEFAULT 0,
  total_blur_sec REAL DEFAULT 0,
  step_durations_json TEXT DEFAULT '{}',
  edit_ratio_d1_d2 REAL DEFAULT 0, -- Isolated AI Coach Gain (Draft 1 -> Draft 2)
  edit_ratio_d2_d3 REAL DEFAULT 0, -- Isolated Peer Critique Gain (Draft 2 -> Draft 3)
  edit_distance_ratio REAL DEFAULT 0, -- Total Gain (Draft 1 -> Draft 3)
  max_similarity_score REAL DEFAULT 0,
  similarity_cluster_id TEXT,
  qc_flags TEXT DEFAULT '[]',
  traffic_light TEXT DEFAULT 'green', -- 'green' | 'yellow' | 'red'
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (session_id) REFERENCES sessions(session_id)
);

CREATE TABLE IF NOT EXISTS cer_scores (
  score_id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  rater_id TEXT NOT NULL DEFAULT 'rater_1', -- 'rater_1' (Teacher) | 'rater_2' (IRR Co-Rater)
  draft_stage TEXT NOT NULL, -- 'draft_1' | 'draft_2' | 'draft_3'
  claim_level INTEGER NOT NULL CHECK (claim_level BETWEEN 1 AND 3),
  evidence_level INTEGER NOT NULL CHECK (evidence_level BETWEEN 1 AND 3),
  reasoning_level INTEGER NOT NULL CHECK (reasoning_level BETWEEN 1 AND 3),
  overall_level INTEGER NOT NULL CHECK (overall_level BETWEEN 1 AND 3),
  notes TEXT DEFAULT '',
  scored_at TEXT DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(session_id, rater_id, draft_stage),
  FOREIGN KEY (session_id) REFERENCES sessions(session_id)
);

CREATE INDEX IF NOT EXISTS idx_sessions_question_step ON sessions(question_id, current_step);
CREATE INDEX IF NOT EXISTS idx_peer_queue_lookup ON peer_queue(question_id, status, enqueued_at);
CREATE INDEX IF NOT EXISTS idx_telemetry_session ON telemetry_qc(session_id);
CREATE INDEX IF NOT EXISTS idx_cer_scores_session ON cer_scores(session_id, rater_id);
