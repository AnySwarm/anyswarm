import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, realpathSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type TreeEvidence = {
  files: { path: string; sha256: string | null }[];
  complete: boolean;
};
/** Hash only dirty and untracked inputs. Never persist file contents or attribute edits. */
export function treeEvidence(directory: string): TreeEvidence {
  try {
    const git = (args: string[]) =>
      execFileSync("git", ["-C", directory, ...args], {
        encoding: "utf8",
        maxBuffer: 2 * 1024 * 1024,
        stdio: ["ignore", "pipe", "ignore"],
      })
        .split("\0")
        .filter(Boolean);
    let changed:string[];try{changed=git(["diff","HEAD","--name-only","--no-renames","-z"]);}catch{changed=git(["ls-files","--cached","-z"]);}
    const files = [
      ...new Set([
        ...changed,
        ...git(["ls-files", "--others", "--exclude-standard", "-z"]),
      ]),
    ]
      .filter((path) => !path.startsWith(".anyswarm-goal-"))
      .sort();
    let complete = files.length <= 1024;
    return {
      files: files.slice(0, 1024).map((path) => {
        const target = join(directory, path);
        try {
          const stat = lstatSync(target);
          if (
            realpathSync(target)!==target ||
            !stat.isFile() ||
            stat.isSymbolicLink() ||
            stat.size > 5 * 1024 * 1024
          ) {
            complete = false;
            return { path, sha256: null };
          }
          return {
            path,
            sha256: createHash("sha256")
              .update(readFileSync(target))
              .digest("hex"),
          };
        } catch {
          return { path, sha256: null };
        }
      }),
      complete,
    };
  } catch {
    // A fresh, uncommitted repository has no HEAD; retain untracked entries as an explicit limitation.
    return { files: [], complete: false };
  }
}
export function evidenceDigest(tree: TreeEvidence) {
  return createHash("sha256").update(JSON.stringify(tree)).digest("hex");
}
