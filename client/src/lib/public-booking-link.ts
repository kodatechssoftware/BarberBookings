export function normalizePublicBookingLocationSlug(value: string | null | undefined) {
  const slug = value?.trim().toLowerCase() ?? "";
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) && slug.length <= 80 ? slug : "";
}

export function resolvePublicBookingUrl(
  configuredBaseUrl: string | undefined,
  browserOrigin?: string,
  locationSlug?: string | null,
) {
  if (browserOrigin === undefined) {
    try {
      const url = new URL(configuredBaseUrl ?? "");
      if (url.protocol !== "https:" && url.protocol !== "http:") return "";
      return new URL("/booking", url.origin).href;
    } catch { return ""; }
  }
  const candidates = [configuredBaseUrl, browserOrigin];
  let browserHost = "";
  try {
    browserHost = new URL(browserOrigin).hostname;
  } catch {
    // The configured URL may still be usable in non-browser tests.
  }
  for (const candidate of candidates) {
    if (!candidate?.trim()) continue;
    try {
      const base = new URL(candidate.trim());
      if (base.protocol !== "https:" && base.protocol !== "http:") continue;
      const configuredIsLocal = base.hostname === "localhost" || base.hostname === "127.0.0.1" || base.hostname === "::1";
      const browserIsRemote = Boolean(browserHost) && !["localhost", "127.0.0.1", "::1"].includes(browserHost);
      if (candidate === configuredBaseUrl && configuredIsLocal && browserIsRemote) continue;
      base.pathname = `${base.pathname.replace(/\/+$/, "")}/booking`;
      base.search = "";
      base.hash = "";
      const normalizedLocationSlug = normalizePublicBookingLocationSlug(locationSlug);
      if (normalizedLocationSlug) base.searchParams.set("location", normalizedLocationSlug);
      return base.toString().replace(/\/$/, "");
    } catch {
      // Try the browser origin before failing closed below.
    }
  }
  return "";
}

export function formatPublicBookingLabel(bookingUrl: string) {
  try {
    const url = new URL(bookingUrl);
    return `${url.host}${url.pathname}`.replace(/\/$/, "");
  } catch {
    return bookingUrl;
  }
}


export function professionalBookingHref(professionalId: number, locationSlug?: string | null) {
  const params = new URLSearchParams({ barberId: String(professionalId) });
  const slug = normalizePublicBookingLocationSlug(locationSlug);
  if (slug) params.set("location", slug);
  return "/booking?" + params.toString();
}

export function serviceBookingHref(serviceId: number, locationSlug?: string | null) {
  const query = new URLSearchParams({ serviceId: String(serviceId) });
  const location = normalizePublicBookingLocationSlug(locationSlug);
  if (location) query.set("location", location);
  return `/booking?${query.toString()}`;
}