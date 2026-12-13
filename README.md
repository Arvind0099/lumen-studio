# Lumen Studio

[![CI](https://github.com/Arvind0099/lumen-studio/actions/workflows/ci.yml/badge.svg)](https://github.com/Arvind0099/lumen-studio/actions/workflows/ci.yml)
[![License: AGPL v3](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](LICENSE)

An AI image and writing studio with an OpenAI-compatible HTTP API, running on a single Cloudflare
Worker. Generation runs on Cloudflare Workers AI, spread across a pool of accounts, with an
optional paid FLUX.2 Pro fallback on Azure AI Foundry.

**Live:** https://lumen.arvind.eu.org · **API docs:** https://lumen.arvind.eu.org/docs

![Lumen Studio](docs/images/studio.png)

![API documentation](docs/images/api-docs.png)

The first screenshot shows two images generated on the live site for the prompt in the box.

## How it is built

```mermaid
flowchart LR
  UI["Studio UI<br/>static ES modules"] --> R
  SDK["OpenAI SDKs<br/>/v1/*"] --> R
  subgraph Worker["Cloudflare Worker"]
    R["Router<br/>auth gate, rate limits"] --> Img["image.js"]
    R --> Txt["text.js<br/>streaming"]
    Img --> Pool["pool.js<br/>round-robin, resting, cooldown"]
    Txt --> Pool
  end
  Pool --> E1["Workers AI<br/>engine 1 (binding)"]
  Pool --> EN["Workers AI<br/>engines 2..N (REST)"]
  Pool <--> KV[("KV<br/>shared pool state")]
  Img -. "fallback" .-> AZ["Azure AI Foundry<br/>FLUX.2 Pro, daily cap in KV"]
```

## What it is

- **Studio** at `/`, with two tabs:
  - **Create**: text-to-image with styles, aspect ratios, seeds and batches.
  - **Write**: streaming chat with writing presets.
- **API docs** at `/docs`, with live examples that use your deployed URL.
- **OpenAI-compatible API** at `/v1`: `chat/completions` (with streaming), `images/generations` and `models`. Point any OpenAI SDK at it.
- **Native API** at `/api/*`: one-URL images, streaming text, a prompt enhancer, engine status and the model catalog.

## Features

- Parallel batches of 1 to 4 images. Each take starts on a different engine, so they render at the same time.
- Gallery saved in the browser (IndexedDB). Nothing is stored on the server.
- Lightbox for viewing images full size.
- Prompt enhancer that turns a short idea into a detailed image prompt.
- Reuse, vary and API-link actions on every image.
- Light and dark theme.
- Keyboard shortcuts:
  - `/` focuses the prompt.
  - Ctrl/Cmd+Enter generates.
  - Arrow keys and `D` work in the lightbox.

## Engine pool

Requests are spread round-robin across **engines**. An engine is one Cloudflare account's Workers AI allocation.

- **Engine 1** is the Worker's own `AI` binding.
- **Engines 2 to N** come from secrets:
  - `CF_IMAGE_<n>` holds `label:accountId`. The label only appears in logs.
  - `CF_IMAGE_<n>_TOKEN` holds an API token with Workers AI read/edit permission for that account.
- Up to 20 extra accounts are supported.

When an engine uses its daily free allocation of 10,000 neurons, it rests until 00:00 UTC and the others carry on. That state is shared across Worker instances through the KV namespace bound as `POOL_STATE`. An engine that fails authentication is skipped for 15 minutes.

`GET /api/status` reports each engine as `ready`, `resting` or `unavailable`, plus the reset time and the FLUX.2 Pro allowance. It never exposes account IDs or tokens.

### Capacity per engine

Costs are Workers AI neurons per roughly 1-megapixel image, from `src/models.js`. Images per engine per day = `floor(10000 / cost)`.

| Model | Id | Neurons | Images per engine per day |
|---|---|---|---|
| FLUX.2 Klein 4B (default) | `flux-2-klein-4b` | 105 | 95 |
| FLUX.1 Schnell | `flux-schnell` | 175 | 57 |
| FLUX.2 Klein 9B | `flux-2-klein-9b` | 260 | 38 |
| Leonardo Phoenix 1.0 | `phoenix` | 2,400 | 4 |
| Leonardo Lucid Origin | `lucid-origin` | 2,850 | 3 |
| FLUX.2 Dev | `flux-2-dev` | 3,000 | 3 |
| FLUX.2 Pro (Azure, paid) | `flux-2-pro` | n/a | `AZURE_DAILY_LIMIT` |

With 6 engines, the default model gives about 570 free images a day. Text is much cheaper than images.

## FLUX.2 Pro on Azure AI Foundry (optional, paid)

FLUX.2 Pro is the highest-quality model, served from your own Azure AI Foundry deployment. **It is billed per image to your Azure account.** It is off unless both secrets are set.

- `AZURE_FLUX_URL` and `AZURE_FLUX_KEY` (secrets): the endpoint and key for your deployment.
- `AZURE_FALLBACK` (var, default `"true"`): when every free engine is spent or busy, image requests fall back to FLUX.2 Pro automatically. Fallback responses carry the header `x-fallback: azure`.
- `AZURE_DAILY_LIMIT` (var, default `150`): the most FLUX.2 Pro images per UTC day. The count is kept in KV, so the limit holds across instances.

Set `AZURE_FALLBACK` to `"false"` to stop automatic paid calls. Requests that name `flux-2-pro` explicitly still use Azure.

## Setup and deploy

Requirements: Node.js and a Cloudflare account with Workers AI enabled.

```bash
npm install
```

### Local development

```bash
npm run dev
```

`wrangler dev` reads `.dev.vars` for local secrets. That file is gitignored. The AI binding is remote, so local requests use your real Workers AI allocation.

### Upload secrets

Put your secrets in a temporary `secrets.json`, upload them, then delete the file. It is **not** in `.gitignore`, so do not leave it in the project folder.

```json
{
  "CF_IMAGE_1": "label:<32-hex account id>",
  "CF_IMAGE_1_TOKEN": "cfut_…",
  "CF_IMAGE_2": "label:<32-hex account id>",
  "CF_IMAGE_2_TOKEN": "cfut_…",
  "AZURE_FLUX_URL": "<your Azure FLUX.2 Pro endpoint URL>",
  "AZURE_FLUX_KEY": "<your Azure key>",
  "API_KEY": "<key>,<another key>"
}
```

```bash
npx wrangler secret bulk secrets.json
rm secrets.json
```

Only include the entries you use. `API_KEY` is optional. Without it the API is open (see [Security notes](#security-notes)).

### Deploy

```bash
npm run deploy
```

Create the KV namespace with `npx wrangler kv namespace create POOL_STATE` and put its id in `wrangler.jsonc` in place of `<your-kv-namespace-id>`. Then deploy.

## Configuration

Vars live in `wrangler.jsonc`:

| Var | Default | Purpose |
|---|---|---|
| `DEFAULT_IMAGE_MODEL` | `flux-2-klein-4b` | Image model used when a request names none. |
| `DEFAULT_TEXT_MODEL` | `gpt-oss-120b` | Text model used when a request names none. |
| `ENHANCE_MODEL` | `llama-3.3-70b` | Model behind the prompt enhancer. |
| `PUBLIC_STUDIO` | `"true"` | With `API_KEY` set, `"true"` keeps the studio open to visitors on your site. `"false"` makes the studio ask for the key too. |
| `AZURE_FALLBACK` | `"true"` | Fall back to FLUX.2 Pro when free engines are spent or busy. |
| `AZURE_DAILY_LIMIT` | `"150"` | FLUX.2 Pro images per UTC day. |

Secrets: `API_KEY` (comma-separated keys lock the API), `CF_IMAGE_<n>`, `CF_IMAGE_<n>_TOKEN`, `AZURE_FLUX_URL`, `AZURE_FLUX_KEY`.

Rate limits, per IP and per minute, set in `wrangler.jsonc`:

- Images: 24 per minute (`IMAGE_LIMITER`).
- Text: 30 per minute (`TEXT_LIMITER`).

Requests carrying a valid API key skip these limits.

## Quick API example

Embed an image directly in HTML. The seed comes from the prompt, so the same link always gives the same picture:

```html
<img src="https://lumen.arvind.eu.org/api/image?prompt=a%20cozy%20cabin%20in%20the%20snow&aspect=16:9" alt="A cozy cabin">
```

Generate an image with a key (omit the header if `API_KEY` is not set):

```bash
curl -X POST "https://lumen.arvind.eu.org/api/image" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <your-api-key>" \
  -d '{"prompt":"a koi pond at dusk","style":"watercolor","aspect":"3:4"}' \
  --output koi.jpg
```

Full reference, with parameters, streaming, errors and OpenAI SDK examples: **https://lumen.arvind.eu.org/docs**

## Project layout

```
wrangler.jsonc        Worker config: AI binding, KV, rate limits, static assets, vars
package.json          Scripts: dev, deploy, tail, test, set-key
src/
  index.js            Router, CORS, auth gate, route table
  pool.js             Engine pool: round-robin, quota resting, KV state, auth cooldown
  azure.js            FLUX.2 Pro on Azure: daily counter and calls
  models.js           Model registry, styles, aspect ratios, writing presets, catalog
  image.js            Image input building, generation, /api/image and /v1/images/generations
  text.js             Chat, streaming, /api/text, /api/enhance and /v1/chat/completions
  auth.js             API key checks and per-IP rate limiting
  http.js             Shared helpers: JSON responses, errors, parameter parsing
  ai-error.js         Maps upstream failures to API errors
public/
  index.html          Studio
  docs.html           API documentation at /docs
  404.html            Not-found page
  js/                 main, ui, store, api, gallery, image, lightbox, write
  css/                base, studio, docs
test/                 node:test suites, run with npm test
```

## Security notes

- **Rotate any token that was ever pasted into a chat, a log, a screenshot or a commit.** This includes Cloudflare API tokens (`CF_IMAGE_<n>_TOKEN`), the Azure key and `API_KEY`. Then re-upload the new values with `npx wrangler secret bulk`.
- **An Azure key exposes paid usage.** Anyone with `AZURE_FLUX_KEY` can spend your Azure credit. Keep `AZURE_DAILY_LIMIT` low and set `AZURE_FALLBACK` to `"false"` if you do not want automatic paid calls.
- **Without `API_KEY` the API is open to anyone.** Per-IP rate limits still apply, but they are the only protection and they reset every minute. Set `API_KEY` before you share the API.
- Keys in `?key=` URLs can show up in logs and browser history. Prefer the `Authorization` header.
- Secrets never belong in `wrangler.jsonc` or in the repo. Use `wrangler secret` or `.dev.vars`, and delete any temporary `secrets.json`.

## License

Copyright © 2026 Prashant Singh.

Released under the [GNU Affero General Public License v3.0](LICENSE). You can read, run and modify
the code. If you run a modified version as a service for other people, you must publish your changes
under the same licence.
