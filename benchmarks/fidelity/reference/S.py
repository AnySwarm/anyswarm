#!/usr/bin/env python3
"""Execute an independent public-rule oracle, never the candidate implementation."""

import json, sys
from scalemas.rules import execute

packet = json.load(sys.stdin)
events, raw = execute(packet["input"])
json.dump(
    {
        "events": events,
        "raw": {
            "mode": "public-rule",
            "source": "ScaleMAS 2610.16120v1 sections 2.1-2.3 and Appendix C",
            **raw,
        },
    },
    sys.stdout,
)
print()
