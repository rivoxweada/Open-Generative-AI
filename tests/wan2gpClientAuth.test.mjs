import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
    authenticateStudioClient,
    consumePairingCode,
} from '../lib/wan2gp-worker/client-auth.js';

const hash = (value) =>
    createHash('sha256').update(value).digest('hex');

function fakeDB({ firstResult = null } = {}) {
    const calls = [];

    return {
        calls,
        prepare(sql) {
            const call = { sql, values: [] };
            calls.push(call);

            return {
                bind(...values) {
                    call.values = values;
                    return {
                        first: async () => firstResult,
                        run: async () => ({ success: true }),
                    };
                },
            };
        },
    };
}

test('rejects malformed pairing codes without querying D1', async () => {
    const DB = fakeDB();

    const result = await consumePairingCode(
        new Request('https://example.com', {
            method: 'POST',
            body: JSON.stringify({ pairingCode: 'invalid' }),
        }),
        { DB },
        'worker'
    );

    assert.equal(result.response.status, 401);
    assert.equal(DB.calls.length, 0);
});

test('normalizes uppercase pairing codes before hashing', async () => {
    const code = 'ab'.repeat(32);
    const DB = fakeDB({
        firstResult: { id: 'pair-1', label: 'Test laptop' },
    });

    const result = await consumePairingCode(
        new Request('https://example.com', {
            method: 'POST',
            body: JSON.stringify({ pairingCode: code.toUpperCase() }),
        }),
        { DB },
        'worker'
    );

    assert.deepEqual(result.pairing, {
        id: 'pair-1',
        label: 'Test laptop',
    });

    assert.equal(DB.calls.length, 1);
    assert.equal(DB.calls[0].values[1], hash(code));
    assert.equal(DB.calls[0].values[2], 'worker');
    assert.match(DB.calls[0].sql, /used_at IS NULL/);
    assert.match(DB.calls[0].sql, /expires_at > \\?/);
    assert.match(DB.calls[0].sql, /RETURNING id, label/);
});

test('rejects expired or previously consumed pairing codes', async () => {
    const DB = fakeDB();

    const result = await consumePairingCode(
        new Request('https://example.com', {
            method: 'POST',
            body: JSON.stringify({ pairingCode: 'cd'.repeat(32) }),
        }),
        { DB },
        'studio'
    );

    assert.equal(result.response.status, 401);
    assert.equal(DB.calls[0].values[2], 'studio');
});

test('authenticates an active Studio client and updates last-used time', async () => {
    const token = 'studio-token-'.padEnd(48, 'x');
    const DB = fakeDB({
        firstResult: { id: 'studio-1', label: 'Video Studio' },
    });

    const client = await authenticateStudioClient(
        new Request('https://example.com', {
            headers: { authorization: `Bearer ${token}` },
        }),
        { DB }
    );

    assert.deepEqual(client, {
        id: 'studio-1',
        label: 'Video Studio',
    });

    assert.equal(DB.calls.length, 2);
    assert.equal(DB.calls[0].values[0], hash(token));
    assert.match(DB.calls[0].sql, /status = 'active'/);
    assert.equal(DB.calls[1].values[1], 'studio-1');
});

test('rejects missing or too-short Studio credentials without querying D1', async () => {
    for (const authorization of [undefined, 'Bearer short']) {
        const DB = fakeDB();
        const headers = authorization
            ? { authorization }
            : {};

        const client = await authenticateStudioClient(
            new Request('https://example.com', { headers }),
            { DB }
        );

        assert.equal(client, null);
        assert.equal(DB.calls.length, 0);
    }
});
