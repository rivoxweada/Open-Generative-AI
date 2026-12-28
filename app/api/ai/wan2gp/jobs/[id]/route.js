import { getWorkerEnv, json } from "../../../../../../lib/wan2gp-worker/auth.js";
import { authenticateClientJob } from "../../../../../../lib/wan2gp-worker/client.js";

export const dynamic = "force-dynamic";

export async function GET(request, { params }) {
    try {
        const { id } = await params;
        const env = await getWorkerEnv();
        const access = await authenticateClientJob(request, env, id);
        if (access.response) return access.response;

        const { job } = access;
        return json({
            id: job.id,
            status: job.status,
            error: job.error || undefined,
            createdAt: job.created_at,
            completedAt: job.completed_at || undefined,
            resultUrl: job.status === "completed" ? `/api/ai/wan2gp/jobs/${job.id}/result` : undefined,
        });
    } catch (error) {
        console.error("[Wan2GP] Status lookup failed:", error?.message || error);
        return json({ error: "Could not retrieve Wan2GP job status." }, 500);
    }
}
