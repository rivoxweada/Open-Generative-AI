import test from "node:test";
import assert from "node:assert/strict";
import {
  shouldFallback,
  isCloudflareFallbackCompatible,
} from "../lib/ai-router/fallbackPolicy.mjs";

test("allows fallback for transient provider failures", () => {
  for (const status of [408, 425, 429, 500, 502, 503, 504, 599]) {
    assert.equal(shouldFallback({ status }), true);
  }
  assert.equal(shouldFallback({ networkError: true }), true);
});

test("does not fallback for client or authentication failures", () => {
  for (const status of [400, 401, 403, 404, 409, 422]) {
    assert.equal(shouldFallback({ status }), false);
  }
});

test("allows only a basic square text-to-image request", () => {
  assert.equal(
    isCloudflareFallbackCompatible(
      { prompt: "test", image_url: null },
      { prompt: "test", aspect_ratio: "1:1" }
    ),
    true
  );

  assert.equal(
    isCloudflareFallbackCompatible(
      { prompt: "test", image_url: null, seed: 123 },
      { prompt: "test", seed: 123 }
    ),
    true
  );
});

test("rejects unsupported dimensions and aspect ratios", () => {
  assert.equal(
    isCloudflareFallbackCompatible(
      { prompt: "test", image_url: null, width: 1024, height: 1024 },
      { prompt: "test" }
    ),
    false
  );

  assert.equal(
    isCloudflareFallbackCompatible(
      { prompt: "test", image_url: null },
      { prompt: "test", aspect_ratio: "16:9" }
    ),
    false
  );
});

test("rejects reference images and advanced settings", () => {
  assert.equal(
    isCloudflareFallbackCompatible(
      { prompt: "test", image_url: "https://example.com/image.png" },
      { prompt: "test", image_url: "https://example.com/image.png" }
    ),
    false
  );

  assert.equal(
    isCloudflareFallbackCompatible(
      { prompt: "test", image_url: null, quality: "high" },
      { prompt: "test", quality: "high" }
    ),
    false
  );

  assert.equal(
    isCloudflareFallbackCompatible(
      { prompt: "test", image_url: null, resolution: "2K" },
      { prompt: "test", resolution: "2K" }
    ),
    false
  );
});
