#!/usr/bin/env python3
"""Public Git-protocol oracle with actual repositories, contention and rebuilds."""

import json, sys
from compiler.git_rules import execute

packet = json.load(sys.stdin)
result = execute(packet["input"], packet["work"])
if isinstance(result, dict):
    json.dump(result, sys.stdout)
else:
    events, raw = result
    json.dump(
        {
            "events": events,
            "raw": {
                "mode": "public-rule",
                "source": "Anthropic Building a C compiler with a team of parallel Claudes, Running Claude in parallel; local recovery is labeled separately",
                **raw,
            },
        },
        sys.stdout,
    )
print()
