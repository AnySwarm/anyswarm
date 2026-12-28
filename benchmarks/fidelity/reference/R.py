#!/usr/bin/env python3
"""Independent public-rule reference for the published Research workflow."""

import json, sys
from research.rules import execute

packet = json.load(sys.stdin)
events, raw = execute(packet["input"], packet["work"])
json.dump(
    {
        "events": events,
        "raw": {
            "mode": "public-rule",
            "source": "Anthropic How we built our multi-agent research system, Architecture overview and Prompt engineering",
            **raw,
        },
    },
    sys.stdout,
)
print()
