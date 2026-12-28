'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * Outbound-only Wan2GP laptop worker.
 *
 * The worker makes requests to the hosted website. It never opens a listener
 * or exposes the laptop's Wan2GP MCP server to the internet.
 *
 * Cloud protocol expected:
 *   POST /api/worker/jobs/claim
 *   POST /api/worker/jobs/:id/heartbeat
 *   POST /api/worker/jobs/:id/complete
 *   POST /api/worker/jobs/:id/fail
 *
 * The hosted app must provide claim, heartbeat, upload, complete, and fail
 * endpoints. Public job submission/status/download endpoints are separate.
 */

function normalizeBaseUrl(value) {
    const url = new URL(String(value || '').trim());
    const isLocalHttp = url.protocol === 'http:' &&
        (url.hostname === 'localhost' || url.hostname === '127.0.0.1');

    if (url.protocol !== 'https:' && !isLocalHttp) {
        throw new Error('Worker server URL must use HTTPS, except for HTTP localhost development.');
    }
    if (url.username || url.password) {
        throw new Error('Do not embed credentials in the worker server URL.');
    }
    url.pathname = url.pathname.replace(/\/+$/, '');
    url.search = '';
    url.hash = '';
    return url.toString().replace(/\/$/, '');
}

class Wan2gpWorker {
    constructor({
        fetchImpl = globalThis.fetch,
        execute,
        onStatus = () => {},
        pollIntervalMs = 5000,
        heartbeatIntervalMs = 15000,
    } = {}) {
        if (typeof fetchImpl !== 'function') throw new Error('A fetch implementation is required.');
        if (typeof execute !== 'function') throw new Error('A job executor is required.');
        this.fetch = fetchImpl;
        this.execute = execute;
        this.onStatus = onStatus;
        this.pollIntervalMs = pollIntervalMs;
        this.heartbeatIntervalMs = heartbeatIntervalMs;
        this.running = false;
        this.stopped = true;
        this.activeJobId = null;
        this.controller = null;
        this.config = null;
        this.loopPromise = null;
    }

    status() {
        return {
            running: this.running,
            activeJobId: this.activeJobId,
            serverUrl: this.config?.serverUrl || null,
        };
    }

    emit(state, extra = {}) {
        try {
            this.onStatus({ state, ...this.status(), ...extra });
        } catch {
            // UI status listeners must not stop the worker.
        }
    }

    async request(path, { token, body, signal } = {}) {
        const response = await this.fetch(`${this.config.serverUrl}${path}`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                authorization: `Bearer ${token || this.config.token}`,
            },
            body: body === undefined ? undefined : JSON.stringify(body),
            signal,
        });

        if (!response.ok) {
            const detail = await response.text().catch(() => '');
            const error = new Error(`Worker server returned HTTP ${response.status}${detail ? `: ${detail.slice(0, 300)}` : ''}`);
            error.status = response.status;
            throw error;
        }

        if (response.status === 204) return null;
        return response.json();
    }

    async uploadResult(jobId, result, signal) {
        if (!result || typeof result.path !== 'string' || !path.isAbsolute(result.path)) {
            throw new Error('Worker returned an invalid video file path.');
        }

        const stat = fs.statSync(result.path);
        if (!stat.isFile() || stat.size <= 0) {
            throw new Error('Generated video file is missing or empty.');
        }

        const filename = path.basename(result.path).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
        const session = await this.request(
            `/api/worker/jobs/${encodeURIComponent(jobId)}/upload-session`,
            { body: { filename, size: stat.size, mediaType: 'video/mp4' }, signal }
        );

        let uploadUrl;
        try {
            uploadUrl = new URL(session?.uploadUrl);
        } catch {
            throw new Error('Cloud returned an invalid Google Drive upload session.');
        }

        if (
            uploadUrl.protocol !== 'https:' ||
            uploadUrl.hostname !== 'www.googleapis.com' ||
            uploadUrl.pathname !== '/upload/drive/v3/files' ||
            uploadUrl.searchParams.get('uploadType') !== 'resumable'
        ) {
            throw new Error('Cloud returned an untrusted Google Drive upload session.');
        }

        const response = await this.fetch(uploadUrl.toString(), {
            method: 'PUT',
            headers: {
                'content-type': 'video/mp4',
                'content-length': String(stat.size),
            },
            body: fs.createReadStream(result.path),
            duplex: 'half',
            signal,
        });

        if (!response.ok) {
            const detail = await response.text().catch(() => '');
            throw new Error(`Google Drive upload failed with HTTP ${response.status}${detail ? `: ${detail.slice(0, 300)}` : ''}`);
        }

        const uploadedFile = await response.json().catch(() => null);
        if (!uploadedFile || typeof uploadedFile.id !== 'string') {
            throw new Error('Google Drive did not return the uploaded file ID.');
        }

        return this.request(
            `/api/worker/jobs/${encodeURIComponent(jobId)}/upload-complete`,
            {
                body: { fileId: uploadedFile.id, filename, size: stat.size },
                signal,
            }
        );
    }

    async start({ serverUrl, token }) {
        if (this.running) return this.status();
        const normalized = normalizeBaseUrl(serverUrl);
        if (!token || typeof token !== 'string' || token.length < 16) {
            throw new Error('A valid device token is required.');
        }

        this.config = { serverUrl: normalized, token };
        this.stopped = false;
        this.running = true;
        this.emit('connecting');

        this.loopPromise = this.runLoop();
        return this.status();
    }

    async stop() {
        this.stopped = true;
        this.running = false;
        this.controller?.abort();
        this.emit('stopping');
        if (this.loopPromise) await this.loopPromise.catch(() => {});
        this.activeJobId = null;
        this.emit('stopped');
        return this.status();
    }

    async sleep(ms) {
        await new Promise((resolve) => {
            const timer = setTimeout(resolve, ms);
            this.controller?.signal.addEventListener('abort', () => {
                clearTimeout(timer);
                resolve();
            }, { once: true });
        });
    }

    async runLoop() {
        this.controller = new AbortController();
        const signal = this.controller.signal;

        while (!this.stopped) {
            try {
                this.emit('polling');
                const claim = await this.request('/api/worker/jobs/claim', {
                    body: { worker: 'wan2gp', capabilities: ['video'] },
                    signal,
                });

                if (this.stopped) break;
                if (!claim || !claim.job || !claim.job.id) {
                    await this.sleep(this.pollIntervalMs);
                    continue;
                }

                await this.processJob(claim.job, signal);
            } catch (error) {
                if (this.stopped || error.name === 'AbortError') break;
                this.emit('connection-error', { error: error.message });
                await this.sleep(this.pollIntervalMs);
            }
        }

        this.running = false;
        this.controller = null;
    }

    async processJob(job, signal) {
        const jobId = String(job.id);
        this.activeJobId = jobId;
        this.emit('job-started', { jobId });

        let heartbeatTimer;
        let heartbeatBusy = false;

        const heartbeat = async () => {
            if (heartbeatBusy || this.stopped) return;
            heartbeatBusy = true;
            try {
                await this.request(`/api/worker/jobs/${encodeURIComponent(jobId)}/heartbeat`, {
                    body: { worker: 'wan2gp' },
                    signal,
                });
            } finally {
                heartbeatBusy = false;
            }
        };

        heartbeatTimer = setInterval(() => {
            heartbeat().catch((error) => this.emit('heartbeat-error', {
                jobId,
                error: error.message,
            }));
        }, this.heartbeatIntervalMs);

        try {
            const result = await this.execute(job.payload, {
                jobId,
                signal,
                onProgress: (progress) => this.emit('job-progress', { jobId, progress }),
            });

            if (this.stopped) return;

            const uploaded = await this.uploadResult(jobId, result, signal);

            await this.request(`/api/worker/jobs/${encodeURIComponent(jobId)}/complete`, {
                body: {
                    result: {
                        filename: uploaded.filename,
                        mediaType: 'video/mp4',
                        size: uploaded.size,
                        seed: result.seed,
                    },
                },
                signal,
            });
            this.emit('job-completed', { jobId });
        } catch (error) {
            // Stop aborts the generation and the normal network signal. Report
            // the claimed job with a fresh request so it is not stranded.
            await this.request(`/api/worker/jobs/${encodeURIComponent(jobId)}/fail`, {
                body: {
                    error: String(error.message || error).slice(0, 1000),
                    cancelled: this.stopped || signal?.aborted || error.message === 'Generation cancelled',
                },
                signal: this.stopped || signal?.aborted ? undefined : signal,
            }).catch((reportError) => {
                this.emit('report-error', { jobId, error: reportError.message });
            });
            this.emit('job-failed', { jobId, error: error.message });
        } finally {
            clearInterval(heartbeatTimer);
            this.activeJobId = null;
        }
    }
}

module.exports = { Wan2gpWorker, normalizeBaseUrl };
