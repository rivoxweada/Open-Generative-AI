import { createRequire } from 'node:module';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { Wan2gpWorkerTokenStore } = require('../electron/lib/wan2gpWorkerTokenStore.js');

function fixture(options = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wan2gp-token-'));
    const filePath = path.join(dir, 'worker-token.enc');
    const safeStorage = {
        isEncryptionAvailable: () => options.available !== false,
        getSelectedStorageBackend: () => options.backend || 'test-keyring',
        encryptString: (value) => Buffer.from(`encrypted:${value}`),
        decryptString: (value) => {
            const text = value.toString();
            if (!text.startsWith('encrypted:')) throw new Error('Invalid ciphertext');
            return text.slice('encrypted:'.length);
        },
    };

    return {
        dir,
        filePath,
        store: new Wan2gpWorkerTokenStore({ safeStorage, filePath }),
    };
}

test('stores and retrieves an encrypted device token', () => {
    const f = fixture();
    try {
        const token = 'device-token-123456789';
        f.store.save(token);

        const raw = fs.readFileSync(f.filePath, 'utf8');
        assert.notEqual(raw, token);
        assert.equal(f.store.load(), token);
    } finally {
        fs.rmSync(f.dir, { recursive: true, force: true });
    }
});

test('returns null when no token exists', () => {
    const f = fixture();
    try {
        assert.equal(f.store.load(), null);
    } finally {
        fs.rmSync(f.dir, { recursive: true, force: true });
    }
});

test('rejects weak tokens', () => {
    const f = fixture();
    try {
        assert.throws(() => f.store.save('short'), /Invalid worker device token/);
    } finally {
        fs.rmSync(f.dir, { recursive: true, force: true });
    }
});

test('refuses to save when encryption is unavailable', () => {
    const f = fixture({ available: false });
    try {
        assert.throws(() => f.store.save('device-token-123456789'), /encryption is unavailable/);
    } finally {
        fs.rmSync(f.dir, { recursive: true, force: true });
    }
});

test('refuses the insecure basic_text backend', () => {
    const f = fixture({ backend: 'basic_text' });
    try {
        assert.throws(() => f.store.save('device-token-123456789'), /OS keyring is unavailable/);
    } finally {
        fs.rmSync(f.dir, { recursive: true, force: true });
    }
});

test('clears the stored credential', () => {
    const f = fixture();
    try {
        f.store.save('device-token-123456789');
        f.store.clear();
        assert.equal(f.store.load(), null);
    } finally {
        fs.rmSync(f.dir, { recursive: true, force: true });
    }
});
