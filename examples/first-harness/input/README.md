# Release handoff input

This directory is the input snapshot for the first SDK Harness. The host generates
a fresh release reference for every Run and supplies `release-data.txt` only to the
publisher. The writer must retrieve that reference from the authenticated Handoff
Service. It writes `delivery.txt` in its own Sandbox; the host verifies and exports
that file without changing this directory.
