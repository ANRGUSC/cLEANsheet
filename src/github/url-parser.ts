export interface ParsedGithubTarget {
  owner: string;
  repo: string;
  /** Raw ref/path segments after `/tree/` or `/blob/` when present in pasted URL. */
  ref?: string;
  subdir?: string;
  /** Ambiguous remaining segments when URL came from `/tree/<...>` (may contain `/` in branch name). */
  treePathSegments?: string[];
}

const OWNER_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const VALID_NAME_RE = /^[A-Za-z0-9_.-]+$/;

function cleanRepoName(raw: string): string {
  return raw.endsWith('.git') ? raw.slice(0, -4) : raw;
}

/**
 * Parses a GitHub repository input in any standard format:
 * - `owner/repo`
 * - `https://github.com/owner/repo`
 * - `https://github.com/owner/repo.git`
 * - `https://github.com/owner/repo/tree/<ref>/<optional/subdir>`
 * - `https://github.com/owner/repo/blob/<ref>/<file>`
 */
export function parseGithubInput(input: string): ParsedGithubTarget {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error('Please enter a GitHub repository URL or owner/repo shorthand.');
  }

  // Shorthand `owner/repo`
  if (!trimmed.includes('://') && !trimmed.startsWith('github.com/')) {
    const cleaned = trimmed.replace(/^\/+|\/+$/g, '');
    if (!OWNER_REPO_RE.test(cleaned)) {
      throw new Error(
        `Invalid GitHub repository "${trimmed}". Expected "owner/repo" or "https://github.com/owner/repo".`,
      );
    }
    const [owner, rawRepo] = cleaned.split('/') as [string, string];
    const repo = cleanRepoName(rawRepo);
    if (!repo) {
      throw new Error(`Invalid repository name in "${trimmed}".`);
    }
    return { owner, repo };
  }

  const normalizedUrl = trimmed.startsWith('github.com/') ? `https://${trimmed}` : trimmed;
  let url: URL;
  try {
    url = new URL(normalizedUrl);
  } catch {
    throw new Error(`Could not parse URL "${trimmed}".`);
  }

  const host = url.hostname.toLowerCase();
  if (host !== 'github.com' && host !== 'www.github.com') {
    throw new Error(`Only github.com URLs are supported (received "${url.hostname}").`);
  }

  const parts = url.pathname
    .split('/')
    .map((s) => decodeURIComponent(s))
    .filter(Boolean);

  if (parts.length < 2) {
    throw new Error(`GitHub URL must include both owner and repository name: "${trimmed}".`);
  }

  const owner = parts[0]!;
  const repo = cleanRepoName(parts[1]!);

  if (!VALID_NAME_RE.test(owner) || !VALID_NAME_RE.test(repo)) {
    throw new Error(`Invalid owner or repository name in "${trimmed}".`);
  }

  // Handle /tree/<ref>/<subdir...> or /blob/<ref>/<file>
  if (parts.length >= 4 && (parts[2] === 'tree' || parts[2] === 'blob')) {
    const kind = parts[2];
    const rest = parts.slice(3);
    const ref = rest[0]!;
    const subParts = kind === 'blob' ? rest.slice(1, -1) : rest.slice(1);
    const subdir = subParts.length > 0 ? subParts.join('/') : undefined;
    return {
      owner,
      repo,
      ref,
      subdir,
      treePathSegments: kind === 'tree' && rest.length > 1 ? rest : undefined,
    };
  }

  return { owner, repo };
}

/**
 * Given ambiguous `/tree/<seg0>/<seg1>/...` segments and a list of known branch names,
 * resolves branches containing slashes (e.g., `feature/lean-proofs`) by longest prefix match.
 */
export function disambiguateTreeRefAndSubdir(
  treeSegments: string[],
  branchNames: string[],
): { ref: string; subdir?: string } {
  const joined = treeSegments.join('/');
  const sortedBranches = [...branchNames].sort((a, b) => b.length - a.length);
  for (const branch of sortedBranches) {
    if (joined === branch) {
      return { ref: branch, subdir: undefined };
    }
    if (joined.startsWith(`${branch}/`)) {
      const sub = joined.slice(branch.length + 1);
      return { ref: branch, subdir: sub || undefined };
    }
  }
  return {
    ref: treeSegments[0]!,
    subdir: treeSegments.length > 1 ? treeSegments.slice(1).join('/') : undefined,
  };
}
