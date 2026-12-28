import { getWorkerEnv, json } from "../../../../../../lib/wan2gp-worker/auth.js";
import { ownedJob } from "../../../../../../lib/wan2gp-worker/jobs.js";
import { getDriveFile } from "../../../../../../lib/wan2gp-worker/google-drive.js";

export const dynamic = "force-dynamic";

export async function POST(request, { params }) {
  try {
    const env = await getWorkerEnv();
    const { id } = await params;
    const owned = await ownedJob(request, env, id);
    if (owned.response) return owned.response;

    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: "Invalid upload completion request." }, 400);
    }

    const fileId = typeof body?.fileId === "string" ? body.fileId : "";
    if (!/^[a-zA-Z0-9_-]{10,200}$/.test(fileId)) {
      return json({ error: "Invalid Google Drive file ID." }, 400);
    }

    const { file } = await getDriveFile(env, fileId);
    if (
      file.appProperties?.wan2gpJobId !== id ||
      file.appProperties?.wan2gpDeviceId !== owned.device.id ||
      file.mimeType !== "video/mp4"
    ) {
      return json({ error: "Uploaded file does not belong to this job." }, 403);
    }

    const size = Number(file.size);
    const declaredSize = Number(body?.size);
    if (
      !Number.isSafeInteger(size) ||
      size <= 0 ||
      !Number.isSafeInteger(declaredSize) ||
      declaredSize <= 0 ||
      size !== declaredSize
    ) {
      return json({ error: "Google Drive video size does not match the upload." }, 409);
    }

    const filename = String(file.name || body.filename || "generated-video.mp4")
      .replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120);

    const saved = await env.DB.prepare(
      "UPDATE worker_jobs SET result_key = ?, result_filename = ?, result_size = ? WHERE id = ? AND device_id = ? AND status = 'claimed' RETURNING id"
    ).bind(fileId, filename, size, id, owned.device.id).first();

    if (!saved) {
      return json({ error: "Job state changed; upload completion rejected." }, 409);
    }
    return json({ uploaded: true, fileId, filename, size });
  } catch (error) {
    console.error("[Wan2GP Drive upload completion]", error?.message || error);
    return json({ error: "Could not verify the uploaded video." }, 500);
  }
}
