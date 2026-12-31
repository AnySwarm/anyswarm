import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, realpathSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { boundedRegular } from "./files.js";
export type TreeEvidence = {
  committedTree?: string;
  files: { path: string; sha256: string | null }[];
  complete: boolean;
  scope: "git-dirty" | "source-files";
};
/** Never persist file contents or attribute edits. Managed trees have no Git metadata. */
export function treeEvidence(directory: string): TreeEvidence {
  let committedTree: string | undefined;
  let names: string[] = [],
    complete = true,
    scope: TreeEvidence["scope"] = "git-dirty";
  const git = (args: string[]) =>
    execFileSync(
      "git",
      ["--no-pager", "-c", "core.fsmonitor=false", "-C", directory, ...args],
      {
        encoding: "utf8",
        maxBuffer: 2 * 1024 * 1024,
        stdio: ["ignore", "pipe", "ignore"],
      },
    )
      .split("\0")
      .filter(Boolean);
  try {
    // A repository-controlled Git filter can execute during status or diff.
    // Darwin controlled sessions never run those commands.
    if (process.platform === "darwin") throw Error("FILES_ONLY");
    if (
      realpathSync(git(["rev-parse", "--show-toplevel"])[0].trimEnd()) !==
      directory
    )
      throw Error("OUTER_GIT");
    try {
      committedTree = git(["rev-parse", "--verify", "HEAD^{tree}"])[0].trim();
    } catch {
      if (
        git([
          "--no-optional-locks",
          "status",
          "--porcelain=v2",
          "--branch",
          "-uno",
          "-z",
        ])[0] !== "# branch.oid (initial)"
      )
        throw Error("UNKNOWN_TREE");
    }
    const changed = committedTree
      ? git(["diff", committedTree, "--name-only", "--no-renames", "-z"])
      : git(["ls-files", "--cached", "-z"]);
    names = [
      ...new Set([
        ...changed,
        ...git(["ls-files", "--others", "--exclude-standard", "-z"]),
      ]),
    ];
  } catch {
    // Never downgrade a failed Git inventory to a complete managed snapshot.
    try {
      if (process.platform !== "darwin" && lstatSync(join(directory, ".git"), { throwIfNoEntry: false }))
        return { scope, files: [], complete: false };
    } catch {
      return { scope, files: [], complete: false };
    }
    scope = "source-files";
    const walk = (path: string) => {
      for (const entry of readdirSync(join(directory, path), {
        withFileTypes: true,
      })) {
        if (
          [".git", "node_modules", "dist"].includes(entry.name) ||
          entry.name.startsWith(".anyswarm-goal-")
        )
          continue;
        if (names.length >= 1024) {
          complete = false;
          return;
        }
        const name = path ? path + "/" + entry.name : entry.name;
        if (entry.isDirectory()) walk(name);
        else names.push(name);
      }
    };
    try {
      walk("");
    } catch {
      complete = false;
    }
  }
  names = names.filter((path) => !path.startsWith(".anyswarm-goal-")).sort();
  if (names.length > 1024) complete = false;
  let remaining = 128 * 1024 * 1024;
  const files = names.slice(0, 1024).map((path) => {
    const bytes = boundedRegular(
      directory,
      path,
      Math.min(5 * 1024 * 1024, remaining),
    );
    if (!bytes) {
      complete = false;
      return { path, sha256: null };
    }
    remaining -= bytes.length;
    return { path, sha256: createHash("sha256").update(bytes).digest("hex") };
  });
  return { committedTree, files, complete, scope };
}
export function evidenceDigest(tree: TreeEvidence) {
  return createHash("sha256").update(JSON.stringify(tree)).digest("hex");
}
