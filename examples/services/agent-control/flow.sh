#!/usr/bin/env bash
set -euo pipefail

child=$(swarm service invoke agent spawn --profile=child --request-id=control-demo-spawn |
  jq -er '.result.agent.id')
swarm service invoke agent get --agent-id="$child" |
  jq -e --arg child "$child" 'select(.ok and .result.id == $child)'
swarm service invoke agent send --agent-id="$child" --request-id=control-demo-send \
  --stdin <<< '{"input":"Acknowledge the handoff.","mode":"followUp","wake_if_idle":true}' |
  jq -e 'select(.ok and .result.status == "accepted")'
swarm service invoke agent stop --agent-id="$child" --request-id=control-demo-stop |
  jq -e 'select(.ok and .result.execution == "stopped")'
