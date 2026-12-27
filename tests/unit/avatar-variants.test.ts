import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { barberAvatarVersion, loadBarberAvatar, publicAvatarVariant } from "../../server/barber-avatars";
import { avatarSources } from "../../client/src/lib/avatar-sources";

test("responsive photos require a scoped version and leave original links intact", () => {
  const avatar = "/api/barbers/123/avatar?v=" + "a".repeat(32);
  for (const src of [avatar, "https://example.org" + avatar + "&locationId=2", "/logo.png", "data:image/jpeg;base64,AAAA"]) {
    assert.deepEqual(avatarSources(src, "home"), {});
  }
  const src = avatar + "&locationId=2";
  for (const placement of ["booking", "home", "directory"] as const) {
    assert.equal(avatarSources(src, placement).srcSet, [384, 512, 768].map(w => src + "&webp=" + w + " " + w + "w").join(", "));
  }
});

test("derivatives share one authorised original, bounded widths, concurrent reuse and invalidation", async () => {
  const bytes = await sharp({ create: { width: 1000, height: 1250, channels: 3, background: "#785432" } }).jpeg().toBuffer();
  const url = "data:image/jpeg;base64," + bytes.toString("base64");
  const version = barberAvatarVersion(url)!;
  const image = (await loadBarberAvatar(11, version, true, async () => url))!;
  for (const width of ["384", "512", "768"]) {
    const [a, b] = await Promise.all([publicAvatarVariant(11, image, width), publicAvatarVariant(11, image, width)]);
    assert.equal(a, b);
    assert.equal(a.contentType, "image/webp");
    assert.ok(a.bytes.length < bytes.length);
    const metadata = await sharp(a.bytes).metadata();
    assert.equal(metadata.width, Number(width));
    assert.equal(metadata.height, Number(width) * 1.25);
  }
  assert.equal(await loadBarberAvatar(11, version, true, async () => assert.fail()), image);
  assert.deepEqual(image.bytes, bytes);
  assert.equal(await publicAvatarVariant(11, image, "4096"), image);
  assert.equal(await publicAvatarVariant(12, image, "384"), image);
  const hidden = (await loadBarberAvatar(11, version, false, async () => url))!;
  assert.equal(await publicAvatarVariant(11, hidden, "384"), hidden);
  assert.equal(await publicAvatarVariant(11, image, "384"), image);
  assert.equal(await loadBarberAvatar(11, "other", true, async () => url), undefined);
  const bad = "data:image/png;base64,AAAA";
  const malformed = (await loadBarberAvatar(11, barberAvatarVersion(bad)!, true, async () => bad))!;
  assert.equal(await publicAvatarVariant(11, malformed, "384"), malformed);
});
