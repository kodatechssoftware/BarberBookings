export type AvailabilitySocialFormat = "story" | "square";
export type AvailabilitySocialTemplate = "classic" | "modern" | "premium";
export type AvailabilitySocialScheduleLayout = "balanced" | "compact" | "stacked";

export type AvailabilitySocialVisualSettings = {
  template: AvailabilitySocialTemplate;
  accentColor: string;
  secondaryColor: string;
  overlayOpacity: number;
  scheduleLayout: AvailabilitySocialScheduleLayout;
  backgroundImageId: string | null;
  backgroundImageName: string | null;
  backgroundPositionX: number;
  backgroundPositionY: number;
  backgroundZoom: number;
};

export type AvailabilitySocialImageInput = {
  format: AvailabilitySocialFormat;
  template: AvailabilitySocialTemplate;
  businessName: string;
  logoUrl: string;
  title: string;
  dateLabel: string;
  serviceName: string | null;
  professionalName: string;
  slots: string[];
  visual?: AvailabilitySocialVisualSettings & { backgroundImageUrl?: string };
};

export type AvailabilitySocialRect = { x: number; y: number; width: number; height: number };

export type AvailabilitySocialImageLayout = {
  safeArea: AvailabilitySocialRect;
  header: AvailabilitySocialRect;
  title: AvailabilitySocialRect;
  meta: AvailabilitySocialRect;
  slots: AvailabilitySocialRect;
  slotLabel: AvailabilitySocialRect;
  slotRects: AvailabilitySocialRect[];
  slotFooter: AvailabilitySocialRect | null;
  slotNote: AvailabilitySocialRect | null;
  slotAction: AvailabilitySocialRect | null;
};

export const GENERIC_AVAILABILITY_NOTE = "Nem todos os horários estão disponíveis para todos os serviços.";

export const AVAILABILITY_SOCIAL_FORMATS = {
  story: { width: 1080, height: 1920, label: "Story vertical", detail: "1080 × 1920 px" },
  square: { width: 1080, height: 1080, label: "Publicação quadrada", detail: "1080 × 1080 px" },
} as const;

export const AVAILABILITY_SOCIAL_TEMPLATES = {
  classic: { label: "Clássico", description: "Elegante e minimalista" },
  modern: { label: "Moderno", description: "Maior destaque para os horários" },
  premium: { label: "Premium", description: "Composição editorial e sofisticada" },
} as const;

const COLORS = {
  ink: "#291C28",
  charcoal: "#392733",
  gold: "#D18BA0",
  goldLight: "#F4CFD9",
  cream: "#FFF5F8",
  muted: "#E5D3DB",
  red: "#653549",
};

type AvailabilitySocialPalette = {
  accent: string;
  secondary: string;
};

function safeHexColor(value: string | undefined, fallback: string) {
  return value && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
}

function linearColorChannel(value: number) {
  const channel = value / 255;
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

const linearChannels = Array.from({ length: 256 }, (_, value) => linearColorChannel(value));

function rgbLuminance(red: number, green: number, blue: number) {
  return red * 0.2126 + green * 0.7152 + blue * 0.0722;
}

function colorLuminance(color: string, opacity = 1) {
  const [red, green, blue] = [1, 3, 5].map((offset) => linearColorChannel(Number.parseInt(color.slice(offset, offset + 2), 16) * opacity));
  return rgbLuminance(red, green, blue);
}

function getPalette(input: AvailabilitySocialImageInput): AvailabilitySocialPalette {
  const requestedAccent = safeHexColor(input.visual?.accentColor, COLORS.gold);
  return {
    // Accent copy is drawn over dark surfaces. Fall back rather than allowing an
    // imported palette to make dates and labels unreadable.
    accent: colorLuminance(requestedAccent) >= 0.32 ? requestedAccent : COLORS.gold,
    secondary: safeHexColor(input.visual?.secondaryColor, COLORS.red),
  };
}

const FORMAT_LAYOUTS: Record<
  AvailabilitySocialFormat,
  Omit<AvailabilitySocialImageLayout, "slotLabel" | "slotRects" | "slotFooter" | "slotNote" | "slotAction">
> = {
  story: {
    safeArea: { x: 60, y: 200, width: 960, height: 1460 },
    header: { x: 110, y: 220, width: 860, height: 180 },
    title: { x: 110, y: 420, width: 860, height: 170 },
    meta: { x: 120, y: 610, width: 840, height: 120 },
    slots: { x: 110, y: 760, width: 860, height: 860 },
  },
  square: {
    safeArea: { x: 50, y: 50, width: 980, height: 980 },
    header: { x: 80, y: 65, width: 920, height: 145 },
    title: { x: 85, y: 225, width: 910, height: 145 },
    meta: { x: 95, y: 390, width: 890, height: 105 },
    slots: { x: 95, y: 515, width: 890, height: 500 },
  },
};

// Match the reserved space for interface overlays in the Instagram Stories image guide.
const GENERIC_STORY_LAYOUT: typeof FORMAT_LAYOUTS.story = {
  safeArea: { x: 65, y: 269, width: 950, height: 979 },
  header: { x: 110, y: 272, width: 860, height: 152 },
  title: { x: 110, y: 433, width: 860, height: 126 },
  meta: { x: 120, y: 565, width: 840, height: 93 },
  // Keep the bottom of the booking CTA 24 px above the safe-area edge.
  slots: { x: 110, y: 661, width: 860, height: 563 },
};

const renderEpochs = new WeakMap<HTMLCanvasElement, number>();
const imageCache = new Map<string, Promise<HTMLImageElement>>();

function roundedRect(context: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number) {
  const safeRadius = Math.min(radius, width / 2, height / 2);
  context.beginPath();
  context.moveTo(x + safeRadius, y);
  context.arcTo(x + width, y, x + width, y + height, safeRadius);
  context.arcTo(x + width, y + height, x, y + height, safeRadius);
  context.arcTo(x, y + height, x, y, safeRadius);
  context.arcTo(x, y, x + width, y, safeRadius);
  context.closePath();
}

export function getAvailabilitySocialTrackedGlyphLayout(
  value: string,
  glyphWidths: number[],
  centerX: number,
  tracking: number,
) {
  const characters = Array.from(value);
  const totalWidth = glyphWidths.reduce((total, width) => total + width, 0)
    + tracking * Math.max(0, characters.length - 1);
  let cursor = centerX - totalWidth / 2;
  return characters.map((character, index) => {
    const glyph = { character, x: cursor, width: glyphWidths[index] ?? 0 };
    cursor += glyph.width + tracking;
    return glyph;
  });
}

function measureTrackingText(context: CanvasRenderingContext2D, value: string, tracking: number) {
  const characters = Array.from(value);
  return characters.reduce((total, character) => total + context.measureText(character).width, 0)
    + tracking * Math.max(0, characters.length - 1);
}

function ellipsizeTrackingText(
  context: CanvasRenderingContext2D,
  value: string,
  maxWidth: number,
  tracking: number,
) {
  if (measureTrackingText(context, value, tracking) <= maxWidth) return value;
  let candidate = value.trim();
  while (candidate.length > 1 && measureTrackingText(context, `${candidate}…`, tracking) > maxWidth) {
    candidate = candidate.slice(0, -1).trimEnd();
  }
  return `${candidate}…`;
}

function drawTrackingText(
  context: CanvasRenderingContext2D,
  value: string,
  x: number,
  y: number,
  tracking: number,
  maxWidth = Number.POSITIVE_INFINITY,
) {
  const fittedValue = Number.isFinite(maxWidth)
    ? ellipsizeTrackingText(context, value, maxWidth, tracking)
    : value;
  const characters = Array.from(fittedValue);
  const widths = characters.map((character) => context.measureText(character).width);
  const glyphs = getAvailabilitySocialTrackedGlyphLayout(fittedValue, widths, x, tracking);
  context.save();
  // Each glyph is positioned from its left edge. Inheriting `center` here shifts
  // every character by a different amount and creates apparently random gaps.
  context.textAlign = "left";
  const bounds = glyphs.map(({ character, x }) => getTextBounds(context, character, x, y))
    .filter(({ width, height }) => width > 0 && height > 0);
  if (bounds.length > 0) {
    const left = Math.min(...bounds.map((rect) => rect.x));
    const top = Math.min(...bounds.map((rect) => rect.y));
    applyTextContrast(context, {
      x: left, y: top,
      width: Math.max(...bounds.map((rect) => rect.x + rect.width)) - left,
      height: Math.max(...bounds.map((rect) => rect.y + rect.height)) - top,
    }, context.fillStyle as string);
  }
  glyphs.forEach((glyph) => context.fillText(glyph.character, glyph.x, y));
  context.restore();
  return fittedValue;
}

function ellipsizeText(context: CanvasRenderingContext2D, value: string, maxWidth: number) {
  if (context.measureText(value).width <= maxWidth) return value;
  let candidate = value.trim();
  while (candidate.length > 1 && context.measureText(`${candidate}…`).width > maxWidth) candidate = candidate.slice(0, -1).trimEnd();
  return `${candidate}…`;
}

function wrapText(context: CanvasRenderingContext2D, value: string, maxWidth: number, maxLines: number) {
  const words = value.trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = "";
  let consumedWords = 0;
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (context.measureText(next).width <= maxWidth || !current) {
      current = next;
      consumedWords += 1;
      continue;
    }
    lines.push(ellipsizeText(context, current, maxWidth));
    if (lines.length === maxLines) break;
    current = word;
    consumedWords += 1;
  }
  if (current && lines.length < maxLines) lines.push(ellipsizeText(context, current, maxWidth));
  if (consumedWords < words.length && lines.length > 0) {
    lines[lines.length - 1] = ellipsizeText(context, `${lines[lines.length - 1].replace(/…$/, "")}…`, maxWidth);
  }
  return lines.slice(0, maxLines);
}

function drawWrappedTextInRect(
  context: CanvasRenderingContext2D,
  value: string,
  rect: AvailabilitySocialRect,
  lineHeight: number,
  maxLines: number,
  align: CanvasTextAlign,
  adaptContrast = true,
) {
  const lines = wrapText(context, value, rect.width, maxLines);
  const firstBaseline = rect.y + rect.height / 2 - ((lines.length - 1) * lineHeight) / 2;
  context.textAlign = align;
  context.textBaseline = "middle";
  const x = align === "left" ? rect.x : align === "right" ? rect.x + rect.width : rect.x + rect.width / 2;
  lines.forEach((line, index) => {
    const y = firstBaseline + index * lineHeight;
    if (adaptContrast) drawReadableText(context, line, x, y, context.fillStyle as string);
    else context.fillText(line, x, y);
  });
  return lines.length;
}

function getTextBounds(context: CanvasRenderingContext2D, text: string, x: number, y: number): AvailabilitySocialRect {
  const metrics = context.measureText(text);
  return {
    x: x - metrics.actualBoundingBoxLeft,
    y: y - metrics.actualBoundingBoxAscent,
    width: metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight,
    height: metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent,
  };
}

function applyTextContrast(
  context: CanvasRenderingContext2D, rect: AvailabilitySocialRect, preferred: string, opacity = 1,
) {
  context.fillStyle = preferred;
  const x = Math.max(0, Math.floor(rect.x));
  const y = Math.max(0, Math.floor(rect.y));
  const width = Math.min(context.canvas.width, Math.ceil(rect.x + rect.width)) - x;
  const height = Math.min(context.canvas.height, Math.ceil(rect.y + rect.height)) - y;
  if (width <= 0 || height <= 0) return;
  const pixels = context.getImageData(x, y, width, height).data;
  let darkest = 1;
  let lightest = 0;
  let brightestChannel = 0;
  for (let index = 0; index < pixels.length; index += 4) {
    const red = pixels[index];
    const green = pixels[index + 1];
    const blue = pixels[index + 2];
    const luminance = rgbLuminance(linearChannels[red], linearChannels[green], linearChannels[blue]);
    darkest = Math.min(darkest, luminance);
    lightest = Math.max(lightest, luminance);
    brightestChannel = Math.max(brightestChannel, red, green, blue);
  }
  // For translucent light copy, use its darkest possible composited color.
  if ((colorLuminance(preferred, opacity) + 0.05) / (lightest + 0.05) >= 4.5) {
    context.globalAlpha = opacity;
  } else if (1.05 / (lightest + 0.05) >= 4.5) {
    context.fillStyle = "#fff";
  } else if ((darkest + 0.05) / (colorLuminance(COLORS.ink) + 0.05) >= 4.5) {
    context.fillStyle = COLORS.ink;
  } else {
    // A photo can contain both extremes behind the same word. A feathered shade
    // keeps white readable across the measured glyph bounds without a hard edge.
    const alpha = 1 - 112 / brightestChannel;
    context.save();
    context.translate(rect.x + rect.width / 2, rect.y + rect.height / 2);
    context.scale(rect.width * 0.68 + 8, rect.height * 1.15 + 8);
    const shade = context.createRadialGradient(0, 0, 0, 0, 0, 1);
    shade.addColorStop(0.88, `rgba(0,0,0,${alpha})`);
    shade.addColorStop(1, "rgba(0,0,0,0)");
    context.fillStyle = shade;
    context.fillRect(-1, -1, 2, 2);
    context.restore();
    context.fillStyle = "#fff";
  }
}

function drawReadableText(
  context: CanvasRenderingContext2D, text: string, x: number, y: number, preferred: string, opacity = 1,
) {
  if (!text) return;
  context.save();
  applyTextContrast(context, getTextBounds(context, text, x, y), preferred, opacity);
  context.fillText(text, x, y);
  context.restore();
}

function brightestBackgroundChannel(context: CanvasRenderingContext2D, rect: AvailabilitySocialRect) {
  const x = Math.floor(rect.x);
  const y = Math.floor(rect.y);
  const pixels = context.getImageData(x, y, Math.ceil(rect.x + rect.width) - x, Math.ceil(rect.y + rect.height) - y).data;
  let brightest = 0;
  for (let index = 0; index < pixels.length; index += 4) {
    brightest = Math.max(brightest, pixels[index], pixels[index + 1], pixels[index + 2]);
  }
  return brightest;
}

function drawSoftTextShade(context: CanvasRenderingContext2D, rect: AvailabilitySocialRect, brightest: number) {
  // Leave dark backgrounds as they are. Bring bright areas just below the
  // brightness at which white text falls under a 4.5:1 contrast ratio.
  const targetBrightness = 112;
  if (brightest <= targetBrightness) return;
  const opacity = 1 - targetBrightness / brightest;
  context.save();
  context.translate(rect.x + rect.width / 2, rect.y + rect.height / 2);
  context.scale(rect.width / 2 + 155, rect.height / 2 + 36);
  const shade = context.createRadialGradient(0, 0, 0, 0, 0, 1);
  shade.addColorStop(0, `rgba(0,0,0,${Math.min(1, opacity * 1.12)})`);
  shade.addColorStop(0.77, `rgba(0,0,0,${opacity})`);
  shade.addColorStop(0.9, `rgba(0,0,0,${opacity / 2})`);
  shade.addColorStop(1, "rgba(0,0,0,0)");
  context.fillStyle = shade;
  context.fillRect(-1, -1, 2, 2);
  context.restore();
}

function loadImage(source: string) {
  if (!source) return Promise.reject(new Error("Sem logótipo configurado."));
  const cached = imageCache.get(source);
  if (cached) return cached;
  const promise = new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Não foi possível carregar o logótipo."));
    image.src = source;
  }).catch((error) => {
    imageCache.delete(source);
    throw error;
  });
  imageCache.set(source, promise);
  return promise;
}

async function ensureCanvasFonts() {
  if (!document.fonts) return;
  await Promise.allSettled([
    document.fonts.load('800 96px "DM Sans"'),
    document.fonts.load('700 82px "Playfair Display"'),
    document.fonts.load('500 32px "DM Sans"'),
  ]);
  await document.fonts.ready;
}

async function drawLogo(
  context: CanvasRenderingContext2D,
  source: string,
  centerX: number,
  centerY: number,
  size: number,
  fallbackName: string,
  accentColor: string,
) {
  context.save();
  context.beginPath();
  context.arc(centerX, centerY, size / 2, 0, Math.PI * 2);
  context.closePath();
  context.clip();
  context.fillStyle = COLORS.cream;
  context.fillRect(centerX - size / 2, centerY - size / 2, size, size);
  try {
    const image = await loadImage(source);
    const scale = Math.max(size / image.naturalWidth, size / image.naturalHeight);
    const width = image.naturalWidth * scale;
    const height = image.naturalHeight * scale;
    context.drawImage(image, centerX - width / 2, centerY - height / 2, width, height);
  } catch {
    context.fillStyle = COLORS.ink;
    context.font = `700 ${Math.round(size * 0.45)}px "DM Sans", Arial, sans-serif`;
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText(fallbackName.trim().charAt(0).toUpperCase() || "B", centerX, centerY + size * 0.02);
  }
  context.restore();
  context.save();
  context.strokeStyle = accentColor;
  context.lineWidth = Math.max(4, size * 0.04);
  context.beginPath();
  context.arc(centerX, centerY, size / 2 + context.lineWidth / 2, 0, Math.PI * 2);
  context.stroke();
  context.restore();
}

function drawNoisePattern(context: CanvasRenderingContext2D, width: number, height: number) {
  context.save();
  context.globalAlpha = 0.045;
  context.fillStyle = COLORS.cream;
  for (let y = 0; y < height; y += 34) {
    for (let x = (y / 34) % 2 === 0 ? 0 : 17; x < width; x += 34) context.fillRect(x, y, 2, 2);
  }
  context.restore();
}

function drawClassicBackground(context: CanvasRenderingContext2D, width: number, height: number, palette: AvailabilitySocialPalette) {
  context.fillStyle = COLORS.ink;
  context.fillRect(0, 0, width, height);
  context.strokeStyle = palette.accent;
  context.lineWidth = 4;
  context.strokeRect(42, 42, width - 84, height - 84);
  context.strokeStyle = "rgba(212, 175, 55, 0.35)";
  context.lineWidth = 1;
  context.strokeRect(60, 60, width - 120, height - 120);
  drawNoisePattern(context, width, height);
}

function drawModernBackground(context: CanvasRenderingContext2D, width: number, height: number, palette: AvailabilitySocialPalette) {
  const gradient = context.createLinearGradient(0, 0, width, height);
  gradient.addColorStop(0, "#080808");
  gradient.addColorStop(0.56, "#171717");
  gradient.addColorStop(1, "#241015");
  context.fillStyle = gradient;
  context.fillRect(0, 0, width, height);
  context.fillStyle = palette.secondary;
  context.beginPath();
  context.moveTo(width * 0.7, 0);
  context.lineTo(width, 0);
  context.lineTo(width, height * 0.43);
  context.closePath();
  context.fill();
  context.fillStyle = "rgba(212, 175, 55, 0.12)";
  context.beginPath();
  context.moveTo(0, height * 0.82);
  context.lineTo(width, height * 0.61);
  context.lineTo(width, height);
  context.lineTo(0, height);
  context.closePath();
  context.fill();
}

function drawPremiumBackground(context: CanvasRenderingContext2D, width: number, height: number) {
  const gradient = context.createRadialGradient(width * 0.52, height * 0.32, 60, width * 0.5, height * 0.45, height * 0.82);
  gradient.addColorStop(0, "#502C43");
  gradient.addColorStop(0.36, "#271923");
  gradient.addColorStop(1, "#181218");
  context.fillStyle = gradient;
  context.fillRect(0, 0, width, height);
  context.strokeStyle = "rgba(244, 207, 217, 0.25)";
  context.lineWidth = 2;
  for (let inset = 44; inset <= 76; inset += 16) {
    roundedRect(context, inset, inset, width - inset * 2, height - inset * 2, 28);
    context.stroke();
  }
  drawNoisePattern(context, width, height);
}

async function drawImportedBackground(
  context: CanvasRenderingContext2D,
  input: AvailabilitySocialImageInput,
  width: number,
  height: number,
) {
  const source = input.visual?.backgroundImageUrl;
  if (!source) return;
  const image = await loadImage(source);
  const zoom = Math.min(1.8, Math.max(1, input.visual?.backgroundZoom ?? 1));
  const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight) * zoom;
  const renderedWidth = image.naturalWidth * scale;
  const renderedHeight = image.naturalHeight * scale;
  const positionX = Math.min(100, Math.max(0, input.visual?.backgroundPositionX ?? 50)) / 100;
  const positionY = Math.min(100, Math.max(0, input.visual?.backgroundPositionY ?? 50)) / 100;
  const x = -(renderedWidth - width) * positionX;
  const y = -(renderedHeight - height) * positionY;
  context.drawImage(image, x, y, renderedWidth, renderedHeight);
  context.fillStyle = `rgba(0, 0, 0, ${Math.min(0.85, Math.max(0.45, input.visual?.overlayOpacity ?? 0.62))})`;
  context.fillRect(0, 0, width, height);
}

function drawImportedBackgroundDecoration(
  context: CanvasRenderingContext2D,
  input: AvailabilitySocialImageInput,
  width: number,
  height: number,
  palette: AvailabilitySocialPalette,
) {
  if (!input.visual?.backgroundImageUrl) return;
  if (input.template === "classic") {
    context.strokeStyle = palette.accent;
    context.lineWidth = 4;
    context.strokeRect(42, 42, width - 84, height - 84);
    context.globalAlpha = 0.45;
    context.lineWidth = 1;
    context.strokeRect(60, 60, width - 120, height - 120);
    context.globalAlpha = 1;
    return;
  }
  if (input.template === "modern") {
    context.fillStyle = `${palette.secondary}66`;
    context.beginPath();
    context.moveTo(width * 0.73, 0);
    context.lineTo(width, 0);
    context.lineTo(width, height * 0.38);
    context.closePath();
    context.fill();
    return;
  }
  context.strokeStyle = `${palette.accent}66`;
  context.lineWidth = 2;
  for (let inset = 44; inset <= 76; inset += 16) {
    roundedRect(context, inset, inset, width - inset * 2, height - inset * 2, 28);
    context.stroke();
  }
}

function getSlotComposition(
  format: AvailabilitySocialFormat,
  slotCount: number,
  region: AvailabilitySocialRect,
  scheduleLayout: AvailabilitySocialScheduleLayout,
  template: AvailabilitySocialTemplate,
  generic: boolean,
) {
  const count = Math.max(0, Math.min(8, slotCount));
  const isStory = format === "story";
  const labelHeight = isStory ? 32 : 26;
  const labelGap = isStory ? 26 : 22;
  const hasFooter = count === 1 && !generic;
  const footerHeight = hasFooter ? (isStory ? 26 : 20) : 0;
  const footerGap = hasFooter ? (isStory ? 30 : 22) : 0;
  const noteHeight = generic ? (isStory ? 70 : 56) : 0;
  const actionHeight = generic ? (isStory ? 52 : 42) : 0;
  const noteGap = generic ? (isStory ? 24 : 15) : 0;
  const actionGap = generic ? (isStory ? 14 : 10) : 0;
  if (count === 0) {
    return {
      slotLabel: { x: region.x, y: region.y, width: region.width, height: labelHeight },
      slotRects: [],
      slotFooter: null,
      slotNote: null,
      slotAction: null,
    };
  }
  const grid: AvailabilitySocialRect = {
    x: region.x + (isStory ? 18 : 12),
    y: region.y,
    width: region.width - (isStory ? 36 : 24),
    height: region.height,
  };
  const columns = count === 1
    ? 1
    : scheduleLayout === "stacked"
      ? (count <= 3 ? 1 : 2)
      : scheduleLayout === "compact" && count === 3
        ? 3
        : 2;
  const rows = Math.ceil(count / columns);
  const gapX = isStory
    ? scheduleLayout === "compact" ? 22 : 28
    : scheduleLayout === "compact" ? 16 : 20;
  const gapY = isStory
    ? scheduleLayout === "compact" ? 18 : scheduleLayout === "stacked" ? 22 : 26
    : scheduleLayout === "compact" ? 10 : 14;
  const naturalWidth = (grid.width - gapX * (columns - 1)) / columns;
  const singleColumnWidth = isStory
    ? scheduleLayout === "compact" ? 360 : scheduleLayout === "stacked" ? 540 : 430
    : scheduleLayout === "compact" ? 340 : scheduleLayout === "stacked" ? 500 : 380;
  const premiumSingleWidth = isStory ? 460 : 410;
  const slotWidth = columns === 1
    ? Math.min(naturalWidth, singleColumnWidth, template === "premium" && count === 1 ? premiumSingleWidth : Number.POSITIVE_INFINITY)
    : naturalWidth;
  const maxHeight = isStory
    ? scheduleLayout === "compact"
      ? (count === 1 ? 145 : count === 2 ? 140 : count === 3 ? 130 : count <= 4 ? 120 : count <= 6 ? 105 : 92)
      : scheduleLayout === "stacked"
        ? (count === 1 ? 175 : count === 2 ? 130 : count === 3 ? 115 : count <= 4 ? 145 : count <= 6 ? 125 : 108)
        : (count === 1 ? 170 : count === 2 ? 175 : count === 3 ? 160 : count <= 4 ? 155 : count <= 6 ? 138 : 120)
    : scheduleLayout === "compact"
      ? (count === 1 ? 110 : count === 2 ? 100 : count === 3 ? 95 : count <= 4 ? 82 : count <= 6 ? 68 : 58)
      : scheduleLayout === "stacked"
        ? (count === 1 ? 130 : count === 2 ? 92 : count === 3 ? 82 : count <= 4 ? 94 : count <= 6 ? 78 : 66)
        : (count === 1 ? 125 : count === 2 ? 120 : count === 3 ? 108 : count <= 4 ? 98 : count <= 6 ? 82 : 70);
  const premiumSingleHeight = isStory ? 145 : 108;
  const afterCardsHeight = footerGap + footerHeight + noteGap + noteHeight + actionGap + actionHeight;
  const availableCardHeight = grid.height - labelHeight - labelGap - afterCardsHeight;
  const slotHeight = Math.min(
    maxHeight,
    template === "premium" && count === 1 ? premiumSingleHeight : Number.POSITIVE_INFINITY,
    (availableCardHeight - gapY * (rows - 1)) / rows,
  );
  const cardsHeight = slotHeight * rows + gapY * (rows - 1);
  const blockHeight = labelHeight + labelGap + cardsHeight + afterCardsHeight;
  const freeHeight = grid.height - blockHeight;
  const blockY = grid.y + freeHeight * (isStory && generic ? 0.88 : 0.5);
  const firstY = blockY + labelHeight + labelGap;
  const noteWidth = Math.min(grid.width, isStory ? 530 : 470);
  const slotRects = Array.from({ length: count }, (_, index) => {
    const row = Math.floor(index / columns);
    const column = index % columns;
    const itemsInRow = Math.min(columns, count - row * columns);
    const rowWidth = slotWidth * itemsInRow + gapX * Math.max(0, itemsInRow - 1);
    const rowX = grid.x + (grid.width - rowWidth) / 2;
    return { x: rowX + column * (slotWidth + gapX), y: firstY + row * (slotHeight + gapY), width: slotWidth, height: slotHeight };
  });
  return {
    slotLabel: { x: region.x, y: blockY, width: region.width, height: labelHeight },
    slotRects,
    slotFooter: hasFooter
      ? { x: region.x, y: firstY + cardsHeight + footerGap, width: region.width, height: footerHeight }
      : null,
    slotNote: generic
      ? { x: region.x + (region.width - noteWidth) / 2, y: firstY + cardsHeight + noteGap, width: noteWidth, height: noteHeight }
      : null,
    slotAction: generic
      ? { x: region.x + (region.width - 252) / 2, y: firstY + cardsHeight + noteGap + noteHeight + actionGap, width: 252, height: actionHeight }
      : null,
  };
}

export function getAvailabilitySocialImageLayout(
  format: AvailabilitySocialFormat,
  slotCount: number,
  scheduleLayout: AvailabilitySocialScheduleLayout = "balanced",
  template: AvailabilitySocialTemplate = "classic",
  generic = false,
): AvailabilitySocialImageLayout {
  const base = generic && format === "story" ? GENERIC_STORY_LAYOUT : FORMAT_LAYOUTS[format];
  const slotComposition = getSlotComposition(format, slotCount, base.slots, scheduleLayout, template, generic);
  // Follow the lower placement of sparse slot groups without enlarging type or cards.
  const contentOffset = generic && format === "story"
    ? Math.min(54, (slotComposition.slotLabel.y - base.slots.y) * 0.3)
    : 0;
  return {
    safeArea: { ...base.safeArea },
    header: { ...base.header, y: base.header.y + contentOffset },
    title: { ...base.title, y: base.title.y + contentOffset },
    meta: { ...base.meta, y: base.meta.y + contentOffset },
    slots: { ...base.slots },
    ...slotComposition,
  };
}

export function formatAvailabilitySocialServiceLine(serviceName: string | null, professionalName: string) {
  return [serviceName?.trim(), professionalName.trim()].filter(Boolean).join(" · ");
}

function drawHeader(
  context: CanvasRenderingContext2D,
  input: AvailabilitySocialImageInput,
  layout: AvailabilitySocialImageLayout,
  palette: AvailabilitySocialPalette,
) {
  const isStory = input.format === "story";
  const modern = input.template === "modern";
  const genericStory = isStory && input.serviceName === null;
  const logoSize = genericStory ? 108 : modern ? (isStory ? 128 : 88) : (isStory ? 125 : 98);
  const logoX = modern ? layout.header.x + logoSize / 2 + 8 : layout.header.x + layout.header.width / 2;
  const logoY = modern ? layout.header.y + layout.header.height / 2 : layout.header.y + logoSize / 2 + 4;
  return drawLogo(context, input.logoUrl, logoX, logoY, logoSize, input.businessName, palette.accent).then(() => {
    context.fillStyle = modern ? COLORS.cream : palette.accent;
    if (modern) {
      context.font = `800 ${isStory ? 31 : 24}px "DM Sans", Arial, sans-serif`;
      drawWrappedTextInRect(context, input.businessName.toUpperCase(), {
        x: layout.header.x + logoSize + 38, y: layout.header.y + 20,
        width: layout.header.width - logoSize - 54, height: layout.header.height - 40,
      }, isStory ? 40 : 31, 2, "left");
      return;
    }
    context.font = `700 ${isStory ? 25 : 20}px "DM Sans", Arial, sans-serif`;
    context.textAlign = "center";
    context.textBaseline = "middle";
    drawTrackingText(
      context,
      input.businessName.toUpperCase(),
      layout.header.x + layout.header.width / 2,
      layout.header.y + layout.header.height - (isStory ? 10 : 12),
      isStory ? 4.5 : 3.2,
      layout.header.width - 80,
    );
  });
}

function drawTitleAndMeta(
  context: CanvasRenderingContext2D,
  input: AvailabilitySocialImageInput,
  layout: AvailabilitySocialImageLayout,
  palette: AvailabilitySocialPalette,
) {
  const isStory = input.format === "story";
  const modern = input.template === "modern";
  const compactStory = isStory && input.serviceName === null;
  context.fillStyle = COLORS.cream;
  context.font = `700 ${compactStory ? 58 : isStory ? 78 : 54}px "Playfair Display", Georgia, serif`;
  drawWrappedTextInRect(context, input.title, layout.title, compactStory ? 62 : isStory ? 88 : 62, 2, modern ? "left" : "center");
  if (input.template === "premium") {
    const centerX = layout.meta.x + layout.meta.width / 2;
    context.strokeStyle = `${palette.accent}8C`;
    context.lineWidth = 2;
    context.beginPath();
    context.moveTo(centerX - (isStory ? 310 : 330), layout.meta.y + 4);
    context.lineTo(centerX - (isStory ? 80 : 70), layout.meta.y + 4);
    context.moveTo(centerX + (isStory ? 80 : 70), layout.meta.y + 4);
    context.lineTo(centerX + (isStory ? 310 : 330), layout.meta.y + 4);
    context.stroke();
    context.fillStyle = palette.accent;
    context.beginPath();
    context.arc(centerX, layout.meta.y + 4, 5, 0, Math.PI * 2);
    context.fill();
  }
  const textX = modern ? layout.meta.x : layout.meta.x + layout.meta.width / 2;
  context.textAlign = modern ? "left" : "center";
  context.textBaseline = "middle";
  context.font = `800 ${isStory ? 32 : 25}px "DM Sans", Arial, sans-serif`;
  const date = ellipsizeText(context, input.dateLabel.toUpperCase(), layout.meta.width);
  const dateY = layout.meta.y + (compactStory ? 34 : isStory ? 40 : 30);
  drawReadableText(context, date, textX, dateY, palette.accent);
  context.font = `500 ${isStory ? 27 : 22}px "DM Sans", Arial, sans-serif`;
  drawReadableText(
    context,
    ellipsizeText(context, formatAvailabilitySocialServiceLine(input.serviceName, input.professionalName), layout.meta.width),
    textX,
    layout.meta.y + (compactStory ? 75 : isStory ? 94 : 75),
    COLORS.cream,
    0.82,
  );
}

function drawSlots(
  context: CanvasRenderingContext2D,
  input: AvailabilitySocialImageInput,
  layout: AvailabilitySocialImageLayout,
  palette: AvailabilitySocialPalette,
) {
  const { width } = AVAILABILITY_SOCIAL_FORMATS[input.format];
  const isStory = input.format === "story";
  const slots = input.slots.slice(0, 8);
  const { slotNote, slotAction } = layout;
  const noteText = slotNote && { ...slotNote, x: slotNote.x + 18, width: slotNote.width - 36 };
  if (noteText) drawSoftTextShade(context, noteText, brightestBackgroundChannel(context, noteText));
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillStyle = input.template === "modern" ? COLORS.cream : palette.accent;
  context.font = `800 ${isStory ? 24 : 19}px "DM Sans", Arial, sans-serif`;
  drawTrackingText(
    context,
    slots.length === 1 ? "HORÁRIO EM DESTAQUE" : "HORÁRIOS DISPONÍVEIS",
    width / 2,
    layout.slotLabel.y + layout.slotLabel.height / 2,
    isStory ? 3.2 : 2.4,
    layout.slots.width - 40,
  );
  if (slots.length === 0) {
    context.font = `600 ${isStory ? 42 : 34}px "DM Sans", Arial, sans-serif`;
    drawReadableText(context, "Selecione os horários a divulgar", width / 2, layout.slots.y + layout.slots.height / 2, COLORS.muted);
    return;
  }
  layout.slotRects.forEach((rect, index) => {
    const slot = slots[index].replace(":", "h");
    context.save();
    roundedRect(context, rect.x, rect.y, rect.width, rect.height, input.template === "modern" ? 20 : rect.height / 2);
    if (input.template === "classic") {
      context.fillStyle = "rgba(255,255,255,0.025)";
      context.strokeStyle = palette.accent;
      context.lineWidth = 3;
      context.fill(); context.stroke();
    } else if (input.template === "modern") {
      context.fillStyle = index % 2 === 0 ? COLORS.cream : palette.accent;
      context.fill();
      context.fillStyle = "rgba(0,0,0,0.08)";
      context.fillRect(rect.x, rect.y + rect.height - 7, rect.width, 7);
    } else {
      const gradient = context.createLinearGradient(rect.x, rect.y, rect.x + rect.width, rect.y + rect.height);
      gradient.addColorStop(0, `${palette.accent}38`);
      gradient.addColorStop(1, "rgba(255,255,255,0.035)");
      context.fillStyle = gradient;
      context.strokeStyle = `${palette.accent}AD`;
      context.lineWidth = 2;
      context.fill(); context.stroke();
    }
    context.fillStyle = input.template === "modern" ? COLORS.ink : COLORS.cream;
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.font = `800 ${Math.min(
      isStory ? 72 : 48,
      Math.round(rect.height * (isStory ? 0.52 : 0.64)),
      Math.round(rect.width / 3.25),
    )}px "DM Sans", Arial, sans-serif`;
    const textX = rect.x + rect.width / 2;
    const textY = rect.y + rect.height / 2 + 1;
    // Modern's opaque cards already provide contrast for the fixed dark ink.
    if (input.template === "modern") context.fillText(slot, textX, textY);
    else drawReadableText(context, slot, textX, textY, COLORS.cream);
    context.restore();
  });
  if (slots.length === 1 && layout.slotFooter) {
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.font = `600 ${isStory ? 22 : 17}px "DM Sans", Arial, sans-serif`;
    drawReadableText(
      context,
      "CONSULTA E PEDE A TUA MARCAÇÃO ONLINE",
      width / 2,
      layout.slotFooter.y + layout.slotFooter.height / 2,
      COLORS.cream,
      0.68,
    );
  }
  if (noteText && slotAction) {
    context.save();
    context.fillStyle = "#fff";
    context.shadowColor = "rgba(0,0,0,0.62)";
    context.shadowBlur = isStory ? 5 : 4;
    context.shadowOffsetY = isStory ? 2 : 1;
    context.font = `500 ${isStory ? 28 : 25}px "DM Sans", Arial, sans-serif`;
    drawWrappedTextInRect(context, GENERIC_AVAILABILITY_NOTE, noteText, isStory ? 33 : 27, 2, "center", false);
    context.restore();

    roundedRect(context, slotAction.x, slotAction.y, slotAction.width, slotAction.height, slotAction.height / 2);
    context.fillStyle = palette.accent;
    context.fill();
    context.fillStyle = COLORS.ink;
    context.font = `800 ${isStory ? 23 : 21}px "DM Sans", Arial, sans-serif`;
    context.fillText("PEDIR MARCAÇÃO", width / 2, slotAction.y + slotAction.height / 2, slotAction.width - 30);
  }
}

export function getAvailabilitySocialImageDimensions(format: AvailabilitySocialFormat) {
  return AVAILABILITY_SOCIAL_FORMATS[format];
}

export function sanitizeAvailabilitySocialFileName(value: string) {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "estabelecimento";
}

export async function renderAvailabilitySocialImage(canvas: HTMLCanvasElement, input: AvailabilitySocialImageInput) {
  const epoch = (renderEpochs.get(canvas) ?? 0) + 1;
  renderEpochs.set(canvas, epoch);
  const dimensions = AVAILABILITY_SOCIAL_FORMATS[input.format];
  const surface = document.createElement("canvas");
  surface.width = dimensions.width;
  surface.height = dimensions.height;
  const context = surface.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("O navegador não permite gerar esta imagem.");
  // Intrinsic dimensions are the final export pixels. CSS alone scales the preview.
  await ensureCanvasFonts();
  context.clearRect(0, 0, dimensions.width, dimensions.height);
  const palette = getPalette(input);
  if (input.template === "classic") drawClassicBackground(context, dimensions.width, dimensions.height, palette);
  if (input.template === "modern") drawModernBackground(context, dimensions.width, dimensions.height, palette);
  if (input.template === "premium") drawPremiumBackground(context, dimensions.width, dimensions.height);
  await drawImportedBackground(context, input, dimensions.width, dimensions.height);
  drawImportedBackgroundDecoration(context, input, dimensions.width, dimensions.height, palette);
  const layout = getAvailabilitySocialImageLayout(
    input.format, input.slots.length, input.visual?.scheduleLayout, input.template, input.serviceName === null,
  );
  await drawHeader(context, input, layout, palette);
  drawTitleAndMeta(context, input, layout, palette);
  drawSlots(context, input, layout, palette);
  // Fonts and the logo make drawing asynchronous. Only the newest request commits.
  if (renderEpochs.get(canvas) !== epoch) return false;
  canvas.width = dimensions.width;
  canvas.height = dimensions.height;
  const output = canvas.getContext("2d");
  if (!output) throw new Error("O navegador não permite apresentar esta imagem.");
  output.clearRect(0, 0, dimensions.width, dimensions.height);
  output.drawImage(surface, 0, 0);
  return true;
}

export function availabilityCanvasToPng(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("Não foi possível exportar a imagem.")), "image/png", 1);
  });
}
