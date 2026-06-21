#!/usr/bin/env bash
# Build + push the Firecrawl image (api + every worker share it) to a registry.
#
# Only the `firecrawl` image carries this fork's source changes; playwright-service and
# nuq-postgres are UNMODIFIED upstream — pull them from public GHCR (or mirror with
# `skopeo copy` if you want them in your own registry). Rebuild those here only once we
# patch them (e.g. the screenshot fast-follow for playwright-service).
#
# Usage:
#   REGISTRY=ghcr.io/yourorg  TAG=v1.2.3 ./deploy/build-images.sh
#   REGISTRY=your-registry.example.com/library  TAG=latest  ./deploy/build-images.sh
#   (docker login to the registry first)
#
# REGISTRY and TAG are required — set them to your own registry/repository path and tag.
set -euo pipefail
: "${REGISTRY:?REGISTRY is required, e.g. ghcr.io/yourorg}"
: "${TAG:?TAG is required, e.g. v1.2.3 or latest}"
PLATFORM="${PLATFORM:-linux/amd64}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BUILDER="${BUILDER:-fcbuilder}"

docker buildx inspect "$BUILDER" >/dev/null 2>&1 || \
  docker buildx create --name "$BUILDER" --driver docker-container --bootstrap

echo ">> building firecrawl (api+workers) -> ${REGISTRY}/firecrawl:${TAG}  [${PLATFORM}]"
docker buildx build --builder "$BUILDER" --platform "$PLATFORM" \
  -t "${REGISTRY}/firecrawl:${TAG}" --push "${ROOT}/apps/api"

echo "OK: ${REGISTRY}/firecrawl:${TAG} pushed."
echo "    playwright-service / nuq-postgres are unmodified upstream — reference ghcr.io/firecrawl/* directly,"
echo "    or mirror: skopeo copy docker://ghcr.io/firecrawl/playwright-service:latest docker://${REGISTRY}/playwright-service:latest"
