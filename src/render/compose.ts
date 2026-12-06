/**
 * Puts the photo under the satori text layer with sharp: layout A (Night canvas, Charcoal glow, warm Ember glow,
 * the plate cutout with its shadow in the right two-thirds) or layout B (the photo full-bleed under the gradient).
 * Exports PNG at 1080×1350 (feed), 1080×1920 (story) or 1080×1080.
 */
import sharp from 'sharp';
import type { Brand } from './brand.js';

export interface Cutout { cutout: Buffer; shadow: Buffer; width: number; height: number }

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  return { r: parseInt(hex.slice(1, 3), 16), g: parseInt(hex.slice(3, 5), 16), b: parseInt(hex.slice(5, 7), 16) };
}

/** Night with a soft Charcoal radial glow, as an SVG so the gradient is smooth. */
export async function nightBackground(brand: Brand, w: number, h: number, glowAt = { x: 0.68, y: 0.5 }): Promise<Buffer> {
  const ember = brand.cutout.glow.opacity;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
    <defs>
      <radialGradient id="c" cx="${glowAt.x}" cy="${glowAt.y}" r="0.75"><stop offset="0" stop-color="${brand.colors.charcoal}"/><stop offset="1" stop-color="${brand.colors.night}"/></radialGradient>
      <radialGradient id="e" cx="${glowAt.x}" cy="${glowAt.y}" r="0.45"><stop offset="0" stop-color="${brand.colors.ember}" stop-opacity="${ember}"/><stop offset="1" stop-color="${brand.colors.ember}" stop-opacity="0"/></radialGradient>
    </defs>
    <rect width="100%" height="100%" fill="url(#c)"/>
    <rect width="100%" height="100%" fill="url(#e)"/>
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

/** Layout A: cutout (with shadow) scaled to widthRatio of the canvas, on the side the text column isn't. */
export async function composeLayoutA(brand: Brand, w: number, h: number, cut: Cutout, textLayer: Buffer, plateSide: 'left' | 'right' = 'right'): Promise<Buffer> {
  const targetW = Math.round(w * brand.cutout.widthRatio);
  const scale = Math.min(targetW / cut.width, (h * 0.78) / cut.height);
  const cw = Math.round(cut.width * scale);
  const ch = Math.round(cut.height * scale);
  // Flush to its edge, 2% in; the inner rim may run under the headline.
  const left = plateSide === 'right' ? Math.round(w - cw - w * 0.02) : Math.round(w * 0.02);
  const top = Math.round((h - ch) / 2 + h * 0.02);
  const shadowMeta = await sharp(cut.shadow).metadata();
  const sw = Math.round(shadowMeta.width! * scale);
  const sh = Math.round(shadowMeta.height! * scale);
  const pad = Math.round((sw - cw) / 2);
  const background = await nightBackground(brand, w, h, { x: (left + cw / 2) / w, y: (top + ch / 2) / h });
  const cutoutResized = await sharp(await liftTone(cut.cutout)).resize(cw, ch).png().toBuffer();
  const shadowResized = await sharp(cut.shadow).resize(sw, sh).png().toBuffer();
  return sharp(background)
    .composite([
      { input: shadowResized, left: left - pad, top: top - pad + brand.cutout.shadow.offsetY },
      { input: cutoutResized, left, top },
      { input: textLayer, left: 0, top: 0 },
    ])
    .png()
    .toBuffer();
}

/**
 * Tone only (no painting): a dim phone photo gets lifted towards a mid luminance of ~118/255, capped at +30%, and a
 * touch of saturation. Bright photos are left alone.
 */
export async function liftTone(jpeg: Buffer, force = false): Promise<Buffer> {
  const stats = await sharp(jpeg).greyscale().stats();
  const mean = stats.channels[0]?.mean ?? 128;
  if (mean >= (force ? 140 : 105)) return jpeg;
  const brightness = Math.min(1.3, 118 / Math.max(mean, 60));
  return sharp(jpeg).modulate({ brightness, saturation: 1.06 }).normalise({ lower: 1, upper: 99.5 }).toBuffer();
}

/**
 * Layout B: the photo fills the canvas (attention crop when the ratio differs), tone lifted when asked (or when
 * dim, with lift 'auto'), the text layer with its gradient on top.
 */
export async function composeLayoutB(brand: Brand, w: number, h: number, jpeg: Buffer, textLayer: Buffer, opts: { lift?: boolean | 'auto' } = {}): Promise<Buffer> {
  const lift = opts.lift ?? 'auto';
  const lifted = lift === 'auto' ? await liftTone(jpeg) : lift ? await liftTone(jpeg, true) : jpeg;
  const photo = await sharp(lifted).resize(w, h, { fit: 'cover', position: sharp.strategy.attention }).modulate({ saturation: 1.04 }).toBuffer();
  return sharp(photo).composite([{ input: textLayer, left: 0, top: 0 }]).png().toBuffer();
}

/**
 * The photo moved up by `frac` of its height: the top is trimmed, the bottom eases into `fill` (Night) over a soft
 * fade, so a dish near the bottom edge of the photo can sit above the words at the bottom of the design.
 */
export async function shiftPhotoUp(jpeg: Buffer, frac: number, fill: string): Promise<Buffer> {
  return shiftPhoto(jpeg, 0, -Math.max(0, frac), fill);
}

/** A fade from clear to `fill` toward one edge of a w x h strip. */
function edgeFade(w: number, h: number, toward: 'top' | 'bottom' | 'left' | 'right', fill: string): Buffer {
  const [x1, y1, x2, y2] = { bottom: [0, 0, 0, 1], top: [0, 1, 0, 0], right: [0, 0, 1, 0], left: [1, 0, 0, 0] }[toward];
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><defs><linearGradient id="f" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"><stop offset="0" stop-color="${fill}" stop-opacity="0"/><stop offset="1" stop-color="${fill}" stop-opacity="1"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#f)"/></svg>`);
}

/**
 * The photo moved where the owner dragged it, in the same frame: `dx` and `dy` are shares of its width and height
 * (right and down are positive, at most 0.4 each way). The side it leaves fills with `fill`, the photo fading into it.
 */
export async function shiftPhoto(jpeg: Buffer, dx: number, dy: number, fill: string): Promise<Buffer> {
  const meta = await sharp(jpeg).metadata();
  const w = meta.width ?? 0;
  const h = meta.height ?? 0;
  const cy = Math.round(h * Math.min(0.4, Math.max(-0.4, dy)));
  const cx = Math.round(w * Math.min(0.4, Math.max(-0.4, dx)));
  if (!w || !h || (Math.abs(cx) < 1 && Math.abs(cy) < 1)) return jpeg;
  const { r, g, b } = hexToRgb(fill);
  const background = { r, g, b };
  let img = jpeg;
  if (Math.abs(cy) >= 1) {
    const cut = Math.abs(cy);
    const keptH = h - cut;
    const fadeH = Math.min(keptH, Math.round(h * 0.12));
    // Up: the top is trimmed and the ground fills in at the bottom. Down: the other way round.
    const kept = await sharp(img).extract({ left: 0, top: cy < 0 ? cut : 0, width: w, height: keptH })
      .composite([{ input: edgeFade(w, fadeH, cy < 0 ? 'bottom' : 'top', fill), left: 0, top: cy < 0 ? keptH - fadeH : 0 }]).png().toBuffer();
    img = await sharp(kept).extend(cy < 0 ? { bottom: cut, background } : { top: cut, background }).png().toBuffer();
  }
  if (Math.abs(cx) >= 1) {
    const cut = Math.abs(cx);
    const keptW = w - cut;
    const fadeW = Math.min(keptW, Math.round(w * 0.12));
    const kept = await sharp(img).extract({ left: cx < 0 ? cut : 0, top: 0, width: keptW, height: h })
      .composite([{ input: edgeFade(fadeW, h, cx < 0 ? 'right' : 'left', fill), left: cx < 0 ? keptW - fadeW : 0, top: 0 }]).png().toBuffer();
    img = await sharp(kept).extend(cx < 0 ? { right: cut, background } : { left: cut, background }).png().toBuffer();
  }
  return sharp(img).jpeg({ quality: 92, mozjpeg: true }).toBuffer();
}

/**
 * The photo zoomed in `zoom` times and moved by `dx`, `dy` (shares of its size, at most (zoom - 1) / 2 each way), cut
 * back to its own size: what the owner framed on the sketch. It always covers the frame.
 */
export async function zoomPhoto(jpeg: Buffer, zoom: number, dx: number, dy: number): Promise<Buffer> {
  const meta = await sharp(jpeg).metadata();
  const w = meta.width ?? 0;
  const h = meta.height ?? 0;
  const z = Math.min(3, Math.max(1, zoom));
  if (!w || !h || z <= 1.001) return jpeg;
  const lim = (z - 1) / 2;
  const x = Math.max(-lim, Math.min(lim, dx));
  const y = Math.max(-lim, Math.min(lim, dy));
  const cw = Math.max(1, Math.min(w, Math.round(w / z)));
  const ch = Math.max(1, Math.min(h, Math.round(h / z)));
  const left = Math.max(0, Math.min(w - cw, Math.round((w * (lim - x)) / z)));
  const top = Math.max(0, Math.min(h - ch, Math.round((h * (lim - y)) / z)));
  return sharp(jpeg).extract({ left, top, width: cw, height: ch }).resize(w, h, { kernel: 'lanczos3' }).jpeg({ quality: 92, mozjpeg: true }).toBuffer();
}

/** The photo cut to the canvas's shape around its centre, so a dragged position lands where the sketch showed it. */
export async function centreCrop(jpeg: Buffer, w: number, h: number): Promise<Buffer> {
  const meta = await sharp(jpeg).metadata();
  const pw = meta.width ?? 0;
  const ph = meta.height ?? 0;
  if (!pw || !ph || Math.abs(pw / ph - w / h) < 0.01) return jpeg;
  const cw = pw / ph > w / h ? Math.round((ph * w) / h) : pw;
  const chh = pw / ph > w / h ? ph : Math.round((pw * h) / w);
  return sharp(jpeg).extract({ left: Math.round((pw - cw) / 2), top: Math.round((ph - chh) / 2), width: cw, height: chh }).jpeg({ quality: 95 }).toBuffer();
}

/** No photo: the text layer over Night. */
export async function composeTextOnly(brand: Brand, w: number, h: number, textLayer: Buffer): Promise<Buffer> {
  const { r, g, b } = hexToRgb(brand.colors.night);
  return sharp({ create: { width: w, height: h, channels: 4, background: { r, g, b, alpha: 1 } } }).composite([{ input: textLayer, left: 0, top: 0 }]).png().toBuffer();
}
