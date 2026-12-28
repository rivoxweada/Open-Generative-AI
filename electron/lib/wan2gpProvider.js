// Wan2GP provider — video (and large image) models from https://github.com/deepbeepmeep/Wan2GP.
// We never bundle Python or weights; the user installs Wan2GP and picks one engine:
//
//   local  — the Wan2GP folder on this machine. Each generation runs
//            `wgp.py --process settings.json --output-dir <run>` (WanGP's headless
//            CLI mode, docs/CLI.md) and we parse its console for progress.
//   remote — WanGP's MCP server on another machine (docs/API.md → "MCP Server"),
//            `wgp.py --mcp --mcp-api-version 1 --mcp-transport streamable-http`.
//
// WanGP's Gradio UI is not an API: its ~700 endpoints are internal UI callbacks
// bound to browser state, so pointing the app at the Gradio port cannot work.

const { ipcMain, app, BrowserWindow, dialog, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { resolveLocalAiPaths } = require('./localInferencePaths');
const { withWan2gpAvailability } = require('./wan2gpModelAvailability');
const { WAN2GP_CATALOG, getModelById, buildWan2gpSettings } = require('./wan2gpCatalog');
const local = require('./wan2gpLocal');
const { createMcpClient, normalizeMcpUrl } = require('./wan2gpMcp');
const { resolveInputPath } = require('./wan2gpInputs');
const { Wan2gpWorker } = require('./wan2gpWorker');

const CONFIG_DIR = path.join(app.getPath('userData'), 'local-ai');
const CONFIG_FILE = path.join(CONFIG_DIR, 'wan2gp.json');
const WORKER_TOKEN_FILE = path.join(CONFIG_DIR, 'wan2gp-worker-token.enc');
const STUDIO_TOKEN_FILE = path.join(CONFIG_DIR, 'wan2gp-studio-token.enc');
const wan2gpWorkerConfigFile = path.join(CONFIG_DIR, 'wan2gp-worker.json');
const { normalizeBaseUrl } = require('./wan2gpWorker');
function readWorkerConfig() {
    try {
        const data = JSON.parse(fs.readFileSync(wan2gpWorkerConfigFile, 'utf8'));
        return { serverUrl: data.serverUrl || '' };
    } catch {
        return { serverUrl: '' };
    }
}
function writeWorkerServerUrl(value) {
    const serverUrl = value ? normalizeBaseUrl(value) : '';
    fs.mkdirSync(CONFIG_DIR, { recursive: true });
    const temporaryPath = `${wan2gpWorkerConfigFile}.tmp`;
    try {
        fs.writeFileSync(temporaryPath, JSON.stringify({ serverUrl }, null, 2), { mode: 0o600 });
        fs.renameSync(temporaryPath, wan2gpWorkerConfigFile);
    } catch (error) {
        try { fs.rmSync(temporaryPath, { force: true }); } catch {}
        throw error;
    }
    return { serverUrl };
}

const workerTokenStore = new (require('./wan2gpWorkerTokenStore').Wan2gpWorkerTokenStore)({
    safeStorage,
    filePath: WORKER_TOKEN_FILE,
});
const studioTokenStore = new (require('./wan2gpWorkerTokenStore').Wan2gpWorkerTokenStore)({
    safeStorage,
    filePath: STUDIO_TOKEN_FILE,
});

const worker = new Wan2gpWorker({
    execute: executeWorkerGeneration,
    onStatus: (status) => {
        for (const win of BrowserWindow.getAllWindows()) {
            if (!win.isDestroyed()) win.webContents.send('wan2gp-worker:status', status);
        }
    },
});

const WORK_DIR = path.join(resolveLocalAiPaths({ userDataPath: app.getPath('userData') }).dataDir, 'wan2gp');
const INPUTS_DIR = path.join(WORK_DIR, 'inputs');
const RUNS_DIR = path.join(WORK_DIR, 'runs');
fs.mkdirSync(CONFIG_DIR, { recursive: true });

const VIDEO_EXTENSIONS = new Set(['.mp4', '.mkv', '.mov', '.webm']);
// Smallest model in the catalog — used for the settings "Check" dry run.
const CHECK_MODEL = getModelById('wan2gp:wan21-t2v-1.3b');

// ─── Config ───────────────────────────────────────────────────────────────────
// { dir, python, url } — a Wan2GP folder takes precedence over a remote URL.
function readConfig() {
    try { return { dir: '', python: '', url: '', ...JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8')) }; }
    catch { return { dir: '', python: '', url: '' }; }
}
function writeConfig(cfg) {
    const next = {
        dir: (cfg.dir || '').trim(),
        python: (cfg.python || '').trim(),
        url: (cfg.url || '').trim().replace(/\/+$/, ''),
    };
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(next, null, 2));
    return next;
}
function engineMode(cfg) {
    if (cfg.dir) return 'local';
    if (cfg.url) return 'remote';
    return null;
}

// ─── Remote (MCP) ─────────────────────────────────────────────────────────────
const mcpClients = new Map();
function mcpClientFor(url) {
    const endpoint = normalizeMcpUrl(url);
    if (!mcpClients.has(endpoint)) mcpClients.set(endpoint, createMcpClient(endpoint));
    return mcpClients.get(endpoint);
}

// Explain the most common misconfiguration: the URL of WanGP's Gradio UI.
async function explainRemoteFailure(url, err) {
    try {
        const res = await fetch(`${url.replace(/\/mcp$/, '')}/config`, { signal: AbortSignal.timeout(4000) });
        if (res.ok && (await res.json()).mode === 'blocks') {
            return 'This is the Wan2GP web UI (Gradio), which has no generation API. Start Wan2GP with '
                + '"python wgp.py --mcp --mcp-api-version 1 --mcp-transport streamable-http --mcp-host 0.0.0.0 --mcp-port 7866" '
                + 'and use http://<host>:7866/mcp — or set a local Wan2GP folder instead.';
        }
    } catch { /* not Gradio either */ }
    return `Wan2GP MCP server not reachable at ${normalizeMcpUrl(url)}: ${err.message}`;
}

async function probeRemote(url) {
    if (!url) return { ok: false, error: 'URL is empty' };
    try {
        const info = await mcpClientFor(url).probe();
        return { ok: true, mode: 'remote', message: `Connected to ${info.server} MCP ${info.version}` };
    } catch (err) {
        mcpClients.delete(normalizeMcpUrl(url));
        return { ok: false, mode: 'remote', error: await explainRemoteFailure(url, err) };
    }
}

// ─── Engine status ────────────────────────────────────────────────────────────
async function engineStatus(cfg = readConfig()) {
    const mode = engineMode(cfg);
    const modelTypes = WAN2GP_CATALOG.map(m => m.modelType);
    if (mode === 'local') {
        const install = local.resolveInstall(cfg);
        const check = local.checkInstall(install);
        if (!check.ok) return { ok: false, mode, error: check.error };
        return { ok: true, mode, modelStatus: local.localModelStatus(install, modelTypes) };
    }
    if (mode === 'remote') {
        const probe = await probeRemote(cfg.url);
        if (!probe.ok) return { ok: false, mode, error: probe.error };
        const client = mcpClientFor(cfg.url);
        const modelStatus = new Map();
        for (const modelType of modelTypes) {
            try { modelStatus.set(modelType, await client.modelAvailability(modelType)); }
            catch { /* leave unknown */ }
        }
        return { ok: true, mode, modelStatus };
    }
    return { ok: false, mode: null, error: 'Wan2GP is not configured — set its folder in Settings → Local Models.' };
}

async function listModels() {
    const engine = await engineStatus();
    return WAN2GP_CATALOG.map(m => withWan2gpAvailability(m, engine));
}

// Settings "Check": validates the folder + python with a `--dry-run`, or probes the MCP server.
// `quick` skips the dry run (it starts Python and imports torch — seconds, not milliseconds).
async function check(cfg) {
    const mode = engineMode(cfg);
    if (mode === 'remote') return probeRemote(cfg.url);
    if (mode !== 'local') return { ok: false, error: 'Set the Wan2GP folder or a server URL first.' };

    const install = local.resolveInstall(cfg);
    const installCheck = local.checkInstall(install);
    if (!installCheck.ok) return { ok: false, mode, error: installCheck.error };
    if (cfg.quick) return { ok: true, mode, message: `Wan2GP folder found · python ${install.python}` };
    const settings = buildWan2gpSettings(CHECK_MODEL, { prompt: 'dry run', aspect_ratio: '16:9', seed: 1 });
    const result = await local.dryRun({ install, settings, runDir: path.join(WORK_DIR, 'check') });
    return result.ok
        ? { ok: true, mode, message: `Wan2GP found · python ${install.python}` }
        : { ok: false, mode, error: result.message };
}

// ─── Inputs ───────────────────────────────────────────────────────────────────
// Start frames are stored locally; local runs pass the path to Wan2GP, remote
// runs upload the file to the MCP server at generation time.
function saveInput({ name, type, bytes }) {
    if (!bytes || !bytes.length) throw new Error('Empty file payload');
    fs.mkdirSync(INPUTS_DIR, { recursive: true });
    const ext = path.extname(name || '') || (type === 'image/jpeg' ? '.jpg' : '.png');
    const filePath = path.join(INPUTS_DIR, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext.toLowerCase()}`);
    fs.writeFileSync(filePath, Buffer.from(bytes));
    return { url: pathToFileURL(filePath).href, path: filePath };
}

function inputPath(image) {
    return resolveInputPath(image, INPUTS_DIR);
}

// ─── Generation ───────────────────────────────────────────────────────────────
let active = null; // { cancel: () => void, cancelled: boolean }

function mediaResult(filePath, seed) {
    const mediaType = VIDEO_EXTENSIONS.has(path.extname(filePath).toLowerCase()) ? 'video' : 'image';
    return { url: pathToFileURL(filePath).href, mediaType, seed, path: filePath };
}

async function generate(params, mainWindow) {
    if (active) throw new Error('A Wan2GP generation is already running.');
    const model = getModelById(params.model);
    if (!model) throw new Error(`Unknown Wan2GP model: ${params.model}`);

    const cfg = readConfig();
    const mode = engineMode(cfg);
    if (!mode) throw new Error('Wan2GP is not configured — set its folder in Settings → Local Models.');

    const send = (data) => mainWindow?.webContents.send('local-ai:progress', data);
    const imagePath = inputPath(params.image);
    const runDir = path.join(RUNS_DIR, `${Date.now()}`);
    fs.mkdirSync(runDir, { recursive: true });
    const run = { cancelled: false, cancel: () => {} };
    active = run;
    send({ status: 'starting', progress: 0 });

    try {
        if (mode === 'local') {
            const install = local.resolveInstall(cfg);
            const installCheck = local.checkInstall(install);
            if (!installCheck.ok) throw new Error(installCheck.error);
            const settings = buildWan2gpSettings(model, params, { imageStart: imagePath });
            const { child, done } = local.runGeneration({ install, settings, runDir, onProgress: send });
            run.cancel = () => local.killTree(child);
            const mediaPath = await done.catch((err) => {
                throw run.cancelled ? new Error('Generation cancelled') : err;
            });
            send({ status: 'done', progress: 1 });
            return mediaResult(mediaPath, settings.seed);
        }

        const client = mcpClientFor(cfg.url);
        const abort = new AbortController();
        let jobId = null;
        run.cancel = () => {
            abort.abort();
            client.cancel(jobId).catch(() => {});
        };
        const imageStart = imagePath
            ? await client.uploadImage({ name: path.basename(imagePath), bytes: fs.readFileSync(imagePath) })
            : undefined;
        const settings = buildWan2gpSettings(model, params, { imageStart });
        const item = await client.generate(settings, {
            onProgress: send,
            onJobId: (id) => { jobId = id; },
            signal: abort.signal,
        });
        const { filename, bytes } = await client.download(item.media_id);
        const mediaPath = path.join(runDir, path.basename(filename || `${item.media_id.replace(/\W/g, '_')}.mp4`));
        fs.writeFileSync(mediaPath, bytes);
        send({ status: 'done', progress: 1 });
        return mediaResult(mediaPath, settings.seed);
    } catch (err) {
        if (run.cancelled) throw new Error('Generation cancelled');
        throw err;
    } finally {
        if (active === run) active = null;
    }
}

function cancelGeneration() {
    if (active) {
        active.cancelled = true;
        active.cancel();
    }
    return { ok: true };
}

// ─── IPC ──────────────────────────────────────────────────────────────────────
function getMainWindow() { return BrowserWindow.getAllWindows()[0] || null; }

function register() {
    ipcMain.handle('wan2gp-worker:config', () => ({
        ...readWorkerConfig(),
        configured: fs.existsSync(WORKER_TOKEN_FILE),
    }));
    ipcMain.handle('wan2gp-worker:set-server-url', (_, url) => ({
        ok: true,
        config: writeWorkerServerUrl(url),
    }));
    ipcMain.handle('wan2gp-worker:pair', async (_, pairingCode) => {
        const code = typeof pairingCode === 'string' ? pairingCode.trim() : '';
        if (!/^[a-f0-9]{64}$/i.test(code)) {
            throw new Error('Enter a valid 10-minute pairing code.');
        }
        const config = readWorkerConfig();
        if (!config.serverUrl) throw new Error('Set the cloud server URL first.');
        if (!safeStorage.isEncryptionAvailable()) {
            throw new Error('Secure credential storage is unavailable on this device.');
        }

        const response = await fetch(`${config.serverUrl}/api/worker/pair`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ pairingCode: code }),
        });
        const data = await response.json().catch(() => null);
        if (!response.ok) {
            throw new Error(data?.error || `Pairing failed (HTTP ${response.status}).`);
        }
        if (typeof data?.token !== 'string' || data.token.length < 32 || data.token.length > 256) {
            throw new Error('Cloud app returned an invalid device credential.');
        }

        workerTokenStore.save(data.token);
        return { ok: true, device: data.device || null, configured: true };
    });

    // Cloud worker credentials are encrypted by Electron's OS-backed safeStorage.
    // Never return the token to the renderer after it has been saved.
    ipcMain.handle('wan2gp-worker:token-status', () => ({
        configured: fs.existsSync(WORKER_TOKEN_FILE),
        encryptionAvailable: safeStorage.isEncryptionAvailable(),
        storageBackend: safeStorage.getSelectedStorageBackend?.() || 'unknown',
    }));
    ipcMain.handle('wan2gp-worker:save-token', (_, token) => {
        workerTokenStore.save(token);
        return { ok: true, configured: true };
    });
    ipcMain.handle('wan2gp-worker:clear-token', async () => {
        if (worker.running) await worker.stop();
        workerTokenStore.clear();
        return { ok: true, configured: false };
    });
    ipcMain.handle('wan2gp-worker:start', async () => {
        const config = readWorkerConfig();
        if (!config.serverUrl) throw new Error('Set the cloud server URL first.');
        const token = workerTokenStore.load();
        if (!token) throw new Error('Save a device token before starting the worker.');
        return worker.start({ serverUrl: config.serverUrl, token });
    });
    ipcMain.handle('wan2gp-worker:stop', () => worker.stop());
    ipcMain.handle('wan2gp-worker:status', () => worker.status());



    // Main Video Studio uses a separate encrypted credential from the worker device.
    ipcMain.handle('wan2gp-cloud:token-status', () => ({
        configured: fs.existsSync(STUDIO_TOKEN_FILE),
        encryptionAvailable: safeStorage.isEncryptionAvailable(),
        storageBackend: safeStorage.getSelectedStorageBackend?.() || 'unknown',
    }));

    ipcMain.handle('wan2gp-cloud:pair-studio', async (_, pairingCode) => {
        const code = typeof pairingCode === 'string' ? pairingCode.trim() : '';
        if (!/^[a-f0-9]{64}$/i.test(code)) {
            throw new Error('Enter a valid 10-minute Studio pairing code.');
        }

        const config = readWorkerConfig();
        if (!config.serverUrl) throw new Error('Set the cloud server URL in Local Models settings first.');

        const response = await fetch(`${config.serverUrl}/api/ai/wan2gp/client/pair`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ pairingCode: code }),
        });
        const data = await response.json().catch(() => null);

        if (!response.ok) {
            throw new Error(data?.error || `Studio pairing failed (HTTP ${response.status}).`);
        }
        if (typeof data?.token !== 'string' || data.token.length < 32 || data.token.length > 256) {
            throw new Error('Cloud app returned an invalid Studio credential.');
        }

        studioTokenStore.save(data.token);
        return { ok: true, configured: true };
    });

    ipcMain.handle('wan2gp-cloud:generate', async (_, params = {}) => {
        const config = readWorkerConfig();
        if (!config.serverUrl) throw new Error('Set the cloud server URL in Local Models settings first.');

        const studioToken = studioTokenStore.load();
        if (!studioToken) throw new Error('Pair Main Video Studio with the cloud service first.');

        const cloudModels = {
            'wan2gp:wan22-t2v': 'wan2gp-wan22-t2v',
            'wan2gp:hunyuan-video': 'wan2gp-hunyuan-video-1-5-t2v',
            'wan2gp:ltx-video': 'wan2gp-ltx2-distilled-t2v',
        };
        const cloudModel = cloudModels[params.model];
        if (!cloudModel) throw new Error('This Wan2GP model is not enabled for cloud-worker generation.');
        if (typeof params.prompt !== 'string' || !params.prompt.trim()) {
            throw new Error('Enter a prompt before generating.');
        }

        const send = (data) => {
            const win = getMainWindow();
            if (win && !win.isDestroyed()) win.webContents.send('local-ai:progress', data);
        };
        send({ status: 'starting', progress: 0, message: 'Submitting cloud job…' });

        const submit = await fetch(`${config.serverUrl}/api/ai/wan2gp`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                authorization: `Bearer ${studioToken}`,
            },
            body: JSON.stringify({
                action: 'generate',
                model: cloudModel,
                prompt: params.prompt.trim(),
                aspect_ratio: params.aspect_ratio || '16:9',
                ...(Number.isFinite(params.seed) ? { seed: params.seed } : {}),
                ...(Number.isFinite(params.steps) ? { steps: params.steps } : {}),
                ...(Number.isFinite(params.video_length) ? { video_length: params.video_length } : {}),
                ...(typeof params.negative_prompt === 'string' ? { negative_prompt: params.negative_prompt } : {}),
            }),
        });

        const job = await submit.json().catch(() => null);
        if (!submit.ok) throw new Error(job?.error || `Cloud job submission failed (HTTP ${submit.status}).`);
        if (!job?.jobId || !job?.statusToken) throw new Error('Cloud app returned an incomplete job response.');

        const statusUrl = `${config.serverUrl}/api/ai/wan2gp/jobs/${encodeURIComponent(job.jobId)}`;
        const deadline = Date.now() + 30 * 60 * 1000;
        let previousStatus = '';

        while (Date.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, 3000));

            const response = await fetch(statusUrl, {
                headers: { authorization: `Bearer ${job.statusToken}` },
            });
            const status = await response.json().catch(() => null);
            if (!response.ok) {
                throw new Error(status?.error || `Cloud status check failed (HTTP ${response.status}).`);
            }

            if (status?.status !== previousStatus) {
                previousStatus = status?.status || '';
                send({
                    status: status?.status === 'completed' ? 'saving' : 'generating',
                    progress: status?.status === 'completed' ? 0.95 : 0.1,
                    message: `Cloud worker: ${status?.status || 'processing'}`,
                });
            }

            if (status?.status === 'failed' || status?.status === 'cancelled') {
                throw new Error(status.error || `Cloud generation ${status.status}.`);
            }

            if (status?.status === 'completed') {
                if (!status.resultUrl) throw new Error('Cloud job completed without a result URL.');

                const resultUrl = new URL(status.resultUrl, config.serverUrl);
                if (resultUrl.origin !== new URL(config.serverUrl).origin) {
                    throw new Error('Cloud result URL did not match the configured server.');
                }

                const resultResponse = await fetch(resultUrl, {
                    headers: { authorization: `Bearer ${job.statusToken}` },
                });
                if (!resultResponse.ok) {
                    throw new Error(`Cloud video download failed (HTTP ${resultResponse.status}).`);
                }

                const contentType = resultResponse.headers.get('content-type') || '';
                if (!contentType.toLowerCase().startsWith('video/')) {
                    throw new Error(`Cloud result is not a video (${contentType || 'unknown content type'}).`);
                }

                const bytes = Buffer.from(await resultResponse.arrayBuffer());
                if (!bytes.length) throw new Error('Cloud video result was empty.');

                const runDir = path.join(RUNS_DIR, `cloud-${Date.now()}`);
                fs.mkdirSync(runDir, { recursive: true });
                const mediaPath = path.join(runDir, 'wan2gp-cloud-result.mp4');
                fs.writeFileSync(mediaPath, bytes);

                send({ status: 'done', progress: 1 });
                return mediaResult(mediaPath, params.seed);
            }
        }

        throw new Error('Cloud generation timed out after 30 minutes.');
    });

    ipcMain.handle('wan2gp:get-config', () => {
        const cfg = readConfig();
        return { ...cfg, mode: engineMode(cfg), defaultPython: cfg.dir ? local.defaultPythonPath(cfg.dir) : '' };
    });
    ipcMain.handle('wan2gp:set-config', (_, cfg) => {
        mcpClients.clear();
        return { ok: true, config: writeConfig({ ...readConfig(), ...cfg }) };
    });
    ipcMain.handle('wan2gp:set-url', (_, url) => {
        mcpClients.clear();
        writeConfig({ ...readConfig(), url });
        return { ok: true };
    });
    ipcMain.handle('wan2gp:check', (_, cfg) => check({ ...readConfig(), ...cfg }));
    ipcMain.handle('wan2gp:probe', (_, url) => probeRemote(url));
    ipcMain.handle('wan2gp:pick-folder', async () => {
        const res = await dialog.showOpenDialog(getMainWindow(), { title: 'Select the Wan2GP folder', properties: ['openDirectory'] });
        return res.canceled ? null : res.filePaths[0];
    });
    ipcMain.handle('wan2gp:list-models', () => listModels());
    ipcMain.handle('wan2gp:generate', (_, params) => generate(params, getMainWindow()));
    ipcMain.handle('wan2gp:cancel-generation', () => cancelGeneration());
    ipcMain.handle('wan2gp:upload-file', (_, payload) => saveInput(payload));

    // Stop the outbound worker and any active Wan2GP process during shutdown.
    app.on('before-quit', () => {
        cancelGeneration();
        worker.stop().catch(() => {});
    });
}

async function executeWorkerGeneration(payload, { signal, onProgress } = {}) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new Error('Invalid worker generation payload.');
    }

    const allowed = new Set([
        'model',
        'prompt',
        'negative_prompt',
        'aspect_ratio',
        'seed',
        'steps',
        'video_length',
    ]);

    for (const key of Object.keys(payload)) {
        if (!allowed.has(key)) {
            throw new Error(`Unsupported worker parameter: ${key}`);
        }
    }

    if (typeof payload.prompt !== 'string' || !payload.prompt.trim()) {
        throw new Error('A non-empty video prompt is required.');
    }

    const model = getModelById(payload.model);
    if (!model || model.type !== 'video') {
        throw new Error('The worker only accepts supported Wan2GP video models.');
    }

    if (model.needsImage) {
        throw new Error('Image-to-video is not enabled for cloud worker jobs yet.');
    }

    if (signal?.aborted) throw new Error('Generation cancelled');
    const onAbort = () => cancelGeneration();
    signal?.addEventListener('abort', onAbort, { once: true });

    let result;
    try {
        result = await generate(payload, {
            webContents: {
                send(channel, data) {
                    if (channel === 'local-ai:progress') onProgress?.(data);
                },
            },
        });
    } finally {
        signal?.removeEventListener('abort', onAbort);
    }

    const stat = fs.statSync(result.path);
    return {
        path: result.path,
        filename: path.basename(result.path),
        mediaType: result.mediaType,
        size: stat.size,
        seed: result.seed,
    };
}

module.exports = { register, WAN2GP_CATALOG, executeWorkerGeneration };
