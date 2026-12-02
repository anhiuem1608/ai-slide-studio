import { handleCanvaRequest } from "./canva.js";

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

function cleanField(value, maxLength = 120) {
  return String(value ?? "").trim().slice(0, maxLength);
}

function parseModelJson(raw) {
  const text = String(raw || "").trim().replace(/^\u0060\u0060\u0060(?:json)?\s*/i, "").replace(/\s*\u0060\u0060\u0060$/, "");
  return JSON.parse(text);
}

function normalizeDeck(value) {
  if (!value || typeof value !== "object" || !Array.isArray(value.slides)) {
    throw new Error("INVALID_DECK");
  }

  const slides = value.slides
    .filter((slide) => slide && typeof slide === "object")
    .slice(0, 12)
    .map((slide) => ({
      title: cleanField(slide.title, 180),
      purpose: cleanField(slide.purpose, 320),
      bullets: Array.isArray(slide.bullets)
        ? slide.bullets.slice(0, 6).map((item) => cleanField(item, 300)).filter(Boolean)
        : [],
      visual_suggestion: cleanField(slide.visual_suggestion, 300)
    }))
    .filter((slide) => slide.title && slide.bullets.length);

  if (slides.length < 5) throw new Error("INVALID_DECK");
  return {
    title: cleanField(value.title, 180) || "Bài giảng được tạo bởi AI Slide Studio",
    slides
  };
}

const DECK_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["title", "slides"],
  properties: {
    title: { type: "string" },
    slides: {
      type: "array",
      minItems: 5,
      maxItems: 12,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["title", "purpose", "bullets", "visual_suggestion"],
        properties: {
          title: { type: "string" },
          purpose: { type: "string" },
          bullets: { type: "array", items: { type: "string" } },
          visual_suggestion: { type: "string" }
        }
      }
    }
  }
};

async function callOpenAI(prompt, env, schema = null) {
  if (!env.OPENAI_API_KEY) throw new Error("PROVIDER_NOT_CONFIGURED:ChatGPT");
  const model = cleanField(env.OPENAI_MODEL, 100) || "gpt-6.2-astra";
  const body = {
    model,
    input: prompt,
    max_output_tokens: schema ? 7000 : 2500
  };
  if (schema) {
    body.text = { format: { type: "json_schema", name: "slide_deck", strict: true, schema } };
  }
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "authorization": "Bearer " + env.OPENAI_API_KEY
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60000)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.error("OpenAI API error", response.status, payload?.error?.message || "Unknown error");
    throw new Error(response.status === 429 ? "ChatGPT đang quá tải hoặc đã hết hạn mức API." : "OpenAI API chưa phản hồi thành công.");
  }
  const raw = payload.output_text || (payload.output || [])
    .flatMap((item) => item.content || [])
    .filter((part) => part.type === "output_text" || part.type === "text")
    .map((part) => part.text || "")
    .join("").trim();
  if (!raw) throw new Error("ChatGPT chưa trả về nội dung.");
  return raw;
}

async function generateTeamDeck({ requestText, subject, level, grade, env }) {
  const brief = `YÊU CẦU NGƯỜI DÙNG: ${requestText}
MÔN HỌC: ${subject}
CẤP HỌC: ${level}
LỚP: ${grade}`;

  // ChatGPT đóng vai CEO kiêm trưởng nhóm: trực tiếp định hướng sản phẩm và giao việc.
  const assignments = await callOpenAI(
    "Bạn là ChatGPT, CEO kiêm trưởng nhóm thiết kế bài giảng. Hãy phân tích yêu cầu và viết một bản giao việc ngắn, rõ ràng cho 3 cộng sự: Gemini nghiên cứu kiến thức và ví dụ; Claude biên tập sư phạm, kiểm tra mạch lạc; Grok đề xuất ý tưởng sáng tạo, hoạt động tương tác và cách trình bày. Đồng thời nêu định hướng cấu trúc bài giảng. Không tạo slide cuối cùng ở bước này.\\n\\n" + brief,
    env
  );

  const agentPrompt = (role, task) =>
    "Bạn là thành viên trong nhóm AI Slide Studio. Hãy hoàn thành phần việc được giao một cách chính xác, hữu ích cho bài giảng học sinh Việt Nam. Trả lời bằng tiếng Việt, có tiêu đề và các ý rõ ràng. Không tự bịa nguồn hoặc dữ kiện.\\n\\nVAI TRÒ: " + role +
    "\\nNHIỆM VỤ: " + task + "\\n\\nGIAO VIỆC CỦA CEO:\\n" + assignments + "\\n\\n" + brief;

  const [geminiWork, claudeWork, grokWork] = await Promise.all([
    callTextModel("gemini", agentPrompt("Gemini – nghiên cứu", "Tìm và hệ thống hóa kiến thức cốt lõi, định nghĩa, ví dụ thực tế, dữ kiện cần lưu ý và các hiểu lầm phổ biến."), env),
    callTextModel("claude", agentPrompt("Claude – biên tập sư phạm", "Đề xuất cách giải thích dễ hiểu theo đối tượng học, trình tự giảng dạy, câu hỏi kiểm tra hiểu bài và rà soát logic."), env),
    callTextModel("grok", agentPrompt("Grok – sáng tạo và phản biện", "Đề xuất cách mở bài hấp dẫn, hoạt động tương tác, phép so sánh/hình ảnh trực quan và phản biện điểm có thể gây nhàm chán hoặc khó hiểu."), env)
  ]);

  // CEO trực tiếp viết và tổng hợp deck cuối cùng từ kết quả của cả nhóm.
  const finalPrompt = "Bạn là ChatGPT, CEO kiêm trưởng nhóm và cũng là người trực tiếp chịu trách nhiệm viết bộ slide cuối cùng. Hãy đọc yêu cầu, định hướng của bạn và đóng góp của cả ba cộng sự; chọn lọc, đối chiếu, loại bỏ nội dung trùng lặp hoặc thiếu chắc chắn; rồi tự tổng hợp thành một bài giảng hoàn chỉnh. Không chia slide theo từng AI. Tạo 8–10 slide có trình tự sư phạm tự nhiên, nội dung cụ thể, dễ hiểu, mỗi slide 2–5 gạch đầu dòng ngắn và gợi ý hình ảnh/bố cục Canva rõ ràng. Nếu có điểm chưa chắc chắn, diễn đạt thận trọng thay vì bịa đặt. Chỉ trả JSON theo schema.\\n\\n" +
    brief + "\\n\\nĐỊNH HƯỚNG CEO:\\n" + assignments +
    "\\n\\nĐÓNG GÓP GEMINI – NGHIÊN CỨU:\\n" + geminiWork +
    "\\n\\nĐÓNG GÓP CLAUDE – SƯ PHẠM:\\n" + claudeWork +
    "\\n\\nĐÓNG GÓP GROK – SÁNG TẠO/PHẢN BIỆN:\\n" + grokWork;
  const rawDeck = await callOpenAI(finalPrompt, env, DECK_SCHEMA);
  return {
    deck: normalizeDeck(parseModelJson(rawDeck)),
    team: { ceo: "ChatGPT", members: ["Gemini", "Claude", "Grok"], workflow: "CEO giao việc → 3 AI cộng sự thực hiện song song → ChatGPT tổng hợp và trực tiếp hoàn thiện slide" }
  };
}

async function callTextModel(provider, prompt, env) {
  if (provider === "claude") {
    if (!env.ANTHROPIC_API_KEY) throw new Error("PROVIDER_NOT_CONFIGURED:Claude");
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": env.ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01"
      },
      body: JSON.stringify({
        model: cleanField(env.CLAUDE_MODEL, 100) || "claude-opus-5-5",
        max_tokens: 7000,
        messages: [{ role: "user", content: prompt }],
        output_config: { format: { type: "json_schema", schema: DECK_SCHEMA } }
      }),
      signal: AbortSignal.timeout(60000)
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      console.error("Claude API error", response.status, payload?.error?.message || "Unknown error");
      throw new Error(response.status === 429 ? "AI đang quá tải hoặc đã hết hạn mức Claude." : "Claude API chưa phản hồi thành công.");
    }
    const raw = (payload.content || []).filter((part) => part.type === "text").map((part) => part.text || "").join("").trim();
    if (!raw) throw new Error("Claude chưa trả về nội dung.");
    return raw;
  }

  if (provider === "grok") {
    if (!env.XAI_API_KEY) throw new Error("PROVIDER_NOT_CONFIGURED:Grok");
    const response = await fetch("https://api.x.ai/v1/responses", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "authorization": "Bearer " + env.XAI_API_KEY
      },
      body: JSON.stringify({
        model: cleanField(env.XAI_MODEL, 100) || "grok-4.7",
        input: [{ role: "user", content: [{ type: "input_text", text: prompt }] }],
        text: { format: { type: "json_object" } },
        max_output_tokens: 7000
      }),
      signal: AbortSignal.timeout(60000)
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      console.error("xAI API error", response.status, payload?.error?.message || "Unknown error");
      throw new Error(response.status === 429 ? "Grok đang quá tải hoặc đã hết hạn mức." : "Grok API chưa phản hồi thành công.");
    }
    const raw = (payload.output || []).flatMap((item) => item.content || []).filter((part) => part.type === "output_text" || part.type === "text").map((part) => part.text || "").join("").trim();
    if (!raw) throw new Error("Grok chưa trả về nội dung.");
    return raw;
  }

  if (provider !== "gemini") throw new Error("INVALID_PROVIDER");
  if (!env.GEMINI_API_KEY) throw new Error("PROVIDER_NOT_CONFIGURED:Gemini");
  const model = cleanField(env.GEMINI_MODEL, 100) || "gemini-3.1-flash-lite";
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: "application/json", temperature: 0.55, maxOutputTokens: 7000 }
      }),
      signal: AbortSignal.timeout(45000)
    }
  );
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.error("Gemini API error", response.status, payload?.error?.message || "Unknown error");
    throw new Error(response.status === 429 ? "Gemini đang quá tải hoặc đã hết hạn mức." : "Gemini API chưa phản hồi thành công.");
  }
  const raw = payload.candidates?.[0]?.content?.parts?.map((part) => part.text || "").join("").trim();
  if (!raw) throw new Error("Gemini chưa tạo được nội dung.");
  return raw;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    const canvaResponse = await handleCanvaRequest(request, env);
    if (canvaResponse) return canvaResponse;

    if (url.pathname === "/api/providers" && request.method === "GET") {
      return json({
        providers: {
          chatgpt: Boolean(env.OPENAI_API_KEY),
          gemini: Boolean(env.GEMINI_API_KEY),
          claude: Boolean(env.ANTHROPIC_API_KEY),
          grok: Boolean(env.XAI_API_KEY),
          team: Boolean(env.OPENAI_API_KEY && env.GEMINI_API_KEY && env.ANTHROPIC_API_KEY && env.XAI_API_KEY)
        }
      });
    }

    if (url.pathname === "/api/health") {
      return json({ ok: true, service: "AI Slide Studio", version: "1.4.0" });
    }

    if (url.pathname === "/api/generate" || url.pathname === "/api/team/generate") {
      if (request.method !== "POST") {
        return json({ error: "Phương thức không được hỗ trợ." }, 405);
      }

      let input;
      try {
        input = await request.json();
      } catch {
        return json({ error: "Dữ liệu gửi lên không hợp lệ." }, 400);
      }

      if (!input || typeof input !== "object" || Array.isArray(input)) {
        return json({ error: "Dữ liệu yêu cầu không hợp lệ." }, 400);
      }

      const requestText = cleanField(input.request, 4000);
      if (!requestText) {
        return json({ error: "Hãy nhập yêu cầu tạo slide." }, 400);
      }
      if (String(input.request).length > 4000) {
        return json({ error: "Yêu cầu quá dài (tối đa 4.000 ký tự)." }, 400);
      }

      const subject = cleanField(input.subject, 100) || "Không chỉ định";
      const level = cleanField(input.level, 80) || "Không chỉ định";
      const grade = cleanField(input.grade, 80) || "Không chỉ định";
      const teamMode = url.pathname === "/api/team/generate" || input.mode === "team";
      const provider = cleanField(input.provider, 20).toLowerCase() || "gemini";
      if (!teamMode && !["gemini", "claude", "grok"].includes(provider)) {
        return json({ error: "Nhà cung cấp AI không hợp lệ." }, 400);
      }
      if (teamMode) {
        const missing = [
          ["OPENAI_API_KEY", "ChatGPT"],
          ["GEMINI_API_KEY", "Gemini"],
          ["ANTHROPIC_API_KEY", "Claude"],
          ["XAI_API_KEY", "Grok"]
        ].filter(([key]) => !env[key]).map(([, name]) => name);
        if (missing.length) {
          return json({ error: "Nhóm AI chưa sẵn sàng. Cần cấu hình API key cho: " + missing.join(", ") + "." }, 503);
        }
      }

      const prompt = `Bạn là chuyên gia thiết kế bài giảng, phương pháp sư phạm và trình bày trực quan cho học sinh Việt Nam.

NHIỆM VỤ
Tạo nội dung cho một bộ slide bài giảng hoàn chỉnh, dễ hiểu, chính xác, có tính tương tác và có thể chuyển thành thiết kế Canva.

THÔNG TIN ĐẦU VÀO
Yêu cầu của người dùng: ${requestText}
Môn học: ${subject}
Cấp học: ${level}
Lớp: ${grade}

NGUYÊN TẮC CHẤT LƯỢNG
- Tạo 8 đến 10 slide, có trình tự sư phạm rõ ràng và không lặp ý.
- Nếu không chỉ định cấp học/lớp, dùng ngôn ngữ phổ thông, dễ tiếp cận; không tự bịa thông tin chương trình chính khóa.
- Bố cục nên có: tiêu đề gây hứng thú, mục tiêu, khởi động/gợi mở, kiến thức theo từng phần, ví dụ hoặc hoạt động thực hành, tổng kết và câu hỏi kiểm tra.
- Điều chỉnh số phần và trình tự theo chủ đề; không ép các mục không phù hợp.
- Mỗi slide có 2 đến 5 gạch đầu dòng ngắn, mỗi ý chỉ truyền tải một thông tin.
- Nội dung phải cụ thể, đúng kiến thức; phân biệt dữ kiện chắc chắn với ví dụ minh họa.
- Gợi ý hình ảnh/biểu đồ/sơ đồ cụ thể, có thể tìm hoặc dựng trong Canva. Tránh gợi ý chung chung như "hình đẹp".
- Không viết lời dẫn dài lên slide. Ưu tiên tiêu đề rõ, từ khóa, ví dụ và hoạt động.

ĐỊNH DẠNG ĐẦU RA
Chỉ trả về JSON hợp lệ, không Markdown, không thêm lời giải thích, theo cấu trúc:
{
  "title": "Tên bộ slide",
  "slides": [
    {
      "title": "Tiêu đề slide",
      "purpose": "Mục đích sư phạm ngắn gọn",
      "bullets": ["Ý chính 1", "Ý chính 2"],
      "visual_suggestion": "Mô tả hình ảnh, sơ đồ hoặc bố cục trực quan cụ thể"
    }
  ]
}`;

      try {
        if (teamMode) {
          const result = await generateTeamDeck({ requestText, subject, level, grade, env });
          return json({ ...result.deck, mode: "team", team: result.team });
        }
        const raw = await callTextModel(provider, prompt, env);
        let deck;
        try {
          deck = normalizeDeck(parseModelJson(raw));
        } catch (error) {
          console.error("Invalid AI response", provider, error.message);
          return json({ error: "AI trả về nội dung chưa đúng cấu trúc. Vui lòng bấm tạo lại." }, 502);
        }
        return json({ ...deck, provider });
      } catch (error) {
        console.error("Generation request failed", provider, error?.name || "Error", error?.message || "");
        if (error?.message?.startsWith("PROVIDER_NOT_CONFIGURED:")) {
          const name = error.message.split(":")[1];
          return json({ error: name + " chưa được cấu hình API key trên Cloudflare." }, 503);
        }
        if (error?.message === "INVALID_PROVIDER") return json({ error: "Nhà cung cấp AI không hợp lệ." }, 400);
        if (error?.name === "TimeoutError" || error?.name === "AbortError") {
          return json({ error: "AI phản hồi quá lâu. Vui lòng thử lại." }, 504);
        }
        return json({ error: error?.message || "Không thể kết nối dịch vụ AI. Vui lòng thử lại." }, 502);
      }
    }

    return env.ASSETS.fetch(request);
  }
};
