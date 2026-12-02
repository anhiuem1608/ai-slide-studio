# AI Slide Studio

AI Slide Studio turns a short Vietnamese brief into a structured, classroom-ready slide outline that can be transferred into Canva.

## Current MVP

- Responsive Vietnamese interface.
- Required brief; subject, education level, and grade are optional.
- Cloudflare Worker API at `/api/generate`.
- Gemini-powered slide generation with a structured JSON response.
- Output validation and clearer handling for invalid requests, API limits, authentication errors, and timeouts.
- Copy generated slide content and open Canva presentations.

## Deploy on Cloudflare Workers

1. Connect this repository to a Cloudflare Worker using the existing `wrangler.jsonc`.
2. Add `GEMINI_API_KEY` as a Worker secret.
3. Optionally set `GEMINI_MODEL` to a model enabled for your Gemini API key. The current default is `gemini-3.1-flash-lite`.
4. Deploy the Worker.
5. Check `/api/health`, then create a test slide using `/api/generate`.

Never put the Gemini API key in frontend code or commit it to this repository.

## API

### `GET /api/health`

Returns a small health response identifying the service and version.

### `POST /api/generate`

Example request:

```json
{
  "request": "Tạo bài giảng về vòng tuần hoàn của nước, có ví dụ thực tế và câu hỏi tương tác.",
  "subject": "Khoa học tự nhiên",
  "level": "THCS",
  "grade": "Lớp 6"
}
```

Only `request` is required. The other fields are optional. The response contains a title and an array of slides with `title`, `purpose`, `bullets`, and `visual_suggestion`.

## Roadmap

1. Verify the deployed Worker and real Gemini generation using the configured API key.
2. Improve the visual slide editor and provide multiple presentation styles.
3. Configure Canva Connect OAuth and permissions for direct design creation.
4. Add project saving, export, and slide quality checks.

## Canva integration status

The current MVP prepares structured slide content and opens Canva. It does **not** yet create a Canva design automatically. Direct Canva creation requires a separately configured Canva Connect integration and its OAuth credentials/permissions.
