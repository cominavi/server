#!/bin/sh
# Mirror the release build and Sentry steps of the deploy job in deploy.yml.
# Manual deployments leave the checks.yml suite and D1 migrations to the operator.
set -eu
export SENTRY_ORG=cominavi SENTRY_PROJECT=cominavi-server
commit=$(git rev-parse HEAD)
export PUBLIC_COMINAVI_RELEASE="cominavi-server@$commit"
export SENTRY_RELEASE="$PUBLIC_COMINAVI_RELEASE"
pnpm build
for argument do
    case "$argument" in
        --dry-run|--dry-run=true)
            pnpm exec sentry-cli sourcemaps inject --dry-run dist
            exec pnpm exec wrangler deploy "$@"
            ;;
    esac
done
pnpm exec sentry-cli releases new "$SENTRY_RELEASE" --url "https://github.com/cominavi/server/commit/$commit"
pnpm sentry:sourcemaps
pnpm exec wrangler deploy "$@"
pnpm exec sentry-cli releases finalize "$SENTRY_RELEASE"
pnpm exec sentry-cli releases deploys "$SENTRY_RELEASE" new -e production
