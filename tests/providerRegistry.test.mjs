import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  AI_PROVIDER_REGISTRY,
  PLANNED_AI_PROVIDERS,
  getIntegratedProviders,
  getProvider,
  resolveExecutionProvider,
  resolveExecutionTransport,
} from "../lib/ai-router/providerRegistry.mjs";

test("only real execution adapters are marked integrated", () => {
  assert.deepEqual(
    getIntegratedProviders().map((provider) => provider.id).sort(),
    ["cloudflare", "fal", "huggingface-wan", "muapi", "wan2gp"],
  );
});

test("existing vendor-labelled models resolve to MuAPI", () => {
  for (const vendor of ["kling", "runway", "openai", "runware", "alibaba"]) {
    const provider = resolveExecutionProvider(
      { id: `test-${vendor}`, provider: vendor },
      "video",
    );

    assert.equal(provider.id, "muapi");
  }
});

test("Cloudflare models resolve to Cloudflare for image generation", () => {
  const provider = resolveExecutionProvider(
    { id: "cloudflare-flux-schnell", provider: "cloudflare" },
    "image",
  );

  assert.equal(provider.id, "cloudflare");
});

test("Cloudflare cannot be selected for unsupported capabilities", () => {
  assert.throws(
    () =>
      resolveExecutionProvider(
        { id: "cloudflare-flux-schnell", provider: "cloudflare" },
        "video",
      ),
    /does not support capability/,
  );
});

test("unknown execution adapters are rejected", () => {
  assert.throws(
    () =>
      resolveExecutionProvider(
        { id: "test", executionProvider: "provider-that-does-not-exist" },
        "image",
      ),
    /not integrated/,
  );
});

test("planned providers are clearly marked as not configured", () => {
  assert.ok(PLANNED_AI_PROVIDERS.length >= 1);
  assert.ok(
    PLANNED_AI_PROVIDERS.every(
      (provider) => provider.status === "not_configured",
    ),
  );
  assert.equal(getProvider("fal"), AI_PROVIDER_REGISTRY.fal);
  assert.equal(AI_PROVIDER_REGISTRY.fal.status, "integrated");
});

test("all catalog vendor labels resolve through an integrated execution adapter", () => {
  const catalog = readFileSync(
    new URL("../packages/studio/src/models.js", import.meta.url),
    "utf8",
  );
  const vendors = [
    ...new Set(
      [...catalog.matchAll(/"provider"\s*:\s*"([^"]+)"/g)]
        .map((match) => match[1]),
    ),
  ];

  assert.ok(vendors.length > 0, "expected provider labels in the model catalog");

  for (const vendor of vendors) {
    const provider = resolveExecutionProvider(
      { id: `catalog-${vendor}`, provider: vendor },
      "image",
    );

    assert.equal(
      provider.id,
      vendor === "cloudflare" ? "cloudflare" : "muapi",
      `unexpected execution adapter for catalog vendor: ${vendor}`,
    );
  }
});

test("explicit executionProvider takes precedence over vendor labels", () => {
  const provider = resolveExecutionProvider(
    { id: "test-model", provider: "kling", executionProvider: "cloudflare" },
    "image",
  );

  assert.equal(provider.id, "cloudflare");
});

test("execution transport resolves from the validated provider", () => {
  assert.deepEqual(
    resolveExecutionTransport(
      { id: "test-muapi", provider: "kling" },
      "video",
    ),
    {
      providerId: "muapi",
      transport: "muapi",
      capability: "video",
    },
  );

  assert.deepEqual(
    resolveExecutionTransport(
      { id: "cloudflare-flux-schnell", provider: "cloudflare" },
      "image",
    ),
    {
      providerId: "cloudflare",
      transport: "cloudflare",
      capability: "image",
    },
  );
});

test("execution transport rejects unsupported provider capabilities", () => {
  assert.throws(
    () =>
      resolveExecutionTransport(
        { id: "cloudflare-flux-schnell", provider: "cloudflare" },
        "video",
      ),
    /does not support capability/,
  );
});


test("FAL is selected only for explicitly assigned video models", () => {
  const provider = resolveExecutionProvider(
    { id: "fal-vidu-q3-t2v", provider: "vidu", executionProvider: "fal" },
    "video",
  );
  assert.equal(provider.id, "fal");
  assert.equal(provider.transport, "fal");
  assert.throws(
    () => resolveExecutionProvider(
      { id: "fal-vidu-q3-t2v", provider: "vidu", executionProvider: "fal" },
      "image",
    ),
    /does not support capability/,
  );
});


test("Hugging Face Wan is selected only for explicitly assigned video models", () => {
  const model = {
    id: "hf-wan-2-2-5b-t2v",
    provider: "huggingface",
    executionProvider: "huggingface-wan",
  };

  assert.deepEqual(
    resolveExecutionTransport(model, "video"),
    {
      providerId: "huggingface-wan",
      transport: "huggingface-wan",
      capability: "video",
    },
  );

  assert.throws(
    () => resolveExecutionProvider(model, "image"),
    /does not support capability/,
  );
});


test("Wan2GP is selected only for explicitly assigned video models", () => {
  const model = {
    id: "wan2gp-wan22-t2v",
    provider: "alibaba",
    executionProvider: "wan2gp",
  };

  assert.deepEqual(resolveExecutionTransport(model, "video"), {
    providerId: "wan2gp",
    transport: "wan2gp",
    capability: "video",
  });

  assert.throws(
    () => resolveExecutionProvider(model, "image"),
    /does not support capability/,
  );
});
