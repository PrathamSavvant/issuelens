// Shared by the server and UI. Never pass a pasted URL to fetch.
export function validRepository(name: string) {
  return /^[a-z\d][a-z\d-]{0,38}\/[\w.-]{1,100}$/i.test(name) && !/\/\.{1,2}$/.test(name);
}

export function githubTarget(value: string, configured?: string | null) {
  const input = value.trim();
  const match = /^https:\/\/github\.com\/([^/?#]+\/[^/?#]+)\/issues\/([1-9]\d{0,8})\/?(?:[?#]\S*)?$/i.exec(input);
  if (match && validRepository(match[1])) {
    if (configured && match[1].toLowerCase() !== configured.toLowerCase()) return null;
    return { repository: configured || match[1], issue: Number(match[2]) };
  }
  if (configured && /^#?[1-9]\d{0,8}$/.test(input)) {
    return { repository: configured, issue: Number(input.replace('#', '')) };
  }
  return null;
}
