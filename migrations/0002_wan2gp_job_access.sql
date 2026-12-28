-- Secure Studio access and automatic recovery for queued Wan2GP jobs.
-- Keep migration 0001 unchanged.

ALTER TABLE worker_jobs
ADD COLUMN client_token_hash TEXT;

ALTER TABLE worker_jobs
ADD COLUMN expires_at INTEGER;

ALTER TABLE worker_jobs
ADD COLUMN lease_expires_at INTEGER;

CREATE UNIQUE INDEX worker_jobs_client_token_idx
ON worker_jobs(client_token_hash);

CREATE INDEX worker_jobs_expiry_idx
ON worker_jobs(status, expires_at);

CREATE INDEX worker_jobs_lease_idx
ON worker_jobs(status, lease_expires_at);
