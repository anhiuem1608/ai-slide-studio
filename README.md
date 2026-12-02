# AI Slide Studio

AI Slide Studio turns a short Vietnamese brief into a classroom-ready slide outline that can be sent to Canva.

## Product

- Responsive Vietnamese interface.
- Required brief; subject, education level, and grade are optional.
- Supports all school subjects and education levels.
- Generates 8–10 structured slides with teaching purpose, concise bullets, and Canva visual suggestions.
- Preview and copy the complete slide content.
- Canva Connect OAuth and automatic design-generation workflow (requires Canva app credentials and account eligibility); the generation brief requests restrained page transitions and element animations when Canva's generator supports them.

## Four-AI team (free-tier architecture)

The website uses four AI services:

1. **Gemini — CEO / coordinator**: analyzes the brief, assigns work, reviews contributions, and synthesizes the final slide deck.
2. **Groq — research specialist**: gathers core concepts, examples, factual details, and common misconceptions.
3. **Cloudflare Workers AI — pedagogical editor**: checks age/grade suitability, learning sequence, clarity, and assessment activities.
4. **OpenRouter — creative reviewer**: suggests engaging openings, interactive activities, visual metaphors, and Canva layout ideas.

The three specialist calls run concurrently. Gemini then creates the final deck. ChatGPT in the ChatGPT app can help the owner plan, review, and improve the project, but the website does not call the paid ChatGPT API.

Free tiers have changing quotas and model availability. The app does not intentionally fall back to paid models. When a provider reaches a limit or is unavailable, the request returns an error for the user to retry later.

## Cloudflare configuration

Use the existing Worker and `wrangler.jsonc`.

### Required Worker secrets

- `GEMINI_API_KEY`
- `GROQ_API_KEY`
- `OPENROUTER_API_KEY`

Cloudflare Workers AI uses the `AI` binding configured in `wrangler.jsonc`; it does not require a separate provider API key.

Never put API keys in frontend code, GitHub, or chat. Store them only as Cloudflare Worker secrets.

### Optional model overrides

- `GEMINI_MODEL` — default `gemini-3.5-flash-lite`
- `GROQ_MODEL` — default `openai/gpt-oss-120b`
- `CLOUDFLARE_AI_MODEL` — default `@cf/zai-org/glm-4.7-flash`
- `OPENROUTER_MODEL` — default `openrouter/free`

Model IDs and free-tier access can change. Check the provider's current model catalog and the account's own limits before changing these values.

## Deploy

1. Add the three required secrets to the existing Cloudflare Worker.
2. Confirm the Workers AI `AI` binding is present in the Worker settings (it is declared in `wrangler.jsonc`).
3. Deploy the latest `main` branch to the existing Worker.
4. Open `/api/health` and `/api/providers` to verify the deployment and provider configuration.
5. Submit a small test brief and inspect the generated deck before using Canva.

## API

### `GET /api/health`

Returns service name and version.

### `GET /api/providers`

Returns configuration status for Gemini, Groq, Cloudflare Workers AI, OpenRouter, and the complete team. It does not expose secrets.

### `POST /api/team/generate`

Example:

```json
{
  "mode": "team",
  "request": "Tạo bài giảng về vòng tuần hoàn của nước, có ví dụ thực tế và câu hỏi tương tác.",
  "subject": "Khoa học tự nhiên",
  "level": "THCS",
  "grade": "Lớp 6"
}
```

Only `request` is required. The other fields are optional.

### `POST /api/generate`

Single-provider testing endpoint. Accepted `provider` values: `gemini`, `groq`, `cloudflare`, `openrouter`.

The response includes a title and slides with `title`, `purpose`, `bullets`, and `visual_suggestion`.

## Canva integration

The Canva Connect backend supports OAuth 2.0 Authorization Code + PKCE, encrypted token storage in KV, automatic access-token refresh, and resumable design-generation jobs.

Required Cloudflare secrets after creating a Canva Developer app:

- `CANVA_CLIENT_ID`
- `CANVA_CLIENT_SECRET`
- `SESSION_SECRET`

KV binding: `CANVA_SESSIONS`.

OAuth redirect URL:

```text
https://ai-slide-studio.h9w2p65myd.workers.dev/api/canva/callback
```

Canva design generation remains dependent on Canva account capability and API availability. The integration has not been verified end to end with a real Canva account. Never put the Canva client secret in the browser, GitHub, or chat.

## 3D AI company headquarters

- One continuous floor; no multi-storey building.
- Four directors each have a separate glass-walled private office with a desk and an employee model.
- Each director's approved departments are rendered as separate rooms with up to four seated Agent employees and workstations per room.
- The headquarters includes a shared central coordination hub, room labels, clickable employee/department details, orbit rotation, zoom, top view, and subtle idle animations.
- Gemini remains the final approver of department and Agent proposals.
- The visual employee models represent approved roles. Task execution is coordinated by the corresponding director/provider calls; they are not separate persistent processes or separate API accounts.

## Current implementation status

- [x] Four-provider team architecture and Gemini CEO synthesis.
- [x] Cloudflare Workers AI binding and provider readiness endpoint.
- [x] Automatic company organization on first page load, with Gemini approval and KV persistence.
- [x] Single-floor 3D headquarters with separate private director offices and Agent department rooms.
- [x] Human-shaped employee models, workstations, click-to-inspect details, camera controls, and idle motion.
- [x] Canva OAuth, encrypted token storage, token refresh, capability check, and design-generation job endpoints implemented in source.
- [x] GitHub main branch connected to Cloudflare Workers Builds; latest changes deploy through the configured build trigger.
- [ ] Run live end-to-end generation tests for all four AI providers and the full team workflow.
- [ ] Connect a Canva Developer app by configuring `CANVA_CLIENT_ID` and `CANVA_CLIENT_SECRET` as Cloudflare Worker secrets.
- [ ] Verify Canva OAuth and design generation with an eligible Canva account.

The Canva integration requires the owner to create/authorize a Canva Developer app. Canva's Design Generation API also depends on account capability and may not be available to every account. Free model tiers have quotas and rate limits; this project does not promise unlimited free inference.
