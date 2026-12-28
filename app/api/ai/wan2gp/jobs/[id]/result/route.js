import { getWorkerEnv, json } from "../../../../../../../lib/wan2gp-worker/auth.js";
import { authenticateClientJob } from "../../../../../../../lib/wan2gp-worker/client.js";
import { getDriveFile, DRIVE_API, driveRequest } from "../../../../../../../lib/wan2gp-worker/google-drive.js";

export const dynamic = "force-dynamic";

export async function GET(request, { params }) {
  try {
    const { id } = await params;
    const env = await getWorkerEnv();
    const access = await authenticateClientJob(request, env, id);
    if (access.response) return access.response;

    const { job } = access;
    if (job.status !== "completed" || !job.result_key) {
      return json({ error: "The video is not ready yet." }, 409);
    }

    const { token, file } = await getDriveFile(env, job.result_key);
    if (
      file.appProperties?.wan2gpJobId !== id ||
      file.appProperties?.wan2gpDeviceId !== job.device_id ||
      file.mimeType !== "video/mp4" ||
      !Number.isSafeInteger(Number(file.size)) ||
      Number(file.size) <= 0 ||
      Number(file.size) !== Number(job.result_size)
    ) {
      return json({ error: "Invalid stored video reference." }, 500);
    }

    const response = await driveRequest(
      token,
      `${DRIVE_API}/files/${encodeURIComponent(job.result_key)}?alt=media`
    );
    if (!response.ok || !response.body) {
      console.error("[Wan2GP Drive] Video download failed:", response.status);
      return json({ error: "Generated video is no longer available." }, 404);
    }

    const filename = String(job.result_filename || file.name || "wan2gp-video.mp4")
      .replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120);

    return new Response(response.body, {
      headers: {
        "Content-Type": "video/mp4",
        "Content-Length": String(job.result_size || file.size),
        "Content-Disposition": `inline; filename="${filename}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    console.error("[Wan2GP] Drive result retrieval failed:", error?.message || error);
    return json({ error: "Could not retrieve the generated video." }, 500);
  }
}
