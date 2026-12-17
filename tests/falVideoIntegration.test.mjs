import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) =>
  readFileSync(new URL(path, import.meta.url), "utf8");

const registry = read("../lib/ai-router/providerRegistry.mjs");
const models = read("../packages/studio/src/models.js");
const client = read("../packages/studio/src/muapi.js");
const route = read("../app/api/ai/fal-video/route.js");

test("FAL registry exposes video only and keeps its credential server-side", () => {
  assert.ok(registry.includes('id: "fal"'));
  assert.ok(registry.includes('capabilities: Object.freeze(["video"])'));
  assert.ok(registry.includes('credentialEnv: ["FAL_KEY"]'));
});

test("Vidu Q3 is an explicit FAL text-to-video catalog model", () => {
  assert.ok(models.includes('"id": "fal-vidu-q3-t2v"'));
  assert.ok(models.includes('"executionProvider": "fal"'));
  assert.ok(models.includes('"provider": "fal"'));
  assert.ok(models.includes('"provider_name": "FAL"'));
  assert.ok(models.includes('"name": "Vidu Q3 (FAL)"'));
  assert.ok(models.includes('"endpoint": "fal-ai/vidu/q3/text-to-video"'));
});

test("Video Studio client dispatches FAL models to the queue adapter", () => {
  assert.ok(client.includes("execution.transport"));
  assert.ok(client.includes("generateFalVideo(params)"));
  assert.ok(client.includes('action: "submit"'));
  assert.ok(client.includes('action: "status"'));
  assert.ok(client.includes("request_id: submitted.request_id"));
  assert.ok(client.includes("15 * 60 * 1000"));
});

test("FAL route validates queue URLs and reads its key only on the server", () => {
  assert.ok(route.includes("process.env.FAL_KEY"));
  assert.ok(route.includes("url.origin === FAL_ORIGIN"));
  assert.ok(route.includes("function validQueueUrls(requestId, statusValue, responseValue)"));
  assert.ok(route.includes("statusUrl.pathname === `${requestPath}/status`"));
  assert.ok(route.includes("responseUrl.pathname === requestPath"));
  assert.ok(route.includes("statusData.request_id !== body.request_id"));
  assert.ok(route.includes("statusData.error"));
  assert.ok(route.includes("resultData?.error || resultData?.detail"));
  assert.ok(route.includes("Authorization: `Key ${key}`"));
});
