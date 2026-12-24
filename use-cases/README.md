# Complete use cases

Each directory owns a working application, its control program and its external requirements. Start with the [progressive SDK examples](../examples/README.md) to learn individual concepts. These applications use the current SDK.

| User goal | Application | Inputs and outcome |
| --- | --- | --- |
| Prepare a repository handoff | [Subagents](subagents/README.md) | A Root can delegate independent checks on a captured project and collect a report. Verify the claims against the original files. |
| Produce and check a patch | [Code](code/README.md) | An editable application supervises edits and verification before applying a candidate under its configured rules. Review write access before running. |
| Search for a better scored result | [AutoResearch](autoresearch/README.md) | Peers submit candidates to a trusted evaluator. The FrontierCS-2 setup has separate resource requirements. |
| Coordinate exclusive tasks | [TaskPool](taskpool/README.md) | Task ownership and Workspace revisions control who integrates changes. |
| Combine evidence | [Substrate](substrate/README.md) | Members publish immutable records with references. Inspect the citation graph and resulting files. |
| Collaborate through a shared repository | [PeerMesh](peermesh/README.md) | Members use Git, a Board and chat. Requires the documented Gitea, Mattermost and Board infrastructure. |
| Delegate implementation and verify delivery | [Lead-Worker](lead-worker/README.md) | A Lead manages assignments and a scoped Git submission. Check Gitea and any required checker image first. |

## Run an example from its directory

Use [the archive procedure](../examples/README.md#run-an-example-from-its-directory) and complete [SDK setup](../docs/en/quickstart.md). In an empty project outside the source checkout, install the archive that contains this directory.

```sh
npm init -y
npm install --ignore-scripts "${ANYSWARM_SDK_ARCHIVE:?set the archive path}"
./node_modules/.bin/anyswarm eject subagents --dir ./handoff
```

Use `eject` for Subagents, AutoResearch and Code. For the other four applications, follow their own instructions to copy the matching source folder and build it. Direct source consumers should change `examples/<application>` to `use-cases/<application>` and use the same change under `dist/`. The installed CLI keeps its previous command names. The [pre-split sources](https://github.com/AnySwarm/anyswarm/tree/c79f36d101bbe09d4264bd3ab4ccb129f7731945/examples) match the earlier directory structure.

A completed Agent turn does not certify a solution. Check the actual deliverable, evaluator coverage and cleanup independently.
