// Derived building figures, component wear, project costs and schedule checks.

import { polyArea, polyPerimeter, outerOutline, openingArea } from './geometry.js';
import { roomType, medium, energyClass, status as statusOf } from './catalog.js';
import { pvPotential, roofModel } from './roof.js';
import { pvSelection, pvConfig, layoutOpts } from './pv.js';
import { todayISO, parseISO, isISO, diffDays } from './util.js';

export const sortFloors = (floors) => [...floors].sort((a, b) => a.elevation - b.elevation);

export function roomArea(room) {
  if (room.area != null && room.area !== '') return Number(room.area);
  const a = Math.abs(polyArea(room.poly || []));
  return a * (roomType(room.type).factor ?? 1);
}

export function floorStats(floor) {
  const outline = outerOutline(floor.walls || []);
  const gross = outline ? Math.abs(polyArea(outline)) : 0;
  const rooms = floor.rooms || [];
  // basements do not count towards living area (WoFlV)
  const basement = (floor.elevation ?? 0) <= -1.0;
  const living = basement ? 0 : rooms.filter((r) => roomType(r.type).living).reduce((s, r) => s + roomArea(r), 0);
  const usable = rooms.reduce((s, r) => s + roomArea(r), 0);
  const ext = (floor.walls || []).filter((w) => w.ext);
  const windowArea = ext.reduce((s, w) => s + openingArea(w, 'window') + openingArea(w, 'door'), 0);
  const perimeter = outline ? polyPerimeter(outline) : 0;
  const windows = ext.reduce((s, w) => s + (w.openings || []).filter((o) => o.type === 'window').length, 0);
  return { outline, gross, living, usable, windowArea, perimeter, windows, roomCount: rooms.length };
}

export function buildingStats(house, floors) {
  const fl = sortFloors(floors || []);
  const per = fl.map((f) => ({ floor: f, ...floorStats(f) }));
  const ground = house?.model?.groundLevel ?? 0;
  const living = per.reduce((s, p) => s + p.living, 0);
  const usable = per.reduce((s, p) => s + p.usable, 0);
  const gross = per.reduce((s, p) => s + p.gross, 0);
  const windowArea = per.reduce((s, p) => s + p.windowArea, 0);
  const windows = per.reduce((s, p) => s + p.windows, 0);
  let facade = 0;
  for (const p of per) {
    const top = p.floor.elevation + p.floor.height;
    const visible = Math.max(0, top - Math.max(ground, p.floor.elevation));
    facade += p.perimeter * visible;
  }
  const roofs = roofModel(house, fl);
  const roofArea = roofs.reduce((s, r) => s + r.geo.slopes.reduce((a, sl) => a + sl.area, 0), 0);
  const pv = pvPotential(house, fl, layoutOpts(pvConfig(house)));
  const pvGood = pvSelection(house, fl).slopes;
  const volume = per.reduce((s, p) => s + p.gross * p.floor.height, 0);
  return {
    perFloor: per,
    living: house?.livingAreaOverride ?? living,
    livingComputed: living,
    usable,
    gross,
    windowArea,
    windows,
    facadeOpaque: Math.max(0, facade - windowArea),
    facadeGross: facade,
    roofArea,
    roofs,
    pv,
    pvKwp: pvGood.reduce((s, p) => s + p.kwp, 0),
    pvKwh: pvGood.reduce((s, p) => s + p.kwhYear, 0),
    volume,
  };
}

// ---------- components ----------
export function componentWear(c, year = new Date().getFullYear()) {
  if (!c.year) return { age: null, remaining: null, state: 'unbekannt', ratio: null, due: null };
  const age = year - Number(c.year);
  if (!c.life) return { age, remaining: null, state: 'ok', ratio: null, due: null };
  const remaining = Number(c.life) - age;
  const ratio = Math.max(0, Math.min(1.2, age / Number(c.life)));
  const state = remaining <= 0 ? 'faellig' : remaining <= 5 ? 'bald' : 'ok';
  return { age, remaining, state, ratio, due: Number(c.year) + Number(c.life) };
}

// ---------- projects ----------
export const costValue = (k) => (k.actual ?? null) != null ? Number(k.actual) : (k.offer ?? null) != null ? Number(k.offer) : Number(k.estimate) || 0;

export function projectCost(p) {
  const items = p.costs || [];
  const est = items.reduce((s, k) => s + (Number(k.estimate) || 0), 0);
  const offer = items.reduce((s, k) => s + (Number(k.offer) || 0), 0);
  const actual = items.reduce((s, k) => s + (Number(k.actual) || 0), 0);
  const best = items.reduce((s, k) => s + costValue(k), 0);
  const funding = (p.funding || []).filter((f) => f.status !== 'abgelehnt' && f.type !== 'kredit').reduce((s, f) => s + (Number(f.amount) || 0), 0);
  const fundingSecured = (p.funding || []).filter((f) => ['bewilligt', 'ausgezahlt'].includes(f.status) && f.type !== 'kredit').reduce((s, f) => s + (Number(f.amount) || 0), 0);
  return { est, offer, actual, best, funding, fundingSecured, net: best - funding, ownWork: Number(p.ownWork) || 0 };
}

export const isDone = (p) => p.status === 'abgeschlossen';

// How far a project is: tasks and milestones done out of those planned, against how much of the planned
// time (start to end, both days included) has passed. "delta" > 0 means ahead of time, < 0 behind.
export function projectProgress(p, today = todayISO()) {
  const tasks = (p.constraints || []).filter((c) => String(c.text || '').trim());
  const ms = (p.milestones || []).filter((m) => String(m.title || '').trim() || m.date);
  const t = { done: tasks.filter((c) => c.done).length, total: tasks.length };
  const m = { done: ms.filter((x) => x.done).length, total: ms.length };
  const done = t.done + m.done;
  const total = t.total + m.total;
  const finished = isDone(p);
  const work = total ? (done / total) * 100 : finished ? 100 : null;
  let time = null;
  if (isISO(p.start) && isISO(p.end) && p.end >= p.start) {
    const days = diffDays(p.start, p.end) + 1;
    if (today < p.start) time = { state: 'before', pct: 0, days, startsIn: diffDays(today, p.start) };
    else if (today > p.end) time = { state: 'after', pct: 100, days, over: diffDays(p.end, today) };
    else {
      const day = diffDays(p.start, today) + 1;
      time = { state: 'running', pct: (day / days) * 100, days, day, left: diffDays(today, p.end) };
    }
  }
  let verdict = null;
  let delta = null;
  if (finished) verdict = 'done';
  else if (time?.state === 'before') verdict = 'before';
  else if (time && work != null) {
    delta = work - time.pct;
    verdict = time.state === 'after' && work < 100 ? 'late' : delta > 8 ? 'ahead' : delta < -8 ? 'behind' : 'ontrack';
  }
  return { tasks: t, milestones: m, done, total, work, time, delta, verdict };
}
// deactivated projects stay stored but leave plans, budget and deadlines until they are reactivated or deleted
export const isArchived = (p) => !!p?.archived;
export const liveProjects = (projects) => Object.values(projects || {}).filter((p) => !p.archived);
export const isActive = (p) => ['planung', 'angebote', 'beauftragt', 'umsetzung'].includes(p.status);

// ---------- dependencies between projects and milestones ----------
// A reference sits in the dependsOn list of the waiting project (or milestone):
//   "projectId"        starts after the END of that project            (FS: finish → start; all older entries)
//   "projectId:SS"     starts after the START of that project          (SS: start → start)
//   "projectId:FF"     ends after the END of that project              (FF: finish → finish)
//   "projectId#msId"   after that milestone
// Each link is stored once, at the waiting project; the other project shows the counterpart
// ("endet vor Anfang", "beginnt vor Anfang", "endet vor Ende").
export const msRef = (pid, mid) => `${pid}#${mid}`;
export const DEP_KINDS = ['FS', 'SS', 'FF'];
export const depRef = (pid, type = 'FS') => (type === 'FS' ? pid : `${pid}:${type}`);
export function parseRef(ref) {
  let s = String(ref || '');
  let type = 'FS';
  const c = s.lastIndexOf(':');
  if (c > 0 && DEP_KINDS.includes(s.slice(c + 1))) {
    type = s.slice(c + 1);
    s = s.slice(0, c);
  }
  const i = s.indexOf('#');
  return i < 0 ? { pid: s, mid: null, type, base: s } : { pid: s.slice(0, i), mid: s.slice(i + 1), type: 'MS', base: s };
}
// the project (or milestone) a reference points to, without its type: "p-1:SS" -> "p-1"
export const refBase = (ref) => parseRef(ref).base;
export const refPid = (ref) => parseRef(ref).pid;
// date that counts for the waiting side: the other project's start (SS) or end (FS, FF), or the milestone date;
// own: which date of the waiting project is bound ('start', or 'end' for FF)
export function resolveRef(byId, ref) {
  const { pid, mid, type } = parseRef(ref);
  const p = byId[pid];
  if (!p) return null;
  if (!mid)
    return {
      ref, kind: 'project', type, own: type === 'FF' ? 'end' : 'start', project: p, title: p.title,
      date: (type === 'SS' ? p.start : p.end) || null,
      done: type === 'SS' ? isDone(p) || p.status === 'umsetzung' : isDone(p),
    };
  const m = (p.milestones || []).find((x) => x.id === mid);
  if (!m) return null;
  return { ref, kind: 'milestone', type: 'MS', own: 'start', project: p, milestone: m, title: m.title, date: m.date || null, done: !!m.done };
}

// The six ways two projects can hang together, seen from one of them: the waiting side (succ) or the one
// that sets the date (pred). The first four are the ones offered when adding a dependency.
export const DEP_MODES = {
  nachEnde: { label: 'beginnt nach Ende von', short: 'nach Ende', type: 'FS', succ: true },
  nachAnfang: { label: 'beginnt nach Anfang von', short: 'nach Anfang', type: 'SS', succ: true },
  vorAnfang: { label: 'endet vor Anfang von', short: 'vor Anfang', type: 'FS', succ: false },
  vorEnde: { label: 'endet vor Ende von', short: 'vor Ende', type: 'FF', succ: false },
  beginntVorAnfang: { label: 'beginnt vor Anfang von', short: 'beginnt vor Anfang', type: 'SS', succ: false },
  endetNachEnde: { label: 'endet nach Ende von', short: 'endet nach Ende', type: 'FF', succ: true },
};
export const modeOf = (type, succ) => Object.keys(DEP_MODES).find((k) => DEP_MODES[k].type === type && DEP_MODES[k].succ === succ) || 'nachEnde';

// All project-to-project links of p, from p's point of view: its own entries (p waits) and the entries of
// other projects that wait for p. [{ other, mode, type, succ, holder, ref }]
export function projectLinks(p, projects) {
  const list = Array.isArray(projects) ? projects : Object.values(projects || {});
  const byId = Object.fromEntries(list.map((x) => [x.id, x]));
  const out = [];
  for (const ref of p.dependsOn || []) {
    const r = parseRef(ref);
    if (r.mid || !byId[r.pid] || r.pid === p.id) continue;
    out.push({ other: byId[r.pid], type: r.type, succ: true, mode: modeOf(r.type, true), holder: p.id, ref });
  }
  for (const q of list) {
    if (q.id === p.id) continue;
    for (const ref of q.dependsOn || []) {
      const r = parseRef(ref);
      if (r.mid || r.pid !== p.id) continue;
      out.push({ other: q, type: r.type, succ: false, mode: modeOf(r.type, false), holder: q.id, ref });
    }
  }
  return out;
}
export const refLabel = (r) => (r.kind === 'milestone' ? `Meilenstein „${r.title}“ (${r.project.title})` : `„${r.title}“`);
const depsOf = (byId, ref) => {
  const r = resolveRef(byId, ref);
  return ((r ? (r.kind === 'milestone' ? r.milestone.dependsOn : r.project.dependsOn) : null) || []).map(refBase);
};
// all nodes that wait for ref (directly), whatever the kind of link
export function dependentsOf(projects, ref) {
  const out = [];
  const hit = (list) => (list || []).find((r) => refBase(r) === ref);
  for (const p of projects) {
    const h = hit(p.dependsOn);
    if (h) out.push({ kind: 'project', project: p, ref: p.id, title: p.title, type: parseRef(h).type });
    for (const m of p.milestones || []) if (hit(m.dependsOn)) out.push({ kind: 'milestone', project: p, milestone: m, ref: msRef(p.id, m.id), title: m.title });
  }
  return out;
}
const dmy = (iso) => iso.split('-').reverse().join('.');

export function projectIssues(p, all, today = todayISO()) {
  const issues = [];
  const byId = Object.fromEntries(all.map((x) => [x.id, x]));
  for (const ref of p.dependsOn || []) {
    const d = resolveRef(byId, ref);
    const own = d?.own === 'end' ? p.end : p.start;
    if (!d || d.project.archived || !d.date || !own || own >= d.date) continue;
    const what =
      d.kind === 'milestone' ? `Startet vor Meilenstein „${d.title}“ von „${d.project.title}“` : d.type === 'SS' ? `Startet vor dem Anfang von „${d.title}“` : d.type === 'FF' ? `Endet vor dem Ende von „${d.title}“` : `Startet vor Ende von „${d.title}“`;
    if (!d.done) issues.push({ kind: 'dependency', level: 'warn', text: `${what} (${dmy(d.date)})`, depId: ref });
    else if (d.kind === 'project' && d.type === 'FS') issues.push({ kind: 'dependency', level: 'info', text: `Überschneidet sich mit „${d.title}“`, depId: ref });
  }
  // the counterpart: projects that wait for p and would start (or end) too early because of p's dates
  for (const q of all) {
    if (q.id === p.id || q.archived || p.archived) continue;
    for (const ref of q.dependsOn || []) {
      const r = parseRef(ref);
      if (r.mid || r.pid !== p.id) continue;
      const mine = r.type === 'SS' ? p.start : p.end;
      const theirs = r.type === 'FF' ? q.end : q.start;
      if (!mine || !theirs || theirs >= mine || isDone(p)) continue;
      const text = r.type === 'SS' ? `Beginnt nach dem Anfang von „${q.title}“ – soll vorher beginnen` : r.type === 'FF' ? `Endet nach dem Ende von „${q.title}“ – soll vorher fertig sein` : `Endet nach dem Anfang von „${q.title}“ – soll vorher fertig sein`;
      issues.push({ kind: 'dependency', level: 'info', text, depId: q.id, counterpart: true });
    }
  }
  for (const m of p.milestones || []) {
    for (const ref of m.dependsOn || []) {
      const d = resolveRef(byId, ref);
      if (!d || d.project.archived || !d.date || !m.date || m.date >= d.date || d.done || m.done) continue;
      issues.push({ kind: 'dependency', level: 'warn', text: `Meilenstein „${m.title}“ liegt vor ${d.kind === 'milestone' ? `Meilenstein „${d.title}“${d.project.id !== p.id ? ` von „${d.project.title}“` : ''}` : `dem Ende von „${d.title}“`} (${dmy(d.date)})`, depId: ref, msId: m.id });
    }
  }
  if (p.end && p.end < today && !isDone(p) && p.status !== 'pausiert') issues.push({ kind: 'overdue', level: 'warn', text: 'Endtermin überschritten' });
  if (p.start && p.end && p.end < p.start) issues.push({ kind: 'dates', level: 'warn', text: 'Ende liegt vor dem Start' });
  for (const f of p.funding || []) {
    if (f.deadline && f.deadline < today && ['pruefen', 'geplant'].includes(f.status))
      issues.push({ kind: 'funding', level: 'warn', text: `Frist „${f.program || 'Förderung'}“ verpasst?` });
    if (['pruefen', 'geplant'].includes(f.status) && ['beauftragt', 'umsetzung', 'abgeschlossen'].includes(p.status) && f.type !== 'steuer' && f.type !== 'verguetung')
      issues.push({ kind: 'funding', level: 'warn', text: `„${f.program || 'Förderung'}“ nicht beantragt, aber Projekt schon beauftragt` });
  }
  return issues;
}

// Would letting `ref` wait for `depRef` create a cycle? (refs are project ids or milestone refs)
export function createsCycle(projects, ref, depRef) {
  const byId = Object.fromEntries(projects.map((x) => [x.id, x]));
  const seen = new Set();
  const stack = [depRef];
  while (stack.length) {
    const cur = stack.pop();
    if (cur === ref) return true;
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const d of depsOf(byId, cur)) stack.push(d);
  }
  return false;
}

export function deadlines(projects, today = todayISO()) {
  const out = [];
  for (const p of projects) {
    if (isDone(p)) continue;
    for (const f of p.funding || [])
      if (f.deadline && ['pruefen', 'geplant'].includes(f.status) && f.deadline >= today)
        out.push({ date: f.deadline, label: `Antrag ${f.program || 'Förderung'}`, project: p, kind: 'funding' });
    for (const m of p.milestones || []) if (m.date && !m.done && m.date >= today) out.push({ date: m.date, label: m.title, project: p, kind: 'milestone' });
    for (const c of p.constraints || []) if (c.due && !c.done && c.due >= today) out.push({ date: c.due, label: c.text, project: p, kind: 'todo' });
    if (p.start && p.start >= today && statusOf(p.status).step < 4) out.push({ date: p.start, label: `Start ${p.title}`, project: p, kind: 'start' });
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : 1));
}

export function portfolio(projects, today = todayISO()) {
  const list = projects || [];
  const active = list.filter(isActive);
  const running = list.filter((p) => p.status === 'umsetzung');
  const overdue = list.filter((p) => p.end && p.end < today && !isDone(p) && p.status !== 'pausiert');
  let budget = 0,
    funding = 0,
    secured = 0,
    spent = 0;
  for (const p of list) {
    const c = projectCost(p);
    budget += c.best;
    funding += c.funding;
    secured += c.fundingSecured;
    spent += c.actual;
  }
  const done = list.filter(isDone).length;
  return { total: list.length, active, running, overdue, budget, funding, secured, spent, done, next: deadlines(list, today) };
}

// ---------- consumption ----------
export function toKwh(r) {
  const m = medium(r.medium);
  if (m.kwh) return Number(r.amount) * m.kwh;
  if (m.unit === 'kWh') return Number(r.amount);
  return null;
}

export function consumptionByYear(readings) {
  const years = {};
  for (const r of readings || []) {
    const y = (r.to || r.from || '').slice(0, 4);
    if (!y) continue;
    years[y] ||= {};
    const e = (years[y][r.medium] ||= { amount: 0, cost: 0, kwh: 0 });
    e.amount += Number(r.amount) || 0;
    e.cost += Number(r.cost) || 0;
    const k = toKwh(r);
    if (k != null) e.kwh += k;
  }
  return years;
}

export function heatingIndex(readings, livingArea) {
  const years = consumptionByYear(readings);
  const ys = Object.keys(years).sort();
  const rows = ys.map((y) => {
    let heat = 0;
    for (const [k, v] of Object.entries(years[y])) if (medium(k).heat) heat += v.kwh;
    const cost = Object.values(years[y]).reduce((s, v) => s + v.cost, 0);
    return { year: y, heat, cost, perM2: livingArea ? heat / livingArea : null };
  });
  const last = [...rows].reverse().find((r) => r.heat > 0);
  return { rows, last, cls: last?.perM2 ? energyClass(last.perM2) : null };
}

export function daysUntil(iso, today = todayISO()) {
  if (!iso) return null;
  return Math.round((parseISO(iso) - parseISO(today)) / 864e5);
}
