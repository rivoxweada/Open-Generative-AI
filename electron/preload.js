const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('localAI', {
    isElectron: true,

    // ── sd.cpp engine ──────────────────────────────────────────────────────
    getBinaryStatus: () => ipcRenderer.invoke('local-ai:binary-status'),
    downloadBinary: () => ipcRenderer.invoke('local-ai:download-binary'),

    listModels: () => ipcRenderer.invoke('local-ai:list-models'),
    downloadModel: (modelId) => ipcRenderer.invoke('local-ai:download-model', modelId),
    downloadAuxiliary: (auxKey) => ipcRenderer.invoke('local-ai:download-auxiliary', auxKey),
    deleteModel: (modelId) => ipcRenderer.invoke('local-ai:delete-model', modelId),
    cancelDownload: (modelId) => ipcRenderer.invoke('local-ai:cancel-download', modelId),

    generate: (params) => ipcRenderer.invoke('local-ai:generate', params),
    cancelGeneration: () => ipcRenderer.invoke('local-ai:cancel-generation'),

    // ── Wan2GP engine (local folder or remote MCP server) ──────────────────
    wan2gp: {
        getConfig:  () => ipcRenderer.invoke('wan2gp:get-config'),
        setConfig:  (cfg) => ipcRenderer.invoke('wan2gp:set-config', cfg),
        setUrl:     (url) => ipcRenderer.invoke('wan2gp:set-url', url),
        check:      (cfg) => ipcRenderer.invoke('wan2gp:check', cfg),
        pickFolder: () => ipcRenderer.invoke('wan2gp:pick-folder'),
        probe:      (url) => ipcRenderer.invoke('wan2gp:probe', url),
        listModels: () => ipcRenderer.invoke('wan2gp:list-models'),
        generate:   (params) => ipcRenderer.invoke('wan2gp:generate', params),
        cancelGeneration: () => ipcRenderer.invoke('wan2gp:cancel-generation'),
        uploadFile: (payload) => ipcRenderer.invoke('wan2gp:upload-file', payload),
    },

    // ── Main Video Studio cloud-worker connection ───────────────────────
    wan2gpCloud: {
        tokenStatus: () => ipcRenderer.invoke('wan2gp-cloud:token-status'),
        pairStudio: (code) => ipcRenderer.invoke('wan2gp-cloud:pair-studio', code),
        generate: (params) => ipcRenderer.invoke('wan2gp-cloud:generate', params),
    },

    // ── Private cloud-worker credential management ───────────────────────
    wan2gpWorker: {
        getConfig: () => ipcRenderer.invoke('wan2gp-worker:config'),
        setServerUrl: (url) => ipcRenderer.invoke('wan2gp-worker:set-server-url', url),
        pair: (code) => ipcRenderer.invoke('wan2gp-worker:pair', code),
        tokenStatus: () => ipcRenderer.invoke('wan2gp-worker:token-status'),
        saveToken: (token) => ipcRenderer.invoke('wan2gp-worker:save-token', token),
        clearToken: () => ipcRenderer.invoke('wan2gp-worker:clear-token'),
        start: () => ipcRenderer.invoke('wan2gp-worker:start'),
        stop: () => ipcRenderer.invoke('wan2gp-worker:stop'),
        status: () => ipcRenderer.invoke('wan2gp-worker:status'),
        onStatus: (callback) => {
            const listener = (_, data) => callback(data);
            ipcRenderer.on('wan2gp-worker:status', listener);
            return () => ipcRenderer.removeListener('wan2gp-worker:status', listener);
        },
    },

    // Progress events — both engines emit on local-ai:progress
    onProgress: (callback) => {
        const listener = (_, data) => callback(data);
        ipcRenderer.on('local-ai:progress', listener);
        return () => ipcRenderer.removeListener('local-ai:progress', listener);
    },
    onDownloadProgress: (callback) => {
        const listener = (_, data) => callback(data);
        ipcRenderer.on('local-ai:download-progress', listener);
        return () => ipcRenderer.removeListener('local-ai:download-progress', listener);
    },
});
