export function makeId(): string {
  // randomUUID only exists in secure contexts (https / localhost).
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Human-friendly case id, e.g. GH-261129-1436-K7Q */
export function makeCaseId(now = new Date()): string {
  const stamp = `${String(now.getFullYear()).slice(2)}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
  const rand = Math.random().toString(36).slice(2, 5).toUpperCase();
  return `GH-${stamp}-${rand}`;
}
