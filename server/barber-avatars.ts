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
const avatarCache = new Map<number, { version: string; image: DecodedAvatar; expiresAt: number;
  variants: Map<string, Promise<DecodedAvatar>>; variantBytes: number; }>();
const maxAvatarCacheBytes = 8 * 1024 * 1024;
const maxAvatarCacheEntries = 32;
const avatarCacheTtlMs = 5 * 60 * 1000;
let cachedAvatarBytes = 0;

function removeCachedAvatar(id: number) {
  const prior = avatarCache.get(id);
  if (!prior) return;
  cachedAvatarBytes -= prior.image.bytes.length + prior.variantBytes;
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
  avatarCache.set(id, { version, image, variants: new Map(), variantBytes: 0, expiresAt: Date.now() + avatarCacheTtlMs });
  cachedAvatarBytes += image.bytes.length;
  return image;
}

// Variants belong to the already authorised, versioned original. Never use a
// derivative as input to another resize, or retain it after the original expires.
const variantWidths = new Set(["384", "512", "768"]);
let activeEncodes = 0;

export async function publicAvatarVariant(id: number, image: DecodedAvatar, width: unknown): Promise<DecodedAvatar> {
  if (typeof width !== "string" || !variantWidths.has(width) || image.contentType === "image/gif") return image;
  const entry = avatarCache.get(id);
  if (!entry || entry.image !== image || entry.expiresAt <= Date.now()) return image;
  const known = entry.variants.get(width);
  if (known) return known;
  // Bound native memory usage on small instances. The original remains usable
  // if the encoder is busy, the uploaded image is unsupported or the photo is animated.
  if (activeEncodes >= 2) return image;
  const encode = async (): Promise<DecodedAvatar> => {
    activeEncodes++;
    try {
      const { default: sharp } = await import("sharp");
      const input = sharp(image.bytes, { limitInputPixels: 12_000_000 });
      const metadata = await input.metadata();
      if (!["jpeg", "png", "webp"].includes(metadata.format) || (metadata.pages ?? 1) > 1) return image;
      const bytes = await input.autoOrient().resize({ width: Number(width), withoutEnlargement: true })
        .webp({ quality: 84, effort: 3 }).toBuffer();
      if (bytes.length >= image.bytes.length) return image;
      if (avatarCache.get(id) === entry) {
        if (cachedAvatarBytes + bytes.length <= maxAvatarCacheBytes) {
          entry.variantBytes += bytes.length;
          cachedAvatarBytes += bytes.length;
        } else {
          entry.variants.delete(width);
        }
      }
      return { bytes, contentType: "image/webp" };
    } catch {
      return image;
    } finally {
      activeEncodes--;
    }
  };
  const pending = encode();
  entry.variants.set(width, pending);
  return pending;
}
