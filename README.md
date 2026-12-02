# AI Slide Studio

AI Slide Studio turns a short Vietnamese brief into a structured, classroom-ready slide outline that can be transferred into Canva.

## Current MVP

- Responsive Vietnamese interface.
- Required brief; subject, education level, and grade are optional.
- Cloudflare Worker API at `/api/generate`.
- Multi-provider slide generation: Gemini, Claude (Anthropic), and Grok (xAI), with a shared validated slide schema.
- Provider selection in the Vietnamese interface and server-side API-key readiness checks.
- Output validation and clearer handling for invalid requests, API limits, authentication errors, and timeouts.
- Preview the generated slides and copy the complete content.
- Canva Connect OAuth with PKCE, encrypted token storage, automatic access-token refresh, and a resumable design-generation job flow (requires Canva app credentials and account eligibility).

## Deploy on Cloudflare Workers

1. Connect this repository to a Cloudflare Worker using the existing `wrangler.jsonc`.
2. Add `GEMINI_API_KEY` as a Worker secret.
3. Optionally set `GEMINI_MODEL` to a model enabled for your Gemini API key. The current default is `gemini-3.1-flash-lite`.
4. Deploy the Worker.
5. Check `/api/health`, then create a test slide using `/api/generate`.

Never put provider API keys in frontend code or commit them to this repository. Store them as Cloudflare Worker secrets.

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
  "grade": "Lớp 6",
  "provider": "gemini"
}
```

Only `request` is required. The other fields are optional. The response contains a title and an array of slides with `title`, `purpose`, `bullets`, and `visual_suggestion`. The `provider` field is optional and defaults to `gemini`; supported values are `gemini`, `claude`, and `grok`.

## AI providers

- Gemini uses the Google Generative Language API.
- Claude uses Anthropic Messages API with JSON-schema constrained output.
- Grok uses the xAI Responses API with structured JSON output.
- Each provider is optional and requires its own paid/API account and API key. The app never sends API keys to the browser.

## Roadmap

1. Verify the deployed Worker and real Gemini generation using the configured API key.
2. Improve the visual slide editor and provide multiple presentation styles.
3. Complete Canva Developer app setup, add the OAuth credentials to Cloudflare, then test Canva authorization and generation end to end.
4. Add project saving, export, and slide quality checks.

## Canva integration status

The app can generate structured slide content immediately. The Canva Connect backend and UI flow are implemented, but direct design creation remains inactive until Canva Developer app credentials are configured and the connected account has the required capability. It has not yet passed an end-to-end test with a real Canva account.


## Canva Connect integration (2026-12-02)

The Worker now includes a backend OAuth 2.0 Authorization Code + PKCE flow and Canva design-generation routes.

### Cloudflare configuration
- KV namespace binding: `CANVA_SESSIONS`
- Secret binding: `SESSION_SECRET` (generated and stored in Cloudflare)
- Required Canva secrets still to be added after creating the Canva Developer app:
  - `CANVA_CLIENT_ID`
  - `CANVA_CLIENT_SECRET`

### Canva Developer app setup
Create a **public or private user app** (not a service app), enable the **Canva REST APIs** integration method, then register this exact OAuth redirect URL in the Canva Developer Portal:

```
https://ai-slide-studio.h9w2p65myd.workers.dev/api/canva/callback
```

Enable both `design:content:write` and `profile:read` scopes. The app uses the public/private user OAuth flow with PKCE. The connected account must also have Canva AI and Magic Design eligibility for the `design_generation` capability.

After creating the app, add `CANVA_CLIENT_ID` and `CANVA_CLIENT_SECRET` as Worker secrets. Never put the client secret in browser code, GitHub, or chat.

### Endpoints
- `GET /api/canva/connect` — begin Canva OAuth
- `GET /api/canva/callback` — validate state and exchange authorization code
- `GET /api/canva/status` — connection status for this browser session
- `POST /api/canva/disconnect` — disconnect this browser session
- `POST /api/canva/generate` — request a Canva presentation from a generated slide outline
- `GET /api/canva/jobs/:jobId` — poll Canva generation

Tokens are encrypted before being stored in Cloudflare KV. The OAuth state and PKCE verifier are short-lived. Expiring access tokens are refreshed automatically, including storage of the rotated refresh token.

### Important Canva API limitation
The current implementation uses Canva's Design Generation API (`POST /v1/generations`) to create editable presentations from a brief and slide outline. The app checks `GET /v1/users/me/capabilities` before enabling generation; the connected Canva account must include the `design_generation` capability. Canva currently documents this API as **Preview** and says public integrations using it will not pass Canva's public app review. It also requires the user's `design_generation` capability and Canva AI credits. Treat this as a private/testing integration until Canva makes the API generally available or an approved stable import workflow replaces it.

### Deployment status
Backend OAuth and generation code has been uploaded to the Cloudflare Worker and a deployment was created. End-to-end Canva authorization cannot be completed until the Developer app is created and its client credentials are configured. The browser UI exposes the connect and generate actions directly from `public/index.html`. The Worker serves the static assets without rewriting the HTML.
