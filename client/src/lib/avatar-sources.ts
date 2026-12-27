// Restrict variants to the application's versioned, location-scoped photos.
// Never rewrite logos, external URLs, inline images or profile originals.
export function avatarSources(src: string, placement: "home" | "booking" | "directory") {
  if (!/^\/api\/barbers\/\d+\/avatar\?v=[a-f0-9]{32}&locationId=\d+$/.test(src)) return {};
  const sizes = placement === "home"
    ? "(max-width: 639px) 38vw, 160px"
    : placement === "directory"
      ? "(max-width: 639px) 100vw, (max-width: 1023px) 50vw, 384px"
      : "(max-width: 639px) 100vw, (max-width: 767px) 50vw, 320px";
  return { sizes, srcSet: [384, 512, 768].map(width => src + "&webp=" + width + " " + width + "w").join(", ") };
}
