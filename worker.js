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
        const path = url.pathname;
        try {
            if (path === "/api/login" && request.method === "POST") {
                const { username, pin } = await request.json();
                const user = await env.DB.prepare("SELECT id, full_name, username, role, is_approved FROM users WHERE lower(username) = lower(?) AND pin_code = ?").bind(username.trim(), pin.trim()).first();
                if (!user) return jsonResponse({ success: false, error: "ইউজার আইডি বা পিন সঠিক নয়" }, 401);
                if (user.is_approved !== 1) return jsonResponse({ success: false, error: "আপনার অ্যাকাউন্টটি এখনো অনুমোদিত হয়নি" }, 403);
                const snap = await env.DB.prepare("SELECT workspace_json, updated_at FROM user_sync_snapshots WHERE user_id = ?").bind(user.id).first();
                return jsonResponse({ success: true, user, workspace: snap ? JSON.parse(snap.workspace_json) : null });
            }
            if (path === "/api/signup" && request.method === "POST") {
                const { fullName, bizName, username, pin, openingCash } = await request.json();
                const exists = await env.DB.prepare("SELECT id FROM users WHERE lower(username) = lower(?)").bind(username.trim()).first();
                if (exists) return jsonResponse({ success: false, error: "এই ইউজার আইডি ইতিমধ্যে ব্যবহৃত হয়েছে" }, 409);
                const userId = "user_" + Date.now();
                const bizId = "biz_" + Date.now();
                await env.DB.prepare("INSERT INTO users (id, full_name, username, pin_code, role, is_approved) VALUES (?, ?, ?, ?, ?, 0)").bind(userId, fullName.trim(), username.trim(), pin.trim(), "USER").run();
                await env.DB.prepare("INSERT INTO businesses (id, user_id, name, opening_cash, actual_cash) VALUES (?, ?, ?, ?, ?)").bind(bizId, userId, bizName.trim(), Number(openingCash) || 0, Number(openingCash) || 0).run();
                return jsonResponse({ success: true, message: "আবেদন জমা হয়েছে। অ্যাডমিন অনুমোদন করলে লগইন করতে পারবেন।" }, 201);
            }
            if (path === "/api/sync" && request.method === "POST") {
                const { userId, workspace } = await request.json();
                await env.DB.prepare("INSERT INTO user_sync_snapshots (user_id, workspace_json, updated_at) VALUES (?, ?, datetime('now')) ON CONFLICT(user_id) DO UPDATE SET workspace_json = excluded.workspace_json, updated_at = datetime('now')").bind(userId, JSON.stringify(workspace)).run();
                return jsonResponse({ success: true });
            }
            if (path === "/api/sync" && request.method === "GET") {
                const userId = url.searchParams.get("userId");
                const row = await env.DB.prepare("SELECT workspace_json, updated_at FROM user_sync_snapshots WHERE user_id = ?").bind(userId).first();
                return jsonResponse({ success: true, workspace: row ? JSON.parse(row.workspace_json) : null });
            }
            return jsonResponse({ success: false, error: "Not found" }, 404);
        } catch (err) {
            return jsonResponse({ success: false, error: err.message }, 500);
        }
    }
};