import { getWorkerEnv, json } from "../../../../../../lib/wan2gp-worker/auth.js";
import { ownedJob } from "../../../../../../lib/wan2gp-worker/jobs.js";

export const dynamic = "force-dynamic";

export async function POST(request, { params }) {
  try {
    const env = await getWorkerEnv();
    const { id } = await params;
    const owned = await ownedJob(request, env, id);
    if (owned.response) return owned.response;

    const body = await request.json().catch(() => ({}));
    const error = typeof body?.error === "string"
      ? body.error.slice(0, 1000)
      : "Generation failed.";

    await env.DB.prepare(
      "UPDATE worker_jobs SET status = 'failed', error = ?, completed_at = ?, lease_expires_at = NULL WHERE id = ? AND device_id = ? AND status = 'claimed'"
    ).bind(error, Date.now(), id, owned.device.id).run();

    return json({ ok: true });
  } catch (error) {
    console.error("[Wan2GP fail]", error?.message || error);
    return json({ error: "Unable to report job failure." }, 500);
  }
}
