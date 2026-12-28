import { bearer, sha256, json } from "./auth.js";

export async function authenticateClientJob(request, env, id) {
    const token = bearer(request);
    if (!token || token.length < 32 || token.length > 256) {
        return { response: json({ error: "Unauthorized job access." }, 401) };
    }

    const hash = await sha256(token);
    const job = await env.DB.prepare(`
        SELECT id, device_id, status, error, result_key, result_filename,
               result_size, created_at, completed_at, expires_at
        FROM worker_jobs
        WHERE id = ? AND client_token_hash = ?
    `).bind(id, hash).first();

    if (!job) {
        return { response: json({ error: "Job not found." }, 404) };
    }

    if (job.expires_at && job.expires_at <= Date.now()) {
        return { response: json({ error: "This job has expired." }, 410) };
    }

    return { job };
}
