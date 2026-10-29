// CSS media queries require static values; do not turn these into runtime vars.
export const breakpoints = { sm: 640, md: 768, lg: 1024, xl: 1280, "2xl": 1536 } as const;
export const screens = Object.fromEntries(
  Object.entries(breakpoints).map(([name, width]) => [name, `${width}px`]),
);
