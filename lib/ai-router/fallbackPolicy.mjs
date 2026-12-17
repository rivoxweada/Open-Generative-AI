/**
 * Fallback is allowed only for transient provider failures.
 * This policy is for initial submission failures, not job polling.
 */
export function shouldFallback(error) {
  if (!error || typeof error !== "object") return false;
  if (error.networkError === true) return true;

  const status = Number(error.status);
  return (
    status === 408 ||
    status === 425 ||
    status === 429 ||
    (status >= 500 && status <= 599)
  );
}

/**
 * Cloudflare FLUX Schnell receives only prompt and optional seed.
 * Permit fallback only when no requested generation settings are lost.
 */
export function isCloudflareFallbackCompatible(payload, params) {
  if (!payload || !params || typeof payload !== "object" || typeof params !== "object") {
    return false;
  }

  if (params.image_url || params.images_list?.length) return false;
  if (params.aspect_ratio && params.aspect_ratio !== "1:1") return false;
  if (params.resolution || params.quality || params.strength !== undefined) return false;

  const allowedPayloadKeys = new Set(["prompt", "seed", "image_url"]);
  if (Object.keys(payload).some((key) => !allowedPayloadKeys.has(key))) {
    return false;
  }

  if (payload.image_url !== null) return false;

  return (
    typeof payload.prompt === "string" &&
    payload.prompt.trim().length > 0
  );
}
