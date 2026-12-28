PRAGMA foreign_keys = ON;

CREATE TABLE worker_devices (
    id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    label TEXT NOT NULL DEFAULT 'Wan2GP laptop',
    status TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'revoked')),
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER
);

CREATE TABLE worker_jobs (
    id TEXT PRIMARY KEY,
    device_id TEXT REFERENCES worker_devices(id),
    status TEXT NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'claimed', 'completed', 'failed', 'cancelled')),
    payload TEXT NOT NULL,
    result_key TEXT,
    result_filename TEXT,
    result_size INTEGER,
    error TEXT,
    created_at INTEGER NOT NULL,
    claimed_at INTEGER,
    heartbeat_at INTEGER,
    completed_at INTEGER
);

CREATE INDEX worker_jobs_queue_idx
    ON worker_jobs(status, created_at);

CREATE INDEX worker_jobs_device_idx
    ON worker_jobs(device_id, status);
