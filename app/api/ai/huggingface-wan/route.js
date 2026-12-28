import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const maxDuration = 600;

const SPACE_ORIGIN = "https://upsampler-wan-2-2-5b-video.hf.space";
const MUAPI_ORIGIN = "https://api.muapi.ai";
const REQUEST_TIMEOUT_MS = 600000;

function jsonError(message, status) {
  return NextResponse.json({ error: message }, { status });
}

async function validateMuapiKey(apiKey) {
  if (typeof apiKey !== "string" || apiKey.length < 1 || apiKey.length > 512) {
    return { valid: false, unavailable: false };
  }

  try {
    const response = await fetch(`${MUAPI_ORIGIN}/api/v1/account/balance`, {
      method: "GET",
      headers: { "x-api-key": apiKey },
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });

    if (response.status === 401 || response.status === 403) {
      return { valid: false, unavailable: false };
    }

    if (!response.ok) {
      return { valid: false, unavailable: true };
    }

    return { valid: true, unavailable: false };
  } catch {
    return { valid: false, unavailable: true };
  }
}

async function spaceFetch(path, token, options = {}) {
  return fetch(`${SPACE_ORIGIN}${path}`, {
    ...options,
    headers: {
      "X-HF-Authorization": `Bearer ${token}`,
      ...(options.headers || {}),
    },
    cache: "no-store",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

function boundedNumber(value, fallback, min, max, integer = false) {
  const number = Number(value ?? fallback);
  if (!Number.isFinite(number)) return fallback;
  const bounded = Math.min(max, Math.max(min, number));
  return integer ? Math.round(bounded) : bounded;
}

function makeVideoUrl(file) {
  if (!file || typeof file !== "object") return null;

  if (typeof file.url === "string" && file.url) {
    try {
      const url = new URL(file.url);
      if (
        url.protocol === "https:" &&
        url.origin === SPACE_ORIGIN &&
        !url.username &&
        !url.password
      ) {
        return url.toString();
      }
    } catch {
      return null;
    }
  }

  if (typeof file.path === "string") {
    const filePath = file.path;

    if (
      !filePath.startsWith("/tmp/") ||
      filePath.includes("\\") ||
      /[\u0000-\u001f\u007f?#]/.test(filePath)
    ) {
      return null;
    }

    try {
      const segments = filePath.split("/");
      for (const segment of segments) {
        const decoded = decodeURIComponent(segment);
        if (decoded === "." || decoded === ".." || decoded.includes("/") || decoded.includes("\\")) {
          return null;
        }
      }
    } catch {
      return null;
    }

    return `${SPACE_ORIGIN}/gradio_api/file=${filePath}`;
  }

  return null;
}

async function readQueueResult(response, eventId, onStatus = () => {}) {
  if (!response.ok || !response.body) {
    throw new Error(`Hugging Face queue stream returned HTTP ${response.status}.`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() || "";

      for (const frame of frames) {
        const data = frame
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trim())
          .join("\n");

        if (!data || data === "[DONE]") continue;

        let message;
        try {
          message = JSON.parse(data);
        } catch {
          continue;
        }

        if (eventId && message.event_id && message.event_id !== eventId) {
          continue;
        }

        if (message.msg === "queue_full") {
          throw new Error("QUEUE_FULL");
        }

        if (message.msg === "process_starts" || message.msg === "process_generating") {
          onStatus("IN_PROGRESS");
        }

        if (message.msg === "process_failed" ||
            (message.msg === "process_completed" && message.success === false)) {
          console.error("[HF Wan] Upstream reported a generation failure.");
          throw new Error("UPSTREAM_FAILED");
        }

        if (message.msg === "process_completed") {

          const output = message.output?.data?.[0];
          const video = output?.video || output?.data?.video || output;
          const url = makeVideoUrl(video);

          if (!url) {
            throw new Error("INVALID_VIDEO_RESULT");
          }

          return url;
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }

  throw new Error("QUEUE_STREAM_ENDED");
}

export async function POST(request) {
  const token = process.env.HF_TOKEN;
  if (!token) {
    return jsonError(
      "Hugging Face Wan is not configured. Add the HF_TOKEN secret to the server environment.",
      503,
    );
  }

  try {
    let body;
    try {
      body = await request.json();
    } catch {
      return jsonError("Invalid JSON request.", 400);
    }

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return jsonError("Request body must be a JSON object.", 400);
    }

    // Status checks never open another Hugging Face generation request.
    if (body.action === "status") {
      const jobId = body.request_id;
      if (typeof jobId !== "string" || !/^[0-9a-f-]{36}$/i.test(jobId)) {
        return jsonError("Invalid Hugging Face job ID.", 400);
      }

      const job = globalThis.__hfWanJobs?.get(jobId);
      if (!job) {
        return jsonError("Hugging Face job was not found. The server may have restarted.", 404);
      }
      if (typeof body.status_token !== "string" || job.statusToken !== body.status_token) {
        return jsonError("Invalid job access token.", 403);
      }

      if (job.status === "FAILED") {
        return NextResponse.json({ status: "FAILED", error: job.error });
      }

      if (job.status === "COMPLETED") {
        return NextResponse.json({
          status: "COMPLETED",
          request_id: jobId,
          url: job.url,
        });
      }

      return NextResponse.json({ status: job.status || "IN_PROGRESS" });
    }

    const apiKey = request.headers.get("x-api-key")?.trim();
    if (!apiKey) {
      return jsonError("A valid MuAPI API key is required.", 401);
    }

    const auth = await validateMuapiKey(apiKey);
    if (!auth.valid) {
      return auth.unavailable
        ? jsonError("Unable to verify your MuAPI account right now. Please try again.", 503)
        : jsonError("Your MuAPI API key is invalid or unauthorized.", 401);
    }

    const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
    if (!prompt || prompt.length > 2000) {
      return jsonError("Prompt must contain between 1 and 2000 characters.", 400);
    }

    const numericInputs = [
      ["height", 256, 1024, true],
      ["width", 256, 1024, true],
      ["duration", 1, 8, true],
      ["guidance_scale", 0, 5, false],
      ["steps", 1, 8, true],
      ["seed", 0, 2147483647, true],
    ];
    for (const [key, min, max, integer] of numericInputs) {
      const value = body[key];
      if (value === undefined || value === null) continue;
      if ((typeof value !== "number" && typeof value !== "string") ||
          (typeof value === "string" && value.trim() === "")) {
        return jsonError(`Invalid ${key} value.`, 400);
      }
      const number = Number(value);
      if (!Number.isFinite(number) || number < min || number > max ||
          (integer && !Number.isInteger(number))) {
        return jsonError(`${key} must be ${integer ? "an integer" : "a number"} between ${min} and ${max}.`, 400);
      }
    }

    const height = boundedNumber(body.height, 896, 256, 1024, true);
    const width = boundedNumber(body.width, 896, 256, 1024, true);

    if (height % 32 !== 0 || width % 32 !== 0) {
      return jsonError("Height and width must be multiples of 32.", 400);
    }

    const duration = boundedNumber(body.duration, 2, 1, 8);
    const guidanceScale = boundedNumber(body.guidance_scale, 0, 0, 5);
    const steps = boundedNumber(body.steps, 4, 1, 8, true);
    const seed = boundedNumber(body.seed, 42, 0, 2147483647, true);
    const negativePrompt = typeof body.negative_prompt === "string"
      ? body.negative_prompt.slice(0, 3000)
      : "";

    const configResponse = await spaceFetch("/config", token);
    if (!configResponse.ok) {
      console.error("[HF Wan] Unable to read Space config:", configResponse.status);
      return jsonError("Unable to inspect the Hugging Face Space configuration.", 502);
    }

    const config = await configResponse.json();
    const dependency = config.dependencies?.find(
      (item) => item.api_name === "/generate_video" || item.api_name === "generate_video",
    );

    if (!dependency || !Number.isInteger(dependency.id)) {
      console.error("[HF Wan] The generate_video dependency was not found.");
      return jsonError("The Hugging Face Space API configuration has changed.", 502);
    }

    // Reserve a local job slot before submitting upstream so an accepted
    // Hugging Face job can never be left without a tracked request ID.
    const jobs = globalThis.__hfWanJobs || (globalThis.__hfWanJobs = new Map());

    const now = Date.now();
    for (const [id, job] of jobs) {
      const terminal = job.status === "COMPLETED" || job.status === "FAILED";
      if (terminal && now - (job.updatedAt || job.createdAt) > 30 * 60 * 1000) {
        jobs.delete(id);
      }
    }

    if (jobs.size >= 1000) {
      return jsonError("The local video job registry is full. Try again later.", 503);
    }

    const requestId = randomUUID();
    const statusToken = randomUUID();

    jobs.set(requestId, {
      status: "SUBMITTING",
      statusToken,
      createdAt: now,
      updatedAt: now,
      url: null,
      error: null,
    });

    const sessionHash = randomUUID();
    const queueResponse = await spaceFetch("/gradio_api/queue/join", token, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fn_index: dependency.id,
        session_hash: sessionHash,
        data: [
          null,
          prompt,
          height,
          width,
          negativePrompt,
          duration,
          guidanceScale,
          steps,
          seed,
          typeof body.randomize_seed === "boolean" ? body.randomize_seed : true,
        ],
      }),
    });

    const queued = await queueResponse.json().catch(() => ({}));
    if (!queueResponse.ok || typeof queued.event_id !== "string") {
      jobs.delete(requestId);
      console.error("[HF Wan] Queue submission rejected:", queueResponse.status);
      return jsonError("Hugging Face could not accept the video request.", 502);
    }

    // Keep the upstream SSE connection alive independently of the browser request.
    jobs.set(requestId, {
      ...jobs.get(requestId),
      status: "IN_QUEUE",
      updatedAt: Date.now(),
    });

    // This background task is supported by the persistent Node.js process
    // used by the Docker deployment. It is not durable across restarts.
    void (async () => {
      try {
        const streamResponse = await spaceFetch(
          `/gradio_api/queue/data?session_hash=${encodeURIComponent(sessionHash)}`,
          token,
          { headers: { Accept: "text/event-stream" } },
        );

        const url = await readQueueResult(streamResponse, queued.event_id, (status) => {
          const current = jobs.get(requestId);
          if (current) {
            jobs.set(requestId, { ...current, status, updatedAt: Date.now() });
          }
        });

        const current = jobs.get(requestId);
        if (current) {
          jobs.set(requestId, {
            ...current,
            status: "COMPLETED",
            updatedAt: Date.now(),
            url,
          });
        }
      } catch (error) {
        const reason = error?.message === "QUEUE_FULL"
          ? "The Hugging Face Space queue is currently full."
          : "Hugging Face generation failed. Check the Space availability and try again.";

        console.error("[HF Wan] Background job ended:", error?.message || "unknown error");

        const current = jobs.get(requestId);
        if (current) {
          jobs.set(requestId, {
            ...current,
            status: "FAILED",
            updatedAt: Date.now(),
            error: reason,
          });
        }
      }
    })();

    return NextResponse.json({
      status: "IN_QUEUE",
      request_id: requestId,
      status_token: statusToken,
    }, { status: 202 });
  } catch (error) {
    console.error("[HF Wan] Route request failed:", error?.name || "Error");

    if (error?.name === "TimeoutError" || error?.name === "AbortError") {
      return jsonError("Hugging Face timed out while accepting the request. Please try again.", 504);
    }

    return jsonError("Unable to submit the Hugging Face Wan request. Please try again.", 502);
  }
}
