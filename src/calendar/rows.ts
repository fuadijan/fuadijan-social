/**
 * The calendar rows: reads, status writes with an edits history, skip and push. The agent changes `status`,
 * `posted_at` and whatever an /edit asks for; nothing else, and never `dish` on its own.
 */
import type { Db } from '../db/pool.js';
import { addDays, sydneyDate, type IsoDate } from '../time.js';
import { seriesOfTemplate } from '../render/registry.js';
import { isStyle, type Style } from '../render/styles.js';
import type { PostRecord } from './record.js';

export type Slot = 'feed' | 'carousel' | 'reel';
export type Status = 'planned' | 'photo-needed' | 'ready' | 'posted';
export type EditSource = 'owner-telegram' | 'owner-web' | 'agent' | 'seed';

/** A wording from the bank or the owner's own: two short headline lines, a supporting line, a caption (either may be empty). */
export interface CustomWording { headline: string; line: string; caption: string }

/** What the owner chose in the web app's Create flow for a one-off post (src/pipeline/custom.ts). */
export interface CustomSpec {
  product: string;
  /** A style key, or `auto` for the art director's choice. */
  style: Style | 'auto';
  /** A reel is made alone: its cover (with the hook) and the reel pack. */
  formats: ('feed' | 'story' | 'reel')[];
  /** null: the agent writes the headline and line. */
  wording: CustomWording | null;
  sloganId: number | null;
  /** The owner's call to action and hashtags; empty or missing, the agent writes them. */
  cta?: string | null;
  hashtags?: string | null;
  /** A reel's cover text and the text cards over the video, in order. */
  hook?: string | null;
  onScreen?: string[] | null;
}

export interface DesignPhoto { assetId: number; name: string | null }

/** What the Invite style prints, as the owner set it: the date shown, the time, and the short message over the time. */
/**
 * A look's own details (the column is still called invite): the date, time and message the invite prints; the
 * countdown's big day and the words under the count (date, message); the ribbon's words (message); the deal's
 * price and the word over it; the menu's dishes; the weekly night's day, time and offer (day, time, message); the
 * review wall's rating and quotes; the visit card's parking note (message); the promise's statements (points);
 * and, for any look, the text side and the italic line over the title (its colour, and its own words or the
 * title's first line). `style` is the look the owner picked on the day's page, kept so a later design (a new
 * photo, a remake) uses it too; empty means the art director chooses.
 */
export interface InviteDetails {
  style?: Style;
  date: string | null; time: string; message: string;
  price?: string; menu?: { name: string; price: string }[];
  /** The weekly night's day, 0 = Monday … 6 = Sunday. */
  day?: number;
  rating?: string; quotes?: { text: string; who: string }[];
  points?: string[];
  side?: 'left' | 'right'; accent?: 'none' | 'gold' | 'orange'; lead?: string;
  /**
   * Where the owner dragged the photo: how far it moved, as a share of the picture's width (photoX, right is positive)
   * and height (photoY, down is positive), each from -0.4 to 0.4.
   */
  photoX?: number;
  photoY?: number;
  /**
   * How far the owner zoomed in, 1 to 3. With a zoom the photo always covers its frame: photoX and photoY then say
   * how far the zoomed photo moved, as a share of the frame, at most (zoom - 1) / 2 each way, so no edge shows.
   * Without one, photoX and photoY move the photo and the side it leaves fills with Night (the first drag).
   */
  photoZoom?: number;
  /** Before dragging: the photo moved up by 10, 20 or 30 % of its height. Read as photoY -0.1, -0.2 or -0.3. */
  photoUp?: number;
}

/** How far the photo may be dragged each way, as a share of its size. */
export const PHOTO_MOVE_MAX = 0.4;

/** How far the owner may zoom in. */
export const PHOTO_ZOOM_MAX = 3;

/**
 * The photo's framing from the look's details. With a zoom (over 1): the zoomed photo's shift, kept inside the frame.
 * Without: the first drag's shift (the side it leaves filled), or one of the old "move it up" choices, or none.
 */
export function photoPosition(i: { photoX?: unknown; photoY?: unknown; photoUp?: unknown; photoZoom?: unknown } | null | undefined): { x: number; y: number; zoom: number | null } {
  const n = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN);
  const z = n(i?.photoZoom);
  if (Number.isFinite(z) && z > 1) {
    const zoom = Math.round(Math.min(PHOTO_ZOOM_MAX, z) * 100) / 100;
    const lim = Math.floor(((zoom - 1) / 2) * 100) / 100;
    const pan = (v: number) => (Number.isFinite(v) ? Math.round(Math.max(-lim, Math.min(lim, v)) * 100) / 100 : 0) || 0;
    return { x: pan(n(i?.photoX)), y: pan(n(i?.photoY)), zoom };
  }
  const fit = (v: number) => (Number.isFinite(v) ? Math.round(Math.max(-PHOTO_MOVE_MAX, Math.min(PHOTO_MOVE_MAX, v)) * 100) / 100 : 0);
  const up = Number(i?.photoUp);
  const y = Number.isFinite(n(i?.photoY)) ? n(i?.photoY) : [10, 20, 30].includes(up) ? -up / 100 : 0;
  return { x: fit(n(i?.photoX)) || 0, y: fit(y) || 0, zoom: null };
}

/**
 * The owner's look details, cleaned: an empty set is null (the post's date, the opening hours and "FROM"). `look`
 * names the look when the details do not carry it; a weekly night's offer may run to 40 characters.
 */
export function cleanInvite(v: unknown, look?: string): InviteDetails | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const s = (x: unknown, max: number) => (typeof x === 'string' ? x.trim().slice(0, max) : '');
  const date = /^\d{4}-\d{2}-\d{2}$/.test(s(o.date, 10)) ? s(o.date, 10) : null;
  const weekly = (isStyle(o.style) ? o.style : look) === 'weekly';
  const out: InviteDetails = { date, time: s(o.time, 24), message: s(o.message, weekly ? 40 : 24) };
  if (isStyle(o.style)) out.style = o.style;
  const price = s(o.price, 12);
  if (price) out.price = price;
  const menu = Array.isArray(o.menu) ? o.menu.map((m) => ({ name: s((m as Record<string, unknown>)?.name, 40), price: s((m as Record<string, unknown>)?.price, 12) })).filter((m) => m.name).slice(0, 6) : [];
  if (menu.length) out.menu = menu;
  const day = typeof o.day === 'number' ? o.day : typeof o.day === 'string' && /^\d$/.test(o.day.trim()) ? Number(o.day) : NaN;
  if (Number.isInteger(day) && day >= 0 && day <= 6) out.day = day;
  const rating = s(o.rating, 4);
  if (rating) out.rating = rating;
  const quotes = Array.isArray(o.quotes) ? o.quotes.map((q) => ({ text: s((q as Record<string, unknown>)?.text, 120), who: s((q as Record<string, unknown>)?.who, 24) })).filter((q) => q.text).slice(0, 3) : [];
  if (quotes.length) out.quotes = quotes;
  const points = Array.isArray(o.points) ? o.points.map((p) => s(p, 32)).filter(Boolean).slice(0, 3) : [];
  if (points.length) out.points = points;
  if (o.side === 'left' || o.side === 'right') out.side = o.side;
  if (o.accent === 'none' || o.accent === 'gold' || o.accent === 'orange') out.accent = o.accent;
  const at = photoPosition(o);
  if (at.zoom) out.photoZoom = at.zoom;
  if (at.x) out.photoX = at.x;
  if (at.y) out.photoY = at.y;
  const lead = s(o.lead, 30);
  if (lead && out.accent && out.accent !== 'none') out.lead = lead;
  return out.date || out.time || out.message || Object.keys(out).length > 3 ? out : null;
}

/** The clips on a reel's row: how many were received, and the picked ones' names in order. */
export async function reelClips(db: Db, row: CalendarRow): Promise<{ received: number; picked: string[] }> {
  const { rows } = await db.query<{ id: number; filename: string | null; caption_raw: string | null }>("select id, filename, caption_raw from assets where calendar_row_id = $1 and kind = 'video' order by created_at", [row.id]);
  const name = (a: { id: number; filename: string | null; caption_raw: string | null }) => a.filename || a.caption_raw?.replace(/#\S+/g, '').trim() || `clip ${a.id}`;
  const picked = (row.clips ?? []).map((id) => rows.find((a) => a.id === id)).filter((a): a is (typeof rows)[number] => Boolean(a)).map(name);
  return { received: rows.length, picked };
}

/** The clips picked for a reel, in order: only this row's videos; an empty pick is null. */
export async function setClips(db: Db, row: CalendarRow, ids: number[], source: EditSource): Promise<number[] | null> {
  const own = new Set((await db.query<{ id: number }>("select id from assets where calendar_row_id = $1 and kind = 'video'", [row.id])).rows.map((r) => r.id));
  const clips = [...new Set(ids)].filter((id) => own.has(id));
  const value = clips.length ? clips : null;
  await db.query('update calendar_rows set clips = $2, updated_at = now() where id = $1', [row.id, value ? JSON.stringify(value) : null]);
  await recordEdit(db, row.id, 'clips', row.clips?.length ? row.clips.join(', ') : null, value ? value.join(', ') : null, source);
  return value;
}

/** Saves what the Invite style prints for a post, and notes the change. */
export async function setInvite(db: Db, row: CalendarRow, invite: InviteDetails | null, source: EditSource): Promise<boolean> {
  if (JSON.stringify(row.invite ?? null) === JSON.stringify(invite)) return false;
  await db.query('update calendar_rows set invite = $2, updated_at = now() where id = $1', [row.id, invite ? JSON.stringify(invite) : null]);
  await recordEdit(db, row.id, 'invite', row.invite ? JSON.stringify(row.invite) : null, invite ? JSON.stringify(invite) : null, source);
  return true;
}

export interface CalendarRow {
  id: number;
  /** The month the row's workbook was for, YYYY-MM; day numbers restart each plan. */
  plan: string;
  day_no: number;
  date: IsoDate;
  slot: Slot;
  type: string;
  dish: string | null;
  theme: string | null;
  caption_hint: string | null;
  post_time: string | null; // HH:MM:SS from pg
  template: string;
  status: Status;
  asset: string | null;
  objective: string | null;
  creative_instructions: string | null;
  on_screen_text: string | null;
  caption: string | null;
  cta: string | null;
  hashtags: string | null;
  story_ideas: string | null;
  confirmation_notes: string | null;
  /** Set on a one-off post made in the web app; null for workbook rows. */
  custom: CustomSpec | null;
  /** The campaign this post belongs to (campaigns table), or null; several campaigns can run at once. */
  campaign_id: number | null;
  /** A customer benefit the post is about (resolved from the Benefits sheet), beside or instead of a dish. */
  benefit: string | null;
  /** The post record (src/calendar/record.ts): every platform's text the sheet supplied; null for a classic row. */
  content: PostRecord | null;
  /** The photos the owner picked for the design: one, or two named dishes shown together. Null: the newest photo. */
  design_photos: DesignPhoto[] | null;
  /** What the Invite style prints, when the owner set it. */
  invite?: InviteDetails | null;
  /** The clips picked for a reel, in order (video asset ids); null until the owner picks. */
  clips?: number[] | null;
  posted_at: Date | null;
  updated_at: Date;
}

/** The text fields the owner may edit; `status`/`posted_at` go through markPosted. */
export const EDITABLE_FIELDS = ['dish', 'caption', 'cta', 'hashtags', 'story_ideas', 'post_time', 'on_screen_text', 'creative_instructions', 'theme', 'objective', 'confirmation_notes'] as const;
export type EditableField = (typeof EDITABLE_FIELDS)[number];

const COLS = 'id, plan, day_no, to_char(date, \'YYYY-MM-DD\') as date, slot, type, dish, theme, caption_hint, to_char(post_time, \'HH24:MI\') as post_time, template, status, asset, objective, creative_instructions, on_screen_text, caption, cta, hashtags, story_ideas, confirmation_notes, custom, campaign_id, benefit, content, design_photos, invite, clips, posted_at, updated_at';

/** Every plan with its first and last date, oldest first. */
export async function plans(db: Db): Promise<{ plan: string; first: IsoDate; last: IsoDate; rows: number }[]> {
  const { rows } = await db.query<{ plan: string; first: IsoDate; last: IsoDate; rows: string }>(
    "select plan, to_char(min(date), 'YYYY-MM-DD') first, to_char(max(date), 'YYYY-MM-DD') last, count(*) rows from calendar_rows where retired_at is null group by plan order by min(date)");
  return rows.map((r) => ({ ...r, rows: Number(r.rows) }));
}

/**
 * The plan "Day N" refers to: the latest plan that has started by `today`, else the next one to start. A new
 * month's workbook sits beside the running one until its first date comes round.
 */
export async function currentPlan(db: Db, today: IsoDate = sydneyDate(new Date())): Promise<string | null> {
  const all = await plans(db);
  if (!all.length) return null;
  const started = all.filter((p) => p.first <= today);
  return (started.at(-1) ?? all[0]!).plan;
}

/** The current plan's rows (or a named plan's), by day number. */
export async function allRows(db: Db, plan?: string | null): Promise<CalendarRow[]> {
  const p = plan ?? await currentPlan(db);
  if (!p) return [];
  return (await db.query<CalendarRow>(`select ${COLS} from calendar_rows where plan = $1 order by day_no`, [p])).rows;
}

export async function rowByDay(db: Db, dayNo: number, plan?: string | null): Promise<CalendarRow | null> {
  const p = plan ?? await currentPlan(db);
  if (!p) return null;
  return (await db.query<CalendarRow>(`select ${COLS} from calendar_rows where plan = $1 and day_no = $2`, [p, dayNo])).rows[0] ?? null;
}

export async function rowById(db: Db, id: number): Promise<CalendarRow | null> {
  return (await db.query<CalendarRow>(`select ${COLS} from calendar_rows where id = $1`, [id])).rows[0] ?? null;
}

export async function rowsOnDate(db: Db, date: IsoDate): Promise<CalendarRow[]> {
  return (await db.query<CalendarRow>(`select ${COLS} from calendar_rows where date = $1 and retired_at is null order by day_no`, [date])).rows;
}

/** Rows dated from..to inclusive. */
export async function rowsBetween(db: Db, from: IsoDate, to: IsoDate): Promise<CalendarRow[]> {
  return (await db.query<CalendarRow>(`select ${COLS} from calendar_rows where date between $1 and $2 and retired_at is null order by date, day_no`, [from, to])).rows;
}

export async function recordEdit(db: Db, rowId: number, field: string, oldValue: string | null, newValue: string | null, source: EditSource): Promise<void> {
  await db.query('insert into calendar_edits (row_id, field, old_value, new_value, source) values ($1, $2, $3, $4, $5)', [rowId, field, oldValue, newValue, source]);
}

export async function setStatus(db: Db, row: CalendarRow, status: Status, source: EditSource = 'agent'): Promise<void> {
  if (row.status === status) return;
  await db.query('update calendar_rows set status = $2, updated_at = now() where id = $1', [row.id, status]);
  await recordEdit(db, row.id, 'status', row.status, status, source);
}

export async function markPosted(db: Db, row: CalendarRow, source: EditSource, at: Date = new Date()): Promise<void> {
  await db.query("update calendar_rows set status = 'posted', posted_at = $2, updated_at = now() where id = $1", [row.id, at]);
  await recordEdit(db, row.id, 'status', row.status, 'posted', source);
}

export async function editField(db: Db, row: CalendarRow, field: EditableField, value: string | null, source: EditSource): Promise<void> {
  if (!EDITABLE_FIELDS.includes(field)) throw new Error(`Not an editable field: ${field}`);
  if (field === 'post_time' && value !== null && !/^\d{2}:\d{2}$/.test(value)) throw new Error('post_time must be HH:MM');
  const old = (row as unknown as Record<string, string | null>)[field] ?? null;
  await db.query(`update calendar_rows set ${field} = $2, updated_at = now() where id = $1`, [row.id, value]);
  await recordEdit(db, row.id, field, old, value, source);
}

/** Moves one row by `days` (negative allowed). The date it lands on may already hold a row; that's allowed. */
export async function pushRow(db: Db, row: CalendarRow, days: number, source: EditSource): Promise<IsoDate> {
  const next = addDays(row.date, days);
  await db.query('update calendar_rows set date = $2, updated_at = now() where id = $1', [row.id, next]);
  await recordEdit(db, row.id, 'date', row.date, next, source);
  return next;
}

/**
 * `skip N`: the row stays planned and moves to the next free date. Either everything dated after it moves by a
 * day too (the calendar keeps its order) or just this one moves to the first date with no row.
 */
export async function skipRow(db: Db, row: CalendarRow, mode: 'push-all' | 'just-this', source: EditSource): Promise<IsoDate> {
  if (mode === 'push-all') {
    // Only this plan moves; next month's rows stay where they are.
    const later = (await db.query<{ id: number; date: string }>("select id, to_char(date, 'YYYY-MM-DD') as date from calendar_rows where plan = $2 and date > $1 order by date desc", [row.date, row.plan])).rows;
    for (const r of later) {
      const next = addDays(r.date, 1);
      await db.query('update calendar_rows set date = $2, updated_at = now() where id = $1', [r.id, next]);
      await recordEdit(db, r.id, 'date', r.date, next, source);
    }
    return pushRow(db, row, 1, source);
  }
  let candidate = addDays(row.date, 1);
  for (let i = 0; i < 60; i++) {
    const taken = (await db.query('select 1 from calendar_rows where date = $1 and id <> $2 and retired_at is null', [candidate, row.id])).rowCount;
    if (!taken) break;
    candidate = addDays(candidate, 1);
  }
  await db.query('update calendar_rows set date = $2, updated_at = now() where id = $1', [row.id, candidate]);
  await recordEdit(db, row.id, 'date', row.date, candidate, source);
  return candidate;
}

/**
 * Take one post off the calendar. It is retired, not erased: the row, its photos and its pack stay in the database,
 * but it is gone from every screen, reminder and command, and its open questions and waiting jobs are closed.
 */
export async function removeRow(db: Db, row: CalendarRow, source: EditSource): Promise<void> {
  const done = await db.query("update calendar_rows set retired_at = now(), plan = 'retired-' || plan || '-' || id, updated_at = now() where id = $1 and retired_at is null", [row.id]);
  if (!done.rowCount) return;
  await db.query("update questions set answered_at = now(), answer = '(closed: post removed from the calendar)', answered_via = 'system' where answered_at is null and row_id = $1", [row.id]);
  await db.query("update jobs set status = 'failed', last_error = 'Closed: post removed from the calendar.', updated_at = now() where status in ('queued', 'running', 'waiting') and calendar_row_id = $1", [row.id]);
  await recordEdit(db, row.id, 'retired', null, 'removed from the calendar', source);
}

/** The [bracketed] placeholders in a row's publishable fields, in order. */
export function placeholders(row: Pick<CalendarRow, 'dish' | 'caption' | 'cta' | 'hashtags' | 'on_screen_text' | 'creative_instructions' | 'story_ideas' | 'caption_hint'>): string[] {
  const out: string[] = [];
  for (const k of ['dish', 'caption', 'cta', 'hashtags', 'on_screen_text', 'creative_instructions', 'story_ideas', 'caption_hint'] as const) {
    for (const m of (row[k] ?? '').matchAll(/\[([^\]]+)\]/g)) out.push(m[1]!.trim());
  }
  return out;
}

/** The series label the row belongs to, from its theme/template; falls back to the brand line. */
/** What a post is about, for matching a caption's links. With a dish settled the theme is left out: a theme can mention anything. */
export function postAbout(row: Pick<CalendarRow, 'dish' | 'benefit' | 'template' | 'theme' | 'type'>): (string | null)[] {
  const settled = Boolean(row.dish) && !row.dish!.includes('[');
  return [row.dish, row.benefit, seriesLabel(row), settled ? null : row.theme];
}

export function seriesLabel(row: Pick<CalendarRow, 'template' | 'theme' | 'type'>): string {
  // The template names its series; the words below only guess for a template the registry does not know.
  const known = seriesOfTemplate(row.template);
  if (known) return known;
  const t = `${row.template} ${row.theme ?? ''} ${row.type}`.toLowerCase();
  if (/barramundi|prawn|shrimp|seafood|charcoal-sea|charcoal sea|calamari|\bfish\b/.test(t)) return 'FROM THE CHARCOAL SEA';
  if (t.includes('karahi')) return 'FROM THE KARAHI';
  if (/juice|lassi|chai|shake|drink|beverage|pour|soda|cola/.test(t)) return 'FRESH POUR';
  if (/kheer|gulab|jamun|dessert|sweet|save-room|save room|mithai/.test(t)) return 'SAVE ROOM';
  if (t.includes('fire') || t.includes('bbq') || t.includes('seek') || t.includes('tikka') || t.includes('snack')) return 'FROM THE FIRE';
  if (t.includes('modern') || t.includes('shami') || t.includes('teaser') || t.includes('reveal')) return 'MODERN FUADIJAN';
  if (t.includes('behind') || t.includes('team') || t.includes('people') || t.includes('community') || t.includes('auburn')) return 'BEHIND FUADIJAN';
  return 'ROOTED IN TRADITION';
}

/** URL-safe slug for a pack folder: "chapli-kebab", or the theme for dish-less rows. */
export function daySlug(row: Pick<CalendarRow, 'dish' | 'theme' | 'type'>): string {
  const base = row.dish && !row.dish.startsWith('[') ? row.dish : (row.theme ?? row.type);
  return base.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'post';
}

/** A short title: "Day 12 — Chicken Tikka Snack Pack"; a custom post says so. */
export function rowTitle(row: Pick<CalendarRow, 'day_no' | 'dish' | 'theme' | 'type'>): string {
  const name = row.dish && !row.dish.startsWith('[') ? row.dish : (row.theme ?? row.type);
  return `Day ${row.day_no} — ${name}${row.type === 'custom' ? ' (custom)' : ''}`;
}
