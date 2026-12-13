const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization"
};

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...corsHeaders }
  });
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
    const url = new URL(request.url);

    try {
      if (url.pathname === "/api/sync" && request.method === "POST") {
        const { userId, workspace } = await request.json();
        await env.DB.prepare(
          "INSERT INTO user_sync_snapshots (user_id, workspace_json, updated_at) VALUES (?, ?, datetime('now')) ON CONFLICT(user_id) DO UPDATE SET workspace_json = excluded.workspace_json, updated_at = datetime('now')"
        ).bind(userId || "u1", JSON.stringify(workspace)).run();
        return jsonResponse({ success: true });
      }

      if (url.pathname === "/api/sync" && request.method === "GET") {
        const userId = url.searchParams.get("userId") || "u1";
        const row = await env.DB.prepare("SELECT workspace_json, updated_at FROM user_sync_snapshots WHERE user_id = ?").bind(userId).first();
        return jsonResponse({ success: true, workspace: row ? JSON.parse(row.workspace_json) : null, updatedAt: row ? row.updated_at : null });
      }

      if (env.ASSETS) {
        return env.ASSETS.fetch(request);
      }
      return jsonResponse({ success: false, error: "Not Found" }, 404);
    } catch (err) {
      return jsonResponse({ success: false, error: err.message }, 500);
    }
  }
};
