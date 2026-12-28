import { bearer, sha256, json } from "./auth.js";

export async function authenticateStudioClient(request, env) {
    const token = bearer(request);
    if (!token || token.length < 32 || token.length > 256) return null;

    const hash = await sha256(token);
    const client = await env.DB.prepare(`
        SELECT id, label FROM studio_clients
        WHERE token_hash = ? AND status = 'active'
    `).bind(hash).first();

    if (!client) return null;

    await env.DB.prepare(
        "UPDATE studio_clients SET last_used_at = ? WHERE id = ?"
    ).bind(Date.now(), client.id).run();

    return client;
}

export async function consumePairingCode(request, env, purpose) {
    const body = await request.json().catch(() => null);
    const code = typeof body?.pairingCode === "string"
        ? body.pairingCode.trim()
        : "";

    if (!/^[a-f0-9]{64}$/i.test(code)) {
        return { response: json({ error: "Invalid or expired pairing code." }, 401) };
    }

    const normalizedCode = code.toLowerCase();
    const hash = await sha256(normalizedCode);
    const now = Date.now();

    const pairing = await env.DB.prepare(`
        UPDATE pairing_codes
        SET used_at = ?
        WHERE code_hash = ?
          AND purpose = ?
          AND used_at IS NULL
          AND expires_at > ?
        RETURNING id, label
    `).bind(now, hash, purpose, now).first();

    if (!pairing) {
        return { response: json({ error: "Invalid, expired, or already-used pairing code." }, 401) };
    }

    return { pairing };
}
