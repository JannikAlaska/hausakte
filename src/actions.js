// Mutations shared by several views (and by the AI assistant's tools).
import { putDoc, updateDoc, getState, deleteDoc } from './store.js';
import { uid, todayISO, addDays, parseISO, toISO, diffDays, isISO, fmtDate } from './util.js';
import { projectKind, PROJECT_KINDS, CONSTRAINT_KINDS, FUNDING_TYPES } from './catalog.js';
import { resolveRef, parseRef, depRef, DEP_MODES, createsCycle } from './metrics.js';
import { matchContact } from './contacts.js';
import { recordDecision } from './decisions.js';

export function nextMonday(iso, minDays = 0) {
  const d = parseISO(addDays(iso, minDays));
  while (d.getDay() !== 1) d.setDate(d.getDate() + 1);
  return toISO(d);
}

export function createProject(preset = {}) {
  const id = uid('p-');
  const start = preset.start || nextMonday(todayISO(), 28);
  const kind = PROJECT_KINDS.some((k) => k.key === preset.kind) ? preset.kind : 'sonstiges';
  const doc = {
    id,
    title: preset.title || projectKind(kind).name,
    kind,
    status: preset.status || 'idee',
    priority: preset.priority || 2,
    start,
    end: preset.end || addDays(start, 18),
    dependsOn: preset.dependsOn || [],
    milestones: preset.milestones || [],
    constraints: preset.constraints || [],
    costs: preset.costs || [],
    funding: preset.funding || [],
    components: preset.components || [],
    notes: preset.notes || '',
    hints: preset.hints || '',
    ai: {},
    createdAt: Date.now(),
  };
  putDoc('projects', id, doc, 50);
  return id;
}

export const patchProject = (id, fn) => updateDoc('projects', id, fn);

// removes references matching `drop` (project dependencies and milestone dependencies) from all projects
function dropRefs(drop, exceptId) {
  for (const p of Object.values(getState().projects)) {
    if (p.id === exceptId) continue;
    const hit = (p.dependsOn || []).some(drop) || (p.milestones || []).some((m) => (m.dependsOn || []).some(drop));
    if (hit)
      updateDoc('projects', p.id, (x) => ({
        ...x,
        dependsOn: (x.dependsOn || []).filter((r) => !drop(r)),
        milestones: (x.milestones || []).map((m) => (m.dependsOn?.some(drop) ? { ...m, dependsOn: m.dependsOn.filter((r) => !drop(r)) } : m)),
      }), 50);
  }
}

export const archiveProject = (id, on = true) => patchProject(id, (p) => ({ ...p, archived: on, archivedAt: on ? Date.now() : null }));

// only deactivated projects can be deleted
export function deleteProject(id) {
  const s = getState();
  if (!s.projects[id]?.archived) return false;
  dropRefs((r) => parseRef(r).pid === id, id);
  for (const d of Object.values(s.documents)) if (d.projectId === id) updateDoc('documents', d.id, (x) => ({ ...x, projectId: null }), 50);
  deleteDoc('projects', id);
}

export function addFunding(projectId, f) {
  const entry = {
    id: uid('g'),
    program: f.program || f.name || 'Förderung',
    provider: f.provider || '',
    type: FUNDING_TYPES.some((t) => t.key === f.type) ? f.type : 'zuschuss',
    rate: f.rate ?? null,
    amount: f.amount ?? null,
    deadline: f.deadline || f.applyBy || null,
    status: f.status || 'pruefen',
    notes: f.notes || [f.timing, f.combinable, ...(f.conditions || [])].filter(Boolean).join(' · '),
    url: f.url || null,
    source: f.source || 'manuell',
  };
  patchProject(projectId, (p) => ({ ...p, funding: [...(p.funding || []), entry] }));
  return entry.id;
}

export function addCost(projectId, c) {
  const entry = { id: uid('k'), label: c.label || 'Position', estimate: c.estimate ?? null, offer: c.offer ?? null, actual: c.actual ?? null, vendor: c.vendor || '', note: c.note || '', contactId: c.contactId || (c.vendor ? matchContact(c.vendor) : null) };
  patchProject(projectId, (p) => ({ ...p, costs: [...(p.costs || []), entry] }));
}

export function addConstraint(projectId, text, kind = 'organisatorisch', extra = {}) {
  const k = CONSTRAINT_KINDS.some((x) => x.key === kind) ? kind : 'organisatorisch';
  const entry = { id: uid('b'), text, kind: k, done: false };
  if (isISO(extra.due)) entry.due = extra.due;
  if (extra.who) entry.who = String(extra.who).slice(0, 120);
  patchProject(projectId, (p) => ({ ...p, constraints: [...(p.constraints || []), entry] }));
  return entry.id;
}

export function addMilestone(projectId, title, date, dependsOn = []) {
  const id = uid('m');
  patchProject(projectId, (p) => ({ ...p, milestones: [...(p.milestones || []), { id, title, date: date || null, done: false, dependsOn }] }));
  return id;
}

export function deleteMilestone(projectId, mid) {
  const ref = `${projectId}#${mid}`;
  patchProject(projectId, (p) => ({
    ...p,
    dependsOn: (p.dependsOn || []).filter((r) => r !== ref),
    milestones: (p.milestones || []).filter((m) => m.id !== mid).map((m) => (m.dependsOn?.includes(ref) ? { ...m, dependsOn: m.dependsOn.filter((r) => r !== ref) } : m)),
  }));
  dropRefs((r) => r === ref, projectId);
}

// Moves a milestone to the day after its latest dependency.
export function alignMilestone(projectId, mid) {
  const s = getState();
  const m = (s.projects[projectId]?.milestones || []).find((x) => x.id === mid);
  const dates = (m?.dependsOn || []).map((r) => resolveRef(s.projects, r)?.date).filter(Boolean).sort();
  if (!dates.length) return false;
  const date = addDays(dates[dates.length - 1], 1);
  patchProject(projectId, (p) => ({ ...p, milestones: p.milestones.map((x) => (x.id === mid ? { ...x, date } : x)) }));
  return true;
}

// Shifts a project so it fits all the links it waits for, keeping its duration: after the end of a
// predecessor (FS, next Monday), not before its start (SS), and ending not before its end (FF).
export function alignToDependencies(id) {
  const s = getState();
  const p = s.projects[id];
  if (!p) return false;
  const dur = p.start && p.end ? diffDays(p.start, p.end) : 14;
  const starts = (p.dependsOn || [])
    .map((r) => {
      const d = resolveRef(s.projects, r);
      if (!d?.date) return null;
      if (d.type === 'SS') return d.date;
      if (d.type === 'FF') return addDays(d.date, -dur);
      return nextMonday(d.date, 1);
    })
    .filter(Boolean)
    .sort();
  if (!starts.length) return false;
  const start = starts[starts.length - 1];
  patchProject(id, (x) => ({ ...x, start, end: addDays(start, dur) }));
  return true;
}

// ---------- links between two projects (dependencies with a kind) ----------
// mode: a key of DEP_MODES seen from project `id` ("nachEnde", "vorAnfang" …). The link is stored at the
// waiting project; any earlier link between the two (either direction) is replaced. -> true, or an error text
export function setProjectLink(id, otherId, mode) {
  const s = getState();
  const m = DEP_MODES[mode];
  if (!m || !s.projects[id] || !s.projects[otherId] || id === otherId) return 'Unbekanntes Projekt';
  const [holder, target] = m.succ ? [id, otherId] : [otherId, id];
  // without the link being replaced, the new one must not close a loop
  const rest = Object.values(s.projects).map((p) => (p.id === id || p.id === otherId ? { ...p, dependsOn: (p.dependsOn || []).filter((r) => ![id, otherId].includes(parseRef(r).pid) || parseRef(r).mid) } : p));
  if (createsCycle(rest, holder, target)) return 'Das würde eine Schleife erzeugen – das andere Projekt wartet schon (indirekt) auf dieses.';
  removeProjectLink(id, otherId);
  patchProject(holder, (x) => ({ ...x, dependsOn: [...(x.dependsOn || []), depRef(target, m.type)] }));
  return true;
}
// removes every project-to-project link between the two (milestone links stay)
export function removeProjectLink(id, otherId) {
  const s = getState();
  for (const [a, b] of [[id, otherId], [otherId, id]]) {
    const p = s.projects[a];
    if (p && (p.dependsOn || []).some((r) => !parseRef(r).mid && parseRef(r).pid === b))
      patchProject(a, (x) => ({ ...x, dependsOn: (x.dependsOn || []).filter((r) => parseRef(r).mid || parseRef(r).pid !== b) }));
  }
}

export function createComponent(preset = {}) {
  const id = uid('c-');
  putDoc('components', id, {
    id, gewerk: preset.gewerk || 'rohbau', name: preset.name || 'Neues Bauteil', material: preset.material || '', year: preset.year ?? null,
    life: preset.life ?? null, condition: preset.condition ?? null, maker: preset.maker || '', model: preset.model || '', qty: preset.qty ?? null, unit: preset.unit || '',
    uValue: preset.uValue ?? null, floorId: preset.floorId || null, roomId: preset.roomId || null, notes: preset.notes || '', photo: preset.photo || null,
  }, 50);
  return id;
}

export function addReading(r) {
  const id = uid('v-');
  putDoc('readings', id, { id, medium: r.medium || 'strom', from: r.from, to: r.to, amount: r.amount ?? null, cost: r.cost ?? null, note: r.note || '' }, 50);
  return id;
}

// AI result of a spoken meeting note -> fields of the meeting plus the appointments (milestones) and to-dos
// it derives; both point back to the meeting via meetingId.
// r: { title, isMeeting, meetingType, date, time, participants, contactIds, summary, points, decisions, openQuestions, appointments, todos, costs }
function meetingFromAi(id, r, date) {
  const iso = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  const txt = (v, n = 300) => String(v ?? '').trim().slice(0, n);
  const list = (v, n = 20) => (Array.isArray(v) ? v.map((x) => txt(x, 400)).filter(Boolean).slice(0, n) : []);
  const milestones = (Array.isArray(r.appointments) ? r.appointments : [])
    .filter((a) => a && txt(a.title))
    .slice(0, 12)
    .map((a) => ({ id: uid('m'), title: txt(a.title, 160), date: iso(a.date), time: /^\d{1,2}:\d{2}$/.test(a.time || '') ? a.time.padStart(5, '0') : null, note: txt(a.note, 300), done: false, dependsOn: [], meetingId: id }));
  const kinds = CONSTRAINT_KINDS.map((k) => k.key);
  // contacts: ids named by the AI if they exist, otherwise found by name
  const known = getState().contacts || {};
  const cidOf = (cid, text) => (cid && known[cid] ? cid : text ? matchContact(text) : null);
  const contactIds = [...new Set([...(Array.isArray(r.contactIds) ? r.contactIds : []).filter((x) => known[x]), ...(Array.isArray(r.participants) ? r.participants : []).map((x) => matchContact(x)).filter(Boolean)])];
  const todos = (Array.isArray(r.todos) ? r.todos : [])
    .filter((t) => t && txt(t.text))
    .slice(0, 20)
    .map((t) => ({ id: uid('b'), text: txt(t.text, 240), kind: kinds.includes(t.kind) ? t.kind : 'organisatorisch', done: false, due: iso(t.due), who: txt(t.who, 60), contactId: /^ich$/i.test(String(t.who || '').trim()) ? null : cidOf(t.contactId, t.who), meetingId: id }));
  const fields = {
    date: iso(r.date) || iso(date) || todayISO(),
    time: /^\d{1,2}:\d{2}$/.test(r.time || '') ? r.time.padStart(5, '0') : null,
    title: txt(r.title, 140) || 'Besprechung',
    isMeeting: r.isMeeting !== false,
    meetingType: txt(r.meetingType, 160),
    participants: list(r.participants, 10),
    contactIds,
    summary: txt(r.summary, 2000),
    points: list(r.points),
    decisions: list(r.decisions),
    openQuestions: list(r.openQuestions),
    costs: (Array.isArray(r.costs) ? r.costs : []).filter((c) => c && txt(c.label) && Number(c.amount) > 0).slice(0, 10).map((c) => ({ label: txt(c.label, 120), amount: Math.round(Number(c.amount)) })),
  };
  return { fields, milestones, todos };
}

// Stores a meeting note on a project and adds the appointments as milestones and the to-dos as tasks.
export function addMeeting(projectId, r, { transcript = '', date, source = 'ki', extra = {} } = {}) {
  const id = uid('mt');
  const { fields, milestones, todos } = meetingFromAi(id, r, date);
  const meeting = {
    id,
    ...fields,
    transcript: String(transcript ?? '').trim().slice(0, 60000),
    milestoneIds: milestones.map((m) => m.id),
    todoIds: todos.map((t) => t.id),
    source,
    ...(source === 'ki' ? { ai: { at: Date.now() } } : {}),
    ...extra,
    createdAt: Date.now(),
  };
  patchProject(projectId, (p) => ({ ...p, meetings: [meeting, ...(p.meetings || [])], milestones: [...(p.milestones || []), ...milestones], constraints: [...(p.constraints || []), ...todos] }));
  const decs = meetingDecisionsFromAi(projectId, meeting, r);
  return { id, milestones: milestones.length, todos: todos.length, decisions: decs.length };
}

// Spoken note saved first, prepared by the AI afterwards: fills in the meeting in place. derive = false
// (e.g. when older notes are prepared later) leaves milestones and to-dos alone.
export function applyMeetingAi(projectId, meetingId, r, { derive = true } = {}) {
  const { fields, milestones, todos } = meetingFromAi(meetingId, r, null);
  const ms = derive ? milestones : [];
  const td = derive ? todos : [];
  const prev = getState().projects?.[projectId]?.meetings?.find((m) => m.id === meetingId);
  patchProject(projectId, (p) => ({
    ...p,
    meetings: (p.meetings || []).map((m) =>
      m.id === meetingId ? { ...m, ...fields, date: fields.date || m.date, milestoneIds: [...(m.milestoneIds || []), ...ms.map((x) => x.id)], todoIds: [...(m.todoIds || []), ...td.map((x) => x.id)], ai: { at: Date.now() } } : m,
    ),
    milestones: [...(p.milestones || []), ...ms],
    constraints: [...(p.constraints || []), ...td],
  }));
  // significant decisions become decided entries of the decision tool – also for older notes (they stay true)
  const decs = meetingDecisionsFromAi(projectId, { ...prev, ...fields, id: meetingId, date: fields.date || prev?.date }, r);
  return { milestones: ms.length, todos: td.length, decisions: decs.length };
}

// r.keyDecisions: [{ question, choice, alternatives, reason, by }] -> decided entries pointing back to the meeting
function meetingDecisionsFromAi(projectId, m, r) {
  const items = Array.isArray(r?.keyDecisions) ? r.keyDecisions.filter((x) => x && String(x.question || '').trim() && String(x.choice || '').trim()).slice(0, 6) : [];
  const who = (m.participants || []).filter((x) => !/^ich$/i.test(x)).join(', ');
  const ctx = [`Besprechung „${m.title || 'Besprechung'}“ am ${isISO(m.date) ? fmtDate(m.date) : '?'}${who ? ` mit ${who}` : ''}.`, m.summary || ''].filter(Boolean).join(' ');
  return items
    .map((x, i) =>
      recordDecision({
        order: i,
        question: x.question,
        choice: x.choice,
        alternatives: Array.isArray(x.alternatives) ? x.alternatives : [],
        reason: x.reason || '',
        by: x.by && !/^(ich|eigentümer|eigentuemer)$/i.test(String(x.by).trim()) ? x.by : '',
        date: m.date,
        projectId,
        context: ctx,
        source: { kind: 'besprechung', projectId, meetingId: m.id, title: m.title || 'Besprechung', date: m.date || null },
      }),
    )
    .filter(Boolean);
}

// ---------- general notes (not tied to a project) ----------
// first sentence (abbreviations like "Nr." do not end it) or the first words
export function autoTitle(t) {
  const first = t.split('\n')[0];
  const m = first.match(/^(.{12,70}?[^A-ZÄÖÜa-zäöü.][.!?]|.{12,70}?[a-zäöüß]{3}[.!?])(\s|$)/);
  if (m) return m[1].replace(/[.!?]$/, '');
  if (first.length <= 60) return first || 'Notiz';
  return first.slice(0, 60).replace(/\s+\S*$/, '') + ' …';
}
export function addNote({ title = '', text = '', date, source = 'manuell' } = {}) {
  const id = uid('n-');
  const now = Date.now();
  const t = String(text || '').trim();
  const own = String(title || '').trim().slice(0, 140);
  putDoc('notes', id, { id, title: own || autoTitle(t), titleManual: !!own, text: t.slice(0, 20000), date: date || todayISO(), source, createdAt: now, updatedAt: now }, 50);
  return id;
}
export const updateNote = (id, patch) => updateDoc('notes', id, (n) => ({ ...n, ...patch, updatedAt: Date.now() }), 300);
export const deleteNote = (id) => deleteDoc('notes', id);
