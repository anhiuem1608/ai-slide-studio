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
          gemini: Boolean(env.GEMINI_API_KEY),
          claude: Boolean(env.ANTHROPIC_API_KEY),
          grok: Boolean(env.XAI_API_KEY)
        }
      });
    }

    if (url.pathname === "/api/health") {
      return json({ ok: true, service: "AI Slide Studio", version: "1.2.0" });
    }

    if (url.pathname === "/api/generate") {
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
      const provider = cleanField(input.provider, 20).toLowerCase() || "gemini";
      if (!["gemini", "claude", "grok"].includes(provider)) {
        return json({ error: "Nhà cung cấp AI không hợp lệ." }, 400);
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
          console.error("Invalid Gemini response", error.message, payload.candidates?.[0]?.finishReason);
          return json({ error: "AI trả về nội dung chưa đúng cấu trúc. Vui lòng bấm tạo lại." }, 502);
        }

        return json(deck);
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
