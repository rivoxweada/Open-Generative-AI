import { NextResponse } from "next/server";

export const runtime = "nodejs";

const MODEL = "@cf/black-forest-labs/flux-1-schnell";

function errorResponse(message, status) {
  return NextResponse.json({ error: message }, { status });
}

export async function POST(request) {
  try {
    const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
    const apiToken = process.env.CLOUDFLARE_API_TOKEN;

    if (!accountId || !apiToken) {
      return errorResponse("Cloudflare image generation is not configured on the server.", 503);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return errorResponse("Invalid JSON request.", 400);
    }

    const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
    if (!prompt || prompt.length > 2048) {
      return errorResponse("Prompt must contain between 1 and 2048 characters.", 400);
    }

    const payload = { prompt, steps: 4 };
    if (Number.isFinite(body.seed) && Number.isInteger(body.seed)) {
      payload.seed = body.seed;
    }

    const upstream = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${MODEL}`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
        cache: "no-store",
        signal: AbortSignal.timeout(90000),
      },
    );

    if (!upstream.ok) {
      const upstreamText = await upstream.text();
      let upstreamData = {};
      try {
        upstreamData = JSON.parse(upstreamText);
      } catch {}

      const details = Array.isArray(upstreamData.errors)
        ? upstreamData.errors.map((item) => item.message).filter(Boolean).join("; ")
        : "";

      console.error("[Cloudflare Image] Upstream rejection:", {
        status: upstream.status,
        details: details || upstreamText.slice(0, 300),
      });

      return errorResponse(
        "Cloudflare image generation failed. Check the server logs and try again.",
        502
      );
    }

    const contentType = upstream.headers.get("content-type") || "";
    let imageData;

    if (contentType.startsWith("image/")) {
      const bytes = Buffer.from(await upstream.arrayBuffer());
      if (!bytes.length) {
        return errorResponse("Cloudflare returned an empty image.", 502);
      }
      imageData = `data:${contentType};base64,${bytes.toString("base64")}`;
    } else {
      const result = await upstream.json();
      const image = result?.result?.image
        || result?.result?.images?.[0]
        || result?.image;

      if (typeof image !== "string" || !image.length) {
        return errorResponse("Cloudflare returned no usable image.", 502);
      }

      imageData = image.startsWith("data:image/")
        ? image
        : `data:image/png;base64,${image}`;
    }

    return NextResponse.json({ url: imageData, model: MODEL });
  } catch (error) {
    console.error("[Cloudflare Image] Route error:", error?.message || error);
    if (error?.name === "TimeoutError" || error?.name === "AbortError") {
      return errorResponse("Cloudflare image generation timed out. Please try again.", 504);
    }
    return errorResponse("Unable to complete Cloudflare image generation.", 502);
  }
}
