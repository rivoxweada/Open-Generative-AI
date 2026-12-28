import {
    getWorkerEnv, json, randomToken, sha256
} from "../../../../lib/wan2gp-worker/auth.js";
import { consumePairingCode } from "../../../../lib/wan2gp-worker/client-auth.js";

export const dynamic = "force-dynamic";

export async function POST(request) {
    try {
        const env = await getWorkerEnv();
        const consumed = await consumePairingCode(request, env, "worker");
        if (consumed.response) return consumed.response;

        const token = await randomToken();
        const id = crypto.randomUUID();
        const label = consumed.pairing.label || "Wan2GP laptop";

        await env.DB.prepare(`
            INSERT INTO worker_devices (id, token_hash, label, created_at)
            VALUES (?, ?, ?, ?)
        `).bind(id, await sha256(token), label, Date.now()).run();

        return json({ device: { id, label }, token }, 201);
    } catch (error) {
        console.error("[Wan2GP pairing]", error?.message || error);
        return json({ error: "Pairing failed." }, 500);
    }
}
