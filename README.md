# AI Slide Studio

AI Slide Studio helps Vietnamese educators create structured lesson slides from a short brief. Lesson, grade level, and class are optional; the request field is required.

## Current MVP

- Responsive Vietnamese interface.
- Required slide brief and optional subject, level, and grade fields.
- Cloudflare Worker API endpoint at `/api/generate`.
- Gemini-powered 7–10 slide outline returned as structured JSON.
- Copy generated slide content and open Canva presentations.

## Deploy on Cloudflare Workers

1. Create a Worker and connect this repository.
2. Set the Worker secret `GEMINI_API_KEY`.
3. Optionally set `GEMINI_MODEL` to a model enabled for your Gemini API key. The default is `gemini-3.1-flash-lite`.
4. Deploy using Wrangler or Cloudflare Builds.
5. Check `/api/health` and create a test slide.

Never put the Gemini API key in frontend code or commit it to this repository.

## Roadmap

1. Verify deployment and AI generation with a real API key.
2. Improve slide pedagogy, layouts, and age-appropriate content.
3. Add direct Canva Connect integration after OAuth app credentials and required permissions are configured.
4. Add export, saved projects, and quality checks.

## Important Canva note

The current MVP prepares structured slide content and opens Canva. It does not yet create a Canva design automatically. Direct Canva creation requires a separately configured Canva Connect integration.
