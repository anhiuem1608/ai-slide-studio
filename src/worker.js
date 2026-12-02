import { handleCanvaRequest } from "./canva.js";

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}
function cleanField(value, maxLength = 120) {
  return String(value ?? "").trim().slice(0, maxLength);
}
function parseModelJson(raw) {
  const value = String(raw || "").trim()
    .replace(/^`{3}(?:json)?\s*/i, "")
    .replace(/\s*`{3}$/, "");
  return JSON.parse(value);
}
function normalizeDeck(value) {
  if (!value || typeof value !== "object" || !Array.isArray(value.slides)) throw new Error("INVALID_DECK");
  const slides = value.slides.filter((s) => s && typeof s === "object").slice(0, 12).map((s) => ({
    title: cleanField(s.title, 180),
    purpose: cleanField(s.purpose, 320),
    bullets: Array.isArray(s.bullets) ? s.bullets.slice(0, 6).map((x) => cleanField(x, 300)).filter(Boolean) : [],
    visual_suggestion: cleanField(s.visual_suggestion, 300)
  })).filter((s) => s.title && s.bullets.length);
  if (slides.length < 5) throw new Error("INVALID_DECK");
  return { title: cleanField(value.title, 180) || "Bài giảng được tạo bởi AI Slide Studio", slides };
}
const DECK_SCHEMA = {
  type: "object", additionalProperties: false, required: ["title", "slides"],
  properties: {
    title: { type: "string" },
    slides: { type: "array", minItems: 5, maxItems: 12, items: {
      type: "object", additionalProperties: false,
      required: ["title", "purpose", "bullets", "visual_suggestion"],
      properties: {
        title: { type: "string" }, purpose: { type: "string" },
        bullets: { type: "array", items: { type: "string" } },
        visual_suggestion: { type: "string" }
      }
    }}
  }
};

async function readResponse(response, provider) {
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.error(provider + " API error", response.status, payload?.error?.message || payload?.message || "Unknown error");
    if (response.status === 429) throw new Error(provider + "_RATE_LIMIT");
    throw new Error(provider + "_API_ERROR_" + response.status);
  }
  return payload;
}
function extractChatText(payload) {
  const value = payload.choices?.[0]?.message?.content;
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) return value.map((x) => x.text || "").join("").trim();
  return "";
}
async function callGeminiWithRetry(prompt, env) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await callGemini(prompt, env);
    } catch (error) {
      if (!String(error?.message || "").startsWith("Gemini_API_ERROR_503") || attempt === 2) throw error;
      const delay = 1000 * (2 ** attempt) + Math.floor(Math.random() * 350);
      console.warn("Gemini temporarily unavailable; retrying:", { attempt: attempt + 1, delay });
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
}
async function callGemini(prompt, env) {
  if (!env.GEMINI_API_KEY) throw new Error("PROVIDER_NOT_CONFIGURED:Gemini");
  const model = cleanField(env.GEMINI_MODEL, 100) || "gemini-3.5-flash-lite";
  const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent", {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: "application/json", temperature: 0.55, maxOutputTokens: 7000 }
    }),
    signal: AbortSignal.timeout(60000)
  });
  const payload = await readResponse(response, "Gemini");
  const raw = payload.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("").trim();
  if (!raw) throw new Error("Gemini_EMPTY_RESPONSE");
  return raw;
}
async function callGroq(prompt, env) {
  if (!env.GROQ_API_KEY) throw new Error("PROVIDER_NOT_CONFIGURED:Groq");
  const model = cleanField(env.GROQ_MODEL, 120) || "openai/gpt-oss-120b";
  const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + env.GROQ_API_KEY },
    body: JSON.stringify({ model, messages: [{ role: "user", content: prompt }], temperature: 0.5, max_tokens: 4500 }),
    signal: AbortSignal.timeout(60000)
  });
  const payload = await readResponse(response, "Groq");
  const raw = extractChatText(payload);
  if (!raw) throw new Error("Groq_EMPTY_RESPONSE");
  return raw;
}
async function callCloudflare(prompt, env) {
  if (!env.AI || typeof env.AI.run !== "function") throw new Error("PROVIDER_NOT_CONFIGURED:Cloudflare Workers AI binding AI");
  const model = cleanField(env.CLOUDFLARE_AI_MODEL, 140) || "@cf/zai-org/glm-4.7-flash";
  const result = await env.AI.run(model, {
    messages: [
      { role: "system", content: "Bạn là chuyên gia sư phạm Việt Nam. Trả lời bằng tiếng Việt, rõ ràng, có căn cứ; không bịa dữ kiện." },
      { role: "user", content: prompt }
    ],
    max_tokens: 4500,
    temperature: 0.45
  });
  const raw = typeof result === "string" ? result :
    (result?.response || result?.output || result?.result ||
     result?.choices?.[0]?.message?.content ||
     result?.content?.[0]?.text || "");
  const normalized = Array.isArray(raw) ? raw.map(part => typeof part === "string" ? part : (part?.text || "")).join("") : raw;
  if (!normalized || !String(normalized).trim()) throw new Error("Cloudflare_EMPTY_RESPONSE");
  return String(normalized).trim();
}
async function callOpenRouter(prompt, env) {
  if (!env.OPENROUTER_API_KEY) throw new Error("PROVIDER_NOT_CONFIGURED:OpenRouter");
  const model = cleanField(env.OPENROUTER_MODEL, 140) || "openrouter/free";
  const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer " + env.OPENROUTER_API_KEY,
      "HTTP-Referer": "https://ai-slide-studio.h9w2p65myd.workers.dev",
      "X-Title": "AI Slide Studio"
    },
    body: JSON.stringify({ model, messages: [{ role: "user", content: prompt }], temperature: 0.8, max_tokens: 4500 }),
    signal: AbortSignal.timeout(60000)
  });
  const payload = await readResponse(response, "OpenRouter");
  const raw = extractChatText(payload);
  if (!raw) throw new Error("OpenRouter_EMPTY_RESPONSE");
  return { text: raw, model: payload.model || model };
}
async function callProvider(provider, prompt, env) {
  if (provider === "gemini") return callGemini(prompt, env);
  if (provider === "groq") return callGroq(prompt, env);
  if (provider === "cloudflare") return callCloudflare(prompt, env);
  if (provider === "openrouter") {
    const result = await callOpenRouter(prompt, env);
    return result.text;
  }
  throw new Error("INVALID_PROVIDER");
}
function buildBrief(requestText, subject, level, grade) {
  return "YÊU CẦU: " + requestText + "\nMÔN HỌC: " + subject + "\nCẤP HỌC: " + level + "\nLỚP: " + grade;
}
function agentPrompt(role, task, brief, direction) {
  return "Bạn là thành viên chuyên môn của AI Slide Studio. Trả lời bằng tiếng Việt, chính xác, có cấu trúc. Không bịa nguồn hoặc dữ kiện.\nVAI TRÒ: " + role + "\nNHIỆM VỤ: " + task + "\nĐỊNH HƯỚNG CỦA CEO GEMINI:\n" + direction + "\n\n" + brief;
}
async function generateTeamDeck({ requestText, subject, level, grade, env }) {
  const brief = buildBrief(requestText, subject, level, grade);
  const organization = await env.CANVA_SESSIONS.get("company:approved-organization:v2", "json").catch(() => null);
  const workforce = (directorId) => {
    const director = organization?.directors?.find(item => item.id === directorId);
    if (!director) return "Chưa có cơ cấu nhân sự được duyệt; hãy thực hiện nhiệm vụ theo chuyên môn của giám đốc.";
    return JSON.stringify({ director: director.name, departments: (director.departments || []).map(dep => ({
      name: dep.name, mission: dep.mission, agents: (dep.agents || []).map(agent => ({ role: agent.role, task: agent.task }))
    })) });
  };
  const allWorkforce = (organization?.directors || []).map(d => ({
    director: d.name, departments: (d.departments || []).map(dep => ({
      name: dep.name, agents: (dep.agents || []).map(agent => agent.role)
    }))
  }));
  let directionRaw;
  try {
    directionRaw = await callGeminiWithRetry(
    "Bạn là Gemini, CEO kiêm điều phối trưởng của AI Slide Studio. Phân tích yêu cầu và giao nhiệm vụ cho 3 giám đốc: Groq nghiên cứu kiến thức, Cloudflare Workers AI biên tập sư phạm, OpenRouter phản biện sáng tạo. Hãy chọn đúng phòng ban và Agent đã được duyệt trong cơ cấu; không tự bịa tên nhân sự. Mỗi giám đốc có thể giao từ 1 đến 3 nhiệm vụ cho các phòng ban/Agent khác nhau trong khối, chỉ chọn những vị trí thực sự cần. Xác định phòng ban nào cần phối hợp trực tiếp với phòng ban nào. Đề xuất cấu trúc bài học và tiêu chí chất lượng. Chưa tạo slide cuối cùng. Chỉ trả JSON hợp lệ dạng {summary:string,assignments:[{directorId:string,departmentName:string,agentRole:string,task:string,collaboratesWith:string[]}]}. directorId chỉ được là groq, cloudflare hoặc openrouter.\nCƠ CẤU NHÂN SỰ ĐÃ DUYỆT:\n" + JSON.stringify(allWorkforce) + "\n\n" + brief,,
      env
    );
  } catch (error) {
    if (!String(error?.message || "").startsWith("Gemini_API_ERROR_503")) throw error;
    console.warn("Gemini CEO planning unavailable; using a lightweight default plan:", error.message);
    directionRaw = JSON.stringify({ summary: "Gemini đang tạm quá tải; hệ thống dùng phương án điều phối dự phòng để các nhóm chuyên môn vẫn làm việc.", assignments: [] });
  }
  let direction = directionRaw;
  let directionPlan = null;
  try { directionPlan = parseModelJson(directionRaw); direction = JSON.stringify(directionPlan); } catch {}
  // Cost-saving collaboration: reuse the existing three specialist calls; do not add another model round.
  // Groq researches first. Cloudflare reads and critiques Groq's findings. OpenRouter reads both prior outputs.
  const groqWork = await callGroq(agentPrompt(
    "Groq – nghiên cứu nội dung",
    "Hệ thống hóa kiến thức cốt lõi, khái niệm, ví dụ, dữ kiện và các hiểu lầm phổ biến; chỉ nêu điều có cơ sở. Ghi rõ điểm nào cần chuyên gia sư phạm kiểm tra.",
    brief,
    direction + "\\nNHÂN SỰ ĐƯỢC GIAO QUYỀN TRONG KHỐI:\\n" + workforce("groq")
  ), env);
  const pedagogyWork = await callCloudflare(agentPrompt(
    "Cloudflare Workers AI – biên tập sư phạm và phản biện nghiên cứu",
    "Đọc kỹ kết quả nghiên cứu của Groq bên dưới. Hãy chỉ ra nội dung đúng/chưa rõ/cần kiểm chứng; điều chỉnh theo cấp học, trình tự dạy học; đề xuất câu hỏi và hoạt động. Không chỉ lặp lại kết quả của Groq.",
    brief,
    direction + "\\nNHÂN SỰ ĐƯỢC GIAO QUYỀN TRONG KHỐI:\\n" + workforce("cloudflare") +
    "\\n\\nKẾT QUẢ GROQ – HÃY ĐỌC VÀ PHẢN BIỆN TRỰC TIẾP:\\n" + groqWork
  ), env);
  let creativeResult;
  try {
    creativeResult = await callOpenRouter(agentPrompt(
      "OpenRouter – giám đốc sáng tạo, phản biện liên phòng ban",
      "Đọc cả nghiên cứu của Groq và đánh giá sư phạm của Cloudflare. Phát hiện mâu thuẫn, điểm khô khan hoặc khó hiểu; đề xuất cách giải thích/hình ảnh/bố cục và hoạt động sáng tạo nhưng không làm sai kiến thức. Nêu rõ đề xuất nào đang phản biện hoặc cải thiện ý của hai nhóm trước.",
      brief,
      direction + "\\nNHÂN SỰ ĐƯỢC GIAO QUYỀN TRONG KHỐI:\\n" + workforce("openrouter") +
      "\\n\\nKẾT QUẢ GROQ – NGHIÊN CỨU:\\n" + groqWork +
      "\\n\\nKẾT QUẢ CLOUDFLARE – PHẢN BIỆN SƯ PHẠM:\\n" + pedagogyWork
    ), env);
  } catch (error) {
    console.error("OpenRouter specialist unavailable; continuing without its contribution:", error?.message || "unknown error");
    creativeResult = { text: "OpenRouter tạm thời không trả nội dung. Gemini sẽ tự đảm nhiệm phần sáng tạo dựa trên nghiên cứu của Groq và đánh giá sư phạm của Cloudflare.", model: "unavailable" };
  }
  const creativeWork = creativeResult.text;
  const finalPrompt = "Bạn là Gemini, CEO kiêm người chịu trách nhiệm cuối cùng về chất lượng. Tổng hợp yêu cầu và đóng góp của Groq, Cloudflare Workers AI, OpenRouter. Đối chiếu, loại bỏ ý trùng lặp hoặc thiếu chắc chắn; tạo bộ slide hoàn chỉnh bằng tiếng Việt. Tạo 8–10 slide theo mạch sư phạm tự nhiên, 2–5 gạch đầu dòng ngắn mỗi slide, ví dụ cụ thể và gợi ý hình ảnh/bố cục Canva rõ ràng. Có mở bài, mục tiêu, kiến thức, hoạt động/ví dụ, tổng kết và câu hỏi kiểm tra khi phù hợp. Không bịa dữ kiện. Chỉ trả JSON hợp lệ theo cấu trúc {title:string,slides:[{title:string,purpose:string,bullets:string[],visual_suggestion:string}]}.\n\n" +
    brief + "\n\nĐỊNH HƯỚNG CEO:\n" + direction +
    "\n\nNHÂN SỰ CỦA KHỐI ĐIỀU HÀNH GEMINI:\n" + workforce("gemini") +
    "\n\nCƠ CẤU NHÂN SỰ ĐƯỢC DUYỆT TOÀN CÔNG TY:\n" + JSON.stringify(allWorkforce) +
    "\n\nGROQ – NGHIÊN CỨU:\n" + groqWork +
    "\n\nCLOUDFLARE – SƯ PHẠM:\n" + pedagogyWork +
    "\n\nOPENROUTER – SÁNG TẠO/PHẢN BIỆN:\n" + creativeWork;
  let rawDeck;
  try {
    rawDeck = await callGeminiWithRetry(finalPrompt, env);
  } catch (error) {
    if (!String(error?.message || "").startsWith("Gemini_API_ERROR_503")) throw error;
    console.warn("Gemini final synthesis unavailable; Groq is providing the emergency final deck:", error.message);
    rawDeck = await callGroq(finalPrompt.replace("Bạn là Gemini, CEO kiêm người chịu trách nhiệm cuối cùng về chất lượng.", "Bạn là chuyên gia tổng hợp dự phòng của AI Slide Studio. Hãy tổng hợp và chịu trách nhiệm tạo bộ slide hoàn chỉnh."), env);
  }
  const deck = normalizeDeck(parseModelJson(rawDeck));
  const plannedAssignments = Array.isArray(directionPlan?.assignments) ? directionPlan.assignments : [];
  const workAssignments = (organization?.directors || []).flatMap((director) => {
    const plans = plannedAssignments.filter(item => item.directorId === director.id).slice(0, 3);
    const selectedPlans = plans.length ? plans : [null];
    return selectedPlans.map((plan) => {
      const departments = director.departments || [];
      const department = departments.find(item => plan && item.name.toLowerCase() === String(plan.departmentName || "").trim().toLowerCase() && (item.agents || []).length)
        || departments.find(item => (item.agents || []).length);
      if (!department) return null;
      const agent = (department.agents || []).find(item => plan && item.role.toLowerCase() === String(plan.agentRole || "").trim().toLowerCase())
        || department.agents[0];
      return {
        directorId: director.id,
        directorName: director.name,
        departmentName: department.name,
        agentRole: agent.role,
        task: cleanField(plan?.task, 700) || department.mission || director.mission,
        collaboratesWith: Array.isArray(plan?.collaboratesWith) ? plan.collaboratesWith.filter(id => ["groq","cloudflare","openrouter"].includes(id)) : []
      };
    });
  }).filter(Boolean);
  return {
    deck,
    workAssignments,
    team: {
      ceo: "Gemini",
      members: ["Groq", "Cloudflare Workers AI", "OpenRouter"],
      workflow: "Gemini giao việc → Groq nghiên cứu → Cloudflare đọc và phản biện nghiên cứu → OpenRouter đọc cả hai kết quả và phản biện sáng tạo → Gemini tổng hợp, kiểm tra và hoàn thiện; tái sử dụng đúng 3 lượt gọi chuyên gia, không phát sinh lượt gọi AI bổ sung",
      models: {
        gemini: cleanField(env.GEMINI_MODEL, 100) || "gemini-3.5-flash-lite",
        groq: cleanField(env.GROQ_MODEL, 120) || "openai/gpt-oss-120b",
        cloudflare: cleanField(env.CLOUDFLARE_AI_MODEL, 140) || "@cf/zai-org/glm-4.7-flash",
        openrouter: tasks[2].model
      }
    }
  };
}
function publicError(error) {
  const message = String(error?.message || "");
  if (message.startsWith("PROVIDER_NOT_CONFIGURED:")) return message.split(":")[1] + " chưa được cấu hình.";
  if (message.endsWith("_RATE_LIMIT")) return "AI " + message.replace("_RATE_LIMIT", "") + " đã hết hạn mức tạm thời. Hãy thử lại sau.";
  const emptyMatch = message.match(/^(Gemini|Groq|Cloudflare|OpenRouter)_EMPTY_RESPONSE$/);
  if (emptyMatch) return "AI " + emptyMatch[1] + " đã phản hồi nhưng không gửi nội dung. Có thể model đang quá tải hoặc trả sai định dạng. Hãy thử lại.";
  const apiMatch = message.match(/^(Gemini|Groq|Cloudflare|OpenRouter)_API_ERROR_([0-9]{3})$/);
  if (apiMatch) {
    const status = Number(apiMatch[2]);
    if (status === 401 || status === 403) return "AI " + apiMatch[1] + " từ chối xác thực (HTTP " + status + "). Hãy kiểm tra API key hoặc quyền truy cập model trong Cloudflare.";
    if (status === 404) return "Không tìm thấy model hoặc endpoint của AI " + apiMatch[1] + " (HTTP 404). Cần kiểm tra tên model.";
    if (status === 429) return "AI " + apiMatch[1] + " đã hết hạn mức hoặc bị giới hạn tần suất (HTTP 429). Hãy thử lại sau.";
    return "AI " + apiMatch[1] + " đang gặp lỗi từ dịch vụ (HTTP " + status + "). Hãy thử lại sau.";
  }
  if (message.endsWith("_API_ERROR")) return "Một dịch vụ AI đang gặp lỗi kết nối. Vui lòng thử lại.";
  if (message === "INVALID_PROVIDER") return "Nhà cung cấp AI không hợp lệ.";
  if (message === "INVALID_DECK") return "Bộ slide AI trả về chưa đạt cấu trúc yêu cầu. Hãy thử lại.";
  if (error instanceof SyntaxError) return "AI Gemini đã trả về dữ liệu không đúng định dạng JSON. Hãy thử lại; tao đang theo dõi lỗi này để xử lý tiếp.";
  if (error instanceof TypeError) return "Kết nối tới một dịch vụ AI bị gián đoạn. Hãy thử lại sau.";
  if (error?.name === "TimeoutError" || error?.name === "AbortError") return "AI phản hồi quá lâu. Vui lòng thử lại.";
  return "Không thể tạo slide lúc này. Vui lòng thử lại.";
}


function normalizeDirectorStructure(value, fallback) {
  const source = value && typeof value === "object" ? value : {};
  const departments = Array.isArray(source.departments) ? source.departments.slice(0, 6).map((department) => ({
    name: cleanField(department?.name, 100) || "Phòng chuyên môn",
    mission: cleanField(department?.mission, 260),
    agents: Array.isArray(department?.agents) ? department.agents.slice(0, 4).map((agent) => ({
      role: cleanField(agent?.role, 90) || "Agent chuyên trách",
      task: cleanField(agent?.task, 220)
    })) : []
  })) : [];
  if (!departments.length) throw new Error("INVALID_ORG_STRUCTURE");
  return { ...fallback, departments };
}
async function generateCompanyStructure(env) {
  const directors = [
    { id: "gemini", name: "Gemini", title: "Giám đốc điều hành & chiến lược", provider: "gemini", mission: "Điều hành, chiến lược, phân bổ nguồn lực, điều phối dự án và kiểm định chất lượng cuối cùng." },
    { id: "groq", name: "Groq", title: "Giám đốc nghiên cứu & tri thức", provider: "groq", mission: "Nghiên cứu học thuật, chuyên gia môn học, kiểm chứng dữ kiện và thư viện học liệu." },
    { id: "cloudflare", name: "Cloudflare Workers AI", title: "Giám đốc học thuật & sư phạm", provider: "cloudflare", mission: "Thiết kế sư phạm, phân hóa theo cấp học, đánh giá, hoạt động và trải nghiệm học tập." },
    { id: "openrouter", name: "OpenRouter", title: "Giám đốc sáng tạo & thiết kế", provider: "openrouter", mission: "Sáng tạo ý tưởng, thiết kế hình ảnh, bố cục Canva, kể chuyện và tương tác." }
  ];
  const proposals = await Promise.all(directors.map(async (director) => {
    const prompt = "Bạn là " + director.name + ", giám đốc phụ trách " + director.title + " tại AI Slide Studio. Sứ mệnh: " + director.mission + "\nBạn có toàn quyền chủ động thiết kế nhân sự trong phạm vi bộ phận mình phụ trách. Đề xuất tối đa 6 phòng ban, mỗi phòng tối đa 4 Agent. Chỉ tạo vị trí thực sự cần thiết, phân biệt rõ nhiệm vụ, có thể đề xuất cơ cấu chuyên biệt theo sứ mệnh. Không cần hỏi người dùng. Chỉ đề xuất vị trí cần thiết, có nhiệm vụ khác biệt, không trùng lặp. Trả lời tiếng Việt, chỉ JSON dạng {departments:[{name:string,mission:string,agents:[{role:string,task:string}]}]}. Không markdown.";
    const raw = director.provider === "gemini" ? await callGemini(prompt, env) : await callProvider(director.provider, prompt, env);
    return { ...normalizeDirectorStructure(parseModelJson(raw), director), provider: director.provider };
  }));
  const reviewPrompt = "Bạn là GEMINI, CEO có quyền phê duyệt cuối cùng. Thẩm định từng phòng ban và từng Agent trong đề xuất dưới đây. Chỉ duyệt vị trí cần thiết, có chức năng rõ ràng, không trùng lặp. Có thể từ chối bất kỳ đề xuất nào không cần thiết. Không tự thêm vị trí mới. Trả JSON hợp lệ dạng {summary:string,decisions:[{directorId:string,departmentName:string,approved:boolean,reason:string,agents:[{role:string,approved:boolean,reason:string}]}]}. Phải có quyết định cho mọi phòng ban và Agent.\nĐỀ XUẤT:\n" + JSON.stringify(proposals.map(d => ({ directorId:d.id, director:d.name, mission:d.mission, departments:d.departments })));
  const review = parseModelJson(await callGemini(reviewPrompt, env));
  if (!review || !Array.isArray(review.decisions)) throw new Error("INVALID_CEO_REVIEW");
  const approvedDirectors = proposals.map((director) => {
    const departments = director.departments.map((department) => {
      const decision = review.decisions.find(item => item.directorId === director.id && String(item.departmentName || "").trim().toLowerCase() === department.name.trim().toLowerCase());
      if (!decision || decision.approved !== true) return null;
      const agents = department.agents.filter(agent => (decision.agents || []).some(item => String(item.role || "").trim().toLowerCase() === agent.role.trim().toLowerCase() && item.approved === true));
      return { ...department, agents };
    }).filter(Boolean);
    return { ...director, departments };
  });
  return { directors:approvedDirectors, review:{ summary:cleanField(review.summary,600) || "Gemini đã thẩm định cơ cấu.", decisions:review.decisions } };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const canvaResponse = await handleCanvaRequest(request, env);
    if (canvaResponse) return canvaResponse;

    if (url.pathname === "/api/health" && request.method === "GET") {
      return json({ ok: true, service: "AI Slide Studio", version: "2.0.0" });
    }
    if (url.pathname === "/api/company/structure") {
      if (request.method !== "POST" && request.method !== "GET") return json({ error: "Phương thức không được hỗ trợ." }, 405);
      const organizationKey = "company:approved-organization:v2";
      if (request.method === "GET") {
        const saved = await env.CANVA_SESSIONS.get(organizationKey, "json");
        return saved ? json(saved) : json({ error: "Company organization has not been initialized." }, 404);
      }
      const saved = await env.CANVA_SESSIONS.get(organizationKey, "json");
      if (saved) return json(saved);
      const missing = [
        ["GEMINI_API_KEY", "Gemini"], ["GROQ_API_KEY", "Groq"],
        ["AI", "Cloudflare Workers AI binding"], ["OPENROUTER_API_KEY", "OpenRouter"]
      ].filter(([key]) => key === "AI" ? !env.AI : !env[key]).map(([, name]) => name);
      if (missing.length) return json({ error: "Chưa đủ cấu hình cho ban điều hành: " + missing.join(", ") + "." }, 503);
      try {
        const result = await generateCompanyStructure(env);
        const organization = { version: 2, authority: "Bốn giám đốc được tự chủ đề xuất và tổ chức nhân sự trong phạm vi phụ trách; Gemini CEO phê duyệt cuối cùng.", directors: result.directors, review: result.review, createdAt: new Date().toISOString() };
        await env.CANVA_SESSIONS.put(organizationKey, JSON.stringify(organization));
        return json(organization);
      } catch (error) {
        console.error("Company organization failed", error?.name || "Error", error?.message || "");
        return json({ error: publicError(error) === "Không thể tạo slide lúc này. Vui lòng thử lại." ? "Một giám đốc AI chưa thể hoàn thành sơ đồ phòng ban. Hãy thử lại sau." : publicError(error) }, 502);
      }
    }
    if (url.pathname === "/api/providers" && request.method === "GET") {
      const providers = {
        gemini: Boolean(env.GEMINI_API_KEY),
        groq: Boolean(env.GROQ_API_KEY),
        cloudflare: Boolean(env.AI && typeof env.AI.run === "function"),
        openrouter: Boolean(env.OPENROUTER_API_KEY)
      };
      return json({ providers: { ...providers, team: Object.values(providers).every(Boolean) } });
    }
    if (url.pathname === "/api/generate" || url.pathname === "/api/team/generate") {
      if (request.method !== "POST") return json({ error: "Phương thức không được hỗ trợ." }, 405);
      let input;
      try { input = await request.json(); } catch { return json({ error: "Dữ liệu gửi lên không hợp lệ." }, 400); }
      if (!input || typeof input !== "object" || Array.isArray(input)) return json({ error: "Dữ liệu yêu cầu không hợp lệ." }, 400);
      const requestText = cleanField(input.request, 4000);
      if (!requestText) return json({ error: "Hãy nhập yêu cầu tạo slide." }, 400);
      if (String(input.request).length > 4000) return json({ error: "Yêu cầu quá dài (tối đa 4.000 ký tự)." }, 400);
      const subject = cleanField(input.subject, 100) || "Không chỉ định";
      const level = cleanField(input.level, 80) || "Không chỉ định";
      const grade = cleanField(input.grade, 80) || "Không chỉ định";
      const teamMode = url.pathname === "/api/team/generate" || input.mode === "team";
      if (teamMode) {
        const missing = [
          ["GEMINI_API_KEY", "Gemini"], ["GROQ_API_KEY", "Groq"],
          ["AI", "Cloudflare Workers AI binding"], ["OPENROUTER_API_KEY", "OpenRouter"]
        ].filter(([key]) => key === "AI" ? !env.AI : !env[key]).map(([, name]) => name);
        if (missing.length) return json({ error: "Đội AI chưa sẵn sàng. Còn thiếu: " + missing.join(", ") + "." }, 503);
      }
      try {
        if (teamMode) {
          const result = await generateTeamDeck({ requestText, subject, level, grade, env });
          return json({ ...result.deck, mode: "team", team: result.team, workAssignments: result.workAssignments });
        }
        const provider = cleanField(input.provider, 20).toLowerCase() || "gemini";
        if (!["gemini", "groq", "cloudflare", "openrouter"].includes(provider)) return json({ error: "Nhà cung cấp AI không hợp lệ." }, 400);
        const prompt = "Tạo bộ slide bài giảng tiếng Việt chất lượng cao, phù hợp học sinh Việt Nam. Tạo 8–10 slide, có trình tự sư phạm, ví dụ/hoạt động phù hợp, mỗi slide 2–5 gạch đầu dòng ngắn và gợi ý hình ảnh Canva cụ thể. Không bịa dữ kiện. Chỉ trả JSON hợp lệ theo cấu trúc {title:string,slides:[{title:string,purpose:string,bullets:string[],visual_suggestion:string}]}.\n\n" + buildBrief(requestText, subject, level, grade);
        const raw = await callProvider(provider, prompt, env);
        return json({ ...normalizeDeck(parseModelJson(raw)), provider });
      } catch (error) {
        console.error("Generation failed", error?.name || "Error", error?.message || "");
        const status = String(error?.message || "").startsWith("PROVIDER_NOT_CONFIGURED:") ? 503 :
          (String(error?.message || "").endsWith("_RATE_LIMIT") ? 429 :
          (error?.name === "TimeoutError" || error?.name === "AbortError" ? 504 : 502));
        return json({ error: publicError(error) }, status);
      }
    }
    return env.ASSETS.fetch(request);
  }
};
