const CANVA_AUTHORIZE_URL = "https://www.canva.com/api/oauth/authorize";
const CANVA_TOKEN_URL = "https://api.canva.com/rest/v1/oauth/token";
const CANVA_API = "https://api.canva.com/rest/v1";
const CANVA_SCOPES = ["design:content:write", "profile:read"];

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers }
  });
}
function b64url(bytes) {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function randomString(length = 48) {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return b64url(bytes);
}
async function sha256(value) {
  return b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}
async function hmac(value, secret) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value)));
}
async function encryptionKey(secret) {
  const material = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret + ":canva-token-encryption"));
  return crypto.subtle.importKey("raw", material, "AES-GCM", false, ["encrypt", "decrypt"]);
}
async function encrypt(value, secret) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await encryptionKey(secret);
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(JSON.stringify(value)));
  return JSON.stringify({ iv: b64url(iv), data: b64url(data) });
}
async function decrypt(value, secret) {
  const saved = JSON.parse(value);
  const decode = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - s.length % 4) % 4)), c => c.charCodeAt(0));
  const key = await encryptionKey(secret);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: decode(saved.iv) }, key, decode(saved.data));
  return JSON.parse(new TextDecoder().decode(plain));
}
function cookieValue(request, name) {
  const raw = request.headers.get("cookie") || "";
  const part = raw.split(";").map(x => x.trim()).find(x => x.startsWith(name + "="));
  return part ? decodeURIComponent(part.slice(name.length + 1)) : "";
}
async function getSessionId(request, env) {
  const value = cookieValue(request, "ass_sid");
  const dot = value.lastIndexOf(".");
  if (dot < 1 || !env.SESSION_SECRET) return null;
  const sid = value.slice(0, dot);
  const sig = value.slice(dot + 1);
  return await hmac(sid, env.SESSION_SECRET) === sig ? sid : null;
}
async function canvaError(response) {
  const body = await response.json().catch(() => ({}));
  return body.message || body.error_description || body.error || "Canva API không phản hồi thành công.";
}
async function refreshAccessToken(token, env) {
  if (!token.refresh_token || !env.CANVA_CLIENT_ID || !env.CANVA_CLIENT_SECRET) return null;
  const credentials = btoa(env.CANVA_CLIENT_ID + ":" + env.CANVA_CLIENT_SECRET);
  const form = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: token.refresh_token
  });
  const response = await fetch(CANVA_TOKEN_URL, {
    method: "POST",
    headers: { Authorization: "Basic " + credentials, "Content-Type": "application/x-www-form-urlencoded" },
    body: form
  });
  if (!response.ok) {
    console.error("Canva token refresh failed", response.status, await canvaError(response));
    return null;
  }
  const refreshed = await response.json();
  return {
    access_token: refreshed.access_token,
    refresh_token: refreshed.refresh_token || token.refresh_token,
    expires_at: Date.now() + (Number(refreshed.expires_in || 14400) * 1000)
  };
}
async function accessToken(request, env) {
  const sid = await getSessionId(request, env);
  if (!sid) return null;
  const key = "token:" + sid;
  const saved = await env.CANVA_SESSIONS.get(key);
  if (!saved) return null;
  let token;
  try {
    token = await decrypt(saved, env.SESSION_SECRET);
  } catch (error) {
    console.error("Stored Canva token could not be decrypted", error?.message || "");
    await env.CANVA_SESSIONS.delete(key);
    return null;
  }
  if (token.expires_at && token.expires_at < Date.now() + 60000) {
    const refreshed = await refreshAccessToken(token, env);
    if (!refreshed?.access_token) {
      await env.CANVA_SESSIONS.delete(key);
      return null;
    }
    await env.CANVA_SESSIONS.put(key, await encrypt(refreshed, env.SESSION_SECRET));
    token = refreshed;
  }
  return token.access_token || null;
}
function cookieHeader(value, maxAge) {
  return "ass_sid=" + encodeURIComponent(value) + "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=" + maxAge;
}

export async function handleCanvaRequest(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (!path.startsWith("/api/canva/")) return null;

  if (!env.CANVA_SESSIONS || !env.SESSION_SECRET) {
    return json({ error: "Backend Canva chưa được cấu hình kho phiên và SESSION_SECRET." }, 503);
  }

  if (path === "/api/canva/connect" && request.method === "GET") {
    if (!env.CANVA_CLIENT_ID || !env.CANVA_CLIENT_SECRET) {
      return json({ error: "Chưa cấu hình CANVA_CLIENT_ID và CANVA_CLIENT_SECRET trên Cloudflare." }, 503);
    }
    const sid = await getSessionId(request, env) || randomString(32);
    const state = randomString(32);
    const verifier = randomString(64);
    const challenge = await sha256(verifier);
    const redirectUri = new URL("/api/canva/callback", request.url).toString();
    await env.CANVA_SESSIONS.put("oauth:" + state, JSON.stringify({ sid, verifier, redirect_uri: redirectUri }), { expirationTtl: 600 });
    const authorize = new URL(CANVA_AUTHORIZE_URL);
    authorize.searchParams.set("response_type", "code");
    authorize.searchParams.set("client_id", env.CANVA_CLIENT_ID);
    authorize.searchParams.set("redirect_uri", redirectUri);
    authorize.searchParams.set("scope", CANVA_SCOPES.join(" "));
    authorize.searchParams.set("state", state);
    authorize.searchParams.set("code_challenge", challenge);
    authorize.searchParams.set("code_challenge_method", "s256");
    const signature = await hmac(sid, env.SESSION_SECRET);
    return new Response(null, { status: 302, headers: {
      Location: authorize.toString(),
      "Cache-Control": "no-store",
      "Set-Cookie": cookieHeader(sid + "." + signature, 60 * 60 * 24 * 30)
    }});
  }

  if (path === "/api/canva/callback" && request.method === "GET") {
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    if (url.searchParams.get("error")) return Response.redirect(new URL("/?canva=denied", url), 302);
    if (!code || !state) return json({ error: "Canva không trả về mã xác thực hợp lệ." }, 400);
    const stateRaw = await env.CANVA_SESSIONS.get("oauth:" + state);
    if (!stateRaw) return json({ error: "Phiên kết nối đã hết hạn. Hãy thử kết nối lại." }, 400);
    await env.CANVA_SESSIONS.delete("oauth:" + state);
    const saved = JSON.parse(stateRaw);
    const sid = await getSessionId(request, env);
    if (!sid || sid !== saved.sid) return json({ error: "Không xác minh được phiên kết nối Canva." }, 403);
    const credentials = btoa(env.CANVA_CLIENT_ID + ":" + env.CANVA_CLIENT_SECRET);
    const form = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      code_verifier: saved.verifier,
      redirect_uri: saved.redirect_uri
    });
    const tokenResponse = await fetch(CANVA_TOKEN_URL, {
      method: "POST",
      headers: { Authorization: "Basic " + credentials, "Content-Type": "application/x-www-form-urlencoded" },
      body: form
    });
    if (!tokenResponse.ok) return json({ error: "Không đổi được mã xác thực Canva: " + await canvaError(tokenResponse) }, 502);
    const token = await tokenResponse.json();
    await env.CANVA_SESSIONS.put("token:" + sid, await encrypt({
      access_token: token.access_token,
      refresh_token: token.refresh_token || null,
      expires_at: Date.now() + (Number(token.expires_in || 14400) * 1000)
    }, env.SESSION_SECRET));
    return Response.redirect(new URL("/?canva=connected", url), 302);
  }

  if (path === "/api/canva/status" && request.method === "GET") {
    const token = await accessToken(request, env);
    const result = {
      connected: Boolean(token),
      configured: Boolean(env.CANVA_CLIENT_ID && env.CANVA_CLIENT_SECRET),
      canGenerate: false,
      capabilityChecked: false
    };
    if (token) {
      try {
        const capabilityResponse = await fetch(CANVA_API + "/users/me/capabilities", {
          headers: { Authorization: "Bearer " + token }
        });
        if (capabilityResponse.ok) {
          const capabilityData = await capabilityResponse.json();
          result.capabilityChecked = true;
          result.canGenerate = Array.isArray(capabilityData.capabilities) &&
            capabilityData.capabilities.includes("design_generation");
        }
      } catch (error) {
        console.error("Canva capability check failed", error?.message || "");
      }
    }
    return json(result);
  }

  if (path === "/api/canva/disconnect" && request.method === "POST") {
    const sid = await getSessionId(request, env);
    if (sid) await env.CANVA_SESSIONS.delete("token:" + sid);
    return json({ connected: false });
  }

  if (path === "/api/canva/generate" && request.method === "POST") {
    const token = await accessToken(request, env);
    if (!token) return json({ error: "Hãy kết nối lại tài khoản Canva trước khi tạo thiết kế." }, 401);
    let input;
    try { input = await request.json(); } catch { return json({ error: "Dữ liệu tạo thiết kế không hợp lệ." }, 400); }
    const title = String(input.title || "Bài giảng AI Slide Studio").slice(0, 50);
    const slides = Array.isArray(input.slides) ? input.slides.slice(0, 30) : [];
    if (!slides.length) return json({ error: "Chưa có nội dung slide để gửi Canva." }, 400);
    const outline = slides.map(slide => ({
      title: String(slide.title || "Nội dung").slice(0, 255),
      description: String(slide.purpose || slide.visual_suggestion || "").slice(0, 1500),
      points: Array.isArray(slide.bullets) ? slide.bullets.slice(0, 10).map(x => String(x).slice(0, 500)) : []
    }));
    const brief = ("Tạo bài thuyết trình GIÁO DỤC CÓ CHUYỂN ĐỘNG bằng tiếng Việt, thiết kế trực quan, hiện đại, dễ đọc, phù hợp học sinh. Tên: " + title + ". Dùng đúng dàn ý slide được cung cấp. ƯU TIÊN HIỆU ỨNG: nếu công cụ tạo thiết kế hỗ trợ, hãy tự áp dụng hiệu ứng chuyển trang tinh tế và hoạt ảnh cho tiêu đề, nội dung, hình ảnh, biểu đồ; chọn hiệu ứng riêng phù hợp mục đích từng trang, cho nội dung xuất hiện theo trình tự dễ theo dõi, tốc độ vừa phải, đồng bộ và nhất quán. Tránh hiệu ứng gây rối, không lạm dụng chuyển động. Không thay thế nội dung bằng mô tả hiệu ứng.").slice(0, 5000);
    const response = await fetch(CANVA_API + "/generations", {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ brief, design_type: { type: "preset", name: "presentation" }, outline: { sections: outline } })
    });
    if (!response.ok) return json({ error: "Canva chưa tạo được thiết kế: " + await canvaError(response) }, response.status === 402 ? 402 : 502);
    const data = await response.json();
    return json({ job: data.job, preview_api: true });
  }

  if (path.startsWith("/api/canva/jobs/") && request.method === "GET") {
    const token = await accessToken(request, env);
    if (!token) return json({ error: "Hãy kết nối lại Canva." }, 401);
    const jobId = path.slice("/api/canva/jobs/".length);
    if (!jobId || jobId.length > 100) return json({ error: "Mã tác vụ không hợp lệ." }, 400);
    const response = await fetch(CANVA_API + "/generations/" + encodeURIComponent(jobId), {
      headers: { Authorization: "Bearer " + token }
    });
    if (!response.ok) return json({ error: "Không lấy được trạng thái thiết kế: " + await canvaError(response) }, 502);
    return json(await response.json());
  }

  return json({ error: "Phương thức Canva không được hỗ trợ." }, 405);
}
