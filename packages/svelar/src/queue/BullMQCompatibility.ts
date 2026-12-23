// BullMQ 5 exposes the Redis client directly; 6 exposes it on the Redis backend.
export function redisBackend(owner: { client?: Promise<any>; getBackend?: () => { client: Promise<any> } }) {
  return typeof owner.getBackend === 'function' ? owner.getBackend() : owner;
}

// Keep the optional driver independent of a runtime semver dependency.
export function supportsNativeDeduplication(version: string): boolean {
  const match = /^(5|6)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(version);
  if (!match) return false;
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) return false;
  if (match[1] === '6') return minor >= 9;
  return minor > 77 || (minor === 77 && patch >= 4);
}
