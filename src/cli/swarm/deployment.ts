import { execFileSync } from "node:child_process";
import { join, isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import { localWorktree, prepareWorkspace } from "../../sessions/index.js";
import type { Profile } from "../../run/options.js";
import type { SessionEvent } from "../../sessions/turn.js";
import { requireValue, type Command } from "./contracts.js";
import type { Row } from "./store.js";
export async function deployment(
  row: Row,
  command: Command,
  root: string,
  observe: (e: SessionEvent) => void,
  signal?: AbortSignal,
) {
  const checkAbort = () => {
    if (signal?.aborted) throw Object.assign(Error("CANCELLED"), { code: "CANCELLED" });
  };
  checkAbort();
  const options = { root: join(root, "leases") };
  const darwin = process.platform === "darwin" ? await import("./darwin-pair.js") : undefined;
  darwin?.checkDarwin(command);
  const linux = darwin ? undefined : localWorktree(options);
  const project =
    command.workspace === "managed"
      ? await prepareWorkspace({
          kind: "managed",
          root: join(root, "projects"),
          seed: {
            directory: row.directory,
            files: execFileSync(
              darwin ? "/usr/bin/git" : "git",
              [
                ...(darwin ? ["-c", "core.fsmonitor=false"] : []),
                "-C",
                row.directory,
                "ls-files",
                "--cached",
                "--others",
                "--exclude-standard",
                "-z",
              ],
              { encoding: "utf8", maxBuffer: 4 * 1024 * 1024 },
            )
              .split("\0")
              .filter(Boolean),
          },
        })
      : await prepareWorkspace({ kind: "borrowed", directory: row.directory });
  checkAbort();
  if (darwin) {
    const profile = darwin.pairProfile(root, project, command, observe);
    return { profile, review: undefined, directory: project.directory,
      projectId: project.kind === "managed" ? project.id : undefined };
  }
  const environment = linux!;
  if (command.deployment) {
    requireValue(isAbsolute(command.deployment));
    const factory = (await import(pathToFileURL(command.deployment).href)) as {
      profile?: (context: unknown) => Promise<Profile> | Profile;
      review?: import("./verification.js").Reviewer;
    };
    checkAbort();
    requireValue(typeof factory.profile === "function");
    const profile = await factory.profile({
      environment,
      project,
      observe,
      command,
      row,
      signal,
    });
    return {
      profile,
      review: factory.review,
      directory: project.directory,
      projectId: project.kind === "managed" ? project.id : undefined,
    };
  }
  requireValue(command.backend !== "script", "DEPLOYMENT_REQUIRED");
  const { localCodexProfile } = await import("../../sessions/local-codex.js");
  const profile = localCodexProfile({
    environment,
    workspaces: { project },
    model: command.model,
    provider: command.provider,
    authMode: command.authMode,
    effort: command.effort ?? "medium",
    permission: command.permission ?? "workspace-write",
    binary: command.codexBinary,
    accountDirectory: command.accountDirectory,
    observe,
  });
  return {
    profile,
    review: undefined,
    directory: project.directory,
    projectId: project.kind === "managed" ? project.id : undefined,
  };
}
