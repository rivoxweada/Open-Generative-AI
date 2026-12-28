import { authenticateDevice, json } from "./auth.js";

export async function ownedJob(request, env, id) {
  const device = await authenticateDevice(request, env);
  if (!device) return { response: json({ error: "Unauthorized worker." }, 401) };

  const job = await env.DB.prepare(
    "SELECT id, status FROM worker_jobs WHERE id = ? AND device_id = ?"
  ).bind(id, device.id).first();

  if (!job) return { response: json({ error: "Job not found." }, 404) };
  if (job.status !== "claimed") {
    return { response: json({ error: "Job is not active." }, 409) };
  }

  return { device, job };
}
