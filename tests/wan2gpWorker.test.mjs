import { createRequire } from 'node:module';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { Wan2gpWorker, normalizeBaseUrl } = require('../electron/lib/wan2gpWorker.js');

function response(data, status = 200) {
    return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => data,
        text: async () => '',
    };
}

test('normalizes HTTPS worker URLs', () => {
    assert.equal(
        normalizeBaseUrl('https://example.com/'),
        'https://example.com'
    );
});

test('allows localhost HTTP for development', () => {
    assert.equal(
        normalizeBaseUrl('http://localhost:3000/'),
        'http://localhost:3000'
    );
});

test('rejects insecure remote URLs and embedded credentials', () => {
    assert.throws(() => normalizeBaseUrl('http://example.com'), /HTTPS/);
    assert.throws(() => normalizeBaseUrl('ftp://localhost:3000'), /HTTPS/);
    assert.throws(() => normalizeBaseUrl('file://localhost/tmp'), /HTTPS/);
    assert.throws(() => normalizeBaseUrl('https://user:pass@example.com'), /credentials/);
});

test('claims a job, uploads to private Google Drive, and reports completion', async () => {
    const requests = [];
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wan2gp-worker-test-'));
    const videoPath = path.join(tempDir, 'result.mp4');
    fs.writeFileSync(videoPath, Buffer.from('fake-mp4-data'));
    let claimed = false;
    let worker;

    const uploadUrl = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=test-session';
    const driveFileId = 'drive-file-1234567890';

    const fetchImpl = async (url, options = {}) => {
        requests.push({ url, options });

        if (url.endsWith('/upload-session')) {
            assert.equal(options.method, 'POST');
            assert.deepEqual(JSON.parse(options.body), {
                filename: 'result.mp4',
                size: 13,
                mediaType: 'video/mp4',
            });
            return response({ uploadUrl });
        }

        if (url === uploadUrl) {
            assert.equal(options.method, 'PUT');
            assert.equal(options.headers['content-type'], 'video/mp4');
            assert.equal(options.headers['content-length'], '13');
            assert.equal(typeof options.body.pipe, 'function');
            return response({ id: driveFileId });
        }

        if (url.endsWith('/upload-complete')) {
            assert.equal(options.method, 'POST');
            assert.deepEqual(JSON.parse(options.body), {
                fileId: driveFileId,
                filename: 'result.mp4',
                size: 13,
            });
            return response({
                uploaded: true,
                fileId: driveFileId,
                filename: 'result.mp4',
                size: 13,
            });
        }

        if (url.endsWith('/claim')) {
            if (!claimed) {
                claimed = true;
                return response({ job: { id: 'job-123', payload: { prompt: 'test' } } });
            }
            return response({ job: null });
        }

        return response({ ok: true });
    };

    worker = new Wan2gpWorker({
        fetchImpl,
        pollIntervalMs: 5,
        heartbeatIntervalMs: 10000,
        execute: async (payload) => {
            assert.equal(payload.prompt, 'test');
            return { path: videoPath, filename: 'result.mp4', mediaType: 'video/mp4', size: 13, seed: 7 };
        },
        onStatus: (event) => {
            if (event.state === 'job-completed') {
                setTimeout(() => worker.stop(), 0);
            }
        },
    });

    try {
        await worker.start({
            serverUrl: 'https://example.com',
            token: 'a'.repeat(32),
        });

        await new Promise((resolve) => setTimeout(resolve, 60));
        await worker.stop();

        assert.ok(requests.some((r) => r.url.endsWith('/claim')));

        const sessionIndex = requests.findIndex((r) => r.url.endsWith('/job-123/upload-session'));
        const driveUploadIndex = requests.findIndex((r) => r.url === uploadUrl);
        const confirmIndex = requests.findIndex((r) => r.url.endsWith('/job-123/upload-complete'));
        const completionIndex = requests.findIndex((r) => r.url.endsWith('/job-123/complete'));

        assert.ok(sessionIndex >= 0, 'Google Drive upload session should be requested');
        assert.ok(driveUploadIndex > sessionIndex, 'video must upload after session creation');
        assert.ok(confirmIndex > driveUploadIndex, 'upload must be confirmed after Google Drive accepts it');
        assert.ok(completionIndex > confirmIndex, 'job completion must follow upload confirmation');

        const session = requests[sessionIndex];
        assert.equal(session.options.headers.authorization, `Bearer ${'a'.repeat(32)}`);

        const driveUpload = requests[driveUploadIndex];
        assert.equal(driveUpload.options.headers.authorization, undefined);
        assert.equal(typeof driveUpload.options.body.pipe, 'function');

        const completion = requests[completionIndex];
        assert.deepEqual(JSON.parse(completion.options.body), {
            result: {
                filename: 'result.mp4',
                mediaType: 'video/mp4',
                size: 13,
                seed: 7,
            },
        });
    } finally {
        await worker.stop();
        fs.rmSync(tempDir, { recursive: true, force: true });
    }
});

test('reports execution failures to the cloud', async () => {
    const requests = [];
    let claimed = false;
    let worker;

    const fetchImpl = async (url, options) => {
        requests.push({ url, options });

        if (url.endsWith('/claim')) {
            if (!claimed) {
                claimed = true;
                return response({ job: { id: 'job-fail', payload: {} } });
            }
            return response({ job: null });
        }

        return response({ ok: true });
    };

    worker = new Wan2gpWorker({
        fetchImpl,
        pollIntervalMs: 5,
        execute: async () => {
            throw new Error('simulated failure');
        },
        onStatus: (event) => {
            if (event.state === 'job-failed') {
                setTimeout(() => worker.stop(), 0);
            }
        },
    });

    await worker.start({
        serverUrl: 'https://example.com',
        token: 'b'.repeat(32),
    });

    await new Promise((resolve) => setTimeout(resolve, 40));
    await worker.stop();

    const failure = requests.find((r) => r.url.endsWith('/job-fail/fail'));
    assert.ok(failure, 'failure should be reported');
    assert.deepEqual(JSON.parse(failure.options.body), {
        error: 'simulated failure',
        cancelled: false,
    });
});
