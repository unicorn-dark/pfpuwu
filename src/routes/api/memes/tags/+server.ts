import { json } from "@sveltejs/kit";
import { env as privateEnv } from "$env/dynamic/private";
import { env as publicEnv } from "$env/dynamic/public";
import { createClient } from "@supabase/supabase-js";
import { verifyAdminCookieValue } from "$lib/server/adminAuth";
import { invalidateMemeInCache } from "$lib/server/memeCache";

export async function POST({ request, cookies }) {
  // 1. Verify Admin Authentication (HMAC cookie, fails closed if secret unset)
  const token = cookies.get("uwu_editor_token");
  if (!verifyAdminCookieValue(token, privateEnv.ADMIN_PASSWORD)) {
    return json({ error: "Unauthorized" }, { status: 401 });
  }

  const supabaseUrl = privateEnv.SUPABASE_URL || publicEnv.PUBLIC_SUPABASE_URL;
  const supabaseServiceKey = privateEnv.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !supabaseServiceKey) {
    return json({ error: "Server storage not configured" }, { status: 500 });
  }

  const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);

  // 2. Update the tags
  const { meme_id, tags } = await request.json();
  if (!meme_id) {
    return json({ error: "Missing meme_id" }, { status: 400 });
  }

  const { error } = await supabaseAdmin
    .from("memes")
    .update({ tags })
    .eq("id", meme_id);

  if (error) return json({ error: error.message }, { status: 500 });

  invalidateMemeInCache(meme_id, true);

  return json({ success: true });
}
