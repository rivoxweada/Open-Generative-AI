import { getWorkerEnv, json } from "../../../../../../lib/wan2gp-worker/auth.js";
import { ownedJob } from "../../../../../../lib/wan2gp-worker/jobs.js";

export const dynamic = "force-dynamic";

export async function POST(request, { params }) {
  try {
    const env = await getWorkerEnv();
    const { id } = await params;
    const owned = await ownedJob(request, env, id);
    if (owned.response) return owned.response;

    const stored = await env.DB.prepare(
      "SELECT result_key FROM worker_jobs WHERE id = ? AND device_id = ?"
    ).bind(id, owned.device.id).first();

    if (!stored?.result_key) {
      return json({ error: "Upload the generated video before completing the job." }, 409);
    }

    const result = await env.DB.prepare(
      "UPDATE worker_jobs SET status = 'completed', completed_at = ?, lease_expires_at = NULL WHERE id = ? AND device_id = ? AND status = 'claimed' RETURNING id"
    ).bind(Date.now(), id, owned.device.id).first();

    if (!result) return json({ error: "Job state changed; completion rejected." }, 409);
    return json({ ok: true });
  } catch (error) {
    console.error("[Wan2GP complete]", error?.message || error);
    return json({ error: "Job completion failed." }, 500);
  }
}
