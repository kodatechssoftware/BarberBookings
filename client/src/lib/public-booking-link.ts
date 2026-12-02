export function resolvePublicBookingUrl(browserOrigin: string) {
  try {
    const url = new URL(browserOrigin);
    if (url.protocol !== "https:" && url.protocol !== "http:") return "";
    return new URL("/booking", url.origin).href;
  } catch {
    return "";
  }
}
