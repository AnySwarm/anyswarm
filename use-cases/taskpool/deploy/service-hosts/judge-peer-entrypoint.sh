#!/bin/sh
set -eu
: "${ANYSWARM_SERVICE_DATABASE:?Judge requires its own durable database}"
mkdir -p "$(dirname "$ANYSWARM_SERVICE_DATABASE")"
export ANYSWARM_JUDGE_PEER_LOCKED=true
# One process owns this store/generation. No timeout is permission to replace
# a live instance; an operator must terminate it before starting another.
exec flock --nonblock --no-fork "$ANYSWARM_SERVICE_DATABASE.instance-lock" node dist/use-cases/taskpool/deploy/service-hosts/start-judge-service-peer.js
