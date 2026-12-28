import { getCloudflareContext } from "@opennextjs/cloudflare";

export async function getWorkerEnv() {
  const { env } = await getCloudflareContext({ async: true });
  if (!env?.DB) throw new Error("D1 database binding is unavailable.");
  return env;
}

export function json(data, status = 200) {
  return Response.json(data, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

export function bearer(request) {
  const value = request.headers.get("authorization") || "";
  const match = value.match(/^Bearer\s+(.+)$/i);
  return match?.[1] || null;
}

export async function sha256(value) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}

export async function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

export async function authenticateDevice(request, env) {
  const token = bearer(request);
  if (!token || token.length < 32 || token.length > 256) return null;

  const hash = await sha256(token);
  const device = await env.DB.prepare(
    "SELECT id, label FROM worker_devices WHERE token_hash = ? AND status = 'active'"
  ).bind(hash).first();

  if (device) {
    await env.DB.prepare(
      "UPDATE worker_devices SET last_seen_at = ? WHERE id = ?"
    ).bind(Date.now(), device.id).run();
  }

  return device || null;
}
