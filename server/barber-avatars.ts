import { createHash } from "node:crypto";

// Only uploaded raster images become references. Existing external/local URLs
// (and any legacy formats) keep their existing representation.
export const INLINE_BARBER_AVATAR_PATTERN = "^data:image/(jpeg|png|webp|gif);base64,";
const inlinePattern = new RegExp(INLINE_BARBER_AVATAR_PATTERN);

export function barberAvatarVersion(avatar: string | null): string | undefined {
  if (!avatar || !inlinePattern.test(avatar)) return undefined;
  return createHash("md5").update(avatar).digest("hex");
}

export function barberAvatarReference(id: number, avatar: string | null): string | null {
  const version = barberAvatarVersion(avatar);
  if (!version) return avatar;
  // Content version, not authentication.
  return `/api/barbers/${id}/avatar?v=${version}`;
}

export function referencedBarberId(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value, "http://local.invalid");
    const match = /^\/api\/barbers\/(\d+)\/avatar$/.exec(url.pathname);
    return match ? Number(match[1]) : undefined;
  } catch {
    return undefined;
  }
}

export function decodeBarberAvatar(avatar: string | null) {
  if (!avatar || !inlinePattern.test(avatar)) return undefined;
  const separator = avatar.indexOf(",");
  return {
    contentType: avatar.slice(5, avatar.indexOf(";")),
    bytes: Buffer.from(avatar.slice(separator + 1), "base64"),
  };
}

type DecodedAvatar = NonNullable<ReturnType<typeof decodeBarberAvatar>>;

// Only a version already authorised against current database metadata can
// reach this cache. Keep the memory footprint bounded on small Render plans.
const avatarCache = new Map<number, { version: string; image: DecodedAvatar; expiresAt: number }>();
const maxAvatarCacheBytes = 8 * 1024 * 1024;
const maxAvatarCacheEntries = 32;
const avatarCacheTtlMs = 5 * 60 * 1000;
let cachedAvatarBytes = 0;

function removeCachedAvatar(id: number) {
  const prior = avatarCache.get(id);
  if (!prior) return;
  cachedAvatarBytes -= prior.image.bytes.length;
  avatarCache.delete(id);
}

export async function loadBarberAvatar(
  id: number,
  version: string,
  visible: boolean,
  load: () => Promise<string | null | undefined>,
): Promise<DecodedAvatar | undefined> {
  const cached = avatarCache.get(id);
  if (visible && cached?.version === version && cached.expiresAt > Date.now()) {
    // Refresh LRU order without extending the lifetime of the image.
    avatarCache.delete(id);
    avatarCache.set(id, cached);
    return cached.image;
  }
  removeCachedAvatar(id);
  const avatar = await load();
  if (!avatar || barberAvatarVersion(avatar) !== version) return undefined;
  const image = decodeBarberAvatar(avatar);
  if (!image || !visible || image.bytes.length > maxAvatarCacheBytes) return image;
  // A concurrent load may already have populated the cache.
  removeCachedAvatar(id);
  while (avatarCache.size >= maxAvatarCacheEntries || cachedAvatarBytes + image.bytes.length > maxAvatarCacheBytes) {
    const oldest = avatarCache.keys().next().value;
    if (oldest === undefined) break;
    removeCachedAvatar(oldest);
  }
  avatarCache.set(id, { version, image, expiresAt: Date.now() + avatarCacheTtlMs });
  cachedAvatarBytes += image.bytes.length;
  return image;
}
