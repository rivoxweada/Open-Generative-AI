'use strict';

const fs = require('node:fs');
const path = require('node:path');

class Wan2gpWorkerTokenStore {
    constructor({ safeStorage, filePath, fsImpl = fs }) {
        if (!safeStorage) throw new Error('Electron safeStorage is required.');
        if (!filePath) throw new Error('A token storage path is required.');
        this.safeStorage = safeStorage;
        this.filePath = filePath;
        this.fs = fsImpl;
    }

    assertSecureStorage() {
        if (!this.safeStorage.isEncryptionAvailable()) {
            throw new Error('OS-backed encryption is unavailable. Worker credentials were not saved.');
        }

        const backend = this.safeStorage.getSelectedStorageBackend?.();
        if (backend === 'basic_text') {
            throw new Error('The OS keyring is unavailable. Configure a secure desktop keyring before saving worker credentials.');
        }
    }

    save(token) {
        if (typeof token !== 'string' || token.length < 16) {
            throw new Error('Invalid worker device token.');
        }

        this.assertSecureStorage();

        const encrypted = this.safeStorage.encryptString(token);
        this.fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
        const temporaryPath = `${this.filePath}.tmp`;

        try {
            this.fs.writeFileSync(temporaryPath, encrypted, { mode: 0o600 });
            this.fs.renameSync(temporaryPath, this.filePath);
        } catch (error) {
            try { this.fs.rmSync(temporaryPath, { force: true }); } catch {}
            throw error;
        }

        return { saved: true };
    }

    load() {
        if (!this.fs.existsSync(this.filePath)) return null;

        this.assertSecureStorage();
        const encrypted = this.fs.readFileSync(this.filePath);
        const token = this.safeStorage.decryptString(encrypted);

        if (typeof token !== 'string' || token.length < 16) {
            throw new Error('Stored worker credential is invalid.');
        }

        return token;
    }

    clear() {
        this.fs.rmSync(this.filePath, { force: true });
        return { cleared: true };
    }
}

module.exports = { Wan2gpWorkerTokenStore };
