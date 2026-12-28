/**
 * Execution-provider registry.
 *
 * A model's `provider` field identifies its model vendor in the catalog.
 * It does not necessarily identify the API that executes the request.
 */

export const AI_PROVIDER_REGISTRY = Object.freeze({
  muapi: Object.freeze({
    id: "muapi",
    name: "MuAPI",
    status: "integrated",
    capabilities: Object.freeze([
      "image",
      "image_to_image",
      "video",
      "image_to_video",
      "video_to_video",
      "audio",
      "lipsync",
      "recast",
      "motion_control",
    ]),
    credentialEnv: null,
    transport: "muapi",
  }),

  cloudflare: Object.freeze({
    id: "cloudflare",
    name: "Cloudflare Workers AI",
    status: "integrated",
    capabilities: Object.freeze(["image"]),
    credentialEnv: ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN"],
    transport: "cloudflare",
  }),

  fal: Object.freeze({
    id: "fal",
    name: "FAL",
    status: "integrated",
    capabilities: Object.freeze(["video"]),
    credentialEnv: ["FAL_KEY"],
    transport: "fal",
  }),

  "huggingface-wan": Object.freeze({
    id: "huggingface-wan",
    name: "Hugging Face Wan 2.2",
    status: "integrated",
    capabilities: Object.freeze(["video"]),
    credentialEnv: ["HF_TOKEN"],
    transport: "huggingface-wan",
  }),

  wan2gp: Object.freeze({
    id: "wan2gp",
    name: "Wan2GP",
    status: "integrated",
    capabilities: Object.freeze(["video"]),
    credentialEnv: null,
    transport: "wan2gp",
  }),
});

export const PLANNED_AI_PROVIDERS = Object.freeze([
  {
    id: "runware",
    name: "Runware",
    status: "not_configured",
    capabilities: ["image", "video"],
  },
  {
    id: "wavespeed",
    name: "WaveSpeed AI",
    status: "not_configured",
    capabilities: ["image", "video"],
  },
  {
    id: "kie",
    name: "KIE AI",
    status: "not_configured",
    capabilities: ["image", "video", "audio"],
  },
  {
    id: "freellmapi",
    name: "FreeLLMAPI",
    status: "not_configured",
    capabilities: ["text"],
  },
  {
    id: "omniroute",
    name: "OmniRoute",
    status: "not_configured",
    capabilities: ["text"],
  },
]);

export function getIntegratedProviders() {
  return Object.values(AI_PROVIDER_REGISTRY);
}

export function getProvider(providerId) {
  return AI_PROVIDER_REGISTRY[providerId] || null;
}

/**
 * Resolve the API that actually executes a model request.
 * Cloudflare is explicit; existing catalog models continue through MuAPI.
 */
export function resolveExecutionProvider(model, capability) {
  if (!model || typeof model !== "object") {
    throw new TypeError("A model definition is required.");
  }

  const providerId =
    model.executionProvider ||
    (model.provider === "cloudflare" ? "cloudflare" : "muapi");

  const provider = getProvider(providerId);

  if (!provider) {
    throw new Error(`Execution provider "${providerId}" is not integrated.`);
  }

  if (!provider.capabilities.includes(capability)) {
    throw new Error(
      `Provider "${providerId}" does not support capability "${capability}".`,
    );
  }

  return provider;
}

/**
 * Resolve the transport used to execute a validated provider request.
 */
export function resolveExecutionTransport(model, capability) {
  const provider = resolveExecutionProvider(model, capability);

  if (!provider.transport) {
    throw new Error(
      `Provider "${provider.id}" has no configured execution transport.`,
    );
  }

  return {
    providerId: provider.id,
    transport: provider.transport,
    capability,
  };
}
