CREATE TABLE IF NOT EXISTS conversations (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  title TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  active_node_id TEXT,
  model TEXT NOT NULL,
  preset_id TEXT,
  context_mode TEXT,
  root_gemini_chat_id TEXT,
  linked_gemini_chat_ids_json TEXT,
  root_ids_json TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0,
  notes_doc_title TEXT,
  deleted_node_ids_json TEXT,
  PRIMARY KEY (user_id, id)
);

CREATE TABLE IF NOT EXISTS chat_nodes (
  user_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  id TEXT NOT NULL,
  parent_id TEXT,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  branch_label TEXT,
  source_quote TEXT,
  is_branch_start INTEGER NOT NULL DEFAULT 0,
  status TEXT,
  model TEXT,
  preset_id TEXT,
  gemini_model_label TEXT,
  error TEXT,
  gemini_chat_id TEXT,
  gemini_chat_url TEXT,
  branch_color TEXT,
  branch_color_scope TEXT,
  token_count INTEGER,
  merge_parent_ids_json TEXT,
  merge_source_node_ids_json TEXT,
  attachments_json TEXT,
  feedback TEXT,
  PRIMARY KEY (user_id, conversation_id, id)
);

CREATE TABLE IF NOT EXISTS note_highlights (
  user_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  quote TEXT NOT NULL,
  anchor_json TEXT,
  color TEXT NOT NULL,
  emoji TEXT NOT NULL,
  title TEXT,
  note TEXT NOT NULL,
  source_branch_label TEXT,
  orphaned INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  PRIMARY KEY (user_id, conversation_id, id)
);

CREATE TABLE IF NOT EXISTS note_blocks (
  user_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  id TEXT NOT NULL,
  position INTEGER NOT NULL,
  type TEXT NOT NULL,
  content TEXT,
  highlight_id TEXT,
  deleted_at INTEGER,
  PRIMARY KEY (user_id, conversation_id, id)
);

CREATE TABLE IF NOT EXISTS conversation_tombstones (
  user_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  deleted_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, conversation_id)
);

CREATE TABLE IF NOT EXISTS user_prefs (
  user_id TEXT PRIMARY KEY,
  prefs_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS media_objects (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  filename TEXT,
  source_url TEXT,
  created_at INTEGER NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS chat_nodes_fts USING fts5(
  content,
  branch_label,
  source_quote,
  content='chat_nodes',
  content_rowid='rowid'
);

CREATE TRIGGER IF NOT EXISTS chat_nodes_ai AFTER INSERT ON chat_nodes BEGIN
  INSERT INTO chat_nodes_fts(rowid, content, branch_label, source_quote)
  VALUES (new.rowid, new.content, new.branch_label, new.source_quote);
END;

CREATE TRIGGER IF NOT EXISTS chat_nodes_ad AFTER DELETE ON chat_nodes BEGIN
  INSERT INTO chat_nodes_fts(chat_nodes_fts, rowid, content, branch_label, source_quote)
  VALUES ('delete', old.rowid, old.content, old.branch_label, old.source_quote);
END;

CREATE TRIGGER IF NOT EXISTS chat_nodes_au AFTER UPDATE ON chat_nodes BEGIN
  INSERT INTO chat_nodes_fts(chat_nodes_fts, rowid, content, branch_label, source_quote)
  VALUES ('delete', old.rowid, old.content, old.branch_label, old.source_quote);
  INSERT INTO chat_nodes_fts(rowid, content, branch_label, source_quote)
  VALUES (new.rowid, new.content, new.branch_label, new.source_quote);
END;

CREATE INDEX IF NOT EXISTS idx_conversations_user_updated ON conversations (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_chat_nodes_user_conv ON chat_nodes (user_id, conversation_id);
CREATE INDEX IF NOT EXISTS idx_note_highlights_user_conv ON note_highlights (user_id, conversation_id);
CREATE INDEX IF NOT EXISTS idx_note_blocks_user_conv_pos ON note_blocks (user_id, conversation_id, position);
CREATE INDEX IF NOT EXISTS idx_media_objects_user_sha256 ON media_objects (user_id, sha256);
