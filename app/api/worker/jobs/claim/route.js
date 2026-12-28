import { authenticateDevice, getWorkerEnv, json } from "../../../../../lib/wan2gp-worker/auth.js";

export const dynamic = "force-dynamic";

export async function POST(request) {
    try {
        const env = await getWorkerEnv();
        const device = await authenticateDevice(request, env);
        if (!device) return json({ error: "Unauthorized worker." }, 401);

        const now = Date.now();

        // Expire old work and release claims whose worker stopped heartbeating.
        await env.DB.prepare(`
            UPDATE worker_jobs
            SET status = 'failed', error = 'Job expired.', completed_at = ?
            WHERE status IN ('queued', 'claimed')
              AND expires_at IS NOT NULL AND expires_at <= ?
        `).bind(now, now).run();

        await env.DB.prepare(`
            UPDATE worker_jobs
            SET status = 'queued', device_id = NULL,
                claimed_at = NULL, heartbeat_at = NULL, lease_expires_at = NULL
            WHERE status = 'claimed'
              AND (lease_expires_at IS NULL OR lease_expires_at <= ?)
              AND (expires_at IS NULL OR expires_at > ?)
        `).bind(now, now).run();

        const result = await env.DB.prepare(`
            UPDATE worker_jobs
            SET status = 'claimed', device_id = ?,
                claimed_at = ?, heartbeat_at = ?, lease_expires_at = ?
            WHERE id = (
                SELECT id FROM worker_jobs
                WHERE status = 'queued'
                  AND (expires_at IS NULL OR expires_at > ?)
                ORDER BY created_at ASC LIMIT 1
            )
            AND status = 'queued'
            RETURNING id, payload, created_at
        `).bind(device.id, now, now, now + 90_000, now).first();

        if (!result) return json({ job: null });

        let payload;
        try {
            payload = JSON.parse(result.payload);
        } catch {
            await env.DB.prepare(`
                UPDATE worker_jobs SET status = 'failed',
                    error = ?, completed_at = ?
                WHERE id = ? AND device_id = ?
            `).bind("Stored job payload is invalid.", Date.now(), result.id, device.id).run();
            return json({ error: "Invalid queued job payload." }, 500);
        }

        return json({ job: { id: result.id, payload, createdAt: result.created_at } });
    } catch (error) {
        console.error("[Wan2GP Worker] Claim failed:", error?.message || error);
        return json({ error: "Could not claim a worker job." }, 500);
    }
}
