const DRIVE_API = "https://www.googleapis.com/drive/v3";
const TOKEN_URL = "https://oauth2.googleapis.com/token";

export async function googleAccessToken(env) {
  const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN } = env;
  if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET || !GOOGLE_REFRESH_TOKEN) {
    throw new Error("Google Drive OAuth secrets are not configured.");
  }

  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: GOOGLE_CLIENT_ID,
      client_secret: GOOGLE_CLIENT_SECRET,
      refresh_token: GOOGLE_REFRESH_TOKEN,
      grant_type: "refresh_token",
    }),
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok || typeof data.access_token !== "string") {
    console.error("[Wan2GP Drive] OAuth refresh failed:", data.error || response.status);
    throw new Error("Google Drive authorization failed. Reconnect the Google account.");
  }
  return data.access_token;
}

export async function driveRequest(accessToken, url, options = {}) {
  return fetch(url, {
    ...options,
    headers: {
      authorization: `Bearer ${accessToken}`,
      ...(options.headers || {}),
    },
  });
}

export async function getDriveFile(env, fileId) {
  const token = await googleAccessToken(env);
  const url = new URL(`${DRIVE_API}/files/${encodeURIComponent(fileId)}`);
  url.searchParams.set("fields", "id,name,mimeType,size,appProperties,parents");

  const response = await driveRequest(token, url);
  const file = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.error("[Wan2GP Drive] File metadata lookup failed:", response.status);
    throw new Error("Could not verify the Google Drive video.");
  }
  return { token, file };
}

export { DRIVE_API };
