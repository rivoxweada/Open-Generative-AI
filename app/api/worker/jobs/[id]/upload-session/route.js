import { getWorkerEnv, json } from "../../../../../../lib/wan2gp-worker/auth.js";
import { ownedJob } from "../../../../../../lib/wan2gp-worker/jobs.js";
import { googleAccessToken, driveRequest, DRIVE_API } from "../../../../../../lib/wan2gp-worker/google-drive.js";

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
      return json({ error: "Invalid upload-session request." }, 400);
    }

    const size = Number(body?.size);
    const filename = String(body?.filename || "generated-video.mp4")
      .replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120);

    if (!Number.isSafeInteger(size) || size <= 0 || size > 5_497_558_138_880) {
      return json({ error: "Invalid video size; maximum is 5 TB." }, 413);
    }

    const metadata = {
      name: filename,
      mimeType: "video/mp4",
      appProperties: {
        wan2gpJobId: id,
        wan2gpDeviceId: owned.device.id,
      },
    };
    if (env.GOOGLE_DRIVE_FOLDER_ID) {
      metadata.parents = [env.GOOGLE_DRIVE_FOLDER_ID];
    }

    const token = await googleAccessToken(env);
    const response = await driveRequest(
      token,
      `https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,mimeType,size,appProperties`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json; charset=UTF-8",
          "x-upload-content-type": "video/mp4",
          "x-upload-content-length": String(size),
        },
        body: JSON.stringify(metadata),
      }
    );

    const uploadUrl = response.headers.get("location");
    if (!response.ok || !uploadUrl) {
      console.error("[Wan2GP Drive] Session creation failed:", response.status);
      return json({ error: "Could not create a Google Drive upload session." }, 502);
    }

    const parsed = new URL(uploadUrl);
    if (
      parsed.protocol !== "https:" ||
      parsed.hostname !== "www.googleapis.com" ||
      parsed.pathname !== "/upload/drive/v3/files" ||
      parsed.searchParams.get("uploadType") !== "resumable"
    ) {
      return json({ error: "Google returned an invalid upload session." }, 502);
    }

    return json({ uploadUrl, filename, size });
  } catch (error) {
    console.error("[Wan2GP Drive session]", error?.message || error);
    return json({ error: "Could not prepare the video upload." }, 500);
  }
}
