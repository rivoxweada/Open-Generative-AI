import { NextResponse } from "next/server";

export const runtime = "nodejs";

const FAL_ENDPOINT = "https://queue.fal.run/fal-ai/vidu/q3/text-to-video";
const FAL_ORIGIN = "https://queue.fal.run";
const FAL_REQUEST_PREFIX = "/fal-ai/vidu/requests/";

function validQueueUrls(requestId, statusValue, responseValue) {
  if (
    typeof requestId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId)
  ) return false;

  try {
    const statusUrl = new URL(statusValue);
    const responseUrl = new URL(responseValue);
    const requestPath = `${FAL_REQUEST_PREFIX}${requestId}`;

    const safeUrl = (url) =>
      url.origin === FAL_ORIGIN &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash;

    return (
      safeUrl(statusUrl) &&
      safeUrl(responseUrl) &&
      statusUrl.pathname === `${requestPath}/status` &&
      responseUrl.pathname === requestPath
    );
  } catch {
    return false;
  }
}

function jsonError(message, status) {
  return NextResponse.json({ error: message }, { status });
}

async function falFetch(url, key, options = {}) {
  return fetch(url, {
    ...options,
    headers: {
      Authorization: `Key ${key}`,
      ...(options.headers || {}),
    },
    cache: "no-store",
    signal: AbortSignal.timeout(120000),
  });
}

export async function POST(request) {
  try {
    const key = process.env.FAL_KEY;
    if (!key) {
      return jsonError("FAL video generation is not configured on the server. Add the FAL_KEY secret.", 503);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return jsonError("Invalid JSON request.", 400);
    }

    if (body.action === "submit") {
      const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
      if (!prompt || prompt.length > 2000) {
        return jsonError("Prompt must contain between 1 and 2000 characters.", 400);
      }

      const allowedRatios = ["16:9", "9:16", "4:3", "3:4", "1:1"];
      const allowedResolutions = ["360p", "540p", "720p", "1080p"];
      const duration = Number(body.duration ?? 5);

      if (!Number.isInteger(duration) || duration < 1 || duration > 16) {
        return jsonError("Duration must be a whole number from 1 to 16 seconds.", 400);
      }

      const payload = {
        prompt,
        duration,
        aspect_ratio: allowedRatios.includes(body.aspect_ratio) ? body.aspect_ratio : "16:9",
        resolution: allowedResolutions.includes(body.resolution) ? body.resolution : "720p",
        audio: typeof body.generate_audio === "boolean" ? body.generate_audio : true,
        enable_safety_checker: true,
      };

      const upstream = await falFetch(FAL_ENDPOINT, key, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const data = await upstream.json().catch(() => ({}));
      if (!upstream.ok) {
        console.error("[FAL Video] Submission rejected:", upstream.status, data?.detail || data?.message || "Upstream error");
        return jsonError("FAL could not accept the video request. Check server logs and provider configuration.", 502);
      }

      if (
        !validQueueUrls(data.request_id, data.status_url, data.response_url)
      ) {
        console.error("[FAL Video] Invalid queue submission response.");
        return jsonError("FAL returned an invalid queue response.", 502);
      }

      return NextResponse.json({
        request_id: data.request_id,
        status_url: data.status_url,
        response_url: data.response_url,
        status: "IN_QUEUE",
      });
    }

    if (body.action === "status") {
      if (!validQueueUrls(body.request_id, body.status_url, body.response_url)) {
        return jsonError("Invalid FAL request ID or queue URLs.", 400);
      }

      const statusResponse = await falFetch(body.status_url, key);
      const statusData = await statusResponse.json().catch(() => ({}));

      if (!statusResponse.ok) {
        console.error("[FAL Video] Status request failed:", statusResponse.status);
        return jsonError("Unable to retrieve FAL job status.", 502);
      }

      if (statusData.request_id !== body.request_id) {
        return jsonError("FAL returned a mismatched request ID.", 502);
      }

      if (typeof statusData.error === "string" && statusData.error.trim()) {
        console.error("[FAL Video] Generation failed:", statusData.error_type || "Provider error");
        return jsonError("FAL video generation failed. Try another prompt or request.", 502);
      }

      const status = statusData.status;
      if (status === "IN_QUEUE" || status === "IN_PROGRESS") {
        return NextResponse.json({ status });
      }

      if (status === "FAILED") {
        console.error("[FAL Video] Generation failed:", statusData.error || "Unknown provider error");
        return jsonError("FAL video generation failed. Try another prompt or request.", 502);
      }

      if (status !== "COMPLETED") {
        return jsonError("FAL returned an unrecognized job status.", 502);
      }

      const resultResponse = await falFetch(body.response_url, key);
      const resultData = await resultResponse.json().catch(() => ({}));

      if (!resultResponse.ok) {
        console.error("[FAL Video] Result retrieval failed:", resultData?.error_type || resultData?.type || "Provider error");
        return jsonError("FAL could not return the completed video. The generation may have failed.", 502);
      }

      if (resultData?.error || resultData?.detail) {
        console.error("[FAL Video] Result contains an error:", resultData?.error_type || resultData?.type || "Provider error");
        return jsonError("FAL video generation failed. Try another prompt or request.", 502);
      }

      const videoUrl = resultData?.video?.url || resultData?.data?.video?.url;
      if (typeof videoUrl !== "string" || !videoUrl.startsWith("https://")) {
        console.error("[FAL Video] Completed result did not contain a usable video URL.");
        return jsonError("FAL completed the job but returned no usable video URL.", 502);
      }

      return NextResponse.json({ status: "COMPLETED", url: videoUrl });
    }

    return jsonError("Unsupported FAL video action.", 400);
  } catch (error) {
    console.error("[FAL Video] Route error:", error?.message || error);
    if (error?.name === "TimeoutError" || error?.name === "AbortError") {
      return jsonError("FAL video request timed out. Please try again.", 504);
    }
    return jsonError("Unable to complete the FAL video request.", 502);
  }
}
