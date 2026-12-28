import { randomBytes, createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";

const purpose = process.argv[2];
const label = (process.argv[3] || "").trim().slice(0, 80);

if (!["worker", "studio"].includes(purpose)) {
    console.error("Usage: node scripts/issue-wan2gp-pairing-code.mjs worker|studio \"Device label\"");
    process.exit(1);
}

const code = randomBytes(32).toString("hex");
const hash = createHash("sha256").update(code).digest("hex");
const id = randomUUID();
const now = Date.now();
const expires = now + 10 * 60 * 1000;

const quote = (value) => "'" + value.replaceAll("'", "''") + "'";
const sql = `INSERT INTO pairing_codes (id, code_hash, purpose, label, created_at, expires_at) VALUES (${quote(id)}, ${quote(hash)}, ${quote(purpose)}, ${quote(label || (purpose === "worker" ? "Wan2GP laptop" : "Video Studio"))}, ${now}, ${expires});`;

try {
    execFileSync("npx", [
        "wrangler", "d1", "execute", "open-generative-ai",
        "--remote", "--command", sql
    ], { stdio: "ignore" });

    console.log(`Pairing code (${purpose}, expires in 10 minutes):`);
    console.log(code);
    console.log("Use it once. Do not share it or commit it.");
} catch {
    console.error("Could not register the pairing code in remote D1. No code was issued.");
    process.exit(1);
}
