/** `formatTimeAgo` for a narrow row: "now", "5m", "3h", "2d", "1w", then
 *  the date. */
export function formatTimeAgoShort(timestamp: number): string {
  const minutes = Math.floor((Date.now() - timestamp) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  if (days < 28) return `${Math.floor(days / 7)}w`;
  return new Date(timestamp).toLocaleDateString();
}

/**
 * Format a timestamp as a relative time string (e.g., "2 hours ago", "just now")
 */
export function formatTimeAgo(timestamp: number): string {
  const now = Date.now();
  const diff = now - timestamp;

  const seconds = Math.floor(diff / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  const weeks = Math.floor(days / 7);

  if (seconds < 60) {
    return "just now";
  } else if (minutes < 60) {
    return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  } else if (hours < 24) {
    return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  } else if (days < 7) {
    return `${days} day${days === 1 ? "" : "s"} ago`;
  } else if (weeks < 4) {
    return `${weeks} week${weeks === 1 ? "" : "s"} ago`;
  } else {
    return new Date(timestamp).toLocaleDateString();
  }
}

/** A markdown reply as one line of plain text, for a preview: its first
 *  non-empty line, without inline marks (code ticks, emphasis, a link's
 *  target) — they read as noise when shown as text. */
export function previewLine(markdown: string): string {
  const line = markdown.trim().split("\n", 1)[0] ?? "";
  return line
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    // Underscores stay: they are in paths and names far more than emphasis.
    .replace(/[`*]+/g, "")
    .replace(/^#+\s*/, "")
    .trim();
}
