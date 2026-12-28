-- One-time activation codes for laptop pairing and Studio registration.
CREATE TABLE pairing_codes (
    id TEXT PRIMARY KEY,
    code_hash TEXT NOT NULL UNIQUE,
    purpose TEXT NOT NULL
        CHECK (purpose IN ('worker', 'studio')),
    label TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    used_at INTEGER
);

CREATE INDEX pairing_codes_expiry_idx
    ON pairing_codes(expires_at, used_at);

-- Independently revocable credentials for Studio clients.
CREATE TABLE studio_clients (
    id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    label TEXT NOT NULL DEFAULT 'Video Studio',
    status TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'revoked')),
    created_at INTEGER NOT NULL,
    last_used_at INTEGER
);

CREATE INDEX studio_clients_status_idx
    ON studio_clients(status, created_at);
