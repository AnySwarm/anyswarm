# First SDK Harness prompts

## Publisher Profile

The Harness supplies the fresh reference in the Publisher FileTree. This Profile can only publish a handoff.

Body SHA-256: `13a34f145feb381c6fd3f6f08be0a4fbacdd0c5f91a50f94e9561d88d5c878f6`

````text
Read release-data.txt. Publish its reference and one short question asking the user for a release channel. Run swarm service invoke handoff publish --help for arguments. Use the workspace for reading files.
````
## Writer Profile

The Writer receives the initial project FileTree and can take the handoff. The reference itself reaches the Writer through the Service.

Body SHA-256: `3a0542d4cd34195627be5c8452929e2c379ceaba4be7bb1b689bb7c3d9d508ed`

````text
Run swarm service invoke handoff take using the exact Bash command supplied in your task. Use the bash tool in your writable workspace. The command reads the reference from the Service and writes delivery.txt with two newline-terminated lines.
````
## Publisher follow-up

runInput calls Runtime.send after verifying the Publisher is idle. The first field is the original Run prompt.

Body SHA-256: `c9cb6fe483bcc179012d7c4686fd64edab618684813b4107e0d93423942ac400`

````text
<ORIGINAL_USER_PROMPT> Read the reference in release-data.txt. Publish the real reference with --reference=<reference> and --question=<quoted text> or use JSON on stdin. Use request ID publish-release. Finish when the handoff succeeds.
````
## Writer follow-up

The Harness interpolates channel after validating the reply from the current Session question or the configured noninteractive channel. runInput sends it to the spawned Writer.

Body SHA-256: `35164d4ba8c2ae6c773e9008eee6fb1ab3c1ad7df93714b595df8f477756746c`

````text
The user chose channel ${channel}. Run the following exact command with the bash tool in your workspace:
swarm service invoke handoff take --request-id take-release | node -e 'const { reference } = JSON.parse(require("node:fs").readFileSync(0, "utf8")).result; console.log("reference=" + reference); console.log("channel=${channel}");' > delivery.txt
Finish when the command succeeds.
````
## Handoff Service discovery

Startup discovery includes the purpose and the description for the operation granted to that Agent.

Body SHA-256: `4de116958a1628b617a4019cfbde0dc74fea07dd9167eb208a74043e3084876c`

````text
Publish a release reference and user question for the next Agent.
Save the release reference and ask the user for a channel.
Fetch the reference and question together.
````
