import { json } from "@sveltejs/kit";
import { env } from "$env/dynamic/private";
import { createAdminCookieValue, verifyAdminPassword } from "$lib/server/adminAuth";

export async function POST({ request, cookies, url }) {
  const configured = env.ADMIN_PASSWORD;
  if (!configured || configured.trim().length < 8) {
    return json({ error: "Admin auth is not configured" }, { status: 503 });
  }

  let body: { password?: unknown } = {};
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid request body" }, { status: 400 });
  }

  if (verifyAdminPassword(body.password, configured)) {
    cookies.set("uwu_editor_token", createAdminCookieValue(configured), {
      path: "/",
      httpOnly: true,
      secure: url.protocol === "https:",
      sameSite: "lax",
      maxAge: 60 * 60 * 24 * 30, // 30 Days
    });
    return json({ success: true });
  }

  return json({ error: "Invalid password" }, { status: 401 });
}
