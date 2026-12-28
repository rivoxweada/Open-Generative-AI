import { getWorkerEnv, json, randomToken, sha256 } from "../../../../lib/wan2gp-worker/auth.js";
import { authenticateStudioClient } from "../../../../lib/wan2gp-worker/client-auth.js";

export const dynamic = "force-dynamic";

const MODELS = Object.freeze({
    "wan2gp-wan22-t2v": "wan2gp:wan22-t2v",
    "wan2gp-hunyuan-video-1-5-t2v": "wan2gp:hunyuan-video",
    "wan2gp-ltx2-distilled-t2v": "wan2gp:ltx-video",
});

const RATIOS = ["16:9", "9:16", "1:1", "4:3", "3:4"];

function safeEqual(a, b) {
    if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
}

export async function POST(request) {
    try {
        const env = await getWorkerEnv();
        const client = await authenticateStudioClient(request, env);
        if (!client) {
            return json({ error: "Studio is not paired. Pair this Studio installation first." }, 401);
        }

        const length = Number(request.headers.get("content-length") || 0);
        if (length > 32 * 1024) return json({ error: "Request is too large." }, 413);

        let body;
        try {
            body = await request.json();
        } catch {
            return json({ error: "Invalid JSON request." }, 400);
        }

        if (body?.action !== "generate") return json({ error: "Unsupported action." }, 400);

        const model = MODELS[body.model];
        if (!model) return json({ error: "This Wan2GP model is not enabled." }, 400);

        const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
        if (!prompt || prompt.length > 2000) {
            return json({ error: "Prompt must contain 1–2000 characters." }, 400);
        }

        const aspect_ratio = RATIOS.includes(body.aspect_ratio) ? body.aspect_ratio : "16:9";
        const payload = { model, prompt, aspect_ratio };

        if (typeof body.negative_prompt === "string" && body.negative_prompt.trim()) {
            payload.negative_prompt = body.negative_prompt.trim().slice(0, 1000);
        }
        if (Number.isInteger(body.seed) && body.seed >= 0 && body.seed <= 2147483647) {
            payload.seed = body.seed;
        }
        if (Number.isInteger(body.steps) && body.steps >= 1 && body.steps <= 100) {
            payload.steps = body.steps;
        }
        if (Number.isInteger(body.video_length) && body.video_length >= 1 && body.video_length <= 1000) {
            payload.video_length = body.video_length;
        }

        const id = crypto.randomUUID();
        const token = await randomToken();
        const now = Date.now();
        const expiresAt = now + 24 * 60 * 60 * 1000;

        await env.DB.prepare(`
            INSERT INTO worker_jobs
                (id, status, payload, client_token_hash, created_at, expires_at)
            VALUES (?, 'queued', ?, ?, ?, ?)
        `).bind(id, JSON.stringify(payload), await sha256(token), now, expiresAt).run();

        return json({
            job: { id, status: "queued", createdAt: now, expiresAt },
            statusToken: token,
        }, 202);
    } catch (error) {
        console.error("[Wan2GP] Queue submission failed:", error?.message || error);
        return json({ error: "Could not submit the Wan2GP job." }, 500);
    }
}
