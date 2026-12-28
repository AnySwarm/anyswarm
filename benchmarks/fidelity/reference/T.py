#!/usr/bin/env python3
"""Independent public-rule reference for Task-enabled Claude Code teams."""

import json, sys
from teams.rules import execute

packet = json.load(sys.stdin)
events, raw = execute(packet["input"], packet["work"])
json.dump(
    {
        "events": events,
        "raw": {
            "mode": "public-rule",
            "source": "Claude Code Agent Teams documentation, Task-enabled mode; local reliability assumptions separately declared",
            **raw,
        },
    },
    sys.stdout,
)
print()
