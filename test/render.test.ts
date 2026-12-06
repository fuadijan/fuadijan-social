/**
 * Snapshot tests for every render template. Each PNG is compared to test/__snapshots__/<name>.png by a 16×16
 * difference hash (so a font or layout change fails, a one-pixel antialiasing change doesn't) plus a size check.
 * Delete a snapshot to re-record it. Layout A uses a synthetic elliptical mask instead of the ONNX model, so the
 * suite never downloads anything and also exercises cutoutFrom().
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { loadBrand } from '../src/render/brand.js';
import { renderPost, SAMPLE_INPUTS, SAMPLE_SETTINGS, checkTemplates } from '../src/render/index.js';
import { cutoutFrom, cutoutUsable } from '../src/images/cutout.js';
import { crop, cropAround, decode, regionAround } from '../src/images/prep.js';
import { fitHeadline, fontOf, measure, twoLines, wrap } from '../src/render/text.js';
import { inlineScriptHashes } from '../src/server.js';

const SNAP = join(process.cwd(), 'test', '__snapshots__');
mkdirSync(SNAP, { recursive: true });

async function dhash(png: Buffer): Promise<string> {
  const { data } = await sharp(png).greyscale().resize(17, 16, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true });
  let bits = '';
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) bits += data[y * 17 + x]! > data[y * 17 + x + 1]! ? '1' : '0';
  return bits;
}
const distance = (a: string, b: string) => [...a].reduce((n, c, i) => n + (c === b[i] ? 0 : 1), 0);

async function expectSnapshot(name: string, png: Buffer, w: number, h: number): Promise<void> {
  const meta = await sharp(png).metadata();
  expect([meta.width, meta.height]).toEqual([w, h]);
  const file = join(SNAP, `${name}.png`);
  if (!existsSync(file)) {
    writeFileSync(file, png);
    return;
  }
  const d = distance(await dhash(png), await dhash(readFileSync(file)));
  expect(d, `${name} drifted from its snapshot by ${d}/256 hash bits — delete test/__snapshots__/${name}.png to re-record`).toBeLessThanOrEqual(12);
}

const brand = loadBrand();
const karahiFull = (await decode(readFileSync('brand/reference/real-01.jpg'))).jpeg;
const karahi = await crop(karahiFull, '4x5');
const tikka = await crop(readFileSync('brand/reference/real-03.jpg'), '4x5');

/** An elliptical mask over the plate, standing in for the segmentation model. */
async function syntheticCutout() {
  const meta = await sharp(karahiFull).metadata();
  const W = meta.width!;
  const H = meta.height!;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="100%" height="100%" fill="black"/><ellipse cx="${W / 2}" cy="${H / 2}" rx="${W * 0.44}" ry="${H * 0.42}" fill="white"/></svg>`;
  const mask = await sharp(Buffer.from(svg)).png().toBuffer();
  return cutoutFrom(karahiFull, mask, { feather: 3, shadowBlur: 40, shadowOpacity: 0.55 });
}

describe('text fitting', () => {
  const heading = fontOf(brand.fontFiles.heading);
  it('splits and fits a headline into two lines within the column', () => {
    expect(twoLines('Made Fresh in the Karahi')).toEqual(['Made Fresh', 'in the Karahi']);
    expect(twoLines('Chapli\nKebab')).toEqual(['Chapli', 'Kebab']);
    const size = fitHeadline(heading, ['Made Fresh', 'in the Karahi'], 460, 130, 84, 8);
    expect(size).toBeGreaterThanOrEqual(84);
    expect(measure(heading, 'in the Karahi', size)).toBeLessThanOrEqual(460);
    expect(fitHeadline(heading, ['Extraordinarily', 'Longwordhere'], 200, 130, 84, 8)).toBe(84);
  });
  it('wraps and ellipsises body text', () => {
    const body = fontOf(brand.fontFiles.body);
    const lines = wrap(body, 'Prepared from raw ingredients and cooked fresh for every order, every single day of the week.', 34, 460, 3);
    expect(lines).toHaveLength(3);
    expect(lines[2]!.endsWith('…')).toBe(true);
  });
});

describe('cutout post-processing', () => {
  it('builds a trimmed cutout and a shadow and reports coverage', async () => {
    const c = await syntheticCutout();
    expect(c.width).toBeGreaterThan(0);
    expect(c.coverage).toBeGreaterThan(0.4);
    expect(cutoutUsable(c.coverage)).toBe(true);
    expect(cutoutUsable(0.1)).toBe(false);
    expect(cutoutUsable(0.95)).toBe(false);
    const meta = await sharp(c.cutout).metadata();
    expect(meta.channels).toBe(4);
  });
});

describe('render templates', () => {
  it('boot check renders every template with sample data', async () => {
    await expect(checkTemplates(brand)).resolves.toBeUndefined();
  });

  it('hero-photo layout A (cutout)', async () => {
    const cut = await syntheticCutout();
    const out = await renderPost({ ...SAMPLE_INPUTS['hero-photo'], photo: karahi, cutout: cut, settings: SAMPLE_SETTINGS }, brand);
    expect(out.map((o) => o.format)).toEqual(['feed', 'story']);
    await expectSnapshot('hero-photo-A', out[0]!.png, 1080, 1350);
    await expectSnapshot('story', out[1]!.png, 1080, 1920);
  });

  it('two dishes in one design: side by side on the feed, stacked on the story and the reel cover', async () => {
    const panel = (photo: Buffer, name: string) => ({ name, feed: photo, tall: photo });
    const input = { ...SAMPLE_INPUTS['hero-photo'], photo: karahi, cutout: null, settings: SAMPLE_SETTINGS, pair: [panel(karahi, 'Lamb Karahi'), panel(tikka, 'Chicken Karahi')] };
    const feed = await renderPost(input, brand);
    expect(feed.map((o) => o.format)).toEqual(['feed', 'story']);
    await expectSnapshot('pair-feed', feed[0]!.png, 1080, 1350);
    await expectSnapshot('pair-story', feed[1]!.png, 1080, 1920);
    const reel = await renderPost({ ...input, slot: 'reel', hook: 'PICK A SIDE' }, brand);
    expect(reel.map((o) => o.format)).toEqual(['reel-cover', 'story']);
    await expectSnapshot('pair-reel-cover', reel[0]!.png, 1080, 1920);
  });

  it('hero-photo layout B (full bleed, address footer)', async () => {
    const out = await renderPost({ ...SAMPLE_INPUTS['hero-photo'], sheetTemplate: 'snack-pack', label: 'HOUSE SPECIAL', headline: 'Built for\nCravings', line: 'Chicken tikka over hot crispy chips.', photo: tikka, cutout: null, settings: SAMPLE_SETTINGS }, brand);
    await expectSnapshot('hero-photo-B', out[0]!.png, 1080, 1350);
  });

  it('band with an italic lead-in', async () => {
    const out = await renderPost({ ...SAMPLE_INPUTS['hero-photo'], headline: 'Time to\nSavour the Karahi', photo: karahi, cutout: null, settings: SAMPLE_SETTINGS, design: { style: 'band', accent_word: true, layout: 'B' } }, brand);
    await expectSnapshot('style-band-accent', out[0]!.png, 1080, 1350);
  });

  it('split: a word above and below the dish, feed and story', async () => {
    const out = await renderPost({ ...SAMPLE_INPUTS['hero-photo'], headline: 'Karahi\nFirst', line: 'Cooked to order.', photo: tikka, cutout: null, settings: SAMPLE_SETTINGS, design: { style: 'split', band_strength: 0.8 } }, brand);
    expect(out.map((o) => o.format)).toEqual(['feed', 'story']);
    await expectSnapshot('style-split', out[0]!.png, 1080, 1350);
    await expectSnapshot('style-split-story', out[1]!.png, 1080, 1920);
  });

  it('poster: light paper, the plate in front of the words; falls back to band without a cutout', async () => {
    const cut = await syntheticCutout();
    const out = await renderPost({ ...SAMPLE_INPUTS['hero-photo'], sheetTemplate: 'modern-fuadijan', label: 'MODERN FUADIJAN', headline: 'Karahi\nTime!', photo: karahi, cutout: cut, settings: SAMPLE_SETTINGS, design: { style: 'poster' } }, brand);
    await expectSnapshot('style-poster', out[0]!.png, 1080, 1350);
    await expectSnapshot('style-poster-story', out[1]!.png, 1080, 1920);
    // The paper is light: the top-left corner is far brighter than the Night canvas would be.
    const corner = await sharp(await sharp(out[0]!.png).extract({ left: 0, top: 0, width: 80, height: 80 }).toBuffer()).greyscale().stats();
    expect(corner.channels[0]!.mean).toBeGreaterThan(200);
    const fallback = await renderPost({ ...SAMPLE_INPUTS['hero-photo'], photo: karahi, cutout: null, settings: SAMPLE_SETTINGS, design: { style: 'poster' } }, brand);
    const fcorner = await sharp(await sharp(fallback[0]!.png).extract({ left: 0, top: 1270, width: 80, height: 80 }).toBuffer()).greyscale().stats();
    expect(fcorner.channels[0]!.mean).toBeLessThan(80);
  });

  it('flat: Ember ground, the plate off the bottom edge, the hours badge', async () => {
    const cut = await syntheticCutout();
    const out = await renderPost({ ...SAMPLE_INPUTS['hero-photo'], sheetTemplate: 'snack-pack', label: 'FROM THE FIRE', headline: 'Looking for\nKarahi?', line: "Don't worry. We're open tonight.", photo: karahi, cutout: cut, settings: { ...SAMPLE_SETTINGS, handle: '@fuadijan' }, design: { style: 'flat' } }, brand);
    await expectSnapshot('style-flat', out[0]!.png, 1080, 1350);
    await expectSnapshot('style-flat-story', out[1]!.png, 1080, 1920);
    const { data } = await sharp(out[0]!.png).extract({ left: 20, top: 400, width: 1, height: 1 }).raw().toBuffer({ resolveWithObject: true });
    expect([data[0], data[1], data[2]]).toEqual([0xe8, 0x74, 0x2e]);
  });

  it('invite: Night panel, the photo fading off the right, details with the date', async () => {
    const out = await renderPost({ ...SAMPLE_INPUTS['hero-photo'], sheetTemplate: 'new-product-reveal', label: "YOU'RE INVITED", headline: 'Grand\nOpening', line: 'Charcoal, karahi and chapli kebab, all evening.', photo: karahi, cutout: null, settings: { ...SAMPLE_SETTINGS, website: 'fuadijan.com.au' }, date: '2026-11-08', design: { style: 'invite' } }, brand);
    await expectSnapshot('style-invite', out[0]!.png, 1080, 1350);
    // Solid Night under the text column, the photo on the far right, a fade between.
    const lum = async (left: number) => (await sharp(await sharp(out[0]!.png).extract({ left, top: 600, width: 20, height: 120 }).toBuffer()).greyscale().stats()).channels[0]!.mean;
    expect(await lum(20)).toBeLessThan(30);
    expect(await lum(1040)).toBeGreaterThan(await lum(20) + 20);
    // The story falls back to the band story.
    expect(out[1]!.format).toBe('story');
  });

  it('review', async () => {
    const out = await renderPost({ ...SAMPLE_INPUTS.review, photo: tikka, cutout: null, settings: SAMPLE_SETTINGS }, brand);
    expect(out[0]!.format).toBe('feed');
    await expectSnapshot('review', out[0]!.png, 1080, 1350);
  });

  it('carousel: cover + one page per slide', async () => {
    const out = await renderPost({ ...SAMPLE_INPUTS.carousel, photo: tikka, cutout: null, slidePhotos: [karahi], settings: SAMPLE_SETTINGS }, brand);
    const pages = out.filter((o) => o.format === 'carousel');
    expect(pages.map((p) => p.page)).toEqual([1, 2, 3, 4, 5, 6]);
    await expectSnapshot('carousel-cover', pages[0]!.png, 1080, 1350);
    await expectSnapshot('carousel-slide-photo', pages[1]!.png, 1080, 1350);
    await expectSnapshot('carousel-slide-text', pages[2]!.png, 1080, 1350);
  });

  it('reel cover', async () => {
    const out = await renderPost({ ...SAMPLE_INPUTS['reel-cover'], photo: tikka, cutout: null, settings: SAMPLE_SETTINGS }, brand);
    const cover = out.find((o) => o.format === 'reel-cover')!;
    await expectSnapshot('reel-cover', cover.png, 1080, 1920);
  });

  it('text-only', async () => {
    const out = await renderPost({ ...SAMPLE_INPUTS['text-only'], photo: null, cutout: null, settings: SAMPLE_SETTINGS }, brand);
    expect(out).toHaveLength(1);
    await expectSnapshot('text-only', out[0]!.png, 1080, 1350);
  });

  it('keeps the inline-script hash helper honest', () => {
    expect(inlineScriptHashes('<script>1</script>')).toHaveLength(1);
  });
});

describe('the invite style', () => {
  it("prints the owner's date, time and message on the feed post and on the story", async () => {
    const templates = await import('../src/render/templates.js');
    const styled = await import('../src/render/styled.js');
    const brand = loadBrand();
    const story = JSON.stringify(templates.storyLayer(templates.makeCtx(brand, 1080, 1920, SAMPLE_SETTINGS), templates.StoryData.parse({ label: 'X', headline: 'Paratha', details: [{ head: 'SATURDAY', value: '14 NOV' }, { head: 'All day', value: '7AM' }] })));
    expect(story).toContain('ALL DAY');
    // The line under the title is on the story too.
    const lined = JSON.stringify(templates.storyLayer(templates.makeCtx(brand, 1080, 1920, SAMPLE_SETTINGS), templates.StoryData.parse({ label: 'X', headline: 'Aloo Paratha', line: 'Lahori parathas are coming to Fuadijan.' })));
    expect(lined).toContain('Lahori parathas are coming');
    expect(story).toContain('14 NOV');
    const feed = JSON.stringify(styled.inviteLayer(templates.makeCtx(brand, 1080, 1350, SAMPLE_SETTINGS), styled.InviteData.parse({ label: 'X', headline: 'Paratha', line: '', day: 'SATURDAY', date: '14 NOV', hours: '7AM', message: 'All day', textSide: 'left', typeScale: 1 })));
    expect(feed).toContain('ALL DAY');
    const photo = await crop(await sharp({ create: { width: 1200, height: 1500, channels: 3, background: '#553322' } }).jpeg().toBuffer(), '4x5');
    const outs = await renderPost({ sheetTemplate: 'from-the-karahi', slot: 'feed', label: 'X', headline: 'Paratha', line: 'Soft inside.', photo, cutout: null, design: { style: 'invite' }, settings: SAMPLE_SETTINGS, date: '2026-11-14', invite: { date: '2026-11-14', time: '7AM', message: 'All day' } });
    expect(outs.map((o) => o.format)).toEqual(['feed', 'story']);
  });
});

describe('the occasion looks', () => {
  const base = { ...SAMPLE_INPUTS['hero-photo'], photo: karahi, cutout: null, settings: SAMPLE_SETTINGS, date: '2026-11-11' };
  const lum = async (png: Buffer, left: number, top: number, size = 40) => (await sharp(await sharp(png).extract({ left, top, width: size, height: size }).toBuffer()).greyscale().stats()).channels[0]!.mean;

  it('makes a feed post and a story in every occasion look', async () => {
    for (const style of ['arch', 'countdown', 'ribbon', 'jaali', 'deal', 'menu', 'weekly', 'stars', 'visit', 'pillars'] as const) {
      const out = await renderPost({ ...base, design: { style }, invite: { date: '2026-11-14', price: '$25', menu: [{ name: 'Chicken karahi', price: '$22' }], day: 2, message: 'Free naan', rating: '4.8', quotes: [{ text: 'Lovely karahi.', who: 'S.A.' }], points: ['Smoked.', 'Grilled.'] } }, brand);
      expect(out.map((o) => o.format), style).toEqual(['feed', 'story']);
      const [feed, story] = [await sharp(out[0]!.png).metadata(), await sharp(out[1]!.png).metadata()];
      expect([feed.width, feed.height, story.width, story.height], style).toEqual([1080, 1350, 1080, 1920]);
    }
  });

  it('arch: Night around the arched window, the photo inside it', async () => {
    const out = await renderPost({ ...base, label: 'FROM ALL OF US', headline: 'Eid Mubarak', design: { style: 'arch' } }, brand);
    // The top corners beside the arch's curve are Night; the window's middle is the photo.
    expect(await lum(out[0]!.png, 900, 90)).toBeLessThan(30);
    expect(await lum(out[0]!.png, 520, 420)).toBeGreaterThan(60);
  });

  it('jaali, menu, stars, visit and pillars are drawn without a photo too', async () => {
    for (const style of ['jaali', 'menu', 'stars', 'visit', 'pillars'] as const) {
      const out = await renderPost({ ...base, photo: null, design: { style }, invite: { menu: [{ name: 'Chicken karahi', price: '$22' }] } }, brand);
      expect(out.map((o) => o.format), style).toEqual(['feed', 'story']);
    }
  });

  it("weekly: the week strip fills the ritual's day in saffron, the post's weekday unless the owner set one", async () => {
    const occasion = await import('../src/render/occasion.js');
    const { layerToPng, makeCtx } = await import('../src/render/templates.js');
    expect(occasion.weekdayOf('2026-11-11')).toBe(2); // a Wednesday
    expect(occasion.weekdayOf('2026-11-16')).toBe(0);
    expect(occasion.weekdayOf('2026-11-15')).toBe(6);
    expect(occasion.weekdayOf(null)).toBeNull();
    const ctx = makeCtx(brand, 1080, 1350, SAMPLE_SETTINGS);
    const layer = await layerToPng(brand, occasion.weeklyLayer(ctx, occasion.WeeklyData.parse({ label: 'EVERY FRIDAY', headline: 'Chapli Kebab Day', line: '', day: 4, time: '5PM', message: 'Free naan' })), 1080, 1350);
    const { data, info } = await sharp(layer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const [sr, sg, sb] = [1, 3, 5].map((i) => parseInt(brand.colors.saffron.slice(i, i + 2), 16)) as [number, number, number];
    // The longest run of solid saffron down a day's circle: the filled circle gives a long one.
    const run = (x: number) => {
      let best = 0;
      let now = 0;
      for (let y = 0; y < info.height; y++) {
        const i = (y * info.width + x) * 4;
        const on = data[i + 3]! > 200 && Math.abs(data[i]! - sr) < 12 && Math.abs(data[i + 1]! - sg) < 12 && Math.abs(data[i + 2]! - sb) < 12;
        now = on ? now + 1 : 0;
        best = Math.max(best, now);
      }
      return best;
    };
    const { size, gap } = occasion.weekCircle(ctx);
    const left = (1080 - (7 * size + 6 * gap)) / 2;
    // The letter in the middle of the filled circle is Night, so look just beside it.
    const beside = (i: number) => Math.round(left + i * (size + gap) + size * 0.18);
    expect(run(beside(4))).toBeGreaterThan(size * 0.5);
    for (const other of [0, 2, 3, 6]) expect(run(beside(other)), `day ${other}`).toBeLessThan(size * 0.3);
    // Through renderPost the day defaults to the post's weekday, and a two-line title still fits above the photo.
    const out = await renderPost({ ...base, headline: 'Karahi\nNight', design: { style: 'weekly' }, invite: {} }, brand);
    expect(out.map((o) => o.format)).toEqual(['feed', 'story']);
  });

  it('stars: the rating, five drawn stars and the quotes, with no photo; at most two quotes beside a photo', async () => {
    const occasion = await import('../src/render/occasion.js');
    const { makeCtx } = await import('../src/render/templates.js');
    const quotes = [{ text: 'Best karahi in Auburn.', who: 'S.A.' }, { text: 'Lovely staff.', who: 'M.K.' }, { text: 'Easy parking.', who: 'R.H.' }];
    const out = await renderPost({ ...base, photo: null, storyPhoto: null, label: 'CUSTOMER LOVE', headline: 'And counting', design: { style: 'stars' }, invite: { rating: '4.8', quotes } }, brand);
    expect(out.map((o) => o.format)).toEqual(['feed', 'story']);
    // The stars are a picture, so no font needs a star glyph; the third quote is left out beside a photo.
    const ctx = makeCtx(brand, 1080, 1350, SAMPLE_SETTINGS);
    const alone = JSON.stringify(occasion.starsLayer(ctx, occasion.StarsData.parse({ label: 'X', headline: 'And counting', line: 'Thank you, Auburn', rating: '4.8', quotes, hasPhoto: false })));
    expect(alone).toContain('data:image/svg+xml');
    expect(alone).not.toContain('\u2605');
    expect(alone).toContain('Easy parking.');
    expect(alone).toContain('PARRAMATTA');
    const withPhoto = JSON.stringify(occasion.starsLayer(ctx, occasion.StarsData.parse({ label: 'X', headline: 'And counting', line: '', rating: '4.8', quotes, hasPhoto: true })));
    expect(withPhoto).toContain('Lovely staff.');
    expect(withPhoto).not.toContain('Easy parking.');
    // The fifth star is filled to the rating; with no rating all five are full.
    const svg = (rating: string) => Buffer.from(JSON.stringify(occasion.starRow(ctx, rating, 50)).match(/base64,([^"]+)/)![1]!, 'base64').toString();
    expect(svg('4.8')).toContain('offset="0.8');
    expect(svg('')).not.toContain('offset="0.8');
  });

  it('visit: the address, hours, parking and order rows, only those that are set', async () => {
    const occasion = await import('../src/render/occasion.js');
    const { makeCtx } = await import('../src/render/templates.js');
    const ctx = makeCtx(brand, 1080, 1350, SAMPLE_SETTINGS);
    const full = JSON.stringify(occasion.visitLayer(ctx, occasion.VisitData.parse({ label: 'FIND US', headline: 'Proudly Auburn', line: '', address: SAMPLE_SETTINGS.storeAddress, hours: '5PM – 10PM', parking: 'Free parking behind the shop', website: 'https://fuadijan.com.au' })));
    for (const w of ['ADDRESS', 'HOURS', 'PARKING', 'ORDER', 'Free parking behind the shop', 'fuadijan.com.au']) expect(full).toContain(w);
    expect(full).not.toContain('https://');
    const bare = JSON.stringify(occasion.visitLayer(ctx, occasion.VisitData.parse({ label: 'FIND US', headline: 'Proudly Auburn', line: '', address: SAMPLE_SETTINGS.storeAddress, hours: '5PM – 10PM' })));
    expect(bare).not.toContain('PARKING');
    expect(bare).not.toContain('ORDER');
    // The photo sits in its rounded window at the top; the corner outside the curve stays Night.
    const out = await renderPost({ ...base, design: { style: 'visit' }, invite: { message: 'Free parking behind the shop' } }, brand);
    const f = occasion.visitFrame(ctx);
    expect(await lum(out[0]!.png, f.left + 2, f.top + 2, 6)).toBeLessThan(30);
    expect(await lum(out[0]!.png, 520, f.top + Math.round(f.height / 2))).toBeGreaterThan(50);
  });

  it('pillars: three numbered statements, from the owner or from the title, the photo down the right', async () => {
    const occasion = await import('../src/render/occasion.js');
    const { makeCtx } = await import('../src/render/templates.js');
    expect(occasion.pillarsFrom('Smoked. Grilled. Rooted in tradition.')).toEqual(['Smoked.', 'Grilled.', 'Rooted in tradition.']);
    expect(occasion.pillarsFrom('100% halal\nNo pork\nNo alcohol')).toEqual(['100% halal', 'No pork', 'No alcohol']);
    expect(occasion.pillarsFrom('One. Two. Three. Four.')).toEqual(['One.', 'Two.', 'Three. Four.']);
    const ctx = makeCtx(brand, 1080, 1350, SAMPLE_SETTINGS);
    const layer = JSON.stringify(occasion.pillarsLayer(ctx, occasion.PillarsData.parse({ label: 'OUR PROMISE', headline: 'Not shown', line: '', points: ['Smoked.', 'Grilled.', 'Rooted in tradition.'] })));
    for (const w of ['01', '02', '03', 'Smoked.', 'Grilled.']) expect(layer).toContain(w);
    expect(layer).not.toContain('Not shown');
    // The right edge is the photo; above the text column it is Night.
    const out = await renderPost({ ...base, design: { style: 'pillars' }, invite: { points: ['Smoked.', 'Grilled.'] } }, brand);
    expect(await lum(out[0]!.png, 1000, 600)).toBeGreaterThan(40);
    expect(await lum(out[0]!.png, 400, 40, 20)).toBeLessThan(30);
  });

  it('moves the photo where the owner dragged it: down and right, Night fills the top and left', async () => {
    const { shiftPhoto, centreCrop } = await import('../src/render/compose.js');
    const moved = await shiftPhoto(karahi, 0.25, 0.2, brand.colors.night);
    const [a, b] = [await sharp(karahi).metadata(), await sharp(moved).metadata()];
    expect([b.width, b.height]).toEqual([a.width, a.height]);
    expect(await lum(moved, 20, 20, 10)).toBeLessThan(25);
    // What was at the top-left of the photo is now 25% across and 20% down.
    const patch = async (img: Buffer, left: number, top: number) => sharp(img).extract({ left, top, width: 40, height: 40 }).greyscale().raw().toBuffer();
    const [want, got] = [await patch(karahi, 300, 300), await patch(moved, 300 + Math.round(a.width! * 0.25), 300 + Math.round(a.height! * 0.2))];
    expect(want.reduce((t, v, i) => t + Math.abs(v - got[i]!), 0) / want.length).toBeLessThan(12);
    // No move leaves the photo untouched; the centre crop gives the canvas's shape.
    expect(await shiftPhoto(karahi, 0, 0, brand.colors.night)).toBe(karahi);
    const square = await sharp(await centreCrop(karahi, 1080, 1080)).metadata();
    expect(Math.abs(square.width! - square.height!)).toBeLessThanOrEqual(1);
    const out = await renderPost({ ...base, design: { style: 'band', layout: 'B' }, invite: { photoX: -0.1, photoY: 0.15 } }, brand);
    expect(out.map((o) => o.format)).toEqual(['feed', 'story']);
  });

  it('zooms into the photo the owner framed: it still covers the frame, and the shift picks the part shown', async () => {
    const { zoomPhoto } = await import('../src/render/compose.js');
    const a = await sharp(karahi).metadata();
    // Zoom 2, moved right as far as it goes (half the frame): the window is the photo's left half, top-to-bottom centre.
    const z = await zoomPhoto(karahi, 2, 0.5, 0);
    const b = await sharp(z).metadata();
    expect([b.width, b.height]).toEqual([a.width, a.height]);
    const want = await sharp(karahi).extract({ left: 0, top: Math.round(a.height! / 4), width: Math.round(a.width! / 2), height: Math.round(a.height! / 2) }).resize(64, 64, { fit: 'fill' }).greyscale().raw().toBuffer();
    const got = await sharp(z).resize(64, 64, { fit: 'fill' }).greyscale().raw().toBuffer();
    expect(want.reduce((t, v, i) => t + Math.abs(v - got[i]!), 0) / want.length).toBeLessThan(10);
    // A shift past the edge is held at the edge; zoom 1 changes nothing.
    const held = await sharp(await zoomPhoto(karahi, 2, 0.9, 0)).resize(64, 64, { fit: 'fill' }).greyscale().raw().toBuffer();
    expect(held.reduce((t, v, i) => t + Math.abs(v - got[i]!), 0) / held.length).toBeLessThan(2);
    expect(await zoomPhoto(karahi, 1, 0.2, 0.2)).toBe(karahi);
    const out = await renderPost({ ...base, design: { style: 'band', layout: 'B' }, invite: { photoZoom: 1.6, photoX: 0.1, photoY: -0.2 } }, brand);
    expect(out.map((o) => o.format)).toEqual(['feed', 'story']);
  });

  it('moves the photo up for a dish low in the frame: the top is trimmed, Night fills in at the bottom', async () => {
    const { shiftPhotoUp } = await import('../src/render/compose.js');
    const up = await shiftPhotoUp(karahi, 0.2, brand.colors.night);
    const [a, b] = [await sharp(karahi).metadata(), await sharp(up).metadata()];
    expect([b.width, b.height]).toEqual([a.width, a.height]);
    expect(await lum(up, 500, b.height! - 60)).toBeLessThan(25);
    // What was 20% down the photo is now at its top.
    const row = async (img: Buffer, top: number) => sharp(img).extract({ left: 0, top, width: a.width!, height: 4 }).greyscale().raw().toBuffer();
    const [want, got] = [await row(karahi, Math.round(a.height! * 0.2)), await row(up, 0)];
    const diff = want.reduce((s, v, i) => s + Math.abs(v - got[i]!), 0) / want.length;
    expect(diff).toBeLessThan(12);
    // The owner's choice goes through renderPost.
    const out = await renderPost({ ...base, design: { style: 'band', layout: 'B' }, invite: { photoUp: 30 } }, brand);
    expect(out.map((o) => o.format)).toEqual(['feed', 'story']);
  });

  it('countdown: the days left from the day the post goes up to the big day', async () => {
    const { countdownFor } = await import('../src/render/occasion.js');
    expect(countdownFor('2026-11-14', '2026-11-11', '')).toEqual({ count: '3', unit: 'DAYS TO GO' });
    expect(countdownFor('2026-11-12', '2026-11-11', '')).toEqual({ count: '1', unit: 'DAY TO GO' });
    expect(countdownFor('2026-11-11', '2026-11-11', '')).toEqual({ count: 'TODAY', unit: "IT'S HERE" });
    expect(countdownFor('2026-11-14', '2026-11-11', 'SLEEPS TO GO')).toEqual({ count: '3', unit: 'SLEEPS TO GO' });
    expect(countdownFor(null, '2026-11-11', '')).toEqual({ count: 'SOON', unit: '' });
  });

  it("the owner's text side and italic line win, with their own words over the title", async () => {
    const { lookSpec, withLook } = await import('../src/render/index.js');
    expect(lookSpec({ side: 'right', accent: 'orange' })).toEqual({ text_side: 'right', accent_word: true, accent_color: 'ember' });
    expect(lookSpec({ accent: 'none' })).toEqual({ accent_word: false });
    expect(lookSpec(null)).toEqual({});
    const input = withLook({ ...base, headline: 'Chicken\nKarahi', design: { style: 'band', text_side: 'left' }, invite: { side: 'right', accent: 'gold', lead: 'Made with love' } });
    expect(input.design).toMatchObject({ style: 'band', text_side: 'right', accent_word: true, accent_color: 'saffron' });
    expect(input.headline).toBe('Made with love\nChicken Karahi');
    // And a band design with the text on the right renders.
    const out = await renderPost({ ...base, design: { style: 'band', layout: 'B' }, invite: { side: 'right' } }, brand);
    expect(out[0]!.format).toBe('feed');
  });
});

describe('dish-centred crops', () => {
  it('crops around the located dish at the requested ratio and falls back without a box', async () => {
    const meta = await sharp(karahiFull).metadata();
    const around = await cropAround(karahiFull, { x: 0.1, y: 0.55, w: 0.8, h: 0.4 }, 4 / 5, { focusY: 0.42 });
    const m = await sharp(around).metadata();
    expect([m.width, m.height]).toEqual([2160, 2700]);
    const fallback = await cropAround(karahiFull, null, 4 / 5);
    expect((await sharp(fallback).metadata()).height).toBe(2700);
    const region = await regionAround(karahiFull, { x: 0.25, y: 0.25, w: 0.5, h: 0.5 });
    const rm = await sharp(region).metadata();
    expect(rm.width!).toBeLessThan(meta.width!);
    expect(rm.width!).toBeGreaterThan(meta.width! * 0.5);
  });
});
