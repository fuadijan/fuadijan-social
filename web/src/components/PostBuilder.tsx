import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Button } from './fj';
import type { InviteDetails, PostWording, StyleKey, Wording, WordingLibrary } from '../types';

/**
 * The step-by-step builder: a post (or a reel) is a handful of named parts, each shown on a labelled sketch of the
 * design. Every part is one step: pick its words from a list of the ones that belong to the product, change them if
 * you like, and see where they land before anything is made. Used by the Create page and by each day's page.
 */

export type BuildKind = 'post' | 'reel';
export type PartKey = 'label' | 'title' | 'line' | 'cover' | 'onscreen' | 'caption' | 'cta' | 'hashtags';

/** One of the words offered for a part; `from` names where it came from and groups the list. */
export interface PartChoice { id: string; text: string; from: string }
/** What the owner chose for a part: a choice's id, `own` (typed) or `agent` (the writer writes it); `text` is what is used. */
export interface PartValue { pick: string; text: string }
export type PartValues = Partial<Record<PartKey, PartValue>>;

export interface PartDef {
  key: PartKey;
  name: string;
  /** On the design itself, or posted with it. */
  on: 'design' | 'post';
  help: string;
  choices: PartChoice[];
  /** The writer may write this part. */
  agent?: boolean;
  /** Typed words allowed; false for a part a choice decides (the series label in Create). */
  editable?: boolean;
  rows: number;
  max: number;
  required?: boolean;
}

export const PARTS: Record<BuildKind, PartKey[]> = {
  post: ['label', 'title', 'line', 'caption', 'cta', 'hashtags'],
  reel: ['label', 'cover', 'onscreen', 'caption', 'cta', 'hashtags'],
};

const NAMES: Record<PartKey, { name: string; on: 'design' | 'post'; help: string; rows: number; max: number; required?: boolean }> = {
  label: { name: 'Series label', on: 'design', help: 'The small gold words at the top of the text.', rows: 1, max: 40 },
  title: { name: 'Title', on: 'design', help: 'The big words. The product’s name unless you choose other words; two short lines at most (Enter for the second).', rows: 2, max: 60, required: true },
  line: { name: 'Line under the title', on: 'design', help: 'One short sentence under the title.', rows: 2, max: 140 },
  cover: { name: 'Cover text', on: 'design', help: 'The words on the reel’s cover, the first thing people see.', rows: 2, max: 70, required: true },
  onscreen: { name: 'Text over the video', on: 'design', help: 'The text cards that appear over the clips, in order. One per line.', rows: 4, max: 600 },
  caption: { name: 'Caption', on: 'post', help: 'The words posted under the design.', rows: 6, max: 2200 },
  cta: { name: 'Call to action', on: 'post', help: 'One line asking people to do something: comment, save, visit.', rows: 2, max: 300 },
  hashtags: { name: 'Hashtags', on: 'post', help: 'Posted at the end of the caption.', rows: 3, max: 600 },
};

const key = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
/** The server's rule for a link's name: whole words, a plural counts. */
const namedIn = (itemKey: string, about: string) => itemKey.length >= 3 && new RegExp(`(^|[^a-z0-9])${itemKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}s?($|[^a-z0-9])`).test(about);
const flat = (s: string) => s.replace(/\s*\n\s*/g, ' / ');

/** The reusable captions that belong to a product (by name or its group), then the ones for every post. */
export function wordingsFor(bank: Wording[], product: string, group: string): { mine: Wording[]; house: Wording[] } {
  const about = `${key(product)} | ${group.toLowerCase()}`;
  const once = (list: Wording[]) => list.filter((w, i) => list.findIndex((o) => o.id === w.id) === i);
  const mine = once(bank.filter((w) => w.itemKey !== 'all' && (namedIn(w.itemKey, about) || (product.trim() !== '' && w.itemKey.includes(key(product))))));
  const house = once(bank.filter((w) => w.itemKey === 'all')).filter((w) => !mine.some((m) => m.id === w.id));
  return { mine, house };
}

function libraryRows(libraries: WordingLibrary[], name: string): { cell: (row: string[], col: RegExp) => string; rows: string[][]; groupColumn: number } | null {
  const lib = libraries.find((l) => l.name === name);
  if (!lib) return null;
  const cell = (row: string[], col: RegExp) => row[lib.header.findIndex((h) => col.test(h.trim()))]?.trim() ?? '';
  return { cell, rows: lib.rows, groupColumn: lib.groupColumn };
}

export interface ChoiceSources {
  product: string;
  /** The product's category and series, for the captions linked to a group. */
  group: string;
  /** The series label the post is in (FROM THE TAWA): its hooks and hashtags come first. */
  series: string;
  bank: Wording[];
  libraries: WordingLibrary[];
  /** Words this post already has (the calendar's, the writer's), offered first. */
  extra?: Partial<Record<PartKey, PartChoice[]>>;
  /** Every post's words: the ones about the same product, then the same series, are offered after its saved captions. */
  posts?: PostWording[];
  /** This post's own day, left out of the other posts. */
  dayNo?: number;
}

/** Every part's list of words, the ones belonging to the product and its series first. */
export function choicesFor(src: ChoiceSources): Record<PartKey, PartChoice[]> {
  const { mine, house } = wordingsFor(src.bank, src.product, src.group);
  const forProduct = `For ${src.product.trim() || 'this product'}`;
  const out: Record<PartKey, PartChoice[]> = { label: [], title: [], line: [], cover: [], onscreen: [], caption: [], cta: [], hashtags: [] };
  const add = (k: PartKey, c: PartChoice) => {
    const text = c.text.trim();
    if (text && !out[k].some((o) => key(o.text) === key(text))) out[k].push({ ...c, text });
  };
  for (const [k, list] of Object.entries(src.extra ?? {}) as [PartKey, PartChoice[]][]) for (const c of list) add(k, c);
  if (src.product.trim()) {
    add('title', { id: 'product', text: src.product.trim(), from: 'The product’s name' });
    add('cover', { id: 'product', text: src.product.trim(), from: 'The product’s name' });
  }
  const fromBank = (list: Wording[], from: string) => {
    for (const w of list) {
      add('title', { id: `w${w.id}`, text: w.headline, from });
      add('line', { id: `w${w.id}`, text: w.line?.trim() || flat(w.headline), from });
      add('cover', { id: `w${w.id}`, text: flat(w.headline), from });
      if (w.caption?.trim()) add('caption', { id: `w${w.id}`, text: w.caption, from });
    }
  };
  fromBank(mine, forProduct);
  // Other posts' words: the ones about this product first, then the rest of its series (a launch's teasers, say).
  const series = key(src.series);
  const product = key(src.product);
  const others = (src.posts ?? []).filter((p) => p.dayNo !== src.dayNo);
  const aboutProduct = (p: PostWording) => product.length >= 3 && namedIn(product, `${p.items.join(' | ')} | ${p.title}`.toLowerCase());
  const fromPost = (p: PostWording, from: string) => {
    const id = `post:${p.dayNo}`;
    add('title', { id: `${id}:t`, text: p.headline, from });
    add('line', { id: `${id}:l`, text: p.line, from });
    add('cover', { id: `${id}:r`, text: p.platforms?.reel_cover ?? '', from });
    add('caption', { id: `${id}:c`, text: p.caption, from });
    add('caption', { id: `${id}:fb`, text: p.platforms?.facebook.caption ?? '', from: `${from} · Facebook` });
    add('cta', { id: `${id}:a`, text: p.cta, from });
    add('cta', { id: `${id}:fba`, text: p.platforms?.facebook.cta ?? '', from: `${from} · Facebook` });
    add('hashtags', { id: `${id}:h`, text: p.hashtags, from });
  };
  for (const p of others.filter(aboutProduct)) fromPost(p, `Day ${p.dayNo} · ${src.product.trim()}`);
  if (series) for (const p of others.filter((p) => !aboutProduct(p) && key(p.series) === series)) fromPost(p, `Day ${p.dayNo} · ${p.series}`);
  fromBank(house, 'For every post');
  const hooks = libraryRows(src.libraries, 'Hooks Library');
  if (hooks) {
    const rows = [...hooks.rows].sort((a, b) => Number(key(b[hooks.groupColumn] ?? '') === series) - Number(key(a[hooks.groupColumn] ?? '') === series));
    rows.forEach((r) => {
      const text = hooks.cell(r, /^hook$/i);
      const group = r[hooks.groupColumn]?.trim() || 'Other';
      if (key(group) !== series) return;
      add('line', { id: `hook:${text}`, text, from: `Hooks · ${group}` });
      add('cover', { id: `hook:${text}`, text, from: `Hooks · ${group}` });
      add('onscreen', { id: `hook:${text}`, text, from: `Hooks · ${group}` });
    });
  }
  const benefits = libraryRows(src.libraries, 'Benefit Caption Templates');
  benefits?.rows.forEach((r) => {
    const text = benefits.cell(r, /caption/i);
    add('caption', { id: `ben:${text.slice(0, 40)}`, text, from: `Benefit captions · ${r[benefits.groupColumn] ?? ''}` });
  });
  const ctas = libraryRows(src.libraries, 'CTA Library');
  ctas?.rows.forEach((r) => {
    const text = ctas.cell(r, /^cta$/i);
    add('cta', { id: `cta:${text}`, text, from: `Calls to action · ${r[ctas.groupColumn]?.trim() || 'Other'}` });
  });
  const tags = libraryRows(src.libraries, 'Hashtag Library');
  if (tags) {
    const rows = [...tags.rows].sort((a, b) => Number(key(b[tags.groupColumn] ?? '') === series) - Number(key(a[tags.groupColumn] ?? '') === series));
    rows.forEach((r) => {
      const text = tags.cell(r, /^hashtags$/i);
      const platform = tags.cell(r, /^platform$/i);
      add('hashtags', { id: `tags:${text.slice(0, 40)}`, text, from: `Hashtags · ${r[tags.groupColumn]?.trim() || 'Other'}${platform ? ` · ${platform}` : ''}` });
    });
  }
  return out;
}

export function partDef(k: PartKey, choices: PartChoice[], opts: { agent?: boolean; editable?: boolean; help?: string } = {}): PartDef {
  const n = NAMES[k];
  return { key: k, ...n, help: opts.help ?? n.help, choices, agent: opts.agent, editable: opts.editable ?? true };
}

/** The first choice, or the writer when there is nothing to choose and it may write; a required part starts typed. */
export function startValue(def: PartDef, current?: string | null): PartValue {
  const now = current?.trim();
  if (now) return { pick: def.choices.find((c) => key(c.text) === key(now))?.id ?? 'own', text: now };
  const first = def.choices[0];
  if (first) return { pick: first.id, text: first.text };
  return def.agent && !def.required ? { pick: 'agent', text: '' } : { pick: 'own', text: '' };
}

/** One part: the list of words that belong to it, and the chosen words, which can be changed. */
export function PartStep({ n, def, value, onChange }: { n: number; def: PartDef; value: PartValue; onChange: (v: PartValue) => void }) {
  const [editing, setEditing] = useState(value.pick === 'own' && !value.text);
  const ids = { pick: useId(), text: useId() };
  const groups = def.choices.reduce<Record<string, PartChoice[]>>((acc, c) => ((acc[c.from] ??= []).push(c), acc), {});
  const chosen = def.choices.find((c) => c.id === value.pick);
  const changed = chosen && key(chosen.text) !== key(value.text);
  function pick(id: string) {
    if (id === 'agent') return onChange({ pick: 'agent', text: '' }), setEditing(false);
    if (id === 'own') return onChange({ pick: 'own', text: value.text }), setEditing(true);
    const c = def.choices.find((x) => x.id === id);
    if (c) onChange({ pick: c.id, text: c.text });
    setEditing(false);
  }
  return (
    <div className="sa-part">
      <div className="sa-part-head">
        <span className="sa-pin" aria-hidden="true">{n}</span>
        <div>
          <div className="sa-part-name">{def.name} <span className="sa-part-on">{def.on === 'design' ? 'on the design' : 'posted with it'}</span></div>
          <div className="sa-note">{def.help}</div>
        </div>
      </div>
      <label className="sa-eyebrow" htmlFor={ids.pick}>Choose the words</label>
      <select id={ids.pick} className="sa-input sa-select" value={value.pick} onChange={(e) => pick(e.target.value)}>
        {Object.entries(groups).map(([from, list]) => (
          <optgroup key={from} label={from}>
            {list.map((c) => <option key={c.id} value={c.id}>{flat(c.text).slice(0, 110)}{flat(c.text).length > 110 ? '…' : ''}</option>)}
          </optgroup>
        ))}
        <optgroup label="Or">
          {def.editable !== false ? <option value="own">Write my own</option> : null}
          {def.agent ? <option value="agent">Let the agent write it</option> : null}
        </optgroup>
      </select>
      {def.choices.length === 0 && def.editable !== false ? <div className="sa-note" style={{ marginTop: 6 }}>Nothing saved for this yet: write your own{def.agent ? ', or let the agent write it' : ''}.</div> : null}
      {value.pick === 'agent' ? (
        <div className="sa-part-text sa-part-text--muted">The agent writes this when the design is made. You can still change it on the day’s page.</div>
      ) : editing && def.editable !== false ? (
        <div style={{ marginTop: 10 }}>
          <label className="sa-eyebrow" htmlFor={ids.text}>Your words</label>
          <textarea id={ids.text} className="sa-textarea" rows={def.rows} maxLength={def.max} value={value.text} autoFocus
            onChange={(e) => onChange({ pick: value.pick === 'agent' ? 'own' : value.pick, text: def.key === 'title' ? e.target.value.split('\n').slice(0, 2).join('\n') : e.target.value })} />
          <div className="sa-actions sa-editor-actions">
            <Button variant="secondary" size="sm" disabled={def.required && !value.text.trim()} onClick={() => setEditing(false)}>Done</Button>
            {chosen && changed ? <Button variant="ghost" size="sm" onClick={() => onChange({ pick: chosen.id, text: chosen.text })}>Undo my changes</Button> : null}
          </div>
        </div>
      ) : (
        <div className="sa-part-text">
          <div className="sa-part-words">{value.text.trim() ? value.text : <span className="sa-muted">Empty</span>}</div>
          {changed ? <div className="sa-note">Changed by you.</div> : null}
          {def.editable !== false ? <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>Edit these words</Button> : null}
        </div>
      )}
    </div>
  );
}

export interface Look { style: StyleKey | 'auto'; invite: InviteDetails }
export interface StyleOption { key: StyleKey; name: string; blurb: string; occasion?: boolean }

export const EMPTY_DETAILS: InviteDetails = { date: null, time: '', message: '' };
/** The looks whose text block can sit on either side, and the ones that can carry the italic line over the title. */
const SIDE_LOOKS: (StyleKey | 'auto')[] = ['auto', 'band', 'invite', 'countdown', 'ribbon', 'deal'];
const LEAD_LOOKS: (StyleKey | 'auto')[] = ['auto', 'band', 'invite', 'countdown', 'ribbon', 'deal', 'arch', 'jaali', 'menu', 'weekly', 'stars', 'visit'];
/** The looks that show the whole photo, so it can be moved up (poster and flat use the cut-out plate). */
const PHOTO_LOOKS: (StyleKey | 'auto')[] = ['auto', 'band', 'split', 'invite', 'arch', 'countdown', 'ribbon', 'jaali', 'deal', 'menu', 'weekly', 'stars', 'visit', 'pillars'];
/** How far the photo may be dragged each way, as a share of its size (the design allows the same). */
const PHOTO_MOVE_MAX = 0.4;
const fitMove = (v: number) => (Number.isFinite(v) ? Math.round(Math.max(-PHOTO_MOVE_MAX, Math.min(PHOTO_MOVE_MAX, v)) * 100) / 100 : 0) || 0;

/** How far the owner may zoom in (the design allows the same). */
export const PHOTO_ZOOM_MAX = 3;
const r2 = (v: number) => Math.round(v * 100) / 100 || 0;
/** How far a photo zoomed `zoom` times can move each way and still cover its frame. */
const panLimit = (zoom: number) => Math.floor(((zoom - 1) / 2) * 100) / 100;
const clampPan = (v: number, lim: number) => r2(Math.max(-lim, Math.min(lim, Number.isFinite(v) ? v : 0)));

/** The photo's framing: a zoom (1 to 3) and how far the zoomed photo moved, as a share of the frame. */
export interface PhotoFrame { x: number; y: number; zoom: number }

/**
 * Where the photo sits. With a zoom: the zoomed photo's shift, kept inside the frame. Without (zoom null): a first drag,
 * whose side was filled with the dark ground, or one of the old "move it up" choices (10, 20, 30), or as it is.
 */
export function lookPosition(i: Pick<InviteDetails, 'photoX' | 'photoY' | 'photoUp' | 'photoZoom'> | null | undefined): { x: number; y: number; zoom: number | null } {
  const z = typeof i?.photoZoom === 'number' ? i.photoZoom : NaN;
  if (z > 1) {
    const zoom = r2(Math.min(PHOTO_ZOOM_MAX, z));
    return { x: clampPan(i?.photoX ?? 0, panLimit(zoom)), y: clampPan(i?.photoY ?? 0, panLimit(zoom)), zoom };
  }
  const up = Number(i?.photoUp);
  const y = typeof i?.photoY === 'number' ? i.photoY : [10, 20, 30].includes(up) ? -up / 100 : 0;
  return { x: fitMove(typeof i?.photoX === 'number' ? i.photoX : 0), y: fitMove(y), zoom: null };
}

/** A framing held to what the photo allows: zoom 1 to 3, the shift inside the frame. */
export function frameAt(zoom: number, x: number, y: number): PhotoFrame {
  const z = r2(Math.max(1, Math.min(PHOTO_ZOOM_MAX, Number.isFinite(zoom) ? zoom : 1)));
  return { zoom: z, x: clampPan(x, panLimit(z)), y: clampPan(y, panLimit(z)) };
}

/** The framing to start a zoom or a drag from: a first drag (no zoom) becomes the smallest zoom showing the same part. */
export function framed(at: { x: number; y: number; zoom: number | null }): PhotoFrame {
  if (at.zoom) return frameAt(at.zoom, at.x, at.y);
  const need = Math.max(Math.abs(at.x), Math.abs(at.y));
  return frameAt(need ? 1 + 2 * need + 0.01 : 1, at.x, at.y);
}

/** The look's details with the photo framed at `at` (zoom 1 with no shift: as it is). */
export function withPosition(i: InviteDetails, at: PhotoFrame): InviteDetails {
  const f = frameAt(at.zoom, at.x, at.y);
  const zoomed = f.zoom > 1;
  return { ...i, photoZoom: zoomed ? f.zoom : undefined, photoX: zoomed && f.x ? f.x : undefined, photoY: zoomed && f.y ? f.y : undefined, photoUp: undefined };
}

/** "zoomed 150%, moved up 12%, left 5%", or "as it is". */
export function positionWords(at: { x: number; y: number; zoom: number | null }): string {
  const moves = [at.y ? `${at.y < 0 ? 'up' : 'down'} ${Math.round(Math.abs(at.y) * 100)}%` : '', at.x ? `${at.x < 0 ? 'left' : 'right'} ${Math.round(Math.abs(at.x) * 100)}%` : ''].filter(Boolean);
  const bits = [at.zoom ? `zoomed ${Math.round(at.zoom * 100)}%` : '', moves.length ? `moved ${moves.join(', ')}` : ''].filter(Boolean);
  return bits.length ? bits.join(', ') : 'as it is';
}
/** The weekly night's days, 0 = Monday, as the design numbers them. */
const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** The day of the week of a YYYY-MM-DD date, 0 = Monday … 6 = Sunday, or null. */
function weekdayOf(iso: string | null | undefined): number | null {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return null;
  return (new Date(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10))).getUTCDay() + 6) % 7;
}

/** "SATURDAY 14 NOV" from YYYY-MM-DD, as the Invite style prints it. */
export function inviteDay(iso: string | null): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return '';
  const d = new Date(`${iso}T12:00:00`);
  return `${d.toLocaleDateString('en-AU', { weekday: 'long' })} ${d.toLocaleDateString('en-AU', { day: '2-digit', month: 'short' }).replace('.', '')}`.toUpperCase();
}

/** The countdown's big word and the words under it, worked out as the design does on the day the post goes up. */
export function countdownText(bigDay: string | null, postDate: string | null | undefined, words: string): string {
  const day = (iso: string | null | undefined) => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) : null);
  const big = day(bigDay);
  const post = day(postDate);
  const w = words.trim().toUpperCase();
  if (big === null || post === null) return `SOON${w ? ` ${w}` : ''}`;
  const n = Math.round((big - post) / 86_400_000);
  if (n > 1) return `${n} ${w || 'DAYS TO GO'}`;
  if (n === 1) return `1 ${w || 'DAY TO GO'}`;
  if (n === 0) return `TODAY ${w || "IT'S HERE"}`;
  return `NOW ON${w ? ` ${w}` : ''}`;
}

/** The details to save for this look: only what the chosen look uses, and null when nothing is set. */
export function detailsOut(look: Look): InviteDetails | null {
  const i = look.invite;
  const s = look.style;
  const out: InviteDetails = {
    date: s === 'invite' || s === 'countdown' ? i.date || null : null,
    time: s === 'invite' || s === 'weekly' ? i.time.trim() : '',
    message: ['invite', 'countdown', 'ribbon', 'deal', 'weekly', 'visit'].includes(s) ? i.message.trim() : '',
  };
  if (s === 'deal' && i.price?.trim()) out.price = i.price.trim();
  const menu = s === 'menu' ? (i.menu ?? []).map((m) => ({ name: m.name.trim(), price: m.price.trim() })).filter((m) => m.name) : [];
  if (menu.length) out.menu = menu;
  if (s === 'weekly' && i.day !== undefined) out.day = i.day;
  if (s === 'stars' && i.rating?.trim()) out.rating = i.rating.trim();
  const quotes = s === 'stars' ? (i.quotes ?? []).map((q) => ({ text: q.text.trim(), who: q.who.trim() })).filter((q) => q.text) : [];
  if (quotes.length) out.quotes = quotes;
  const points = s === 'pillars' ? (i.points ?? []).map((p) => p.trim()).filter(Boolean) : [];
  if (points.length) out.points = points;
  if (i.side && SIDE_LOOKS.includes(s)) out.side = i.side;
  if (i.accent && LEAD_LOOKS.includes(s)) {
    out.accent = i.accent;
    if (i.accent !== 'none' && i.lead?.trim()) out.lead = i.lead.trim();
  }
  if (PHOTO_LOOKS.includes(s)) {
    const at = lookPosition(i);
    if (at.zoom) out.photoZoom = at.zoom;
    if (at.x) out.photoX = at.x;
    if (at.y) out.photoY = at.y;
  }
  return out.date || out.time || out.message || Object.keys(out).length > 3 ? out : null;
}

/** One line on what the look will print, for the summary before the design is made. */
export function lookSummary(look: Look, name: string | undefined, postDate?: string | null): string {
  const i = look.invite;
  const bits = [name ?? 'The art director’s choice', ...lookDetails(look, postDate)];
  if (i.side && SIDE_LOOKS.includes(look.style)) bits.push(`text on the ${i.side}`);
  if (i.accent && LEAD_LOOKS.includes(look.style)) bits.push(i.accent === 'none' ? 'no italic line' : `${i.accent} italic line${i.lead?.trim() ? ` “${i.lead.trim()}”` : ''}`);
  const at = lookPosition(i);
  if ((at.zoom || at.x || at.y) && PHOTO_LOOKS.includes(look.style)) bits.push(`photo ${positionWords(at)}`);
  return bits.join(' · ');
}

/**
 * What the look's own details print (the invite's day and time, the countdown, the ribbon, the sticker, the menu,
 * the weekly night, the review wall, the visit card, the promise).
 */
function lookDetails(look: Look, postDate?: string | null): string[] {
  const i = look.invite;
  const bits: string[] = [];
  if (look.style === 'invite') bits.push(inviteDay(i.date) || 'the day it goes up', `${i.message.trim() || 'FROM'} ${i.time.trim() || 'opening hours'}`);
  if (look.style === 'countdown') bits.push(i.date ? `${countdownText(i.date, postDate, i.message)} (big day ${inviteDay(i.date)})` : 'no big day set yet');
  if (look.style === 'ribbon') bits.push(`ribbon: ${i.message.trim().toUpperCase() || 'NEW ON THE MENU'}`);
  if (look.style === 'deal') bits.push(`sticker: ${[i.message.trim() || (i.price?.trim() ? 'ONLY' : ''), i.price?.trim() || 'SPECIAL'].filter(Boolean).join(' ')}`);
  if (look.style === 'menu') {
    const n = (i.menu ?? []).filter((m) => m.name.trim()).length;
    bits.push(n ? `${n} dish${n === 1 ? '' : 'es'}` : 'no dishes yet: the line shows instead');
  }
  if (look.style === 'weekly') {
    const day = i.day ?? weekdayOf(postDate);
    bits.push(`${day === null ? 'the day it goes up' : `${DAY_NAMES[day]}s`} ${i.time.trim() || 'opening hours'}`);
    if (i.message.trim()) bits.push(i.message.trim().toUpperCase());
  }
  if (look.style === 'stars') {
    const n = (i.quotes ?? []).filter((q) => q.text.trim()).length;
    bits.push(i.rating?.trim() ? `${i.rating.trim()} and five stars` : 'five stars, no rating', n ? `${n} quote${n === 1 ? '' : 's'}` : 'no quotes yet: the line shows instead');
  }
  if (look.style === 'visit') bits.push(i.message.trim() ? `parking: ${i.message.trim()}` : 'address, hours and website (no parking row)');
  if (look.style === 'pillars') {
    const n = (i.points ?? []).filter((p) => p.trim()).length;
    bits.push(n ? `${n} statement${n === 1 ? '' : 's'}` : 'the title split into statements');
  }
  return bits;
}

/** A look as a picture card: the sample it makes, its name and when to use it. */
function LookCard({ option, on, onPick }: { option: StyleOption | null; on: boolean; onPick: () => void }) {
  return (
    <button type="button" className={`sa-look${on ? ' sa-look--on' : ''}`} aria-pressed={on} onClick={onPick}>
      {option ? <img className="sa-look-img" src={`/looks/${option.key}.jpg`} alt="" loading="lazy" /> : <span className="sa-look-img sa-look-auto" aria-hidden="true">✦</span>}
      <span className="sa-look-name">{option ? option.name : 'Art director’s choice'}</span>
    </button>
  );
}

/**
 * The look of the design, picked from picture cards (a sample of what each makes), then the look's own details
 * (the invite's date and time, the countdown's big day, the ribbon's words, the deal's price, the menu's dishes,
 * the weekly night's day, time and offer, the review wall's rating and quotes, the visit card's parking note and the
 * promise's statements), and for any look the side the text sits on and an italic line over the title in gold or
 * orange.
 */
export function LookStep({ n, styles, value, onChange, postDate, title }: { n: number | string; styles: StyleOption[]; value: Look; onChange: (v: Look) => void; postDate?: string | null; title?: string }) {
  const ids = { d: useId(), t: useId(), m: useId(), p: useId(), day: useId(), r: useId(), side: useId(), acc: useId(), lead: useId() };
  const inv = value.invite;
  const setInvite = (patch: Partial<InviteDetails>) => onChange({ ...value, invite: { ...inv, ...patch } });
  // Each look's words mean something different, so they start empty when the look changes.
  const pick = (style: StyleKey | 'auto') => onChange({ style, invite: style === value.style ? inv : { ...inv, message: '', time: style === 'invite' ? inv.time : '' } });
  const chosen = styles.find((s) => s.key === value.style);
  const everyday = styles.filter((s) => !s.occasion);
  const occasion = styles.filter((s) => s.occasion);
  const menu = inv.menu?.length ? inv.menu : [{ name: '', price: '' }];
  const setDish = (i: number, patch: Partial<{ name: string; price: string }>) => setInvite({ menu: menu.map((m, j) => (j === i ? { ...m, ...patch } : m)) });
  const quotes = inv.quotes?.length ? inv.quotes : [{ text: '', who: '' }];
  const setQuote = (i: number, patch: Partial<{ text: string; who: string }>) => setInvite({ quotes: quotes.map((q, j) => (j === i ? { ...q, ...patch } : q)) });
  const points = [0, 1, 2].map((i) => inv.points?.[i] ?? '');
  const postDay = weekdayOf(postDate);
  const firstLine = (title ?? '').split('\n')[0]?.trim() ?? '';
  return (
    <div className="sa-part">
      <div className="sa-part-head">
        <span className="sa-pin" aria-hidden="true">{n}</span>
        <div>
          <div className="sa-part-name">Look <span className="sa-part-on">the style of the design</span></div>
          <div className="sa-note">Each card shows what the look makes. The art director can choose, or you can.</div>
        </div>
      </div>
      <div className="sa-eyebrow">Every day</div>
      <div className="sa-looks" role="group" aria-label="Everyday looks">
        <LookCard option={null} on={value.style === 'auto'} onPick={() => pick('auto')} />
        {everyday.map((s) => <LookCard key={s.key} option={s} on={value.style === s.key} onPick={() => pick(s.key)} />)}
      </div>
      {occasion.length ? (
        <>
          <div className="sa-eyebrow" style={{ marginTop: 12 }}>Special occasions</div>
          <div className="sa-looks" role="group" aria-label="Looks for special occasions">
            {occasion.map((s) => <LookCard key={s.key} option={s} on={value.style === s.key} onPick={() => pick(s.key)} />)}
          </div>
        </>
      ) : null}
      <div className="sa-part-text sa-part-text--muted"><b>{chosen?.name ?? 'Art director’s choice'}.</b> {chosen ? chosen.blurb : 'It reads the photo and picks the everyday look that suits it.'} The sample uses other words and photo; the preview shows yours.</div>

      {value.style === 'invite' ? (
        <div className="sa-invite">
          <div className="sa-eyebrow" style={{ marginTop: 12 }}>What the invite prints</div>
          <div>
            <label className="sa-eyebrow" htmlFor={ids.d}>Date</label>
            <input id={ids.d} className="sa-input" type="date" value={inv.date ?? ''} onChange={(e) => setInvite({ date: e.target.value || null })} />
            <div className="sa-note">{inv.date ? `Shows as ${inviteDay(inv.date)}.` : 'Empty: the day the post goes up.'}</div>
          </div>
          <div className="sa-invite-time">
            <div>
              <label className="sa-eyebrow" htmlFor={ids.m}>Message over the time</label>
              <input id={ids.m} className="sa-input" maxLength={24} value={inv.message} placeholder="FROM" onChange={(e) => setInvite({ message: e.target.value })} />
            </div>
            <div>
              <label className="sa-eyebrow" htmlFor={ids.t}>Time</label>
              <input id={ids.t} className="sa-input" maxLength={24} value={inv.time} placeholder="7AM – 10PM" onChange={(e) => setInvite({ time: e.target.value })} />
            </div>
          </div>
          <div className="sa-note">For example ALL DAY over 7AM – 10PM, or LAUNCH DAY over FROM 7AM. Empty: FROM over the opening hours.</div>
        </div>
      ) : null}

      {value.style === 'countdown' ? (
        <div className="sa-invite">
          <div className="sa-eyebrow" style={{ marginTop: 12 }}>What the countdown prints</div>
          <div className="sa-invite-time">
            <div>
              <label className="sa-eyebrow" htmlFor={ids.d}>The big day</label>
              <input id={ids.d} className="sa-input" type="date" value={inv.date ?? ''} onChange={(e) => setInvite({ date: e.target.value || null })} />
            </div>
            <div>
              <label className="sa-eyebrow" htmlFor={ids.m}>Words under the number</label>
              <input id={ids.m} className="sa-input" maxLength={24} value={inv.message} placeholder="DAYS TO GO" onChange={(e) => setInvite({ message: e.target.value })} />
            </div>
          </div>
          <div className="sa-note">{inv.date ? `On the day it goes up it shows ${countdownText(inv.date, postDate, inv.message)}, then THE BIG DAY ${inviteDay(inv.date)}.` : 'Set the big day (the launch, the first day); the number of days left is worked out from the day the post goes up. Empty: SOON.'}</div>
        </div>
      ) : null}

      {value.style === 'ribbon' ? (
        <div className="sa-invite">
          <label className="sa-eyebrow" htmlFor={ids.m} style={{ marginTop: 12 }}>Words on the ribbon</label>
          <input id={ids.m} className="sa-input" maxLength={24} value={inv.message} placeholder="NEW ON THE MENU" onChange={(e) => setInvite({ message: e.target.value })} />
          <div className="sa-note">A few words: NOW OPEN, ONE YEAR TODAY, EID SPECIAL. Empty: NEW ON THE MENU.</div>
        </div>
      ) : null}

      {value.style === 'deal' ? (
        <div className="sa-invite">
          <div className="sa-eyebrow" style={{ marginTop: 12 }}>What the sticker says</div>
          <div className="sa-invite-time">
            <div>
              <label className="sa-eyebrow" htmlFor={ids.m}>Small word on top</label>
              <input id={ids.m} className="sa-input" maxLength={24} value={inv.message} placeholder="ONLY" onChange={(e) => setInvite({ message: e.target.value })} />
            </div>
            <div>
              <label className="sa-eyebrow" htmlFor={ids.p}>Price</label>
              <input id={ids.p} className="sa-input" maxLength={12} value={inv.price ?? ''} placeholder="$25" onChange={(e) => setInvite({ price: e.target.value })} />
            </div>
          </div>
          <div className="sa-note">For example ONLY over $25, or FROM over $12. With no price the sticker shows the word big (2 FOR 1, SPECIAL).</div>
        </div>
      ) : null}

      {value.style === 'menu' ? (
        <div className="sa-invite">
          <div className="sa-eyebrow" style={{ marginTop: 12 }}>The dishes on the menu (up to six)</div>
          {menu.map((m, i) => (
            <div key={i} className="sa-menu-row">
              <input className="sa-input" aria-label={`Dish ${i + 1}`} maxLength={40} value={m.name} placeholder={i === 0 ? 'Chicken karahi' : 'Dish'} onChange={(e) => setDish(i, { name: e.target.value })} />
              <input className="sa-input" aria-label={`Price of dish ${i + 1}`} maxLength={12} value={m.price} placeholder="$22" onChange={(e) => setDish(i, { price: e.target.value })} />
              <Button variant="ghost" size="sm" aria-label={`Remove dish ${i + 1}`} disabled={menu.length === 1 && !m.name && !m.price} onClick={() => setInvite({ menu: menu.filter((_, j) => j !== i) })}>✕</Button>
            </div>
          ))}
          {menu.length < 6 ? <div><Button variant="ghost" size="sm" onClick={() => setInvite({ menu: [...menu, { name: '', price: '' }] })}>+ Add a dish</Button></div> : null}
          <div className="sa-note">The title goes above the list (Iftar Menu, Eid Platters). With no dishes, the line under the title shows instead.</div>
        </div>
      ) : null}

      {value.style === 'weekly' ? (
        <div className="sa-invite">
          <div className="sa-eyebrow" style={{ marginTop: 12 }}>What the weekly night prints</div>
          <div className="sa-invite-time">
            <div>
              <label className="sa-eyebrow" htmlFor={ids.day}>The night</label>
              <select id={ids.day} className="sa-input sa-select" value={inv.day === undefined ? '' : String(inv.day)} onChange={(e) => setInvite({ day: e.target.value === '' ? undefined : Number(e.target.value) })}>
                <option value="">The day it goes up{postDay !== null ? ` (${DAY_NAMES[postDay]})` : ''}</option>
                {DAY_NAMES.map((name, i) => <option key={name} value={i}>{name}</option>)}
              </select>
            </div>
            <div>
              <label className="sa-eyebrow" htmlFor={ids.t}>Time</label>
              <input id={ids.t} className="sa-input" maxLength={24} value={inv.time} placeholder="5PM – 10PM" onChange={(e) => setInvite({ time: e.target.value })} />
            </div>
          </div>
          <div>
            <label className="sa-eyebrow" htmlFor={ids.m}>The offer</label>
            <input id={ids.m} className="sa-input" maxLength={40} value={inv.message} placeholder="FREE NAAN WITH ANY FULL KARAHI" onChange={(e) => setInvite({ message: e.target.value })} />
          </div>
          <div className="sa-note">The title names the night (Karahi Night, Student Night) and its day is filled in on the week under it. Empty time: the opening hours. Empty offer: the line under the title shows instead. Only an offer the shop really runs.</div>
        </div>
      ) : null}

      {value.style === 'stars' ? (
        <div className="sa-invite">
          <div className="sa-eyebrow" style={{ marginTop: 12 }}>What the review wall prints</div>
          <div>
            <label className="sa-eyebrow" htmlFor={ids.r}>Rating</label>
            <input id={ids.r} className="sa-input" maxLength={4} value={inv.rating ?? ''} placeholder="4.8" onChange={(e) => setInvite({ rating: e.target.value })} />
          </div>
          <div className="sa-eyebrow">Guests’ words (up to three; two with a photo)</div>
          {quotes.map((q, i) => (
            <div key={i} className="sa-menu-row">
              <input className="sa-input" aria-label={`Quote ${i + 1}`} maxLength={120} value={q.text} placeholder={i === 0 ? 'Best karahi in Auburn.' : 'A short quote'} onChange={(e) => setQuote(i, { text: e.target.value })} />
              <input className="sa-input" aria-label={`Initials for quote ${i + 1}`} maxLength={24} value={q.who} placeholder="S.A." onChange={(e) => setQuote(i, { who: e.target.value })} />
              <Button variant="ghost" size="sm" aria-label={`Remove quote ${i + 1}`} disabled={quotes.length === 1 && !q.text && !q.who} onClick={() => setInvite({ quotes: quotes.filter((_, j) => j !== i) })}>✕</Button>
            </div>
          ))}
          {quotes.length < 3 ? <div><Button variant="ghost" size="sm" onClick={() => setInvite({ quotes: [...quotes, { text: '', who: '' }] })}>+ Add a quote</Button></div> : null}
          <div className="sa-note">The rating as Google shows it on the day, and real reviews word for word with the guest’s initials. With no quotes, the line under the title shows instead; the address is at the bottom.</div>
        </div>
      ) : null}

      {value.style === 'visit' ? (
        <div className="sa-invite">
          <label className="sa-eyebrow" htmlFor={ids.m} style={{ marginTop: 12 }}>Parking</label>
          <input id={ids.m} className="sa-input" maxLength={40} value={inv.message} placeholder="Free parking behind the shop" onChange={(e) => setInvite({ message: e.target.value })} />
          <div className="sa-note">The card lists the address, the opening hours and the website from the settings, then this parking note. Empty: no parking row.</div>
        </div>
      ) : null}

      {value.style === 'pillars' ? (
        <div className="sa-invite">
          <div className="sa-eyebrow" style={{ marginTop: 12 }}>The three statements</div>
          {points.map((p, i) => (
            <input key={i} className="sa-input" aria-label={`Statement ${i + 1}`} maxLength={32} value={p} placeholder={['Smoked.', 'Grilled.', 'Rooted in tradition.'][i]} onChange={(e) => setInvite({ points: points.map((q, j) => (j === i ? e.target.value : q)) })} />
          ))}
          <div className="sa-note">Short and true: Smoked. Grilled. Rooted in tradition., or 100% halal. No pork. No alcohol. Empty: the title is split into statements at its lines or full stops.</div>
        </div>
      ) : null}

      {SIDE_LOOKS.includes(value.style) || LEAD_LOOKS.includes(value.style) ? (
        <div className="sa-invite-time" style={{ marginTop: 12 }}>
          {SIDE_LOOKS.includes(value.style) ? (
            <div>
              <label className="sa-eyebrow" htmlFor={ids.side}>Text on</label>
              <select id={ids.side} className="sa-input sa-select" value={inv.side ?? ''} onChange={(e) => setInvite({ side: (e.target.value || undefined) as InviteDetails['side'] })}>
                <option value="">The art director chooses</option>
                <option value="left">The left</option>
                <option value="right">The right</option>
              </select>
            </div>
          ) : <div />}
          {LEAD_LOOKS.includes(value.style) ? (
            <div>
              <label className="sa-eyebrow" htmlFor={ids.acc}>Italic line over the title</label>
              <select id={ids.acc} className="sa-input sa-select" value={inv.accent ?? ''} onChange={(e) => setInvite({ accent: (e.target.value || undefined) as InviteDetails['accent'] })}>
                <option value="">The art director chooses</option>
                <option value="none">None</option>
                <option value="gold">Gold</option>
                <option value="orange">Orange</option>
              </select>
            </div>
          ) : null}
        </div>
      ) : null}
      {LEAD_LOOKS.includes(value.style) && (inv.accent === 'gold' || inv.accent === 'orange') ? (
        <div style={{ marginTop: 10 }}>
          <label className="sa-eyebrow" htmlFor={ids.lead}>Words for the italic line</label>
          <input id={ids.lead} className="sa-input" maxLength={30} value={inv.lead ?? ''} placeholder={firstLine || 'Fresh from'} onChange={(e) => setInvite({ lead: e.target.value })} />
          <div className="sa-note">A short lead-in such as Fresh from, Time to, Made with love. Empty: the title’s first line{firstLine ? ` (${firstLine})` : ''} becomes the italic line, so the title needs two lines.</div>
        </div>
      ) : null}
      {PHOTO_LOOKS.includes(value.style) ? (
        <div style={{ marginTop: 10 }}>
          <div className="sa-eyebrow">Photo position</div>
          <PhotoControls invite={inv} onFrame={(f) => onChange({ ...value, invite: withPosition(inv, f) })} />
        </div>
      ) : null}
    </div>
  );
}

const shown = (v: PartValue | undefined, agentText: string) => (v?.pick === 'agent' ? agentText : v?.text.trim() ?? '');

/**
 * A drawing of the design with every part numbered where it goes, and what is posted with it underneath. It is a
 * sketch: the real preview, drawn on the photo, is a button away.
 */
/** The zoom slider, its - and + buttons, what the framing is, and Reset: under the look, beside the sketch. */
function PhotoControls({ invite, onFrame }: { invite: InviteDetails; onFrame: (f: PhotoFrame) => void }) {
  const at = lookPosition(invite);
  const f = framed(at);
  const id = useId();
  // Zooming from the buttons or the slider keeps the middle of the frame where it is.
  const zoomTo = (z: number) => { const n = frameAt(z, 0, 0).zoom; onFrame(frameAt(n, (f.x * n) / f.zoom, (f.y * n) / f.zoom)); };
  return (
    <>
      <div className="sa-photo-pos">
        <label className="sa-eyebrow" htmlFor={id} style={{ margin: 0 }}>Zoom</label>
        <Button variant="secondary" size="sm" aria-label="Zoom out" disabled={f.zoom <= 1} onClick={() => zoomTo(f.zoom - 0.1)}>−</Button>
        <input id={id} className="sa-zoom" type="range" min={100} max={PHOTO_ZOOM_MAX * 100} step={1} value={Math.round(f.zoom * 100)} onChange={(e) => zoomTo(Number(e.target.value) / 100)} />
        <Button variant="secondary" size="sm" aria-label="Zoom in" disabled={f.zoom >= PHOTO_ZOOM_MAX} onClick={() => zoomTo(f.zoom + 0.1)}>+</Button>
        <span className="sa-muted fj-numeric">{Math.round(f.zoom * 100)}%</span>
      </div>
      <div className="sa-photo-pos" style={{ marginTop: 6 }}>
        <span className="sa-part-words">Photo {positionWords(at)}</span>
        <Button variant="ghost" size="sm" disabled={!at.zoom && !at.x && !at.y} onClick={() => onFrame({ x: 0, y: 0, zoom: 1 })}>Reset position</Button>
      </div>
      <div className="sa-note">Zoom in to crop: pinch the photo in the sketch with two fingers, scroll on it with the mouse wheel, or use the slider. Then drag it with your mouse or finger (or click it and use the arrow keys, and + and −) so the part you want shows. The photo always fills the frame.</div>
    </>
  );
}

export function Sketch({ kind, parts, values, active, photoUrl, footer, look, lookName, postDate, onPhotoMove }: { kind: BuildKind; parts: PartKey[]; values: PartValues; active: PartKey | null; photoUrl: string | null; footer: string; look?: Look | null; lookName?: string; postDate?: string | null; onPhotoMove?: (at: PhotoFrame) => void }) {
  // The photo where the owner put it. On the Look step it is framed on the sketch: one finger or the mouse drags it,
  // two fingers pinch to zoom, the mouse wheel zooms, and the arrow keys and + and - do both.
  const at = look && PHOTO_LOOKS.includes(look.style) ? lookPosition(look.invite) : { x: 0, y: 0, zoom: null };
  const movable = Boolean(onPhotoMove && photoUrl && look && PHOTO_LOOKS.includes(look.style));
  const frameRef = useRef<HTMLDivElement>(null);
  const atRef = useRef(at);
  atRef.current = at;
  const moveRef = useRef(onPhotoMove);
  moveRef.current = onPhotoMove;
  const points = useRef(new Map<number, { x: number; y: number }>());
  type Gesture = { kind: 'drag'; sx: number; sy: number; start: PhotoFrame } | { kind: 'pinch'; d0: number; m0: { x: number; y: number }; start: PhotoFrame };
  const gesture = useRef<Gesture | null>(null);
  /** A point on the sketch, as a share of its size from its middle. */
  const rel = (cx: number, cy: number) => {
    const r = frameRef.current!.getBoundingClientRect();
    return { x: (cx - r.left) / (r.width || 1) - 0.5, y: (cy - r.top) / (r.height || 1) - 0.5, w: r.width || 1, h: r.height || 1 };
  };
  /** Zoomed to `z` around the sketch point `m`, which keeps showing the part of the photo that `m0` showed in `s`. */
  const zoomAround = (s: PhotoFrame, z: number, m0: { x: number; y: number }, m: { x: number; y: number }) => {
    const n = frameAt(z, 0, 0).zoom;
    return frameAt(n, m.x - ((m0.x - s.x) * n) / s.zoom, m.y - ((m0.y - s.y) * n) / s.zoom);
  };
  /** A gesture starts (or starts again when a finger is added or lifted) from where the photo is now. */
  const begin = () => {
    const list = [...points.current.values()];
    const start = framed(atRef.current);
    if (list.length >= 2) {
      const [a, b] = list as [{ x: number; y: number }, { x: number; y: number }];
      gesture.current = { kind: 'pinch', d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, m0: rel((a.x + b.x) / 2, (a.y + b.y) / 2), start };
    } else if (list.length === 1) {
      gesture.current = { kind: 'drag', sx: list[0]!.x, sy: list[0]!.y, start };
    } else gesture.current = null;
  };
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (!movable || (e.pointerType === 'mouse' && e.button !== 0)) return;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* the gesture still follows moves over the sketch */ }
    points.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    begin();
    e.preventDefault();
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (!points.current.has(e.pointerId)) return;
    points.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    if (!g) return;
    e.preventDefault();
    if (g.kind === 'pinch') {
      const [a, b] = [...points.current.values()] as [{ x: number; y: number }, { x: number; y: number }];
      if (!b) return;
      const z = (g.start.zoom * (Math.hypot(a.x - b.x, a.y - b.y) || 1)) / g.d0;
      moveRef.current?.(zoomAround(g.start, z, g.m0, rel((a.x + b.x) / 2, (a.y + b.y) / 2)));
    } else {
      const r = rel(e.clientX, e.clientY);
      moveRef.current?.(frameAt(g.start.zoom, g.start.x + (e.clientX - g.sx) / r.w, g.start.y + (e.clientY - g.sy) / r.h));
    }
  };
  const up = (e: PointerEvent<HTMLDivElement>) => {
    if (!points.current.delete(e.pointerId)) return;
    begin();
  };
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    const s = framed(at);
    const step = e.shiftKey ? 0.05 : 0.01;
    const by = { ArrowUp: [0, -step], ArrowDown: [0, step], ArrowLeft: [-step, 0], ArrowRight: [step, 0] }[e.key];
    const zoomBy = e.key === '+' || e.key === '=' ? 0.1 : e.key === '-' || e.key === '_' ? -0.1 : 0;
    if (!movable || (!by && !zoomBy)) return;
    e.preventDefault();
    onPhotoMove!(by ? frameAt(s.zoom, s.x + by[0]!, s.y + by[1]!) : zoomAround(s, s.zoom + zoomBy, { x: 0, y: 0 }, { x: 0, y: 0 }));
  };
  // The mouse wheel zooms around the pointer. It is a native listener so the page does not scroll under the sketch.
  useEffect(() => {
    const el = frameRef.current;
    if (!el || !movable) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const s = framed(atRef.current);
      const m = rel(e.clientX, e.clientY);
      moveRef.current?.(zoomAround(s, s.zoom * Math.exp(-e.deltaY * 0.0015), m, m));
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [movable]);
  const zoomed = framed(at).zoom > 1;
  const num = (k: PartKey) => parts.indexOf(k) + 1;
  const pin = (k: PartKey) => <span className="sa-pin sa-pin--on-photo" aria-hidden="true">{num(k)}</span>;
  const cls = (k: PartKey) => `sa-sketch-part${active === k ? ' sa-sketch-part--active' : ''}`;
  const cards = shown(values.onscreen, 'Text cards by the agent').split('\n').map((l) => l.trim()).filter(Boolean);
  // The owner's italic line over the title, in its colour: its own words, or the title's first line.
  const accent = look && LEAD_LOOKS.includes(look.style) && (look.invite.accent === 'gold' || look.invite.accent === 'orange') ? look.invite.accent : null;
  const lead = accent ? look!.invite.lead?.trim() || null : null;
  const titleLines = (shown(values.title, 'Title') || 'Title').split('\n');
  const right = look?.invite.side === 'right' && SIDE_LOOKS.includes(look.style);
  const details = look ? lookDetails(look, postDate) : [];
  return (
    <figure className="sa-sketch-wrap" aria-label="Sketch of the design, with each part numbered">
      <div
        ref={frameRef}
        className={`sa-sketch sa-sketch--${kind}${movable ? ' sa-sketch--movable' : ''}`}
        onPointerDown={movable ? down : undefined} onPointerMove={movable ? move : undefined} onPointerUp={movable ? up : undefined} onPointerCancel={movable ? up : undefined}
        onKeyDown={movable ? key : undefined} tabIndex={movable ? 0 : undefined}
        aria-label={movable ? `Photo ${positionWords(at)}. Drag to move the photo, pinch or scroll to zoom, or use the arrow keys and + and −.` : undefined}
      >
        {photoUrl ? <div className="sa-sketch-img" aria-hidden="true" style={{ backgroundImage: `url(${photoUrl})`, transform: at.zoom ? `translate(${at.x * 100}%, ${at.y * 100}%) scale(${at.zoom})` : at.x || at.y ? `translate(${at.x * 100}%, ${at.y * 100}%)` : undefined }} /> : null}
        {!photoUrl ? <span className="sa-sketch-photo">Your photo</span> : null}
        {movable ? <span className="sa-sketch-drag" aria-hidden="true">{zoomed ? '✥ Drag · pinch or scroll to zoom' : '✥ Pinch or scroll to zoom, then drag'}</span> : null}
        <span className="sa-sketch-logo">FUADIJAN</span>
        {lookName ? <span className="sa-sketch-look">Look: {lookName}</span> : null}
        {kind === 'reel' && parts.includes('onscreen') ? (
          <div className={`${cls('onscreen')} sa-sketch-cards`}>
            {pin('onscreen')}
            <span className="sa-sketch-hint">Over the video, one after another</span>
            {(cards.length ? cards.slice(0, 3) : ['Text over the video']).map((c, i) => <span key={i} className="sa-sketch-card">{c}</span>)}
            {cards.length > 3 ? <span className="sa-sketch-hint">+ {cards.length - 3} more</span> : null}
          </div>
        ) : null}
        <div className={`sa-sketch-text${right ? ' sa-sketch-text--right' : ''}`}>
          <div className={`${cls('label')} sa-sketch-label`}>{pin('label')}{shown(values.label, 'SERIES LABEL') || 'SERIES LABEL'}</div>
          {kind === 'post' ? (
            <>
              <div className={`${cls('title')} sa-sketch-title`}>{pin('title')}{lead ? <span className={`sa-sketch-lead sa-sketch-lead--${accent}`}>{lead}</span> : null}{titleLines.map((l, i) => <span key={i} className={accent && !lead && i === 0 && titleLines.length > 1 ? `sa-sketch-lead sa-sketch-lead--${accent}` : undefined}>{l}</span>)}</div>
              <div className={`${cls('line')} sa-sketch-line`}>{pin('line')}{shown(values.line, 'A line by the agent') || 'Line under the title'}</div>
            </>
          ) : (
            <div className={`${cls('cover')} sa-sketch-title`}>{pin('cover')}{shown(values.cover, 'Cover text') || 'Cover text'}</div>
          )}
          {look?.style === 'invite' ? (
            <div className="sa-sketch-invite">
              <span><b>{inviteDay(look.invite.date) || 'THE DAY IT GOES UP'}</b></span>
              <span><b>{look.invite.message.trim().toUpperCase() || 'FROM'}</b> {look.invite.time.trim() || 'opening hours'}</span>
            </div>
          ) : details.length ? (
            <div className="sa-sketch-invite"><span><b>{details.join(' · ')}</b></span></div>
          ) : null}
          <div className="sa-sketch-footer" title="Set by the series">{footer || 'Footer'}</div>
        </div>
      </div>
      <figcaption className="sa-sketch-post">
        <div className="sa-eyebrow">Posted with it</div>
        <div className={cls('caption')}>{pin('caption')}<span className="sa-sketch-caption">{shown(values.caption, 'The agent writes the caption.') || 'Caption'}</span></div>
        <div className={cls('cta')}>{pin('cta')}<span>{shown(values.cta, 'A call to action by the agent.') || 'Call to action'}</span></div>
        <div className={cls('hashtags')}>{pin('hashtags')}<span className="sa-hashtags">{shown(values.hashtags, 'Hashtags by the agent.') || 'Hashtags'}</span></div>
      </figcaption>
    </figure>
  );
}

/** Every part and its words, numbered as on the sketch: the last look before the design is made. */
export function PartsSummary({ defs, values, onEdit }: { defs: PartDef[]; values: PartValues; onEdit?: (k: PartKey) => void }) {
  return (
    <ol className="sa-parts-summary">
      {defs.map((d, i) => {
        const v = values[d.key];
        return (
          <li key={d.key}>
            <span className="sa-pin" aria-hidden="true">{i + 1}</span>
            <div>
              <div className="sa-part-name">{d.name}</div>
              <div className="sa-part-words">{v?.pick === 'agent' ? <span className="sa-muted">The agent writes it</span> : v?.text.trim() ? v.text : <span className="sa-muted">Empty</span>}</div>
            </div>
            {onEdit ? <Button variant="ghost" size="sm" onClick={() => onEdit(d.key)}>Change</Button> : null}
          </li>
        );
      })}
    </ol>
  );
}

/** A photo the owner has only just chosen, made small enough to send for the preview (a HEIC goes as it is). */
export async function photoForPreview(file: File, maxEdge = 2000): Promise<string> {
  const asDataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error('That photo could not be read.'));
    r.readAsDataURL(blob);
  });
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, maxEdge / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
    if (blob) return asDataUrl(blob);
  } catch {
    // Not drawable here (a HEIC in most browsers): the server decodes it.
  }
  return asDataUrl(file);
}

/** The real preview's images, or why there are none. */
export function PreviewImages({ images, note }: { images: { format: string; dataUrl: string }[]; note: string | null }) {
  const label: Record<string, string> = { feed: 'Feed 4:5', story: 'Story 9:16', 'reel-cover': 'Reel cover 9:16' };
  return (
    <div>
      <div className="sa-images">
        {images.map((im) => (
          <div key={im.format} className="sa-image">
            <a className="sa-image-preview" href={im.dataUrl} target="_blank" rel="noreferrer"><img src={im.dataUrl} alt={`Preview: ${label[im.format] ?? im.format}`} /></a>
            <div className="sa-image-label">{label[im.format] ?? im.format}</div>
          </div>
        ))}
      </div>
      {note ? <div className="sa-note" style={{ marginTop: 8 }}>{note}</div> : null}
    </div>
  );
}
