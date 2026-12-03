// The schedule (Zeitplan) as a printable bar chart, as PDF pages or images: chosen projects in a chosen period,
// a calendar strip (years, months or quarters), one bar per project coloured by its state, milestones as labelled
// diamonds, dependency arrows, today's line and a legend. Drawn with the canvas API of pdf.js (also drawimg.js).
import { buildDrawingPdf, textWidth, PAPER } from './pdf.js';
import { isDone, resolveRef } from './metrics.js';
import { status as statusOf } from './catalog.js';
import { addDays, diffDays, parseISO, toISO, todayISO, fmtDate, isISO, MONTHS } from './util.js';

const INK = '#2b2f38';
const MUTED = '#6b7180';
const LINE = '#d5d8de';
const MS = '#6f5bd6';
const TODAY = '#d9453b';
// bar colours by state, like the on-screen schedule
export const GANTT_TONES = {
  active: { name: 'In Umsetzung', fill: '#17936a', stroke: '#17936a', text: '#ffffff' },
  booked: { name: 'Beauftragt', fill: '#e5edfc', stroke: '#3b6fd6', text: '#2a55ad' },
  plan: { name: 'Geplant', fill: '#f2f3f6', stroke: '#9aa0aa', text: INK, dash: [2, 1.5] },
  late: { name: 'Im Verzug', fill: '#fcecdc', stroke: '#e1761f', text: '#a9530e' },
  done: { name: 'Abgeschlossen', fill: '#e2f3eb', stroke: '#17936a', text: '#0d6a4b' },
};
export function ganttTone(p, today = todayISO()) {
  if (isDone(p)) return 'done';
  if (p.end && p.end < today && p.status !== 'pausiert') return 'late';
  if (p.status === 'umsetzung') return 'active';
  if (p.status === 'beauftragt') return 'booked';
  return 'plan';
}

const dm = (iso) => {
  const d = parseISO(iso);
  return d ? `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.` : '';
};
const firstOfMonth = (iso) => iso.slice(0, 8) + '01';
const nextMonth = (iso) => {
  const d = parseISO(firstOfMonth(iso));
  d.setMonth(d.getMonth() + 1);
  return toISO(d);
};
// cut a text to a width, ending in "…"
function fit(s, size, w, bold = false) {
  let t = String(s || '');
  if (textWidth(t, size, bold) <= w) return t;
  while (t.length > 1 && textWidth(t + '…', size, bold) > w) t = t.slice(0, -1);
  return t.length > 1 ? t.trimEnd() + '…' : '';
}

// the period that covers the projects (and their milestones), whole months
export function ganttSpan(projects) {
  const dates = projects.flatMap((p) => [p.start, p.end, ...(p.milestones || []).map((m) => m.date)]).filter(isISO).sort();
  if (!dates.length) {
    const t = todayISO();
    return { from: firstOfMonth(t), to: addDays(nextMonth(addDays(nextMonth(t), 300)), -1) };
  }
  return { from: firstOfMonth(dates[0]), to: addDays(nextMonth(dates[dates.length - 1]), -1) };
}

// Order of the rows: by start date, or the order dragged into place in the schedule (house.ganttOrder,
// active while house.ganttSort is 'manual'); projects not in that list follow at the end, by start.
const byStart = (a, b) => ((a.start || '9') < (b.start || '9') ? -1 : (a.start || '9') > (b.start || '9') ? 1 : String(a.title).localeCompare(String(b.title), 'de'));
export function ganttSort(list, house) {
  const order = house?.ganttSort === 'manual' && Array.isArray(house.ganttOrder) ? house.ganttOrder : null;
  if (!order) return [...list].sort(byStart);
  const idx = new Map(order.map((id, i) => [id, i]));
  return [...list].sort((a, b) => {
    const ia = idx.has(a.id) ? idx.get(a.id) : Infinity,
      ib = idx.has(b.id) ? idx.get(b.id) : Infinity;
    return ia !== ib ? ia - ib : byStart(a, b);
  });
}

// projects that show in the period: their bar or one of their milestones lies in it
const inPeriod = (p, from, to, withMs) => (p.start && p.end && p.start <= to && p.end >= from) || (withMs && (p.milestones || []).some((m) => isISO(m.date) && m.date >= from && m.date <= to));

// -> { pages: [draw(g)], rows, outside } for the chosen projects and period
export function ganttPages(data, { projectIds, from, to, milestones = true, deps = true, paper = 'A4', today = todayISO() } = {}) {
  const [W, H] = PAPER[paper] || PAPER.A4;
  const big = paper === 'A3';
  const all = Object.values(data.projects || {});
  const chosen = all.filter((p) => !projectIds || projectIds.includes(p.id));
  // same order as on screen
  const shown = ganttSort(chosen.filter((p) => inPeriod(p, from, to, milestones)), data.house);
  const outside = chosen.length - shown.length;
  const M = 26;
  const headH = 44;
  const nameW = big ? 250 : 190;
  const x0 = M + nameW;
  const x1 = W - M;
  const scaleTop = M + headH;
  const scaleH = 26;
  const top = scaleTop + scaleH;
  const legendH = 26;
  const room = H - M - 14 - legendH - top;
  const baseRowH = (milestones ? 34 : 22) * (big ? 1.15 : 1);
  const perPage = Math.max(1, Math.floor(room / baseRowH));
  // few projects: taller rows (up to 1.8×), so the chart fills the page instead of its top quarter
  const rowH = shown.length && shown.length < perPage ? Math.min(baseRowH * 1.8, room / shown.length) : baseRowH;
  const days = Math.max(1, diffDays(from, to) + 1);
  const k = (x1 - x0) / days;
  const X = (iso) => x0 + diffDays(from, iso) * k;
  const chunks = [];
  for (let i = 0; i < Math.max(1, shown.length); i += perPage) chunks.push(shown.slice(i, i + perPage));
  const house = data.house || {};
  const title = `Zeitplan${house.name ? ` · ${house.name}` : ''}`;
  const fs = big ? 9 : 8;

  const pages = chunks.map((rows, ci) => (g) => {
    // header
    g.text(M, M + 14, title, { size: 15, bold: true, color: INK });
    g.text(M, M + 29, `Zeitraum ${fmtDate(from)} – ${fmtDate(to)} · ${shown.length} Projekt${shown.length === 1 ? '' : 'e'}${chunks.length > 1 ? ` (Seite ${ci + 1}/${chunks.length})` : ''}`, { size: 8.5, color: MUTED });
    g.text(W - M, M + 14, `Stand ${fmtDate(today)}`, { size: 9, bold: true, color: INK, anchor: 'end' });
    g.text(W - M, M + 29, `${paper} quer${milestones ? ' · mit Meilensteinen' : ''}`, { size: 8.5, color: MUTED, anchor: 'end' });
    g.line(M, M + headH - 8, W - M, M + headH - 8, { stroke: '#c9ccd3', w: 0.6 });

    // calendar strip: years on top, then months (or quarters when months get too narrow)
    const monthW = 30.4 * k;
    const unit = monthW >= 16 ? 'month' : 'quarter';
    g.text(M, scaleTop + 18, 'Projekt', { size: 7.5, bold: true, color: MUTED });
    const yBot = top + rows.length * rowH;
    g.clip(x0, scaleTop, x1 - x0, yBot - scaleTop + 1);
    for (let m = firstOfMonth(from); m <= to; m = nextMonth(m)) {
      const d = parseISO(m);
      const xs = Math.max(x0, X(m));
      const xe = Math.min(x1, X(nextMonth(m)));
      const mon = d.getMonth();
      const isYear = mon === 0;
      const isQuarter = mon % 3 === 0;
      // grid line through the rows
      if (X(m) > x0 + 0.5) g.line(X(m), scaleTop + (isYear ? 0 : 12), X(m), yBot, { stroke: isYear ? '#b7bcc6' : unit === 'month' || isQuarter ? '#e3e5ea' : '#f0f1f4', w: isYear ? 0.6 : 0.4 });
      if (isYear || m === firstOfMonth(from)) g.text(xs + 3, scaleTop + 9, String(d.getFullYear()), { size: 7.5, bold: true, color: INK });
      if (unit === 'month') {
        const lbl = monthW >= 26 ? MONTHS[mon] : MONTHS[mon][0];
        if (xe - xs > textWidth(lbl, 7) + 2) g.text((xs + xe) / 2, scaleTop + 21, lbl, { size: 7, color: MUTED, anchor: 'middle' });
      } else if (isQuarter || m === firstOfMonth(from)) {
        // the quarter this month belongs to ends three months after its first month
        const qFirst = `${m.slice(0, 5)}${String(Math.floor(mon / 3) * 3 + 1).padStart(2, '0')}-01`;
        const qEnd = Math.min(x1, X(nextMonth(nextMonth(nextMonth(qFirst)))));
        const lbl = `Q${Math.floor(mon / 3) + 1}`;
        if (qEnd - xs > textWidth(lbl, 7) + 2) g.text((xs + qEnd) / 2, scaleTop + 21, lbl, { size: 7, color: MUTED, anchor: 'middle' });
      }
    }
    g.unclip();
    g.line(M, top, x1, top, { stroke: '#9aa0aa', w: 0.6 });

    // rows
    const rowY = new Map();
    rows.forEach((p, i) => {
      const y = top + i * rowH;
      rowY.set(p.id, y);
      if (i % 2) g.rect(M, y, x1 - M, rowH, { fill: '#f7f8fa' });
      g.line(M, y + rowH, x1, y + rowH, { stroke: '#eceef2', w: 0.4 });
      const t = ganttTone(p, today);
      const nameY = milestones ? y + rowH / 2 - 1 : y + rowH / 2 + 1;
      g.text(M + 2, nameY, fit(p.title, fs, nameW - 12, true), { size: fs, bold: true, color: INK });
      const sub = `${statusOf(p.status).name}${p.start && p.end ? ` · ${dm(p.start)}–${dm(p.end)}${p.end.slice(0, 4)}` : ' · ohne Termin'}`;
      g.text(M + 2, nameY + fs + 1, fit(sub, fs - 1.5, nameW - 12), { size: fs - 1.5, color: GANTT_TONES[t].text === '#ffffff' ? '#17936a' : MUTED });
    });
    g.line(x0, scaleTop, x0, yBot, { stroke: '#9aa0aa', w: 0.6 });

    // bars and milestones, cut off at the edges of the period
    g.clip(x0, top, x1 - x0, yBot - top);
    const barH = big ? 11 : 10;
    const barTop = (y) => (milestones ? y + rowH / 2 - barH / 2 + 2 : y + (rowH - barH) / 2);
    const barPos = new Map();
    for (const p of rows) {
      const y = rowY.get(p.id);
      if (!(p.start && p.end)) continue;
      const tn = GANTT_TONES[ganttTone(p, today)];
      const bx = X(p.start),
        bw = Math.max(1.5, (diffDays(p.start, p.end) + 1) * k);
      const by = barTop(y);
      g.rect(bx, by, bw, barH, { fill: tn.fill, stroke: tn.stroke, w: 0.7, dash: tn.dash });
      barPos.set(p.id, { x: bx, w: bw, y: by + barH / 2 });
      // dates inside the bar when there is room
      const vis0 = Math.max(bx, x0),
        vis1 = Math.min(bx + bw, x1);
      const lbl = `${dm(p.start)} – ${dm(p.end)}`;
      if (vis1 - vis0 > textWidth(lbl, 6.4) + 8) g.text((vis0 + vis1) / 2, by + barH / 2 + 2.2, lbl, { size: 6.4, color: tn.text, anchor: 'middle' });
    }
    if (milestones) {
      for (const p of rows) {
        const y = rowY.get(p.id);
        const by = barTop(y);
        const lanes = [[], []]; // above and below the bar: occupied [x0, x1]
        const list = (p.milestones || []).filter((m) => isISO(m.date) && m.date >= from && m.date <= to).sort((a, b) => (a.date < b.date ? -1 : 1));
        list.forEach((m, i) => {
          const mx = X(m.date) + k / 2;
          const r = big ? 3.6 : 3.2;
          const cy = by + barH / 2;
          g.path([[mx, cy - r], [mx + r, cy], [mx, cy + r], [mx - r, cy]], { close: true, fill: m.done ? '#ffffff' : MS, stroke: MS, w: 0.8 });
          // label: above or below the bar; if the spot is taken, moved right behind the label in the way (up to
          // 90 pt – the date in the label tells which diamond it belongs to); otherwise left out
          const size = big ? 6.6 : 6;
          const full = `${m.title} · ${dm(m.date)}`;
          const color = m.done ? MUTED : '#4b3aa8';
          const lx = mx - 2;
          let best = null;
          for (let li = 0; li < 2; li++) {
            let start = lx;
            for (let guard = 0; guard < 8; guard++) {
              const txt = start + textWidth(full, size) > x1 - 2 ? fit(full, size, x1 - 2 - start) : full;
              const tw = textWidth(txt, size);
              const hit = lanes[li].filter(([a, b]) => start < b + 3 && start + tw > a - 3);
              if (!hit.length) {
                if (txt && (!best || start - lx < best.shift)) best = { li, start, txt, shift: start - lx };
                break;
              }
              start = Math.max(...hit.map(([, b]) => b)) + 4;
              if (start - lx > 90) break;
            }
          }
          if (best) {
            const ly = best.li === 0 ? by - 2.5 : by + barH + size + 1.5;
            g.text(best.start, ly, best.txt, { size, color });
            lanes[best.li].push([best.start, best.start + textWidth(best.txt, size)]);
          }
        });
      }
    }
    // dependency arrows between projects on this page
    let arrowsDrawn = 0;
    if (deps) {
      const byId = Object.fromEntries(all.map((x) => [x.id, x]));
      for (const p of rows) {
        for (const ref of p.dependsOn || []) {
          const d = resolveRef(byId, ref);
          if (!d || d.kind !== 'project' || !barPos.has(d.project.id) || !barPos.has(p.id)) continue;
          const a = barPos.get(d.project.id),
            b = barPos.get(p.id);
          const sx = d.type === 'SS' ? a.x : a.x + a.w;
          const tx = d.own === 'end' ? b.x + b.w : b.x;
          const sy = a.y,
            ty = b.y;
          const down = ty > sy ? 1 : -1;
          const bad = (d.type === 'SS' ? d.project.start : d.project.end) > (d.own === 'end' ? p.end : p.start);
          const col = bad ? '#e1761f' : '#8a90a3';
          const mid = tx >= sx + 8 ? Math.min(sx + 6, tx - 4) : sx + 6;
          const ey = ty - down * (barH / 2 + 0.5);
          const pts = tx >= sx + 8 ? [[sx, sy], [mid, sy], [mid, ty], [tx - 2, ty]] : [[sx, sy], [mid, sy], [mid, ey + down * -3], [tx, ey + down * -3], [tx, ey]];
          g.path(pts, { stroke: col, w: 0.6, dash: bad ? [2, 1.5] : null });
          arrowsDrawn++;
          // arrow head at the end point
          const [ex, eY] = pts[pts.length - 1];
          const [px, py] = pts[pts.length - 2];
          const ang = Math.atan2(eY - py, ex - px);
          const hl = 3.2;
          g.path([[ex, eY], [ex - hl * Math.cos(ang - 0.45), eY - hl * Math.sin(ang - 0.45)], [ex - hl * Math.cos(ang + 0.45), eY - hl * Math.sin(ang + 0.45)]], { close: true, fill: col });
        }
      }
    }
    // today
    if (today >= from && today <= to) {
      const tx = X(today) + k / 2;
      g.line(tx, top, tx, yBot, { stroke: TODAY, w: 0.9 });
    }
    g.unclip();
    if (today >= from && today <= to) {
      const tx = X(today) + k / 2;
      g.line(tx, scaleTop + 12, tx, top, { stroke: TODAY, w: 0.9 });
      const w = textWidth('Heute', 6.5, true) + 4;
      g.rect(tx + 1.5, scaleTop + 1, w, 9, { fill: '#ffffff' });
      g.text(tx + 3.5, scaleTop + 8, 'Heute', { size: 6.5, bold: true, color: TODAY });
    }
    if (!rows.length) g.text((x0 + x1) / 2, top + 30, 'Im gewählten Zeitraum liegen keine der gewählten Projekte.', { size: 9, color: MUTED, anchor: 'middle' });

    // legend
    let lx = M;
    const ly = H - M - legendH + 8;
    for (const key of ['active', 'booked', 'plan', 'late', 'done']) {
      const tn = GANTT_TONES[key];
      g.rect(lx, ly - 6, 14, 7, { fill: tn.fill, stroke: tn.stroke, w: 0.7, dash: tn.dash });
      lx += 18 + g.text(lx + 18, ly, tn.name, { size: 7, color: INK }) + 12;
    }
    if (milestones) {
      g.path([[lx + 4, ly - 6.5], [lx + 7.5, ly - 3], [lx + 4, ly + 0.5], [lx + 0.5, ly - 3]], { close: true, fill: MS, stroke: MS, w: 0.8 });
      lx += 12 + g.text(lx + 12, ly, 'Meilenstein (hohl = erledigt)', { size: 7, color: INK }) + 12;
    }
    if (deps && arrowsDrawn) {
      g.line(lx, ly - 3, lx + 12, ly - 3, { stroke: '#8a90a3', w: 0.6 });
      g.path([[lx + 14, ly - 3], [lx + 10.5, ly - 5], [lx + 10.5, ly - 1]], { close: true, fill: '#8a90a3' });
      lx += 18 + g.text(lx + 18, ly, 'Abhängigkeit (orange gestrichelt = Termin passt nicht)', { size: 7, color: INK }) + 12;
    }
    if (today >= from && today <= to) {
      g.line(lx + 4, ly - 7, lx + 4, ly + 1, { stroke: TODAY, w: 0.9 });
      g.text(lx + 9, ly, 'Heute', { size: 7, color: INK });
    }
    g.text(M, H - 16, 'Erstellt mit der Hausakte', { size: 6.5, color: '#9aa0aa' });
  });
  return { pages, rows: shown.length, outside, pageCount: pages.length };
}

export function ganttPdf(data, opts) {
  const { pages } = ganttPages(data, opts);
  return buildDrawingPdf(pages, { title: 'Zeitplan', paper: opts.paper || 'A4', footer: `Zeitplan · ${data.house?.name || 'Hausakte'}` });
}
