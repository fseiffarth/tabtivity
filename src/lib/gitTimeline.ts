/**
 * The Git history's timeline helpers: which listed commits the upstream does
 * not have yet (the hollow "not pushed" dot and sub-line word).
 */

/** The ref names `git log` decorates a commit with, `HEAD -> ` and a bare
 *  `HEAD` dropped (`tag: v1` stays; callers filter tags where they must). */
export function parseRefs(refs: string): string[] {
  return refs
    .split(",")
    .map((r) => r.trim().replace(/^HEAD -> /, ""))
    .filter((r) => r && r !== "HEAD");
}

interface TimelineCommit {
  hash: string;
  refs: string;
  parents: string[];
}

/**
 * The hashes in `commits` (newest first, HEAD's history) that `upstreamRef`
 * lacks. With the upstream's tip in the list they are the commits it cannot
 * reach through the listed parents, which stays right across merges; without
 * it (not decorated, or older than the loaded page) the newest `ahead` are
 * taken. Nothing when `ahead` is 0 or unknown.
 */
export function unpushedHashes(
  commits: readonly TimelineCommit[],
  upstreamRef: string | undefined,
  ahead: number | undefined,
): Set<string> {
  if (!ahead || ahead <= 0 || commits.length === 0) return new Set();
  const byHash = new Map(commits.map((c) => [c.hash, c]));
  const tip = upstreamRef ? commits.find((c) => parseRefs(c.refs).includes(upstreamRef)) : undefined;
  if (tip) {
    const reachable = new Set<string>();
    const stack = [tip.hash];
    while (stack.length > 0) {
      const hash = stack.pop()!;
      if (reachable.has(hash)) continue;
      reachable.add(hash);
      for (const parent of byHash.get(hash)?.parents ?? []) if (byHash.has(parent)) stack.push(parent);
    }
    return new Set(commits.filter((c) => !reachable.has(c.hash)).map((c) => c.hash));
  }
  return new Set(commits.slice(0, ahead).map((c) => c.hash));
}
