import { Icon } from './icons.jsx';
import { ProjectPhotos } from './photos.jsx';
import { ProjectApplications } from './applications.jsx';
import { ProjectInvoices } from './invoices.jsx';
import { HeatHint } from './energy.jsx';
import { PvHint } from './solar.jsx';
import { OfferCompare } from './offers.jsx';
import { Meetings } from './meetings.jsx';
import { ProjectContacts } from './contacts.jsx';
import { projectContacts } from '../contacts.js';
import { AiVerdict } from './econ.jsx';
import { Btn, IconBtn, Field, TextInput, NumInput, Select, DateInput, Pill, Section, Drawer, Sheet, Empty, ConfirmBtn, Seg, ArchiveSection, useEmptyAtOpen, MoreFields, AutoText, DateChip, SelectChip } from './common.jsx';
import { LinkedWith } from './links.jsx';
import { GanttExportDialog } from './ganttexport.jsx';
import { ganttSort } from '../ganttplan.js';
import { DecisionList, NewDecisionButton } from './decisions.jsx';
import { decisions, decOf } from '../decisions.js';
import { AiRunner, useAiAvailable, AiUnavailable } from './ai-ui.jsx';
import { useUI, setUI, openDrawer, closeDrawer, toast, go } from './state.js';
import { DocList, UploadButton } from './documents.jsx';
import { PROJECT_KINDS, projectKind, STATUS, status as statusOf, CONSTRAINT_KINDS, FUNDING_TYPES, FUNDING_STATUS, gewerk } from '../catalog.js';
import { projectCost, projectIssues, projectProgress, createsCycle, isDone, costValue, resolveRef, dependentsOf, msRef, liveProjects, parseRef, projectLinks, DEP_MODES } from '../metrics.js';
import { createProject, patchProject, deleteProject, archiveProject, addFunding, addCost, addConstraint, addMilestone, deleteMilestone, alignMilestone, alignToDependencies, setProjectLink, removeProjectLink } from '../actions.js';
import { aiFunding, aiTiming, aiCosts, aiRisks, aiRoadmap } from '../ai.js';
import { updateHouse } from '../store.js';
import { uid, fmtEuro, fmtDate, fmtDayMonth, fmtMonth, todayISO, addDays, diffDays, parseISO, toISO, isISO, MONTHS, fmtNum, safeUrl, hintLines, toBullets } from '../util.js';

const { useState, useEffect, useRef, useMemo } = React;

const CONSTRAINT_SUGGEST = {
  pv: ['Statik des Dachs prüfen', 'Anmeldung beim Netzbetreiber vor Inbetriebnahme', 'Eintrag ins Marktstammdatenregister (1 Monat)', 'Zählerplatz für Zweirichtungszähler'],
  heizung: ['Raumweise Heizlastberechnung', 'Hydraulischer Abgleich', 'Schallschutz Außengerät (TA Lärm)', 'Förderantrag vor Auftragsvergabe', 'Stromtarif / Zähler für Wärmepumpe'],
  dach: ['Gerüst und ggf. Straßensondernutzung', 'Asbest prüfen (Baujahr vor 1993)', 'Witterung / Jahreszeit', 'Nachrüstpflicht oberste Geschossdecke nach Kauf'],
  fassade: ['Grenzabstand / Überbau durch Dämmung', 'Gerüst', 'Frostfreie Witterung', 'Denkmalschutz / Gestaltungssatzung prüfen'],
  fenster: ['Lüftungskonzept nach DIN 1946-6', 'Anschluss an die Dämmebene', 'Lieferzeit 6–10 Wochen'],
  daemmung: ['Feuchteschutz / Taupunkt prüfen', 'Raumhöhe im Keller'],
  elektro: ['Termin Netzbetreiber für Zählerwechsel', 'Stromabschaltung einplanen', 'TAB des Netzbetreibers beachten'],
  sanitaer: ['Ersatzbad während des Umbaus', 'Verzinkte Leitungen prüfen', 'Abdichtung nach DIN 18534'],
  lueftung: ['Platz für das Lüftungsgerät', 'Leitungsführung und Brandschutz'],
  innen: ['Staubschutz', 'Reihenfolge der Gewerke'],
  aussen: ['Baugenehmigung prüfen (Carport/Garage)', 'Abstimmung mit Nachbarn'],
  sonstiges: [],
};

const tone = (p, today = todayISO()) => {
  if (isDone(p)) return 'done';
  if (p.end && p.end < today && p.status !== 'pausiert') return 'late';
  if (p.status === 'umsetzung') return 'active';
  if (p.status === 'beauftragt') return 'booked';
  return 'plan';
};
const statusTone = (p) => ({ done: 'accent', late: 'warn', active: 'solid', booked: 'info', plan: 'neutral' })[tone(p)];

// ================= Sheet =================
export function ProjectsSheet({ data }) {
  const [tab, setTab] = useState('zeitplan');
  const projects = liveProjects(data.projects);
  const archived = Object.values(data.projects).filter((p) => p.archived);
  const decs = decisions(data);
  const openDecs = decs.filter((d) => decOf(d).status !== 'entschieden').length;
  return (
    <Sheet
      title="Modernisierungsprojekte"
      icon="tasks"
      eyebrow={`${projects.length} Projekte${archived.length ? ` · ${archived.length} deaktiviert` : ''}`}
      tabs={[
        { key: 'zeitplan', label: 'Zeitplan', icon: 'gantt' },
        { key: 'liste', label: 'Liste', icon: 'list', count: projects.length + archived.length },
        { key: 'entscheidungen', label: 'Entscheidungen', icon: 'scale', count: openDecs || null },
      ]}
      tab={tab}
      onTab={setTab}
      onClose={() => go('modell')}
      actions={
        tab === 'entscheidungen' ? (
          <NewDecisionButton kind="primary" />
        ) : (
        <>
          <Btn small kind="ai" icon="sparkles" onClick={() => openDrawer({ type: 'roadmap' })}>
            Sanierungsfahrplan
          </Btn>
          <Btn small kind="primary" icon="plus" onClick={() => openDrawer({ type: 'project', id: createProject() })}>
            Projekt
          </Btn>
        </>
        )
      }
    >
      {tab === 'entscheidungen' ? (
        <div className="stack">
          <p className="small muted">Größere Entscheidungen strukturiert treffen: Optionen gegen gewichtete Kriterien bewerten, im Pre-Mortem Risiken durchdenken und die Entscheidung mit Begründung festhalten.</p>
          <DecisionList data={data} emptyText="Noch keine Entscheidungen. Leg oben rechts eine an – z. B. „Welche Heizung bauen wir ein?“" />
        </div>
      ) : !projects.length && !archived.length ? (
        <Empty
          icon="tasks"
          title="Noch keine Projekte"
          action={
            <Btn kind="primary" icon="plus" onClick={() => openDrawer({ type: 'project', id: createProject() })}>
              Projekt anlegen
            </Btn>
          }
        >
          Lege Modernisierungen wie Dachsanierung, PV-Anlage oder Heizungstausch an – oder lass dir von der KI einen Sanierungsfahrplan vorschlagen.
        </Empty>
      ) : tab === 'liste' ? (
        <ProjectList data={data} />
      ) : (
        <Gantt data={data} />
      )}
    </Sheet>
  );
}

function ProjectList({ data }) {
  const all = liveProjects(data.projects);
  const off = Object.values(data.projects).filter((p) => p.archived);
  const groups = [
    { key: 'laufend', title: 'Laufend', items: all.filter((p) => ['umsetzung', 'beauftragt'].includes(p.status)) },
    { key: 'geplant', title: 'In Planung', items: all.filter((p) => ['idee', 'planung', 'angebote'].includes(p.status)) },
    { key: 'pausiert', title: 'Pausiert', items: all.filter((p) => p.status === 'pausiert') },
  ];
  // finished and deactivated projects are kept, but folded away
  const archive = [
    { key: 'fertig', title: 'Abgeschlossen', items: all.filter(isDone) },
    { key: 'aus', title: 'Deaktiviert', items: off, hint: 'Nicht im Zeitplan, Budget und 3D-Modell. Öffnen zum Reaktivieren oder endgültigen Löschen.' },
  ];
  const group = (g) =>
    g.items.length ? (
      <div key={g.key}>
        <div className="group-title">
          {g.title} <span className="tab-count">{g.items.length}</span>
        </div>
        {g.hint ? <p className="small muted" style={{ margin: '-4px 0 8px' }}>{g.hint}</p> : null}
        <div className="plist">
          {g.items
            .sort((a, b) => ((a.start || '9') < (b.start || '9') ? -1 : 1))
            .map((p) => (
              <ProjectRow key={p.id} p={p} data={data} />
            ))}
        </div>
      </div>
    ) : null;
  const nArch = archive.reduce((n, g) => n + g.items.length, 0);
  return (
    <div>
      {groups.map(group)}
      {!groups.some((g) => g.items.length) && nArch ? <p className="small muted">Alle Projekte sind abgeschlossen oder deaktiviert.</p> : null}
      <ArchiveSection count={nArch} hint={[archive[0].items.length ? `${archive[0].items.length} abgeschlossen` : '', off.length ? `${off.length} deaktiviert` : ''].filter(Boolean).join(' · ')}>
        {archive.map(group)}
      </ArchiveSection>
    </div>
  );
}

function ProjectRow({ p, data }) {
  const c = projectCost(p);
  const issues = projectIssues(p, Object.values(data.projects)).filter((i) => i.level === 'warn');
  return (
    <button className={`prow ${p.archived ? 'is-archived' : ''}`} onClick={() => openDrawer({ type: 'project', id: p.id })}>
      <span className="prow-ico">
        <Icon name={projectKind(p.kind).icon} />
      </span>
      <span className="prow-main">
        <b>{p.title}</b>
        <span className="prow-meta">
          {p.archived ? <Pill icon="eyeOff">deaktiviert</Pill> : <Pill tone={statusTone(p)}>{statusOf(p.status).name}</Pill>}
          <span>
            {p.start ? fmtDayMonth(p.start) : '–'} – {p.end ? fmtDayMonth(p.end) : '–'}
          </span>
          <span>{projectKind(p.kind).name}</span>
          {issues.length ? (
            <Pill tone="warn" icon="alert">
              {issues.length} Konflikt{issues.length > 1 ? 'e' : ''}
            </Pill>
          ) : null}
          {p.hints?.trim() ? (
            <Pill tone="info" icon="info" title={p.hints}>
              Hinweise
            </Pill>
          ) : null}
          {p.example ? <Pill className="pill-example">Beispiel</Pill> : null}
        </span>
      </span>
      <span className="prow-side">
        <b>{fmtEuro(c.best)}</b>
        {c.funding ? <span>− {fmtEuro(c.funding)} Förderung</span> : null}
      </span>
    </button>
  );
}

// ================= Gantt =================
const ZOOMS = { woche: 12, monat: 4, quartal: 1.6 };

function Gantt({ data }) {
  const [zoom, setZoom] = useState(() => (typeof window !== 'undefined' && window.innerWidth <= 760 ? 'quartal' : 'monat'));
  const [drag, setDrag] = useState(null);
  const [exportOpen, setExportOpen] = useState(false);
  // a row being dragged by its grip: { id, y0, from, to }
  const [rowDrag, setRowDrag] = useState(null);
  const wrapRef = useRef(null);
  const ppd = ZOOMS[zoom];
  const today = todayISO();
  const manual = data.house?.ganttSort === 'manual';
  const sorted = ganttSort(liveProjects(data.projects), data.house);
  // while a row is dragged, the others make room live
  const projects = rowDrag && rowDrag.to !== rowDrag.from ? (() => {
    const list = sorted.filter((p) => p.id !== rowDrag.id);
    list.splice(rowDrag.to, 0, sorted[rowDrag.from]);
    return list;
  })() : sorted;
  const saveOrder = (list) => {
    const ids = list.map((p) => p.id);
    // ids of projects not shown (deactivated) keep their place at the end
    const rest = (data.house?.ganttOrder || []).filter((id) => !ids.includes(id));
    updateHouse((h) => ({ ...h, ganttSort: 'manual', ganttOrder: [...ids, ...rest] }), 0);
  };
  const moveRow = (id, by) => {
    const i = sorted.findIndex((p) => p.id === id);
    const j = Math.max(0, Math.min(sorted.length - 1, i + by));
    if (i < 0 || i === j) return;
    const list = sorted.filter((p) => p.id !== id);
    list.splice(j, 0, sorted[i]);
    saveOrder(list);
  };
  const onGripDown = (e, p) => {
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const i = sorted.findIndex((x) => x.id === p.id);
    setRowDrag({ id: p.id, y0: e.clientY, from: i, to: i });
  };
  const hidden = Object.values(data.projects).filter((p) => p.archived).length;
  const dates = projects.flatMap((p) => [p.start, p.end, ...(p.milestones || []).map((m) => m.date), ...(p.funding || []).map((f) => f.deadline)]).filter(isISO);
  dates.push(today);
  dates.sort();
  const s0 = parseISO(addDays(dates[0], -20));
  s0.setDate(1);
  const minISO = toISO(s0);
  const e0 = parseISO(addDays(dates[dates.length - 1] > addDays(today, 240) ? dates[dates.length - 1] : addDays(today, 240), 30));
  e0.setMonth(e0.getMonth() + 1, 0);
  const maxISO = toISO(e0);
  const totalDays = diffDays(minISO, maxISO) + 1;
  const W = totalDays * ppd;
  const X = (iso) => diffDays(minISO, iso) * ppd;
  const months = [];
  const m = parseISO(minISO);
  while (toISO(m) <= maxISO) {
    months.push({ iso: toISO(m), label: MONTHS[m.getMonth()], year: m.getFullYear(), m: m.getMonth() });
    m.setMonth(m.getMonth() + 1);
  }
  const ROW = 46;
  const rowIndex = Object.fromEntries(projects.map((p, i) => [p.id, i]));
  const shifted = (p) => {
    if (!drag || drag.id !== p.id || !p.start || !p.end) return p;
    const d = drag.delta;
    if (drag.mode === 'move') return { ...p, start: addDays(p.start, d), end: addDays(p.end, d) };
    if (drag.mode === 'start') return { ...p, start: addDays(p.start, Math.min(d, diffDays(p.start, p.end))) };
    return { ...p, end: addDays(p.end, Math.max(d, -diffDays(p.start, p.end))) };
  };
  const view = projects.map(shifted);
  const byId = Object.fromEntries(view.map((p) => [p.id, p]));

  const onDown = (e, p, mode) => {
    if (!p.start || !p.end) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setDrag({ id: p.id, mode, x0: e.clientX, delta: 0, moved: false });
  };
  const onMove = (e) => {
    if (rowDrag) {
      const to = Math.max(0, Math.min(sorted.length - 1, rowDrag.from + Math.round((e.clientY - rowDrag.y0) / ROW)));
      if (to !== rowDrag.to) setRowDrag({ ...rowDrag, to });
      return;
    }
    if (!drag) return;
    const delta = Math.round((e.clientX - drag.x0) / ppd);
    if (delta !== drag.delta) setDrag({ ...drag, delta, moved: true });
  };
  const onUp = () => {
    if (rowDrag) {
      if (rowDrag.to !== rowDrag.from) {
        saveOrder(projects);
        toast('Reihenfolge gespeichert – gilt auch für den Export');
      }
      setRowDrag(null);
      return;
    }
    if (!drag) return;
    const p = data.projects[drag.id];
    if (drag.moved && drag.delta) {
      const n = shifted(p);
      patchProject(p.id, (x) => ({ ...x, start: n.start, end: n.end }), 0);
      toast(`„${p.title}“: ${fmtDate(n.start)} – ${fmtDate(n.end)}`);
    } else if (!drag.moved) openDrawer({ type: 'project', id: p.id });
    setDrag(null);
  };

  useEffect(() => {
    if (wrapRef.current) wrapRef.current.scrollLeft = Math.max(0, X(today) - 140);
  }, [zoom]);

  // dependency arrows: from the point of the other project that counts (its end, or its start for
  // "nach Anfang") or a milestone, to the bound point of the waiting project (its start, or its end for "Ende → Ende")
  const arrows = [];
  const srcPos = (d) => {
    if (d.kind === 'milestone') return isISO(d.date) ? { x: X(d.date) + 6, row: rowIndex[d.project.id] } : null;
    if (d.type === 'SS') return d.project.start ? { x: X(d.project.start), row: rowIndex[d.project.id] } : null;
    return d.project.end ? { x: X(d.project.end) + ppd, row: rowIndex[d.project.id] } : null;
  };
  const addArrow = (refs, own, row2, key) => {
    for (const ref of refs || []) {
      const d = resolveRef(byId, ref);
      const a = d && srcPos(d);
      if (!a || a.row == null) continue;
      const t = own(d);
      if (!t) continue;
      const { x: x2, date } = t;
      const y1 = a.row * ROW + ROW / 2,
        y2 = row2 * ROW + ROW / 2;
      const bad = !d.done && d.date && d.date > (date || '');
      const back = x2 < a.x + 4;
      const mx = back ? a.x + 10 : Math.max(a.x + 8, Math.min(x2 - 8, a.x + 14));
      arrows.push({ key: ref + key.id, d: y1 === y2 && !back ? `M${a.x},${y1} H${x2 - 4}` : `M${a.x},${y1} H${mx} V${y2} H${x2 + (back ? 4 : -4)}`, bad });
    }
  };
  view.forEach((p) => {
    addArrow(p.dependsOn, (d) => (d.own === 'end' ? (p.end ? { x: X(p.end) + ppd, date: p.end } : null) : p.start ? { x: X(p.start), date: p.start } : null), rowIndex[p.id], { id: p.id });
    for (const m of p.milestones || []) if (isISO(m.date) && !m.done) addArrow(m.dependsOn, () => ({ x: X(m.date) - 6, date: m.date }), rowIndex[p.id], { id: m.id });
  });

  return (
    <div className="stack" style={{ height: '100%' }}>
      <div className="spread">
        <Seg
          small
          value={zoom}
          onChange={setZoom}
          options={[
            { value: 'woche', label: 'Wochen' },
            { value: 'monat', label: 'Monate' },
            { value: 'quartal', label: 'Quartale' },
          ]}
        />
        <IconBtn icon="download" label="Zeitplan exportieren (PDF oder JPEG)" onClick={() => setExportOpen(true)} />
        {exportOpen ? <GanttExportDialog data={data} onClose={() => setExportOpen(false)} /> : null}
        {manual ? (
          <button type="button" className="link small" onClick={() => { updateHouse((h) => ({ ...h, ganttSort: null }), 0); toast('Wieder nach Start sortiert'); }} title="Die eigene Reihenfolge verwerfen">
            Nach Start sortieren
          </button>
        ) : null}
        <span className="small muted">
          Balken ziehen verschiebt das Projekt, Ränder ändern Start und Ende, die Punkte vor dem Namen die Reihenfolge.{hidden ? ` ${hidden} deaktivierte${hidden > 1 ? '' : 's'} Projekt${hidden > 1 ? 'e' : ''} unter „Liste“.` : ''}
        </span>
      </div>
      <div className={`gantt-wrap ${rowDrag ? 'is-sorting' : ''}`} ref={wrapRef} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={() => { setDrag(null); setRowDrag(null); }}>
        {/* the name column is 190 px wide, 120 px on phones (--gname); everything right of it starts there */}
        <div className="gantt" style={{ width: `calc(var(--gname) + ${W}px)` }}>
          <div className="g-head">
            <div className="g-namecol">Projekt</div>
            <div className="g-months" style={{ width: W }}>
              {months.map((mo) => (
                <div key={mo.iso} className="g-month" style={{ left: X(mo.iso), width: diffDays(mo.iso, addDays(toISO(new Date(parseISO(mo.iso).getFullYear(), parseISO(mo.iso).getMonth() + 1, 1)), 0)) * ppd }}>
                  {zoom !== 'quartal' || mo.m % 3 === 0 || mo === months[0] ? (
                    <>
                      <b>{mo.m === 0 || mo === months[0] ? mo.year : ' '}</b>
                      {mo.label}
                    </>
                  ) : null}
                </div>
              ))}
            </div>
          </div>
          <div style={{ position: 'relative' }}>
            {view.map((p) => {
              const t = tone(p, today);
              const conflict = projectIssues(p, view).some((i) => i.kind === 'dependency' && i.level === 'warn');
              return (
                <div className={`g-row ${rowDrag?.id === p.id ? 'is-dragged' : ''}`} key={p.id}>
                  <div className="g-name">
                    <button
                      type="button"
                      className="g-grip"
                      aria-label={`„${p.title}“ verschieben (ziehen oder Pfeiltasten)`}
                      title="Ziehen ändert die Reihenfolge"
                      onPointerDown={(e) => onGripDown(e, p)}
                      onKeyDown={(e) => {
                        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                          e.preventDefault();
                          moveRow(p.id, e.key === 'ArrowUp' ? -1 : 1);
                        }
                      }}
                    >
                      <Icon name="grip" size={14} stroke={2.6} />
                    </button>
                    <button type="button" className="g-name-btn" onClick={() => openDrawer({ type: 'project', id: p.id })} title={p.hints?.trim() ? `Hinweise: ${p.hints}` : p.title}>
                      <Icon name={projectKind(p.kind).icon} size={16} />
                      <b>{p.title}</b>
                      {p.hints?.trim() ? <Icon name="info" size={13} className="g-hint" /> : null}
                    </button>
                  </div>
                  <div className="g-track" style={{ width: W }}>
                    {months.map((mo) => (
                      <span key={mo.iso} className="g-grid" style={{ left: X(mo.iso) }} />
                    ))}
                    {p.start && p.end ? (
                      <div
                        className={`g-bar tone-${t} ${conflict ? 'has-conflict' : ''}`}
                        style={{ left: X(p.start), width: Math.max(ppd * 2, (diffDays(p.start, p.end) + 1) * ppd) }}
                        onPointerDown={(e) => onDown(e, p, 'move')}
                        title={`${p.title}: ${fmtDate(p.start)} – ${fmtDate(p.end)}`}
                      >
                        <span className="g-handle l" onPointerDown={(e) => onDown(e, p, 'start')} />
                        {(diffDays(p.start, p.end) + 1) * ppd > 70 ? statusOf(p.status).name : ''}
                        <span className="g-handle r" onPointerDown={(e) => onDown(e, p, 'end')} />
                      </div>
                    ) : null}
                    {(p.milestones || []).filter((mm) => isISO(mm.date)).map((mm) => (
                      <span key={mm.id} className={`g-ms ${mm.done ? 'done' : ''}`} style={{ left: X(mm.date) - 5 }} title={`${mm.title} · ${fmtDate(mm.date)}`} />
                    ))}
                    {(p.funding || []).filter((f) => isISO(f.deadline) && ['pruefen', 'geplant'].includes(f.status)).map((f) => (
                      <span key={f.id} className="g-flag" style={{ left: X(f.deadline) - 6 }} title={`Antrag ${f.program} bis ${fmtDate(f.deadline)}`}>
                        <Icon name="flag" size={13} stroke={2.2} />
                      </span>
                    ))}
                  </div>
                </div>
              );
            })}
            <svg className="g-arrows" width={W} height={view.length * ROW} style={{ left: 'var(--gname)' }}>
              <defs>
                <marker id="ah" markerWidth="7" markerHeight="7" refX="5" refY="3.5" orient="auto">
                  <path d="M0,0 L7,3.5 L0,7 z" fill="var(--ink-3)" />
                </marker>
                <marker id="ahw" markerWidth="7" markerHeight="7" refX="5" refY="3.5" orient="auto">
                  <path d="M0,0 L7,3.5 L0,7 z" fill="var(--warn)" />
                </marker>
              </defs>
              {arrows.map((a) => (
                <path key={a.key} d={a.d} fill="none" stroke={a.bad ? 'var(--warn)' : 'var(--ink-3)'} strokeWidth="1.5" strokeDasharray={a.bad ? '4 3' : 'none'} markerEnd={`url(#${a.bad ? 'ahw' : 'ah'})`} />
              ))}
            </svg>
            <div className="g-today" style={{ left: `calc(var(--gname) + ${X(today)}px)` }}>
              <span>Heute</span>
            </div>
          </div>
        </div>
      </div>
      <div className="legend">
        <span><i style={{ background: 'var(--accent)' }} />In Umsetzung</span>
        <span><i style={{ background: 'var(--info-soft)', border: '1px solid var(--info)' }} />Beauftragt</span>
        <span><i style={{ background: 'var(--surface-2)', border: '1px dashed var(--line-2)' }} />Geplant</span>
        <span><i style={{ background: 'var(--warn-soft)', border: '1px solid var(--warn)' }} />Im Verzug</span>
        <span><i style={{ background: 'var(--violet)', transform: 'rotate(45deg) scale(0.7)' }} />Meilenstein</span>
        <span style={{ color: 'var(--warn)', display: 'inline-flex', gap: 4, alignItems: 'center' }}>
          <Icon name="flag" size={12} /> Förderantrag
        </span>
      </div>
    </div>
  );
}

// ================= Drawer =================
// five tabs; each holds the parts it groups (older links to a part open its tab and scroll to it)
const P_TABS = [
  { key: 'uebersicht', label: 'Übersicht', icon: 'info' },
  { key: 'plan', label: 'Plan', icon: 'calendar', parts: ['zeitplan', 'aufgaben', 'entscheidungen'] },
  { key: 'geld', label: 'Geld', icon: 'euro', parts: ['kosten', 'foerderung'] },
  { key: 'austausch', label: 'Austausch', icon: 'mic', parts: ['besprechungen', 'ansprechpartner'] },
  { key: 'ablage', label: 'Ablage', icon: 'folder', parts: ['fotos', 'dokumente'] },
];
const tabOfPart = (k) => (P_TABS.some((t) => t.key === k) ? k : P_TABS.find((t) => t.parts?.includes(k))?.key || 'uebersicht');

// one part of a merged tab, with an anchor to jump to
function Part({ k, title, icon, aside, children }) {
  return (
    <div className="p-part" id={'pp-' + k}>
      <div className="p-part-head">
        <Icon name={icon} size={16} />
        <h3>{title}</h3>
        {aside ? <div className="p-part-aside">{aside}</div> : null}
      </div>
      {children}
    </div>
  );
}

export function ProjectDrawer({ data, drawer }) {
  const p = data.projects[drawer.id];
  const [autoRun, setAutoRun] = useState(0);
  const [tab, setTabState] = useState(tabOfPart(drawer.tab || 'uebersicht'));
  // open a tab, or the tab of a part and scroll to that part
  const setTab = (k) => {
    setTabState(tabOfPart(k));
    if (!P_TABS.some((t) => t.key === k)) setTimeout(() => document.getElementById('pp-' + k)?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 60);
  };
  useEffect(() => setTab(drawer.tab || 'uebersicht'), [drawer.id, drawer.tab]);
  const emptyAtOpen = useEmptyAtOpen(drawer.id, { hints: p?.hints?.trim() });
  if (!p)
    return (
      <Drawer title="Projekt nicht gefunden" onClose={closeDrawer}>
        <Empty title="Dieses Projekt existiert nicht mehr." />
      </Drawer>
    );
  const set = (patch) => patchProject(p.id, (x) => ({ ...x, ...patch }));
  const kind = projectKind(p.kind);
  const all = Object.values(data.projects);
  const issues = p.archived ? [] : projectIssues(p, all);
  const warns = issues.filter((i) => i.level === 'warn');
  const cost = projectCost(p);
  const docs = Object.values(data.documents || {}).filter((d) => d.projectId === p.id && d.type !== 'entscheidung');
  const cons = p.constraints || [];
  const runFunding = () => {
    setTab('foerderung');
    setAutoRun((n) => n + 1);
  };
  const tabs = P_TABS.map((t) => ({
    ...t,
    count: t.key === 'plan' ? cons.filter((c) => !c.done).length || null : t.key === 'geld' ? (p.funding || []).length + (p.costs || []).length || null : t.key === 'austausch' ? (p.meetings || []).length + projectContacts(p, data).length || null : t.key === 'ablage' ? docs.length || null : null,
    warn: (t.key === 'plan' && warns.some((w) => w.kind === 'dependency' || w.kind === 'dates' || w.kind === 'overdue')) || (t.key === 'geld' && warns.some((w) => w.kind === 'funding')),
  }));
  const nextMs = [...(p.milestones || [])].filter((m) => !m.done && isISO(m.date)).sort((a, b) => (a.date < b.date ? -1 : 1))[0];
  return (
    <Drawer
      className="project-drawer"
      eyebrow={`Projekt · ${kind.name}`}
      title={p.title || 'Ohne Titel'}
      icon={kind.icon}
      onClose={closeDrawer}
      subtitle={
        <>
          {p.archived ? <Pill tone="warn" icon="eyeOff">deaktiviert</Pill> : null}
          <Pill tone={statusTone(p)}>{statusOf(p.status).name}</Pill>
          <span>
            {p.start ? fmtDate(p.start) : '–'} – {p.end ? fmtDate(p.end) : '–'}
          </span>
          {p.example ? <Pill className="pill-example">Beispiel</Pill> : null}
        </>
      }
      tabs={tabs}
      tab={tab}
      onTab={setTab}
      footer={
        p.archived ? (
          <>
            <ConfirmBtn confirmText="Endgültig löschen?" onConfirm={() => { deleteProject(p.id); closeDrawer(); toast('Projekt endgültig gelöscht'); }}>
              Endgültig löschen
            </ConfirmBtn>
            <Btn kind="primary" icon="rotL" onClick={() => { archiveProject(p.id, false); toast('Projekt wieder aktiviert'); }}>
              Reaktivieren
            </Btn>
          </>
        ) : (
          <>
            <Btn kind="ghost" small icon="eyeOff" onClick={() => { archiveProject(p.id, true); toast('Projekt deaktiviert – zu finden unter Projekte › Liste › Deaktiviert'); }}>
              Deaktivieren
            </Btn>
            <Btn kind="ai" icon="sparkles" onClick={runFunding}>
              Förderung & Zeitpunkt prüfen
            </Btn>
          </>
        )
      }
    >
      {p.archived ? (
        <div className="callout callout-warn archived-callout">
          <Icon name="eyeOff" size={16} />
          <div>
            <b>Dieses Projekt ist deaktiviert{p.archivedAt ? ` (seit ${fmtDate(new Date(p.archivedAt).toISOString().slice(0, 10))})` : ''}.</b>
            <div>Es erscheint nicht im Zeitplan, im 3D-Modell, im Budget und bei den Fristen. Unten kannst du es reaktivieren oder endgültig löschen.</div>
          </div>
        </div>
      ) : null}
      {tab === 'uebersicht' ? (
        <>
          <div className="p-summary">
            <button type="button" className="p-sum" onClick={() => setTab('kosten')}>
              <span>Kosten</span>
              <b>{fmtEuro(cost.best)}</b>
              <small>{cost.funding ? `− ${fmtEuro(cost.funding)} Förderung` : 'noch ohne Förderung'}</small>
            </button>
            <button type="button" className="p-sum" onClick={() => setTab('zeitplan')}>
              <span>Zeitraum</span>
              <b>{p.start && p.end ? `${Math.max(1, Math.round((diffDays(p.start, p.end) + 1) / 7))} Wochen` : 'offen'}</b>
              <small>{nextMs ? `nächster Meilenstein ${fmtDayMonth(nextMs.date)}` : p.start ? `ab ${fmtDate(p.start)}` : 'Termine festlegen'}</small>
            </button>
            <button type="button" className="p-sum" onClick={() => setTab('aufgaben')}>
              <span>Aufgaben</span>
              <b>{cons.length ? `${cons.filter((c) => c.done).length} von ${cons.length}` : 'keine'}</b>
              <small>{(p.dependsOn || []).length ? `wartet auf ${(p.dependsOn || []).length}` : 'keine Abhängigkeit'}</small>
            </button>
          </div>

          <ProjectProgress p={p} onOpen={setTab} />

          {warns.length ? (
            <div className="callout callout-warn">
              <Icon name="alert" size={16} />
              <div>
                {warns.map((i, k) => (
                  <div key={k}>{i.text}</div>
                ))}
              </div>
            </div>
          ) : null}

          {p.hints?.trim() ? (
            <div className="callout callout-info hints-callout">
              <Icon name="info" size={16} />
              <div>
                <b>Hinweise</b>
                <ul className="hint-list">
                  {hintLines(p.hints).map((l, i) => (
                    <li key={i}>{l}</li>
                  ))}
                </ul>
              </div>
            </div>
          ) : null}

          {p.kind === 'heizung' ? <HeatHint data={data} /> : null}
          {p.kind === 'pv' ? <PvHint data={data} /> : null}

          <Section title="Grunddaten">
            <Field label="Titel">
              <TextInput id={'p-title-' + p.id} value={p.title} onChange={(v) => set({ title: v })} />
            </Field>
            <div className="grid2">
              <Field label="Art der Maßnahme">
                <Select id={'p-kind-' + p.id} value={p.kind} onChange={(v) => set({ kind: v })} options={PROJECT_KINDS.map((k) => ({ value: k.key, label: k.name }))} />
              </Field>
              <Field label="Priorität">
                <Seg small value={p.priority || 2} onChange={(v) => set({ priority: v })} options={[{ value: 1, label: 'Hoch' }, { value: 2, label: 'Mittel' }, { value: 3, label: 'Niedrig' }]} />
              </Field>
            </div>
            <Field label="Status">
              <div className="chips">
                {STATUS.map((st) => (
                  <button key={st.key} type="button" className={`chip ${p.status === st.key ? 'is-on' : ''}`} onClick={() => set({ status: st.key })}>
                    {st.name}
                  </button>
                ))}
              </div>
            </Field>
            <ComponentLinks p={p} data={data} set={set} />
          </Section>

          <Section title="Notizen & Hinweise">
            <Field label="Notizen">
              <TextInput id={'p-notes-' + p.id} multiline rows={5} value={p.notes} onChange={(v) => set({ notes: v })} placeholder="Ziele, Wünsche, Gespräche mit Handwerkern …" />
            </Field>
            {(() => {
              const hints = (
                <Field label="Hinweise" hint="Wird oben hervorgehoben – z. B. Abhängigkeiten, Fristen, Auflagen">
                  <TextInput id={'p-hints-' + p.id} multiline rows={4} value={p.hints || ''} onChange={(v) => set({ hints: v })} placeholder={'Ein Stichpunkt pro Zeile, z. B.\n- Erst nach Zählerschrank-Tausch\n- KfW-Antrag vor Auftrag\n- Gerüst mit Dach teilen'} />
                </Field>
              );
              return emptyAtOpen.has('hints') ? <MoreFields items={[{ k: 'hints', label: 'Hinweise (oben hervorgehoben)', el: hints }]} grid="stack" /> : hints;
            })()}
          </Section>

          <LinkedWith data={data} refTo={{ type: 'project', id: p.id }} skip={['components']} />
        </>
      ) : null}

      {tab === 'plan' ? (
        <Part k="zeitplan" title="Zeitplan" icon="calendar">
          {warns.filter((w) => ['dependency', 'dates', 'overdue'].includes(w.kind)).length ? (
            <div className="callout callout-warn">
              <Icon name="alert" size={16} />
              <div>
                {warns
                  .filter((w) => ['dependency', 'dates', 'overdue'].includes(w.kind))
                  .map((i, k) => (
                    <div key={k}>{i.text}</div>
                  ))}
              </div>
            </div>
          ) : null}
          <Section title="Termine" aside={p.start && p.end ? `${Math.max(1, Math.round((diffDays(p.start, p.end) + 1) / 7))} Wochen` : null}>
            <div className="grid2">
              <Field label="Start">
                <DateInput id={'p-start-' + p.id} value={p.start} onChange={(v) => set({ start: v, end: p.end && v && p.end < v ? addDays(v, diffDays(p.start || v, p.end)) : p.end })} />
              </Field>
              <Field label="Ende">
                <DateInput id={'p-end-' + p.id} value={p.end} onChange={(v) => set({ end: v })} />
              </Field>
            </div>
          </Section>
          <Section title="Meilensteine" aside={(p.milestones || []).length ? `${(p.milestones || []).filter((m) => m.done).length}/${(p.milestones || []).length} erledigt` : null}>
            <Milestones p={p} set={set} data={data} noLabel />
          </Section>
          <Section title="Abhängigkeiten">
            <Dependencies p={p} data={data} set={set} />
          </Section>
          <AiRunner
            title="Zeitplan & Abhängigkeiten"
            icon="calendar"
            desc="Prüft Jahreszeit, Vorlaufzeiten, Reihenfolge der Gewerke und Abhängigkeiten zu deinen anderen Projekten."
            saved={p.ai?.timing}
            run={(signal) => aiTiming(p, data, { signal })}
            onSave={(rec) => set({ ai: { ...(p.ai || {}), timing: rec } })}
            render={(r) => <TimingResult r={r} p={p} data={data} set={set} />}
          />
        </Part>
      ) : null}

      {tab === 'geld' ? (
        <Part k="kosten" title="Kosten & Rechnungen" icon="euro">
          <div className="sum-strip">
            <div>
              <span>Kosten</span>
              <b>{fmtEuro(cost.best)}</b>
            </div>
            <div>
              <span>Förderung</span>
              <b style={{ color: 'var(--accent-ink)' }}>− {fmtEuro(cost.funding)}</b>
            </div>
            <div>
              <span>Eigenanteil</span>
              <b>{fmtEuro(cost.net)}</b>
            </div>
          </div>
          <Section title="Kostenpositionen" aside={fmtEuro(cost.best)}>
            <Costs p={p} set={set} />
            <Field label="Davon Eigenleistung" hint="Wert deiner eigenen Arbeit (für Finanzierung)">
              <NumInput id={'p-own-' + p.id} value={p.ownWork} onChange={(v) => set({ ownWork: v })} unit="€" digits={0} />
            </Field>
          </Section>
          <Section title="Rechnungen">
            <ProjectInvoices p={p} data={data} />
          </Section>
          <Section title="Angebote vergleichen">
            <OfferCompare p={p} data={data} set={set} />
          </Section>
          <AiRunner
            title="Kostenschätzung"
            icon="euro"
            desc="Schätzt Positionen mit Preisspanne anhand der Maße aus deinem 3D-Modell."
            saved={p.ai?.costs}
            run={(signal) => aiCosts(p, data, { signal })}
            onSave={(rec) => set({ ai: { ...(p.ai || {}), costs: rec } })}
            render={(r) => <CostsResult r={r} p={p} />}
          />
        </Part>
      ) : null}

      {tab === 'geld' ? (
        <Part k="foerderung" title="Förderung & Anträge" icon="flag">
          {statusOf(p.status).step < 3 ? (
            <div className="callout callout-info">
              <Icon name="info" size={16} />
              <span>
                <b>Antrag vor Auftrag:</b> KfW- und BAFA-Zuschüsse musst du in der Regel vor der Auftragsvergabe beantragen.
              </span>
            </div>
          ) : null}
          {warns.filter((w) => w.kind === 'funding').length ? (
            <div className="callout callout-warn">
              <Icon name="alert" size={16} />
              <div>
                {warns
                  .filter((w) => w.kind === 'funding')
                  .map((i, k) => (
                    <div key={k}>{i.text}</div>
                  ))}
              </div>
            </div>
          ) : null}
          <Section title="Erfasste Förderung" aside={cost.funding ? fmtEuro(cost.funding) : null}>
            <FundingList p={p} set={set} />
          </Section>
          <ProjectApplications p={p} data={data} />
          <AiRunner
            title="Fördermöglichkeiten & bester Antragszeitpunkt"
            icon="sparkles"
            desc="Sucht passende Zuschüsse, Kredite, Steuerboni und Vergütungen, schätzt Beträge und sagt dir, wann du was beantragen solltest."
            saved={p.ai?.funding}
            run={(signal) => aiFunding(p, data, { signal })}
            onSave={(rec) => set({ ai: { ...(p.ai || {}), funding: rec } })}
            render={(r) => <FundingResult r={r} p={p} />}
            cta="Förderung prüfen"
            autoRun={autoRun}
          />
        </Part>
      ) : null}

      {tab === 'plan' ? (
        <Part k="aufgaben" title="Aufgaben & Rahmenbedingungen" icon="checkCircle">
          <Section title="Rahmenbedingungen & Aufgaben" aside={`${cons.filter((c) => c.done).length}/${cons.length} erledigt`}>
            <Constraints p={p} set={set} data={data} />
          </Section>
          <AiRunner
            title="Rahmenbedingungen & Risiken"
            icon="shield"
            desc="Genehmigungen, gesetzliche Pflichten, Statik, Schadstoffe, Netzbetreiber, Witterung."
            saved={p.ai?.risks}
            run={(signal) => aiRisks(p, data, { signal })}
            onSave={(rec) => set({ ai: { ...(p.ai || {}), risks: rec } })}
            render={(r) => <RisksResult r={r} p={p} />}
          />
        </Part>
      ) : null}

      {tab === 'plan' ? (
        <Part k="entscheidungen" title="Entscheidungen" icon="scale" aside={<NewDecisionButton projectId={p.id} />}>
          <DecisionList data={data} projectId={p.id} showProject={false} emptyText="Steht eine größere Entscheidung an (z. B. welches System, welcher Handwerker)? Mit Matrix und Pre-Mortem entscheiden und begründet festhalten." />
        </Part>
      ) : null}

      {tab === 'austausch' ? (
        <Part k="besprechungen" title="Besprechungen" icon="mic">
          <Meetings p={p} data={data} />
        </Part>
      ) : null}

      {tab === 'austausch' ? (
        <Part k="ansprechpartner" title="Ansprechpartner" icon="tag">
          <ProjectContacts p={p} data={data} />
        </Part>
      ) : null}

      {tab === 'ablage' ? (
        <Part k="fotos" title="Fotos & Bautagebuch" icon="camera">
          <ProjectPhotos p={p} data={data} />
        </Part>
      ) : null}

      {tab === 'ablage' ? (
        <Part k="dokumente" title="Dokumente" icon="file" aside={<UploadButton projectId={p.id} small />}>
          <DocList data={data} filter={(d) => d.projectId === p.id && d.type !== 'foto'} projectId={p.id} compact />
        </Part>
      ) : null}
    </Drawer>
  );
}

function ComponentLinks({ p, data, set }) {
  const comps = Object.values(data.components);
  const linked = (p.components || []).map((id) => data.components[id]).filter(Boolean);
  const gw = projectKind(p.kind).gewerk;
  const options = comps
    .filter((c) => !(p.components || []).includes(c.id))
    .sort((a, b) => (a.gewerk === gw ? -1 : 0) - (b.gewerk === gw ? -1 : 0))
    .map((c) => ({ value: c.id, label: `${gewerk(c.gewerk).name} · ${c.name}` }));
  return (
    <Field label="Betroffene Bauteile">
      <div className="chips">
        {linked.map((c) => (
          <span key={c.id} className="chip is-on">
            <Icon name={gewerk(c.gewerk).icon} size={13} />
            <button type="button" className="link" onClick={() => openDrawer({ type: 'component', id: c.id })}>
              {c.name}
            </button>
            <button type="button" className="link" aria-label={`${c.name} entfernen`} onClick={() => set({ components: p.components.filter((x) => x !== c.id) })}>
              <Icon name="x" size={12} />
            </button>
          </span>
        ))}
        {options.length ? (
          <select className="input select" style={{ width: 'auto', maxWidth: '100%', minHeight: 30, padding: '3px 28px 3px 9px', fontSize: 12.5 }} value="" onChange={(e) => e.target.value && set({ components: [...(p.components || []), e.target.value] })} aria-label="Bauteil verknüpfen">
            <option value="">+ Bauteil verknüpfen</option>
            {options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        ) : null}
      </div>
    </Field>
  );
}

function Milestones({ p, set, data, noLabel }) {
  const [open, setOpen] = useState(null);
  const ms = [...(p.milestones || [])].sort((a, b) => ((a.date || '9') < (b.date || '9') ? -1 : 1));
  const upd = (id, patch) => set({ milestones: p.milestones.map((m) => (m.id === id ? { ...m, ...patch } : m)) });
  const all = Object.values(data.projects);
  return (
    <div className="stack" style={{ gap: 6 }}>
      {noLabel ? null : <span className="field-label">Meilensteine</span>}
      {!ms.length ? <p className="small muted">Noch keine Meilensteine – z. B. Förderzusage, Auftragsvergabe, Abnahme.</p> : null}
      <div className="rows">
        {ms.map((m) => {
          const deps = m.dependsOn || [];
          const conflict = projectIssues(p, all).some((i) => i.msId === m.id);
          return (
            <div key={m.id} className="ms-block">
              <div className={`todo-row ms-row ${m.done ? 'is-done' : ''}`}>
                <input type="checkbox" checked={!!m.done} onChange={(e) => upd(m.id, { done: e.target.checked })} aria-label="Erledigt" />
                <AutoText value={m.title} onChange={(v) => upd(m.id, { title: v })} placeholder="Meilenstein" aria-label="Meilenstein" />
                <div className="todo-tools">
                <DateChip value={m.date} onChange={(v) => upd(m.id, { date: v })} empty="Datum" late={!m.done && m.date && m.date < todayISO()} label="Datum" />
                <button type="button" className={`icon-btn ms-dep-btn ${deps.length ? 'has' : ''} ${conflict ? 'warn' : ''}`} aria-label="Abhängigkeiten des Meilensteins" aria-expanded={open === m.id} title={deps.length ? `Wartet auf ${deps.length}` : 'Abhängigkeit festlegen'} onClick={() => setOpen(open === m.id ? null : m.id)}>
                  <Icon name={conflict ? 'alert' : 'link'} size={15} />
                  {deps.length ? <span className="ms-dep-n">{deps.length}</span> : null}
                </button>
                <IconBtn icon="trash" label="Meilenstein löschen" size={15} className="todo-del" onClick={() => deleteMilestone(p.id, m.id)} />
                </div>
              </div>
              {open === m.id ? (
                <div className="ms-deps">
                  <DepEditor
                    data={data}
                    refs={deps}
                    self={{ ref: msRef(p.id, m.id), pid: p.id, kind: 'milestone' }}
                    ownDate={m.date}
                    label="Erst nach"
                    onChange={(next) => upd(m.id, { dependsOn: next })}
                  />
                  {deps.length && m.date !== null ? (
                    <div>
                      <Btn small kind="ghost" icon="calendar" onClick={() => alignMilestone(p.id, m.id) && toast('Datum auf den Tag nach dem Vorgänger gelegt')}>
                        Datum nach Vorgänger legen
                      </Btn>
                    </div>
                  ) : null}
                </div>
              ) : m.time || m.meetingId ? (
                <div className="ms-dep-sum small muted">
                  <Icon name="clock" size={12} /> {m.time ? `${m.time} Uhr` : ''}
                  {m.meetingId ? `${m.time ? ' · ' : ''}aus Besprechung` : ''}
                  {m.note ? ` · ${m.note}` : ''}
                  {deps.length ? ` · nach ${deps.length} Vorgänger${deps.length > 1 ? 'n' : ''}` : ''}
                </div>
              ) : deps.length ? (
                <div className="ms-dep-sum small muted">
                  <Icon name="link" size={12} /> nach {deps.map((r) => resolveRef(data.projects, r)).filter(Boolean).map((d) => (d.kind === 'milestone' ? d.title : `Ende „${d.title}“`)).join(', ')}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
      <div>
        <Btn small kind="ghost" icon="plus" onClick={() => set({ milestones: [...(p.milestones || []), { id: uid('m'), title: 'Neuer Meilenstein', date: p.start || null, done: false, dependsOn: [] }] })}>
          Meilenstein
        </Btn>
      </div>
    </div>
  );
}

// Chosen dependencies as chips plus a picker for projects and milestones of all projects.
function DepEditor({ data, refs, self, ownDate, onChange, label, milestonesOnly = false }) {
  const all = liveProjects(data.projects).sort((a, b) => ((a.start || '9') < (b.start || '9') ? -1 : 1));
  const resolved = refs.map((r) => resolveRef(data.projects, r)).filter(Boolean);
  const add = (ref) => {
    if (!ref || refs.includes(ref)) return;
    if (createsCycle(all, self.ref, ref)) return toast('Das würde eine Schleife erzeugen – das Ziel wartet schon (indirekt) hierauf.', 'warn');
    onChange([...refs, ref]);
  };
  const groups = all
    .map((x) => {
      const opts = [];
      // a project cannot wait for its own milestones, a milestone not for its own project
      if (!milestonesOnly && !(self.kind === 'project' && x.id === self.pid) && !(self.kind === 'milestone' && x.id === self.pid)) {
        if (!refs.includes(x.id)) opts.push({ value: x.id, label: `Ende des Projekts${x.end ? ` (${fmtDate(x.end)})` : ''}` });
      }
      if (!(self.kind === 'project' && x.id === self.pid))
        for (const m of [...(x.milestones || [])].sort((a, b) => ((a.date || '9') < (b.date || '9') ? -1 : 1))) {
          const r = msRef(x.id, m.id);
          if (r !== self.ref && !refs.includes(r)) opts.push({ value: r, label: `◆ ${m.title}${m.date ? ` (${fmtDate(m.date)})` : ''}` });
        }
      return { p: x, opts };
    })
    .filter((g) => g.opts.length);
  return (
    <Field label={label}>
      <div className="chips">
        {resolved.map((d) => {
          const bad = !d.done && d.date && ownDate && ownDate < d.date;
          return (
            <span key={d.ref} className={`chip is-on ${bad ? 'is-warn' : ''}`} title={d.date ? `${d.kind === 'milestone' ? 'Termin' : 'endet'} ${fmtDate(d.date)}` : ''}>
              <Icon name={bad ? 'alert' : d.kind === 'milestone' ? 'flag' : 'link'} size={13} />
              <button type="button" className="link" onClick={() => openDrawer({ type: 'project', id: d.project.id })}>
                {d.kind === 'milestone' ? `${d.title} · ${d.project.title}` : d.title}
                {d.project.archived ? ' (deaktiviert)' : ''}
              </button>
              <button type="button" className="link" aria-label={`Abhängigkeit ${d.title} entfernen`} onClick={() => onChange(refs.filter((r) => r !== d.ref))}>
                <Icon name="x" size={12} />
              </button>
            </span>
          );
        })}
        {groups.length ? (
          <select className="input select dep-select" value="" onChange={(e) => add(e.target.value)} aria-label="Abhängigkeit hinzufügen">
            <option value="">{milestonesOnly ? '+ Meilenstein' : '+ Projekt oder Meilenstein'}</option>
            {groups.map((g) => (
              <optgroup key={g.p.id} label={g.p.title}>
                {g.opts.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        ) : null}
      </div>
    </Field>
  );
}

// Links to other projects, from this project's point of view (the counterpart shows up in the other project
// by itself), plus waiting for milestones.
const MODE_PRIMARY = ['nachEnde', 'nachAnfang', 'vorAnfang', 'vorEnde'];
function linkBroken(l, p) {
  const [succ, pred] = l.succ ? [p, l.other] : [l.other, p];
  if (pred.archived || isDone(pred)) return null;
  const mine = l.type === 'SS' ? pred.start : pred.end;
  const theirs = l.type === 'FF' ? succ.end : succ.start;
  if (!mine || !theirs || theirs >= mine) return null;
  return l.type === 'SS' ? `„${succ.title}“ beginnt vor „${pred.title}“` : l.type === 'FF' ? `„${succ.title}“ endet vor „${pred.title}“` : `„${succ.title}“ beginnt, bevor „${pred.title}“ fertig ist`;
}

function Dependencies({ p, data, set }) {
  const all = Object.values(data.projects);
  const links = projectLinks(p, all).sort((a, b) => ((a.other.start || '9') < (b.other.start || '9') ? -1 : 1));
  const linked = new Set(links.map((l) => l.other.id));
  const candidates = liveProjects(data.projects)
    .filter((x) => x.id !== p.id && !linked.has(x.id))
    .sort((a, b) => ((a.start || '9') < (b.start || '9') ? -1 : 1));
  const [other, setOther] = useState('');
  const [mode, setMode] = useState('nachEnde');
  const apply = (otherId, m) => {
    const r = setProjectLink(p.id, otherId, m);
    if (r !== true) toast(r, 'warn', 6000);
    return r === true;
  };
  const msRefs = (p.dependsOn || []).filter((r) => parseRef(r).mid);
  const waitingMs = (p.milestones || []).flatMap((m) => dependentsOf(all, msRef(p.id, m.id)).map((x) => ({ ...x, on: m }))).filter((x) => x.project.id !== p.id || x.kind === 'milestone');
  const waitingOnProject = dependentsOf(all, p.id).filter((x) => x.kind === 'milestone');
  const own = (p.dependsOn || []).length;
  if (all.length < 2 && !(p.milestones || []).length) return <p className="small muted">Lege weitere Projekte oder Meilensteine an, um Abhängigkeiten festzulegen.</p>;
  return (
    <>
      {links.length ? (
        <ul className="dep-links">
          {links.map((l) => {
            const broken = linkBroken(l, p);
            const opts = [...MODE_PRIMARY, ...(MODE_PRIMARY.includes(l.mode) ? [] : [l.mode])];
            return (
              <li key={l.other.id + l.ref} className={broken ? 'is-warn' : ''}>
                <span className="dep-self">Dieses Projekt</span>
                <select className="input select dep-mode" value={l.mode} onChange={(e) => apply(l.other.id, e.target.value) && toast('Abhängigkeit geändert')} aria-label={`Beziehung zu „${l.other.title}“`}>
                  {opts.map((k) => (
                    <option key={k} value={k}>
                      {DEP_MODES[k].label}
                    </option>
                  ))}
                </select>
                <button type="button" className="link dep-other" onClick={() => openDrawer({ type: 'project', id: l.other.id })}>
                  {l.other.title}
                  {l.other.archived ? ' (deaktiviert)' : ''}
                </button>
                {broken ? (
                  <span className="dep-warn" title={broken}>
                    <Icon name="alert" size={14} />
                  </span>
                ) : null}
                <IconBtn icon="x" size={14} label={`Abhängigkeit zu „${l.other.title}“ entfernen`} onClick={() => { removeProjectLink(p.id, l.other.id); toast('Abhängigkeit entfernt'); }} />
              </li>
            );
          })}
        </ul>
      ) : null}
      {candidates.length ? (
        <div className="dep-add">
          <span className="dep-self">Dieses Projekt</span>
          <select className="input select dep-mode" value={mode} onChange={(e) => setMode(e.target.value)} aria-label="Art der Abhängigkeit">
            {MODE_PRIMARY.map((k) => (
              <option key={k} value={k}>
                {DEP_MODES[k].label}
              </option>
            ))}
          </select>
          <select className="input select dep-other-pick" value={other} onChange={(e) => setOther(e.target.value)} aria-label="Anderes Projekt">
            <option value="">Projekt wählen …</option>
            {candidates.map((x) => (
              <option key={x.id} value={x.id}>
                {x.title}
                {x.start ? ` (${fmtDate(x.start)} – ${x.end ? fmtDate(x.end) : '?'})` : ''}
              </option>
            ))}
          </select>
          <Btn small icon="plus" disabled={!other} onClick={() => { if (apply(other, mode)) { toast('Abhängigkeit eingetragen – das andere Projekt zeigt das Gegenstück'); setOther(''); } }}>
            Hinzufügen
          </Btn>
        </div>
      ) : null}
      <DepEditor data={data} refs={msRefs} self={{ ref: p.id, pid: p.id, kind: 'project' }} ownDate={p.start} label="Beginnt erst nach Meilenstein" milestonesOnly onChange={(next) => set({ dependsOn: [...(p.dependsOn || []).filter((r) => !parseRef(r).mid), ...next] })} />
      {own ? (
        <div>
          <Btn small icon="calendar" onClick={() => alignToDependencies(p.id) && toast('Termine nach den Abhängigkeiten ausgerichtet')}>
            Termine nach Vorgängern ausrichten
          </Btn>
        </div>
      ) : null}
      {waitingMs.length || waitingOnProject.length ? (
        <p className="small muted">
          Meilensteine, die darauf warten:{' '}
          {[...waitingOnProject, ...waitingMs].map((x, i) => (
            <span key={i}>
              {i ? ', ' : ''}
              {`„${x.title}“${x.project.id !== p.id ? ` (${x.project.title})` : ''}`}
              {x.on ? ` – nach „${x.on.title}“` : ''}
            </span>
          ))}
        </p>
      ) : null}
      <p className="small muted">„beginnt nach Ende“ = erst wenn das andere fertig ist · „nach Anfang“ = frühestens, wenn das andere beginnt · „vor Anfang“ = fertig, bevor das andere beginnt · „vor Ende“ = fertig, bevor das andere fertig ist. Das andere Projekt zeigt jeweils das Gegenstück.</p>
    </>
  );
}

// Two bars on top of each other: what is done (tasks + milestones) and how much of the planned time has passed.
// The line on the first bar marks where the work would be if it kept pace with the time.
function ProjectProgress({ p, onOpen }) {
  const g = projectProgress(p);
  const pc = (v) => `${Math.round(v)} %`;
  const t = g.time;
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const verdict = {
    done: ['accent', 'abgeschlossen'],
    before: ['neutral', t?.state === 'before' ? `startet in ${plural(t.startsIn, 'Tag', 'Tagen')}` : ''],
    ontrack: ['accent', 'im Plan'],
    ahead: ['accent', `${Math.round(g.delta)} % vor der Zeit`],
    behind: ['warn', `${Math.round(-g.delta)} % hinter der Zeit`],
    late: ['warn', 'Ende überschritten'],
  }[g.verdict];
  const mark = t?.state === 'running' && g.work != null && !isDone(p) ? t.pct : null;
  const timeText = !t
    ? 'Start und Ende festlegen, dann siehst du hier den zeitlichen Fortschritt'
    : t.state === 'before'
      ? `beginnt am ${fmtDate(p.start)} · ${plural(t.days, 'Tag', 'Tage')} geplant`
      : t.state === 'after'
        ? `Ende war am ${fmtDate(p.end)}${isDone(p) ? '' : ` · seit ${plural(t.over, 'Tag', 'Tagen')} überschritten`}`
        : `Tag ${t.day} von ${t.days} · noch ${plural(t.left, 'Tag', 'Tage')} bis ${fmtDate(p.end)}`;
  const workText = g.total
    ? [`${g.done} von ${g.total} erledigt`, g.tasks.total ? `Aufgaben ${g.tasks.done}/${g.tasks.total}` : '', g.milestones.total ? `Meilensteine ${g.milestones.done}/${g.milestones.total}` : ''].filter(Boolean).join(' · ')
    : 'Noch keine Aufgaben oder Meilensteine geplant';
  return (
    <div className="p-progress">
      <div className="pg-head">
        <span>Fortschritt</span>
        {verdict?.[1] ? <Pill tone={verdict[0]}>{verdict[1]}</Pill> : null}
      </div>
      <button type="button" className="pg-row" onClick={() => onOpen('aufgaben')} aria-label={`Erledigt: ${g.work != null ? pc(g.work) : 'nichts geplant'}. ${workText}`}>
        <span className="pg-label">Erledigt</span>
        <span className="pg-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={g.work != null ? Math.round(g.work) : undefined}>
          <span className="pg-fill pg-work" style={{ width: `${g.work || 0}%` }} />
          {mark != null ? <span className="pg-mark" style={{ left: `${mark}%` }} title="So weit wäre es, wenn die Arbeit mit der Zeit Schritt hält" /> : null}
        </span>
        <b className="pg-pct">{g.work != null ? pc(g.work) : '–'}</b>
      </button>
      <button type="button" className="pg-row" onClick={() => onOpen('zeitplan')} aria-label={`Zeit: ${t ? pc(t.pct) : 'kein Zeitraum'}. ${timeText}`}>
        <span className="pg-label">Zeit</span>
        <span className="pg-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={t ? Math.round(t.pct) : undefined}>
          <span className={`pg-fill pg-time ${t?.state === 'after' && !isDone(p) ? 'is-over' : ''}`} style={{ width: `${t ? t.pct : 0}%` }} />
        </span>
        <b className="pg-pct">{t ? pc(t.pct) : '–'}</b>
      </button>
      <div className="pg-notes">
        <span>
          <i className="pg-dot pg-work" /> {workText}
        </span>
        <span>
          <i className="pg-dot pg-time" /> {timeText}
        </span>
        {mark != null ? (
          <span>
            <i className="pg-tick" /> Strich: so weit wärst du heute, wenn die Arbeit mit der Zeit Schritt hält
          </span>
        ) : null}
      </div>
    </div>
  );
}

function Constraints({ p, set, data }) {
  const list = p.constraints || [];
  const upd = (id, patch) => set({ constraints: list.map((c) => (c.id === id ? { ...c, ...patch } : c)) });
  const sugg = (CONSTRAINT_SUGGEST[p.kind] || []).filter((s) => !list.some((c) => c.text === s));
  // ticked items stay in place for now and are folded away next time
  const [fresh, setFresh] = useState(() => new Set());
  const isOld = (c) => c.done && !fresh.has(c.id);
  const tick = (c, done) => {
    if (done) setFresh((f) => new Set(f).add(c.id));
    upd(c.id, { done });
  };
  const today = todayISO();
  const row = (c) => {
    const contact = c.contactId ? data.contacts?.[c.contactId] : null;
    const meetDate = c.meetingId ? (p.meetings || []).find((m) => m.id === c.meetingId)?.date : null;
    return (
      <div key={c.id} className={`todo-row ${c.done ? 'is-done' : ''}`}>
        <input type="checkbox" checked={!!c.done} onChange={(e) => tick(c, e.target.checked)} aria-label="Erledigt" />
        <AutoText value={c.text} onChange={(v) => upd(c.id, { text: v })} placeholder="Was ist zu tun?" aria-label="Aufgabe" />
        <div className="todo-tools">
          <SelectChip value={c.kind} onChange={(v) => upd(c.id, { kind: v })} options={CONSTRAINT_KINDS.map((k) => ({ value: k.key, label: k.name }))} label="Art der Aufgabe" />
          <DateChip value={c.due} onChange={(v) => upd(c.id, { due: v })} prefix="bis" empty="Termin" late={!c.done && c.due && c.due < today} label="Erledigen bis" />
          {contact ? (
            <button type="button" className="link todo-who" onClick={() => openDrawer({ type: 'contact', id: c.contactId })}>
              <Icon name="tag" size={12} /> {contact.company || contact.name}
            </button>
          ) : c.who ? (
            <span className="todo-who">
              <Icon name="people" size={12} /> {c.who}
            </span>
          ) : null}
          {c.meetingId ? <span className="todo-who muted">aus Besprechung{isISO(meetDate) ? ` ${fmtDayMonth(meetDate)}` : ''}</span> : null}
          <IconBtn icon="trash" label="Aufgabe löschen" size={15} className="todo-del" onClick={() => set({ constraints: list.filter((x) => x.id !== c.id) })} />
        </div>
      </div>
    );
  };
  const done = list.filter(isOld);
  return (
    <>
      <div className="rows">{list.filter((c) => !isOld(c)).map(row)}</div>
      <ArchiveSection title="Erledigt" count={done.length} hint="abgehakte Aufgaben">
        <div className="rows">{done.map(row)}</div>
      </ArchiveSection>
      <div className="chips">
        <button type="button" className="chip chip-add" onClick={() => set({ constraints: [...list, { id: uid('b'), text: '', kind: 'organisatorisch', done: false }] })}>
          <Icon name="plus" size={13} /> Eigene
        </button>
        {sugg.map((s) => (
          <button key={s} type="button" className="chip chip-add" onClick={() => set({ constraints: [...list, { id: uid('b'), text: s, kind: 'technisch', done: false }] })}>
            <Icon name="plus" size={13} /> {s}
          </button>
        ))}
      </div>
    </>
  );
}

function Costs({ p, set }) {
  const list = p.costs || [];
  const upd = (id, patch) => set({ costs: list.map((c) => (c.id === id ? { ...c, ...patch } : c)) });
  const sumOf = (k) => list.reduce((s, c) => s + (Number(c[k]) || 0), 0);
  return (
    <div className="rows">
      <div className="cost-head">
        <span>Position</span>
        <span>Schätzung</span>
        <span>Angebot</span>
        <span>Ist</span>
        <span />
      </div>
      {list.map((c) => (
        <div key={c.id} className="row cost-row">
          <input className="input" value={c.label} onChange={(e) => upd(c.id, { label: e.target.value })} aria-label="Position" />
          <NumInput value={c.estimate} onChange={(v) => upd(c.id, { estimate: v })} digits={0} aria-label="Schätzung" />
          <NumInput value={c.offer} onChange={(v) => upd(c.id, { offer: v })} digits={0} aria-label="Angebot" />
          <NumInput value={c.actual} onChange={(v) => upd(c.id, { actual: v })} digits={0} aria-label="Ist" />
          <IconBtn icon="trash" label="Position löschen" size={15} onClick={() => set({ costs: list.filter((x) => x.id !== c.id) })} />
        </div>
      ))}
      {list.length ? (
        <div className="cost-total">
          <span>Summe</span>
          <span>{fmtEuro(sumOf('estimate'))}</span>
          <span>{fmtEuro(sumOf('offer'))}</span>
          <span>{fmtEuro(sumOf('actual'))}</span>
          <span />
        </div>
      ) : null}
      <div>
        <Btn small kind="ghost" icon="plus" onClick={() => set({ costs: [...list, { id: uid('k'), label: 'Neue Position', estimate: null, offer: null, actual: null, vendor: '' }] })}>
          Kostenposition
        </Btn>
      </div>
    </div>
  );
}

function FundingList({ p, set }) {
  const list = p.funding || [];
  const upd = (id, patch) => set({ funding: list.map((f) => (f.id === id ? { ...f, ...patch } : f)) });
  return (
    <div className="stack" style={{ gap: 8 }}>
      {list.map((f) => (
        <div key={f.id} className="fund-card">
          <div className="fund-card-head">
            <input className="input" value={f.program} onChange={(e) => upd(f.id, { program: e.target.value })} aria-label="Programm" />
            {f.source === 'ki' ? <Pill tone="info" icon="sparkles">KI</Pill> : null}
            <IconBtn icon="trash" label="Förderung löschen" size={15} onClick={() => set({ funding: list.filter((x) => x.id !== f.id) })} />
          </div>
          <div className="grid3">
            <Field label="Stelle">
              <input className="input" value={f.provider || ''} onChange={(e) => upd(f.id, { provider: e.target.value })} placeholder="KfW, BAFA …" />
            </Field>
            <Field label="Art">
              <Select value={f.type} onChange={(v) => upd(f.id, { type: v })} options={FUNDING_TYPES.map((t) => ({ value: t.key, label: t.name }))} />
            </Field>
            <Field label="Status">
              <Select value={f.status} onChange={(v) => upd(f.id, { status: v })} options={FUNDING_STATUS.map((t) => ({ value: t.key, label: t.name }))} />
            </Field>
            <Field label="Satz">
              <NumInput value={f.rate} onChange={(v) => upd(f.id, { rate: v })} unit="%" digits={1} />
            </Field>
            <Field label="Betrag">
              <NumInput value={f.amount} onChange={(v) => upd(f.id, { amount: v })} unit="€" digits={0} />
            </Field>
            <Field label="Antrag bis">
              <DateInput value={f.deadline} onChange={(v) => upd(f.id, { deadline: v })} />
            </Field>
          </div>
          {f.notes || f.url ? (
            <p className="small muted">
              {f.notes}
              {safeUrl(f.url) ? (
                <>
                  {' '}
                  <a href={safeUrl(f.url)} target="_blank" rel="noopener noreferrer" className="link">
                    Zur Förderstelle
                  </a>
                </>
              ) : null}
            </p>
          ) : null}
        </div>
      ))}
      <div>
        <Btn small kind="ghost" icon="plus" onClick={() => addFunding(p.id, { program: 'Neue Förderung', status: 'pruefen' })}>
          Förderung erfassen
        </Btn>
      </div>
    </div>
  );
}

// ---------- AI result renderers ----------
const confTone = (c) => (c === 'hoch' ? 'accent' : c === 'mittel' ? 'info' : 'warn');
const safeDate = (d) => (isISO(d) ? d : null);

function FundingResult({ r, p }) {
  const have = new Set((p.funding || []).map((f) => (f.program || '').toLowerCase()));
  const haveMs = new Set((p.milestones || []).map((m) => (m.title || '').toLowerCase()));
  return (
    <div className="stack" style={{ gap: 9 }}>
      {r.summary ? <p className="ai-summary">{r.summary}</p> : null}
      {r.bestTiming?.recommendation ? (
        <div className="callout callout-accent">
          <Icon name="calendar" size={16} />
          <div>
            <b>Bester Zeitpunkt{safeDate(r.bestTiming.applyBy) ? `: Antrag bis ${fmtDate(r.bestTiming.applyBy)}` : ''}</b>
            <div>{r.bestTiming.recommendation}</div>
            {(r.bestTiming.reasons || []).length ? (
              <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                {r.bestTiming.reasons.map((x, i) => (
                  <li key={i}>{x}</li>
                ))}
              </ul>
            ) : null}
          </div>
        </div>
      ) : null}
      <ul className="ai-list">
        {(r.programs || []).map((g, i) => {
          const adopted = have.has(String(g.name || '').toLowerCase());
          return (
            <li key={i} className="ai-item">
              <div className="ai-item-head">
                <b>{g.name}</b>
                {g.confidence ? <Pill tone={confTone(g.confidence)}>{g.confidence === 'hoch' ? 'sicher' : g.confidence === 'mittel' ? 'wahrscheinlich' : 'prüfen'}</Pill> : null}
              </div>
              <div className="ai-meta">
                {g.provider ? <Pill>{g.provider}</Pill> : null}
                {g.type ? <span>{FUNDING_TYPES.find((t) => t.key === g.type)?.name || g.type}</span> : null}
                {g.rate != null ? <b>{fmtNum(g.rate, 1)} %</b> : null}
                {g.amount != null ? <b>≈ {fmtEuro(g.amount)}</b> : null}
                {safeDate(g.applyBy) ? (
                  <Pill tone="warn" icon="flag">
                    bis {fmtDate(g.applyBy)}
                  </Pill>
                ) : null}
              </div>
              {g.timing ? <p>{g.timing}</p> : null}
              {(g.conditions || []).length ? (
                <ul>
                  {g.conditions.map((c, k) => (
                    <li key={k}>{c}</li>
                  ))}
                </ul>
              ) : null}
              {g.combinable ? <p>{g.combinable}</p> : null}
              <div className="ai-actions">
                {adopted ? (
                  <span className="adopted">
                    <Icon name="check" size={14} /> übernommen
                  </span>
                ) : (
                  <Btn
                    small
                    icon="plus"
                    onClick={() => {
                      addFunding(p.id, { ...g, program: g.name, deadline: safeDate(g.applyBy), source: 'ki', status: 'geplant' });
                      if (safeDate(g.applyBy)) addMilestone(p.id, `Antrag ${g.name}`, g.applyBy);
                      toast('Förderung übernommen');
                    }}
                  >
                    Übernehmen
                  </Btn>
                )}
                {safeUrl(g.url) ? (
                  <a className="link" href={safeUrl(g.url)} target="_blank" rel="noopener noreferrer">
                    Programmseite <Icon name="chevR" size={13} />
                  </a>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      {(r.steps || []).length ? (
        <div className="ai-item">
          <div className="ai-item-head">
            <b>Ablauf</b>
            <Btn
              small
              kind="ghost"
              icon="plus"
              onClick={() => {
                let n = 0;
                for (const s of r.steps) if (!haveMs.has(String(s.title).toLowerCase())) { addMilestone(p.id, s.title, safeDate(s.date)); n++; }
                toast(n ? `${n} Meilensteine übernommen` : 'Schon übernommen');
              }}
            >
              Als Meilensteine
            </Btn>
          </div>
          <ol style={{ margin: 0, paddingLeft: 18 }}>
            {r.steps.map((s, i) => (
              <li key={i} className="small">
                {s.title}
                {safeDate(s.date) ? <span className="muted"> · {fmtDate(s.date)}</span> : null}
              </li>
            ))}
          </ol>
        </div>
      ) : null}
      {(r.warnings || []).length ? (
        <div className="callout callout-warn">
          <Icon name="alert" size={16} />
          <ul style={{ margin: 0, paddingLeft: 16 }}>
            {r.warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function TimingResult({ r, p, data, set }) {
  // hints come as a list of short points (older results: one text)
  const aiHints = Array.isArray(r.hints) ? r.hints.map((h) => String(h || '').trim()).filter(Boolean) : hintLines(r.hints);
  const start = safeDate(r.start),
    end = safeDate(r.end);
  const same = start === p.start && end === p.end;
  return (
    <div className="stack" style={{ gap: 9 }}>
      {r.summary ? <p className="ai-summary">{r.summary}</p> : null}
      {start && end ? (
        <div className="callout callout-accent">
          <Icon name="calendar" size={16} />
          <div style={{ flex: 1 }}>
            <b>
              Vorschlag: {fmtDate(start)} – {fmtDate(end)}
            </b>
            {r.season ? <div>{r.season}</div> : null}
            {r.leadTimeWeeks ? <div>Vorlauf ca. {r.leadTimeWeeks} Wochen</div> : null}
          </div>
          {same ? (
            <span className="adopted">
              <Icon name="check" size={14} /> aktiv
            </span>
          ) : (
            <Btn small onClick={() => { set({ start, end }); toast('Zeitraum übernommen'); }}>
              Übernehmen
            </Btn>
          )}
        </div>
      ) : null}
      {(r.reasons || []).length ? (
        <ul className="small" style={{ margin: 0, paddingLeft: 18, color: 'var(--ink-2)' }}>
          {r.reasons.map((x, i) => (
            <li key={i}>{x}</li>
          ))}
        </ul>
      ) : null}
      {aiHints.length ? (
        <div className="callout callout-info">
          <Icon name="info" size={16} />
          <ul className="hint-list" style={{ flex: 1 }}>
            {aiHints.map((h, i) => (
              <li key={i}>{h}</li>
            ))}
          </ul>
          {aiHints.every((h) => hintLines(p.hints).includes(h)) ? (
            <span className="adopted">
              <Icon name="check" size={14} /> übernommen
            </span>
          ) : (
            <Btn small icon="plus" onClick={() => { const have = hintLines(p.hints); set({ hints: toBullets([...have, ...aiHints.filter((h) => !have.includes(h))].join('\n')) }); toast('In die Hinweise übernommen'); }}>
              In Hinweise
            </Btn>
          )}
        </div>
      ) : null}
      {(r.dependencies || []).filter((d) => data.projects[d.projectId]).length ? (
        <ul className="ai-list">
          {r.dependencies
            .filter((d) => data.projects[d.projectId])
            .map((d, i) => {
              const other = data.projects[d.projectId];
              const before = d.type !== 'nachher' && d.type !== 'gleichzeitig';
              const cur = projectLinks(p, Object.values(data.projects)).find((l) => l.other.id === other.id);
              const want = d.type === 'nachher' ? 'vorAnfang' : d.type === 'gleichzeitig' ? 'nachAnfang' : 'nachEnde';
              const on = cur?.mode === want;
              return (
                <li key={i} className="ai-item">
                  <div className="ai-item-head">
                    <b>
                      {before ? 'Nach' : d.type === 'nachher' ? 'Vor' : 'Gleichzeitig mit'} „{other.title}“
                    </b>
                    {on ? (
                      <span className="adopted">
                        <Icon name="check" size={14} /> verknüpft
                      </span>
                    ) : (
                      <Btn
                        small
                        icon="link"
                        title={`Dieses Projekt ${DEP_MODES[want].label} „${other.title}“`}
                        onClick={() => {
                          const r = setProjectLink(p.id, other.id, want);
                          toast(r === true ? `Abhängigkeit übernommen: ${DEP_MODES[want].label} „${other.title}“` : r, r === true ? 'ok' : 'warn');
                        }}
                      >
                        Verknüpfen
                      </Btn>
                    )}
                  </div>
                  <p>{d.reason}</p>
                </li>
              );
            })}
        </ul>
      ) : null}
      {(r.milestones || []).length ? (
        <div className="ai-item">
          <div className="ai-item-head">
            <b>Meilensteine</b>
            <Btn small kind="ghost" icon="plus" onClick={() => { r.milestones.forEach((m) => addMilestone(p.id, m.title, safeDate(m.date))); toast('Meilensteine übernommen'); }}>
              Übernehmen
            </Btn>
          </div>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {r.milestones.map((m, i) => (
              <li key={i} className="small">
                {m.title}
                {safeDate(m.date) ? <span className="muted"> · {fmtDate(m.date)}</span> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {(r.warnings || []).length ? (
        <div className="callout callout-warn">
          <Icon name="alert" size={16} />
          <ul style={{ margin: 0, paddingLeft: 16 }}>
            {r.warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function CostsResult({ r, p }) {
  const items = r.items || [];
  return (
    <div className="stack" style={{ gap: 9 }}>
      {r.summary ? <p className="ai-summary">{r.summary}</p> : null}
      <div className="table-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>Position</th>
              <th className="r">von</th>
              <th className="r">bis</th>
            </tr>
          </thead>
          <tbody>
            {items.map((it, i) => (
              <tr key={i}>
                <td>
                  {it.label}
                  {it.note ? <div className="small muted">{it.note}</div> : null}
                </td>
                <td className="r">{fmtEuro(it.low)}</td>
                <td className="r">{fmtEuro(it.high)}</td>
              </tr>
            ))}
            <tr>
              <td>
                <b>Gesamt</b>
              </td>
              <td className="r">
                <b>{fmtEuro(r.totalLow)}</b>
              </td>
              <td className="r">
                <b>{fmtEuro(r.totalHigh)}</b>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div className="ai-actions">
        <Btn
          small
          icon="plus"
          onClick={() => {
            for (const it of items) addCost(p.id, { label: it.label, estimate: Math.round(((Number(it.low) || 0) + (Number(it.high) || Number(it.low) || 0)) / 2 / 10) * 10, note: it.note });
            toast(`${items.length} Positionen als Schätzung übernommen`);
          }}
        >
          Als Schätzung übernehmen
        </Btn>
      </div>
      {(r.assumptions || []).length ? (
        <ul className="small" style={{ margin: 0, paddingLeft: 18, color: 'var(--ink-2)' }}>
          {r.assumptions.map((a, i) => (
            <li key={i}>{a}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function RisksResult({ r, p }) {
  const have = new Set((p.constraints || []).map((c) => (c.text || '').toLowerCase()));
  const open = (r.constraints || []).filter((c) => !have.has(String(c.text).toLowerCase()));
  return (
    <div className="stack" style={{ gap: 9 }}>
      {r.summary ? <p className="ai-summary">{r.summary}</p> : null}
      {(r.constraints || []).length ? (
        <ul className="ai-list">
          {r.constraints.map((c, i) => {
            const done = have.has(String(c.text).toLowerCase());
            return (
              <li key={i} className="ai-item">
                <div className="ai-item-head">
                  <b>{c.text}</b>
                  {done ? (
                    <span className="adopted">
                      <Icon name="check" size={14} />
                    </span>
                  ) : (
                    <IconBtn icon="plus" label="Übernehmen" size={15} onClick={() => addConstraint(p.id, c.text, c.kind)} />
                  )}
                </div>
                <div className="ai-meta">
                  <Pill>{CONSTRAINT_KINDS.find((k) => k.key === c.kind)?.name || c.kind}</Pill>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
      {open.length > 1 ? (
        <div>
          <Btn small icon="plus" onClick={() => { open.forEach((c) => addConstraint(p.id, c.text, c.kind)); toast(`${open.length} Rahmenbedingungen übernommen`); }}>
            Alle übernehmen
          </Btn>
        </div>
      ) : null}
      {(r.risks || []).length ? (
        <div className="ai-item">
          <b className="small">Risiken</b>
          <ul>
            {r.risks.map((x, i) => (
              <li key={i}>
                <b>{x.text}</b>
                {x.mitigation ? ` – ${x.mitigation}` : ''}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {(r.checks || []).length ? (
        <div className="ai-item">
          <b className="small">Vorab prüfen</b>
          <ul>
            {r.checks.map((x, i) => (
              <li key={i}>{x}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

// ================= Roadmap =================
export function RoadmapDrawer({ data }) {
  const saved = data.house?.ai?.roadmap;
  const [adopted, setAdopted] = useState({});
  const adopt = (measures, keys) => {
    const map = { ...adopted };
    const valid = measures.filter((m) => keys.includes(m.key) && !m.existingProjectId && !map[m.key]);
    for (const m of valid) {
      const id = createProject({
        title: m.title,
        kind: m.kind,
        priority: m.priority,
        start: safeDate(m.start) || undefined,
        end: safeDate(m.end) || undefined,
        notes: [m.reason, m.saving || m.payback ? `Wirtschaftlichkeit: ${[m.saving && 'Ersparnis ' + m.saving, m.payback && 'Amortisation ' + m.payback, m.verdict].filter(Boolean).join(', ')}` : '', m.fundingHint ? 'Förderung: ' + m.fundingHint : ''].filter(Boolean).join('\n\n'),
        costs: m.costLow || m.costHigh ? [{ id: uid('k'), label: 'Schätzung Sanierungsfahrplan', estimate: Math.round(((Number(m.costLow) || 0) + (Number(m.costHigh) || Number(m.costLow) || 0)) / 2 / 100) * 100, offer: null, actual: null, vendor: '' }] : [],
      });
      map[m.key] = id;
    }
    for (const m of measures) if (m.existingProjectId && data.projects[m.existingProjectId]) map[m.key] = map[m.key] || m.existingProjectId;
    // wire dependencies between adopted measures
    setTimeout(() => {
      for (const m of valid) {
        const deps = (m.dependsOn || []).map((k) => map[k]).filter(Boolean);
        if (deps.length) patchProject(map[m.key], (x) => ({ ...x, dependsOn: [...new Set([...(x.dependsOn || []), ...deps])] }), 200);
      }
    }, 120);
    setAdopted(map);
    if (valid.length) toast(`${valid.length} Projekt${valid.length > 1 ? 'e' : ''} angelegt`);
  };
  return (
    <Drawer eyebrow="KI · Gesamtes Haus" title="Sanierungsfahrplan" icon="sparkles" onClose={closeDrawer} subtitle="Reihenfolge, Zeitpunkte, Kosten und Förderung für dein Haus">
      <div style={{ paddingTop: 12 }}>
        <AiRunner
          title="Sanierungsfahrplan erstellen"
          desc="Die KI wertet Baujahr, Bauteile, Verbräuche und deine bestehenden Projekte aus und schlägt eine sinnvolle Reihenfolge der Maßnahmen vor – inklusive Förderung und Pflichten nach dem Hauskauf."
          saved={saved}
          cta="Fahrplan erstellen"
          run={(signal) => aiRoadmap(data, { signal })}
          onSave={(rec) => updateHouse((h) => ({ ...h, ai: { ...(h.ai || {}), roadmap: rec } }), 100)}
          render={(r) => {
            const measures = (r.measures || []).filter((m) => m && m.title).map((m, i) => ({ ...m, key: m.key || 'm' + i }));
            const open = measures.filter((m) => !m.existingProjectId && !adopted[m.key]);
            return (
              <div className="stack" style={{ gap: 9 }}>
                {r.summary ? <p className="ai-summary">{r.summary}</p> : null}
                <ol className="ai-list">
                  {measures.map((m, i) => (
                    <li key={m.key} className="ai-item">
                      <div className="ai-item-head">
                        <span className="dsec-n">{i + 1}</span>
                        <b>{m.title}</b>
                        {m.existingProjectId && data.projects[m.existingProjectId] ? (
                          <button className="link" onClick={() => openDrawer({ type: 'project', id: m.existingProjectId })}>
                            vorhanden
                          </button>
                        ) : adopted[m.key] ? (
                          <button className="link" onClick={() => openDrawer({ type: 'project', id: adopted[m.key] })}>
                            <Icon name="check" size={13} /> angelegt
                          </button>
                        ) : (
                          <Btn small icon="plus" onClick={() => adopt(measures, [m.key])}>
                            Anlegen
                          </Btn>
                        )}
                      </div>
                      <div className="ai-meta">
                        <Pill>{projectKind(m.kind).name}</Pill>
                        {safeDate(m.start) ? <span>{fmtMonth(m.start)}{safeDate(m.end) ? ' – ' + fmtMonth(m.end) : ''}</span> : null}
                        {m.costLow || m.costHigh ? <b>{fmtEuro(m.costLow)} – {fmtEuro(m.costHigh)}</b> : null}
                        {m.priority === 1 ? <Pill tone="warn">dringend</Pill> : null}
                      </div>
                      {m.reason ? <p>{m.reason}</p> : null}
                      {m.saving ? <p>Ersparnis: {m.saving}</p> : null}
                      <AiVerdict verdict={m.verdict} payback={m.payback} />
                      {m.fundingHint ? (
                        <p>
                          <b>Förderung:</b> {m.fundingHint}
                        </p>
                      ) : null}
                    </li>
                  ))}
                </ol>
                {open.length > 1 ? (
                  <div>
                    <Btn kind="primary" icon="plus" onClick={() => adopt(measures, open.map((m) => m.key))}>
                      Alle {open.length} als Projekte anlegen
                    </Btn>
                  </div>
                ) : null}
              </div>
            );
          }}
        />
      </div>
    </Drawer>
  );
}
