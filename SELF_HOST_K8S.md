# Self-hosting Firecrawl on Kubernetes

This is the Kubernetes guide for this fork. It complements upstream's [`SELF_HOST.md`](./SELF_HOST.md)
(the docker-compose story) and supersedes the two upstream Kubernetes examples —
[`examples/kubernetes/cluster-install/`](./examples/kubernetes/cluster-install/README.md) (raw manifests)
and [`examples/kubernetes/firecrawl-helm/`](./examples/kubernetes/firecrawl-helm/README.md) (a minimal,
x86-only community chart) — with a single, templated, production-shaped Helm chart that also carries
two source-level fixes that make self-hosting actually work end-to-end.

> TL;DR — `helm upgrade --install firecrawl ./deploy/helm/firecrawl -n firecrawl --create-namespace -f my-values.yaml`

---

## Why this fork

Upstream self-host works for basic `fetch` + Playwright scraping, but two things silently break on a
real deployment. This fork fixes both at the source (in `apps/api/src`) and ships a chart that wires
them up:

| Problem | Root cause | Fix in this fork |
|---|---|---|
| **`json`/`/extract` return `null` on non-OpenAI LLMs** | Upstream hard-pins `provider=openai` + `gpt-4o-mini` at every call site and relies on OpenAI `response_format`, which Ollama Cloud (and many OpenAI-compatible gateways) silently ignore → the AI-SDK gets non-conforming output and `generateObject` throws a `ZodError` → `null`. | `LLM_PROVIDER` forces **all** `getModel()` calls onto one provider; a configurable **Anthropic-compatible** provider (`ANTHROPIC_BASE_URL` + `Authorization: Bearer`) routes extraction through tool-use, which *enforces* the schema. Reasoning-model `thinking` blocks (which lack the `signature` field the AI-SDK strictly validates) are stripped, so any model works. |
| **JS-heavy pages silently don't render** | The API POSTs directly to `PLAYWRIGHT_MICROSERVICE_URL`, which must be the exact `/scrape` endpoint. A URL without the suffix hits `/` → 404 → the scraper silently falls back to plain `fetch` and JS pages come back empty. | The API tolerates `…:3000` **or** `…:3000/scrape`. |

These fixes are picked up by any image build of the API; the chart just exposes them via `values.yaml`.

## Architecture

The chart runs the Firecrawl **API + every worker from one shared image** (they differ only by start
command), plus a Playwright renderer and a nuq Postgres queue. Redis is bundled by default; RabbitMQ
and the optional workers are off by default.

```
            ┌────────────┐   ┌───────────────────────┐
 ingress ─▶│  auth edge │──▶│  api  (:3002)         │
 (opt)     │  Caddy :8080│   │  /v0 /v1 /v2 /extract │
           └────────────┘   └───────────┬───────────┘
                                          │ enqueues
                          ┌───────────────┼────────────────┐
                          ▼               ▼                ▼
                   ┌─────────────┐ ┌──────────────┐ ┌──────────────────┐
                   │  nuq-worker │ │ worker (opt) │ │ extract-worker   │
                   │  (scrape)   │ │ (BullMQ)     │ │ (opt, needs RMQ) │
                   └──────┬──────┘ └──────┬───────┘ └────────┬─────────┘
                          │               │                  │
                          ▼               ▼                  ▼
                   ┌──────────────┐  ┌─────────┐       ┌──────────────┐
                   │ playwright   │  │  redis  │       │ nuq-postgres │
                   │ :3000/scrape │  │ :6379   │       │ :5432 (PVC)  │
                   └──────────────┘  └─────────┘       └──────────────┘
                                     (queue + rate-limit)   (scrape queue)
```

- **Minimal working shape** (defaults): `api` + `nuq-worker` + `worker` + `playwright` + `nuq-postgres` + `redis` + `auth` edge.
- **Core scrape/crawl/map/search pipeline** does **not** need RabbitMQ or the extract/prefetch workers — leave them off unless you need `/extract` at scale or prefetch.
- **No built-in auth** — self-host Firecrawl has none. The optional Caddy `auth` edge enforces a static bearer (your SDK `api_key`) and becomes the public entrypoint, so it behaves like Firecrawl Cloud.

## Quickstart

You need: a Kubernetes cluster, `helm`, `kubectl`, and (only if you build a patched image) `docker`
with buildx. The chart defaults to the upstream public image `ghcr.io/firecrawl/firecrawl:latest`,
so you can deploy without building anything.

### 1. (Optional) Build & push a patched image

Only if you want this fork's source fixes baked into the image. Skip to step 2 to use the default
upstream image (but then the LLM/Playwright fixes won't be present — you'd be deploying stock
upstream).

```bash
docker login <registry>
REGISTRY=<registry>/<project> TAG=<tag> ./deploy/build-images.sh
# e.g. REGISTRY=ghcr.io/yourorg TAG=v1.2.3 ./deploy/build-images.sh
```

`playwright-service` and `nuq-postgres` are unmodified upstream — reference
`ghcr.io/firecrawl/playwright-service` / `ghcr.io/firecrawl/nuq-postgres` directly (the chart does
this by default), or mirror them with `skopeo copy`.

### 2. Prepare a Secret

The app reads all sensitive values from a single Kubernetes Secret. Create one (recommended) and
reference it via `existingSecret`, or let the chart render one from `secrets:` in your values.

Required keys:
- `FIRECRAWL_API_KEY` — the bearer token SDK clients send as `Authorization: Bearer <token>`.
- `BULL_AUTH_KEY` — guards the Bull Queue admin UI (`/admin/<key>/queues`). Set a strong value if
  anything is publicly reachable.
- `NUQ_DATABASE_URL` — Postgres URL for the scrape queue. If you use the bundled `nuq-postgres`
  (`nuqPostgres.deploy: true`), the chart wires the host; you still provide
  `POSTGRES_PASSWORD` (and the chart constructs the URL from it). If external, set the full URL.
- `REDIS_URL`, `REDIS_RATE_LIMIT_URL` — only required if you bring your own Redis
  (`redis.deploy: false`); the bundled one is wired automatically.

Optional (for LLM features):
- `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `OLLAMA_API_KEY`.

```bash
kubectl create namespace firecrawl
kubectl -n firecrawl create secret generic firecrawl-secret \
  --from-literal=FIRECRAWL_API_KEY=$(openssl rand -hex 24) \
  --from-literal=BULL_AUTH_KEY=$(openssl rand -hex 24) \
  --from-literal=POSTGRES_PASSWORD=$(openssl rand -hex 24)
```

### 3. Write your values

Minimal `my-values.yaml` using the bundled Redis + Postgres and the auth edge:

```yaml
image:
  firecrawl:
    # Use your patched image if you built one; otherwise leave the ghcr.io/firecrawl/firecrawl:latest default.
    repository: ghcr.io/yourorg/firecrawl   # only if you built a patched image
    tag: v1.2.3

existingSecret: firecrawl-secret

auth:
  enabled: true          # bearer-gated public entrypoint (Caddy :8080)

ingress:
  enabled: true
  className: nginx        # or traefik, etc.
  hosts:
    - host: firecrawl.example.com
      paths:
        - path: /
          pathType: Prefix

# LLM (optional) — reliable structured extract on Ollama Cloud, see recipe below.
# llm:
#   enabled: true
#   provider: anthropic
#   modelName: kimi-k2.7-code
#   anthropicBaseUrl: https://ollama.com/v1
```

### 4. Install

```bash
helm upgrade --install firecrawl ./deploy/helm/firecrawl -n firecrawl --create-namespace \
  -f my-values.yaml
```

`helm install` prints the in-cluster API URL, the public (auth-gated) URL, and a warning if the Secret
is incomplete. Wait for the API to roll out:

```bash
kubectl -n firecrawl rollout status deploy/firecrawl-api
```

### 5. Verify

From inside the cluster (no auth needed for the direct API port):

```bash
kubectl -n firecrawl exec deploy/firecrawl-api -- curl -s -X POST \
  http://localhost:3002/v2/scrape \
  -H 'content-type: application/json' \
  -d '{"url":"https://example.com"}'
```

From outside, through the auth edge (use the `FIRECRAWL_API_KEY` you set):

```bash
curl -s -X POST https://firecrawl.example.com/v2/scrape \
  -H "Authorization: Bearer $FIRECRAWL_API_KEY" \
  -H 'content-type: application/json' \
  -d '{"url":"https://example.com"}'
```

## Reliable structured extraction on Ollama Cloud

This is the main reason this fork exists. Ollama Cloud — and many OpenAI-compatible gateways — ignore
OpenAI `response_format` (and Ollama's native `format`), so structured extraction silently returns
`null`. Only **Anthropic tool-use enforces the schema**, so route extraction through the
Anthropic-compatible endpoint. In `my-values.yaml`:

```yaml
llm:
  enabled: true
  provider: anthropic          # routes ALL getModel() calls through the Anthropic-compat endpoint
  modelName: kimi-k2.7-code    # any reasoning model works (glm-5.2 / minimax-m3 / nemotron-3-ultra / …)
  anthropicBaseUrl: https://ollama.com/v1
```

and put the Ollama Cloud token in the Secret as `ANTHROPIC_API_KEY` (it's sent as
`Authorization: Bearer`, not `x-api-key`). Reasoning models' `thinking` blocks (which lack the
`signature` field the AI-SDK strictly validates) are stripped automatically, so any model drives
structured extraction.

## New / relevant env vars

| Var | Meaning |
|---|---|
| `LLM_PROVIDER` | Force **all** model calls onto one provider (`openai` \| `anthropic` \| `ollama` \| …). Unset = upstream behavior. |
| `MODEL_NAME` | Override the model id at every call site (upstream). |
| `ANTHROPIC_BASE_URL` | Anthropic-**compatible** endpoint, e.g. `https://ollama.com/v1`. |
| `ANTHROPIC_API_KEY` | Bearer token for that endpoint (sent as `Authorization: Bearer`, not `x-api-key`). |
| `OLLAMA_API_KEY` | Bearer token for the native Ollama provider (Ollama Cloud). |
| `PLAYWRIGHT_MICROSERVICE_URL` | With or without the `/scrape` suffix. |

## Going to production

- **Pin images.** Defaults use `:latest` (upstream publishes only `:latest` for playwright/nuq-postgres
  and a moving `:latest`/semver for firecrawl). Pin to a release tag (e.g. `2.11.39`) or, preferably,
  a digest in `my-values.yaml`.
- **Use `existingSecret`.** Don't put secrets in `values.yaml` (which lives in your values repo).
- **Externalize state for scale.** Set `redis.deploy: false` and `nuqPostgres.deploy: false`, then
  provide `REDIS_URL`/`REDIS_RATE_LIMIT_URL`/`NUQ_DATABASE_URL` via the Secret to point at managed
  Redis/Valkey and Postgres. Scale `nuqWorker.replicas` for throughput.
- **Resource requests/limits** are set per component in `values.yaml` — tune to your cluster.
- **Optional workers.** Enable `extractWorker` (needs RabbitMQ — set `rabbitmq.enabled` + `url`) and
  `nuqPrefetchWorker` only if you need `/extract` at scale or prefetch.
- **Exposure.** Pick **one**: Gateway-API `HTTPRoute` (`httproute.enabled`) or classic `Ingress`
  (`ingress.enabled`), or neither and expose the `Service` yourself.
- **Security.** The chart sets `automountServiceAccountToken: false` everywhere and gives the bundled
  Postgres a PVC (no host ports). Keep the Postgres `Service` `ClusterIP: None` (headless) — don't
  expose it publicly. Set a strong `BULL_AUTH_KEY` if the admin UI is reachable.

## Reference

- [`deploy/README.md`](./deploy/README.md) — the chart's own doc (what it changes vs upstream, build, deploy).
- [`deploy/helm/firecrawl/values.yaml`](./deploy/helm/firecrawl/values.yaml) — the full values surface.
- [`SELF_HOST.md`](./SELF_HOST.md) — upstream's docker-compose self-host guide (env vars, big picture).
- [`apps/api/src/lib/generic-ai.ts`](./apps/api/src/lib/generic-ai.ts) — the LLM provider/model logic this fork extends.
- [`apps/api/src/scraper/scrapeURL/engines/playwright/index.ts`](./apps/api/src/scraper/scrapeURL/engines/playwright/index.ts) — the Playwright URL tolerance fix.