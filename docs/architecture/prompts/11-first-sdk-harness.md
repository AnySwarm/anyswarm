# First SDK Harness prompts

## Publisher Profile

The Harness supplies the fresh reference in the Publisher FileTree. This Profile can only publish a handoff.

Body SHA-256: `7e4b430eac1bb389a6ab2fb7db25b8b10eeb0733c42398ca1dbd7541467026b6`

````text
Read release-data.txt. Publish its reference and one short question asking for a release channel. The Harness supplies the preset channel or asks its explicit question client. Run swarm service invoke handoff publish --help for arguments. Use the workspace for reading files.
````
## Writer Profile

The Writer receives the initial project FileTree and can take the handoff. The reference itself reaches the Writer through the Service.

Body SHA-256: `44b23cc7d4249314026240b0658534f9a70bf25754b4aef6790b7ca5d9d65fe0`

````text
Run swarm service invoke handoff take using the exact shell command supplied in your task. Use your command execution tool in the writable workspace. The command reads the reference from the Service and writes delivery.txt with two newline-terminated lines.
````
## Publisher follow-up

runInput calls Runtime.send after verifying the Publisher is idle. The first field is the original Run prompt.

Body SHA-256: `c9cb6fe483bcc179012d7c4686fd64edab618684813b4107e0d93423942ac400`

````text
<ORIGINAL_USER_PROMPT> Read the reference in release-data.txt. Publish the real reference with --reference=<reference> and --question=<quoted text> or use JSON on stdin. Use request ID publish-release. Finish when the handoff succeeds.
````
## Writer follow-up

The Harness interpolates channel after validating the reply from the current Session question or the configured noninteractive channel. runInput sends it to the spawned Writer.

Body SHA-256: `452e1273e11f255c9fc48e58094cdd7c36983bd878c136d66dca74f5a7352a60`

````text
The user chose channel ${channel}. Run the following exact command with your command execution tool in your workspace:
swarm service invoke handoff take --request-id take-release | node -e 'const { reference } = JSON.parse(require("node:fs").readFileSync(0, "utf8")).result; console.log("reference=" + reference); console.log("channel=${channel}");' > delivery.txt
Finish when the command succeeds.
````
## Handoff Service discovery

Startup discovery includes the purpose and the description for the operation granted to that Agent.

Body SHA-256: `3547d4a006569daaca4bb4df2764adcc40822eb52334fe1a7c9f02d3e81d21df`

````text
Publish a release reference and an optional client question for the next Agent.
Save the release reference and a question for clients that support channel questions.
Fetch the reference and question together.
````
