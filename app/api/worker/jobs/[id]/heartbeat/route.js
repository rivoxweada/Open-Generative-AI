import { getWorkerEnv, json } from "../../../../../../lib/wan2gp-worker/auth.js";
import { ownedJob } from "../../../../../../lib/wan2gp-worker/jobs.js";

export const dynamic = "force-dynamic";

export async function POST(request, { params }) {
  try {
    const env = await getWorkerEnv();
    const { id } = await params;
    const owned = await ownedJob(request, env, id);
    if (owned.response) return owned.response;

    await env.DB.prepare(
      "UPDATE worker_jobs SET heartbeat_at = ?, lease_expires_at = ? WHERE id = ? AND device_id = ? AND status = 'claimed'"
    ).bind(Date.now(), Date.now() + 90_000, id, owned.device.id).run();

    return json({ ok: true });
  } catch (error) {
    console.error("[Wan2GP heartbeat]", error?.message || error);
    return json({ error: "Heartbeat failed." }, 500);
  }
}
