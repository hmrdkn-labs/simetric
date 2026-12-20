CREATE TABLE IF NOT EXISTS machines (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);

CREATE TABLE IF NOT EXISTS samples (
  machine_id INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  cpu_pct REAL NOT NULL,
  cpu_cores INTEGER NOT NULL,
  mem_used INTEGER NOT NULL,
  mem_total INTEGER NOT NULL,
  disk_used INTEGER NOT NULL,
  disk_total INTEGER NOT NULL,
  PRIMARY KEY (machine_id, ts)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS hourly (
  machine_id INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  cpu_pct REAL NOT NULL,
  cpu_cores INTEGER NOT NULL,
  mem_used REAL NOT NULL,
  mem_total REAL NOT NULL,
  disk_used REAL NOT NULL,
  disk_total REAL NOT NULL,
  PRIMARY KEY (machine_id, ts)
) WITHOUT ROWID;
