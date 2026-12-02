const corsHeaders = { "content-type": "application/json; charset=utf-8" };

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: corsHeaders });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/health") return json({ ok: true, service: "AI Slide Studio" });
    if (url.pathname === "/api/generate" && request.method === "POST") {
      if (!env.GEMINI_API_KEY) return json({ error: "Thiếu GEMINI_API_KEY trong Cloudflare Worker secrets." }, 503);
      let input;
      try { input = await request.json(); } catch { return json({ error: "Dữ liệu gửi lên không hợp lệ." }, 400); }
      const requestText = String(input.request || "").trim();
      if (!requestText) return json({ error: "Hãy nhập yêu cầu tạo slide." }, 400);
      if (requestText.length > 4000) return json({ error: "Yêu cầu quá dài (tối đa 4.000 ký tự)." }, 400);

      const model = env.GEMINI_MODEL || "gemini-3.1-flash-lite";
      const prompt = `Bạn là chuyên gia thiết kế bài giảng và slide giáo dục tại Việt Nam.
Hãy tạo một bộ slide hoàn chỉnh bằng tiếng Việt theo yêu cầu sau.
Yêu cầu: ${requestText}
Môn học: ${input.subject || "Không chỉ định"}
Cấp học: ${input.level || "Không chỉ định"}
Lớp: ${input.grade || "Không chỉ định"}
Tạo từ 7 đến 10 slide, logic sư phạm, ngôn ngữ phù hợp lứa tuổi. Bao gồm mở đầu, mục tiêu học tập, kiến thức trọng tâm, ví dụ/hoạt động, củng cố và câu hỏi đánh giá.
Chỉ trả về JSON hợp lệ, không Markdown, theo cấu trúc:
{"title":"...","slides":[{"title":"...","purpose":"...","bullets":["..."],"visual_suggestion":"..."}]}
Mỗi slide có 2-5 gạch đầu dòng ngắn gọn. Gợi ý hình ảnh cụ thể, dễ tìm trong Canva.`;
      try {
        const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
          body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseMimeType: "application/json", temperature: 0.7 } })
        });
        const payload = await response.json();
        if (!response.ok) {
          console.error("Gemini API error", response.status, payload);
          return json({ error: "Dịch vụ AI chưa phản hồi thành công. Hãy kiểm tra API key và model trong Cloudflare." }, 502);
        }
        const raw = payload.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("").trim();
        if (!raw) return json({ error: "AI trả về nội dung trống. Hãy thử lại." }, 502);
        let result;
        try { result = JSON.parse(raw); } catch {
          const cleaned = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
          try { result = JSON.parse(cleaned); } catch { return json({ error: "AI trả về định dạng không hợp lệ. Hãy thử lại." }, 502); }
        }
        if (!Array.isArray(result.slides) || !result.slides.length) return json({ error: "AI chưa tạo được danh sách slide hợp lệ." }, 502);
        return json(result);
      } catch (error) {
        console.error("Generation error", error);
        return json({ error: "Không thể kết nối dịch vụ AI. Vui lòng thử lại." }, 502);
      }
    }
    return env.ASSETS.fetch(request);
  }
};