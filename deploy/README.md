# Firecrawl self-host on Kubernetes

A Helm chart and build script for running Firecrawl on Kubernetes: API + workers + Playwright
renderer + nuq Postgres queue, with optional bundled Redis/Postgres, a bearer-auth edge,
Gateway-API/Ingress, and reliable LLM extract on non-OpenAI gateways. Upstream's own
`SELF_HOST.md` covers the big picture; [`../SELF_HOST_K8S.md`](../SELF_HOST_K8S.md) is the
end-to-end Kubernetes guide for this fork (architecture, quickstart, secrets, production notes).
This file documents the chart itself.

## What this chart changes vs. upstream self-host

| Area | Upstream self-host | This chart |
|---|---|---|
| **LLM `json`/`extract` on non-OpenAI gateways** | Hard-pins `provider=openai`/`gpt-4o-mini` at every call site; relies on OpenAI `response_format` (which Ollama Cloud and many gateways silently ignore) → `json: null` | `LLM_PROVIDER` forces all `getModel()` calls onto one provider; a configurable **Anthropic-compatible** provider (`ANTHROPIC_BASE_URL` + Bearer auth) routes extraction through tool-use, which *enforces* the schema. Reasoning-model `thinking` blocks (no `signature`) are stripped so any model works. |
| **Playwright URL** | Must be the exact `/scrape` endpoint or it 404s and silently falls back to plain fetch (JS pages don't render) | API tolerates `…:3000` or `…:3000/scrape` |
| **Deploy** | Two example manifest sets, drift between them, no real chart | A single, templated, production-shaped Helm chart (`deploy/helm/firecrawl`) |

> The LLM and Playwright fixes live in `apps/api/src` and are picked up by any image build of
> the API. The chart wires them up via `values.yaml`.

## New / relevant env vars

| Var | Meaning |
|---|---|
| `LLM_PROVIDER` | Force **all** model calls onto one provider (`openai` \| `anthropic` \| `ollama` \| …). Unset = upstream behavior. |
| `MODEL_NAME` | Override the model id at every call site (upstream). |
| `ANTHROPIC_BASE_URL` | Anthropic-**compatible** endpoint, e.g. `https://ollama.com/v1`. |
| `ANTHROPIC_API_KEY` | Bearer token for that endpoint (sent as `Authorization: Bearer`, not `x-api-key`). |
| `OLLAMA_API_KEY` | Bearer token for the native Ollama provider (Ollama Cloud). |
| `PLAYWRIGHT_MICROSERVICE_URL` | With or without the `/scrape` suffix. |

**Reliable structured extraction on Ollama Cloud:**
```
LLM_PROVIDER=anthropic
ANTHROPIC_BASE_URL=https://ollama.com/v1
ANTHROPIC_API_KEY=<ollama-cloud-token>
MODEL_NAME=kimi-k2.7-code     # any reasoning model works (glm-5.2 / minimax-m3 / nemotron-3-ultra / …)
```

## Build the image(s)

The chart defaults to the upstream public image (`ghcr.io/firecrawl/firecrawl`). If you build a
patched image, push it to your own registry and override `image.firecrawl` in your values:

```bash
docker login <registry>
REGISTRY=<registry>/<project> TAG=<tag> ./deploy/build-images.sh
# e.g. REGISTRY=ghcr.io/yourorg TAG=v1.2.3 ./deploy/build-images.sh
```

`playwright-service` and `nuq-postgres` are unmodified upstream — use `ghcr.io/firecrawl/*`
directly, or mirror them into your registry with `skopeo copy`.

## Deploy with Helm

```bash
helm upgrade --install firecrawl ./deploy/helm/firecrawl -n firecrawl --create-namespace \
  -f my-values.yaml
```

Highlights of `values.yaml`:
- **External or bundled** Redis (`redis.deploy`) and nuq-postgres (`nuqPostgres.deploy`).
- Optional **bearer-auth edge** (`auth.enabled`) — Firecrawl self-host has no built-in auth, so
  this stock-Caddy proxy makes the public endpoint behave like Firecrawl Cloud (SDK `api_key`).
- Optional **RabbitMQ** + `extract-worker` / `nuq-prefetch-worker` (off by default — not needed
  for the core scrape/crawl/map/search pipeline).
- `existingSecret` to bring your own Secret, or `secrets:` to render one.
- Gateway-API `HTTPRoute` or classic `Ingress`.

See `deploy/helm/firecrawl/values.yaml` for the full surface.