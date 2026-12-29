import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, realpathSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { boundedRegular } from "./files.js";
export type TreeEvidence = {
  files: { path: string; sha256: string | null }[];
  complete: boolean;
  scope: "git-dirty" | "source-files";
};
/** Never persist file contents or attribute edits. Managed trees have no Git metadata. */
export function treeEvidence(directory: string): TreeEvidence {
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
    if (
      realpathSync(git(["rev-parse", "--show-toplevel"])[0].trimEnd()) !==
      directory
    )
      throw Error("OUTER_GIT");
    let changed: string[];
    try {
      changed = git(["diff", "HEAD", "--name-only", "--no-renames", "-z"]);
    } catch {
      changed = git(["ls-files", "--cached", "-z"]);
    }
    names = [
      ...new Set([
        ...changed,
        ...git(["ls-files", "--others", "--exclude-standard", "-z"]),
      ]),
    ];
  } catch {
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
  return { files, complete, scope };
}
export function evidenceDigest(tree: TreeEvidence) {
  return createHash("sha256").update(JSON.stringify(tree)).digest("hex");
}
