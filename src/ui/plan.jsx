// Floor plan editor: walls, openings, rooms, stairs, roof sections and a traceable underlay image.
import { Icon, ICON_PATHS } from './icons.jsx';
import { Btn, IconBtn, Field, TextInput, NumInput, Select, Toggle, Pill, Sheet, Seg, ConfirmBtn, Empty, InstallFilter } from './common.jsx';
import { useUI, setUI, getUI, openDrawer, toast, go, hideWall, showWall } from './state.js';
import { roomFocus, roomDims, inwardNormal, statusShown, inRoom } from '../focus.js';
import { PlanPhotoSpots, PlanSpotProps, spotBusy } from './photos.jsx';
import { photoDocs, deleteSpot } from '../photos.js';
import { downscaleImage, fileAllowed } from './documents.jsx';
import { ROOM_TYPES, roomType, ROOM_COLORS, LINE_KINDS, LINE_ZONES, lineKind, FIXTURE_KINDS, fixtureKind, fixtureZ, comboParts, fixtureLabel, SWITCH_TYPES, switchType, switchTypesOf, rockersOf, switchTypesText, WALL_BUILDS, wallBuild } from '../catalog.js';
import { DocList, UploadButton } from './documents.jsx';
import { ADJ } from '../heat.js';
import { ROOF_TYPES, autoRoofBase, sectionGeometry } from '../roof.js';
import { sortFloors, roomArea } from '../metrics.js';
import {
  dist, sub, add, mul, norm, perp, len, distToSeg, lineIntersect, orthoSnap, polyArea, labelPoint, pointInPoly, bbox,
  planarFaces, wallSegs, roomInnerPolygon, outerOutline, same, faceAt,
} from '../geometry.js';
import { putDoc, deleteDoc, updateHouse, getAssets, blobUrl, getState } from '../store.js';
import { isSupabaseMode, supa } from '../supa.js';
import { RoomLock } from './building.jsx';
import { lineLength, linePlanPts, fixtureAnchor, dedup3, relink, roomOfPoint, resizeLine, dimLength, roomSides, setRoomSide, splitAtJunctions } from '../planops.js';
import { uid, deepClone, fmtFixed, fmtNum, parseNum } from '../util.js';
import { furnType, furnSize, furnToPlan, hitFurniture, placeFurniture, snapToWalls, snapPiece, furnName } from '../furniture.js';
import { PlanFurniture, FurnitureSymbol, FurnitureHandles, furnHandles, FurnitureToolProps, FurnitureProps, FurnitureSummary, normRot } from './furniture.jsx';
import { ElecExportDialog } from './elecexport.jsx';

const { useState, useRef, useEffect, useMemo, useCallback } = React;

const THICKNESS = [
  { value: 0.1, label: '10 cm (Trockenbau)' },
  { value: 0.115, label: '11,5 cm' },
  { value: 0.175, label: '17,5 cm' },
  { value: 0.24, label: '24 cm' },
  { value: 0.3, label: '30 cm' },
  { value: 0.365, label: '36,5 cm' },
  { value: 0.425, label: '42,5 cm' },
];
const OPENING_DEFAULTS = {
  window: { w: 1.26, h: 1.385, sill: 0.8 },
  door: { w: 0.885, h: 2.01, sill: 0 },
  opening: { w: 1.0, h: 2.1, sill: 0 },
};
const OPENING_NAMES = { window: 'Fenster', door: 'Tür', opening: 'Durchgang' };
const r3 = (v) => Math.round(v * 1000) / 1000;
const P3 = (p) => [r3(p[0]), r3(p[1])];
const LINE_STATUS = [
  { value: 'bestand', label: 'Bestand' },
  { value: 'geplant', label: 'Geplant' },
  { value: 'stillgelegt', label: 'Stillgelegt' },
];

// ---------- installation lines (points are [x, y, z] with z = height above the floor) ----------
const zoneZ = (opts, floor) => (opts.zone === 'custom' ? opts.z ?? 0.3 : LINE_ZONES.find((z) => z.key === opts.zone)?.z(floor) ?? 0.3);
const defaultZone = (kind) => (kind === 'lueftung' ? 'oben' : kind === 'abwasser' || kind === 'heizung' ? 'boden' : 'unten');
function hitLine(p, lines, tol) {
  let best = null;
  for (const l of lines) {
    const pts = l.pts || [];
    if (l.riser && pts.length && dist(p, pts[0]) < tol * 1.4) return { line: l, d: 0 };
    for (let i = 1; i < pts.length; i++) {
      if (same(pts[i - 1], pts[i], 0.002)) continue;
      const d = distToSeg(p, pts[i - 1], pts[i]).d;
      if (d < tol && (!best || d < best.d)) best = { line: l, d };
    }
  }
  return best;
}
// ---------- connection points (outlets, switches, lamps, taps) ----------
// Wall-mounted kinds sit on the wall face nearest to the click; rot is the direction (degrees) the face points to.
function snapFixture(p, kind, walls, grid) {
  if (fixtureKind(kind).wall) {
    let best = null;
    for (const w of walls) {
      const r = distToSeg(p, w.a, w.b);
      if (r.d < w.t / 2 + 0.6 && (!best || r.d - w.t / 2 < best.d)) best = { w, r, d: r.d - w.t / 2 };
    }
    if (best) {
      const { w, r } = best;
      const n = perp(norm(sub(w.b, w.a)));
      const side = (p[0] - r.q[0]) * n[0] + (p[1] - r.q[1]) * n[1] < 0 ? -1 : 1;
      const q = add(r.q, mul(n, side * (w.t / 2)));
      return { p: P3(q), rot: Math.round((Math.atan2(n[1] * side, n[0] * side) * 180) / Math.PI) };
    }
  }
  return { p: [r3(Math.round(p[0] / grid) * grid), r3(Math.round(p[1] / grid) * grid)], rot: null };
}
function hitPoint(p, points, tol) {
  let best = null;
  for (const q of points) {
    const d = dist(p, [q.x, q.y]);
    if (d < tol && (!best || d < best.d)) best = { pt: q, d };
  }
  return best?.pt || null;
}
const hitSpot = (p, spots, tol) => {
  let best = null;
  for (const q of spots || []) {
    const d = dist(p, [q.x, q.y]);
    if (d < tol && (!best || d < best.d)) best = { q, d };
  }
  return best?.q || null;
};

// sidebar while the photo tool is active: how it works and the spots of this floor
function PhotoToolInfo({ spots, counts, onSelect }) {
  return (
    <div className="stack">
      <p className="small">Ein Fotopunkt markiert eine Stelle, die du über die Zeit fotografierst – z. B. eine Wand vor und nach dem Verputzen oder den Zählerschrank. Klicke dazu in den Grundriss.</p>
      <p className="small muted">Die Fotos erscheinen als Pins im Grundriss und im 3D-Modell, mit Vorher/Nachher-Vergleich und im Bautagebuch des Projekts.</p>
      {spots.length ? (
        <>
          <h4>Fotopunkte dieser Etage ({spots.length})</h4>
          <div className="chips">
            {spots.map((q) => (
              <button key={q.id} type="button" className="chip" onClick={() => onSelect(q.id)}>
                <Icon name="camera" size={13} /> {q.label || 'Fotopunkt'} <span className="tab-count">{counts.get(q.id) || 0}</span>
              </button>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}

// a drawn line that ends on a fixture goes into the wall axis, to the fixture height and out to the face
function wireEnds(pts, points, walls) {
  let out = pts.map((q) => [...q]);
  const fix = (q) => points.find((x) => dist([x.x, x.y], q) < 0.02);
  const seq = (q) => {
    const pt = fix(q);
    if (!pt) return null;
    const A = fixtureAnchor(pt, walls);
    const zl = q[2] ?? 0,
      zf = pt.z ?? 0.3;
    return [[A[0], A[1], zl], [A[0], A[1], zf], [pt.x, pt.y, zf]].map((v) => v.map(r3));
  };
  const e = seq(out[out.length - 1]);
  if (e) out = [...out.slice(0, -1), ...e];
  const b = seq(out[0]);
  if (b) out = [...b.reverse(), ...out.slice(1)];
  return dedup3(out.map((q) => [q[0], q[1], q[2] ?? 0]));
}

// ---------- geometry helpers ----------
function wallFrame(w) {
  const L = dist(w.a, w.b);
  const u = norm(sub(w.b, w.a));
  const n = perp(u);
  return { L, u, n };
}

function wallSolidPolys(w) {
  const { L, u, n } = wallFrame(w);
  const e = w.ext ? w.t / 2 : 0;
  const h = w.t / 2;
  const segs = [];
  let cur = -e;
  for (const o of [...(w.openings || [])].sort((a, b) => a.pos - b.pos)) {
    const o0 = Math.max(0, o.pos - o.w / 2),
      o1 = Math.min(L, o.pos + o.w / 2);
    if (o0 > cur) segs.push([cur, o0]);
    cur = Math.max(cur, o1);
  }
  if (L + e > cur) segs.push([cur, L + e]);
  return segs.map(([s0, s1]) => {
    const p0 = add(w.a, mul(u, s0)),
      p1 = add(w.a, mul(u, s1));
    return [add(p0, mul(n, h)), add(p1, mul(n, h)), add(p1, mul(n, -h)), add(p0, mul(n, -h))];
  });
}

function refreshRooms(floor) {
  const walls = floor.walls || [];
  const faces = planarFaces(wallSegs(walls));
  const rooms = (floor.rooms || []).map((r) => {
    if (r.manual || !r.poly?.length) return r;
    const seed = labelPoint(r.poly);
    const c = faces.filter((f) => pointInPoly(seed, f.poly)).sort((a, b) => a.area - b.area)[0];
    if (!c) return r;
    return { ...r, poly: roomInnerPolygon(c.poly, walls).map(P3) };
  });
  return { ...floor, rooms };
}

// The lines a point can snap onto: each wall's axis; for dimensions also both faces of the wall (inner and
// outer side), so a dimension can measure the clear width of a room.
function snapSegments(walls, faces) {
  const out = [];
  for (const w of walls) {
    // with faces, the axis only wins when the pointer is clearly on it (a 4 px handicap): what you measure in
    // a room is usually the clear width between the wall faces
    out.push({ a: w.a, b: w.b, axis: true });
    if (!faces) continue;
    const { L, n } = wallFrame(w);
    if (L < 0.01) continue;
    const h = (w.t || 0) / 2;
    for (const k of [h, -h]) out.push({ a: add(w.a, mul(n, k)), b: add(w.b, mul(n, k)) });
  }
  return out;
}

function snapPoint(raw, { from, walls, s, grid, ortho, extra = [], faces = false }) {
  // dimensions catch corners and wall faces from a little further away: aiming at a thin edge is fiddly
  const tolE = (faces ? 14 : 11) / s;
  let best = null,
    bd = tolE;
  for (const w of walls)
    for (const q of [w.a, w.b]) {
      const d = dist(raw, q);
      if (d < bd) {
        bd = d;
        best = q;
      }
    }
  for (const q of extra) {
    const d = dist(raw, q);
    if (d < bd) {
      bd = d;
      best = q;
    }
  }
  if (best) return { p: [...best], kind: 'end' };
  let p = raw,
    kind = 'grid';
  if (from && ortho) {
    const o = orthoSnap(from, raw, 7);
    if (o !== raw) {
      p = o;
      kind = 'ortho';
    }
  }
  const tolW = 9 / s;
  let bw = null,
    bwd = Infinity;
  for (const w of snapSegments(walls, faces)) {
    const r = distToSeg(p, w.a, w.b);
    if (r.d >= (faces && !w.axis ? 14 / s : tolW)) continue;
    const dd = r.d + (faces && w.axis ? 4 / s : 0);
    if (dd < bwd) {
      bwd = dd;
      bw = { w, r };
    }
  }
  if (bw) {
    if (from && kind === 'ortho') {
      const x = lineIntersect(from, sub(p, from), bw.w.a, sub(bw.w.b, bw.w.a));
      if (x && distToSeg(x, bw.w.a, bw.w.b).d < 0.002) return { p: P3(x), kind: 'on' };
    }
    return { p: P3(bw.r.q), kind: 'on' };
  }
  if (from && kind === 'ortho') {
    const v = sub(p, from);
    const Lr = Math.round(len(v) / grid) * grid;
    return { p: P3(add(from, mul(norm(v), Lr))), kind };
  }
  return { p: [r3(Math.round(p[0] / grid) * grid), r3(Math.round(p[1] / grid) * grid)], kind };
}

// door and window edges (wall axis and both faces) as snap points for dimensions
function jambPoints(walls) {
  const out = [];
  for (const w of walls) {
    const { u, n } = wallFrame(w);
    for (const o of w.openings || [])
      for (const e of [o.pos - o.w / 2, o.pos + o.w / 2]) {
        const c = add(w.a, mul(u, e));
        out.push(P3(c), P3(add(c, mul(n, w.t / 2))), P3(add(c, mul(n, -w.t / 2))));
      }
  }
  return out;
}
function hitDim(p, dims, tol) {
  let best = null;
  for (const d of dims) {
    const r = distToSeg(p, d.a, d.b).d;
    if (r < tol && (!best || r < best.r)) best = { d, r };
  }
  return best?.d || null;
}

function hitOpening(p, walls, tol) {
  for (const w of walls) {
    const { L } = wallFrame(w);
    const r = distToSeg(p, w.a, w.b);
    if (r.d > w.t / 2 + tol) continue;
    const s = r.t * L;
    for (const o of w.openings || []) if (Math.abs(s - o.pos) <= o.w / 2) return { wall: w, opening: o };
  }
  return null;
}
function hitWall(p, walls, tol) {
  let best = null,
    bd = Infinity;
  for (const w of walls) {
    const r = distToSeg(p, w.a, w.b);
    if (r.d < w.t / 2 + tol && r.d < bd) {
      bd = r.d;
      best = w;
    }
  }
  return best;
}
function stairPoly(it) {
  const horiz = it.dir === 'e' || it.dir === 'w';
  return horiz
    ? [[it.x, it.y], [it.x + it.l, it.y], [it.x + it.l, it.y + it.w], [it.x, it.y + it.w]]
    : [[it.x, it.y], [it.x + it.w, it.y], [it.x + it.w, it.y + it.l], [it.x, it.y + it.l]];
}
const ptsAttr = (poly) => poly.map((p) => p.join(',')).join(' ');

// next floor names when stacking
function nextFloorName(floors, above) {
  const shorts = floors.map((f) => f.short);
  if (above) {
    const top = floors[floors.length - 1];
    if (!top) return { name: 'Erdgeschoss', short: 'EG' };
    if (top.short === 'KG') return { name: 'Erdgeschoss', short: 'EG' };
    if (top.short === 'EG') return { name: 'Obergeschoss', short: shorts.includes('OG') ? 'OG2' : 'OG' };
    if (/^OG/.test(top.short)) return { name: 'Dachgeschoss', short: 'DG' };
    return { name: 'Spitzboden', short: 'SB' };
  }
  return { name: 'Kellergeschoss', short: shorts.includes('KG') ? 'UG' : 'KG' };
}

// =====================================================================
// the drawing tools, sorted into five groups; a group unfolds its tools in a second row
const TOOL_DEFS = {
  wall: { icon: 'wall', label: 'Wand' },
  room: { icon: 'room', label: 'Raum' },
  roomPoly: { icon: 'edit', title: 'Raum als Polygon' },
  window: { icon: 'window', title: 'Fenster' },
  door: { icon: 'door', title: 'Tür' },
  opening: { icon: 'split', title: 'Durchgang' },
  stairs: { icon: 'stairs', title: 'Treppe' },
  furniture: { icon: 'sofa', title: 'Möbel' },
  line: { icon: 'pipe', title: 'Leitung (Kabel, Rohr)' },
  riser: { icon: 'riser', title: 'Steigleitung (senkrecht)' },
  fixture: { icon: 'socket', title: 'Anschluss (Steckdose, Schalter, Lampe, Netzwerk, Wasser, Gas)' },
  measure: { icon: 'ruler', title: 'Maß eintragen (Maßlinie)' },
  photo: { icon: 'camera', title: 'Foto-Punkt (Fotos mit Ort, vorher/nachher)' },
  underlay: { icon: 'image', title: 'Plan-Unterlage' },
};
const TOOL_GROUPS = [
  { key: 'bauen', label: 'Bauen', icon: 'wall', tools: ['wall', 'room', 'roomPoly', 'window', 'door', 'opening', 'stairs'] },
  { key: 'einrichten', label: 'Einrichten', icon: 'sofa', tools: ['furniture'] },
  { key: 'installation', label: 'Installation', icon: 'pipe', tools: ['line', 'riser', 'fixture'] },
  { key: 'messen', label: 'Messen & Fotos', icon: 'ruler', tools: ['measure', 'photo'] },
  { key: 'unterlage', label: 'Unterlage', icon: 'image', tools: ['underlay'] },
];
const groupOfTool = (t) => TOOL_GROUPS.find((g) => g.tools.includes(t)) || null;

function PlanToolbar({ tool, ctx, onTool }) {
  const lastRef = useRef({});
  const cur = groupOfTool(tool);
  const [open, setOpen] = useState(cur?.key || null);
  useEffect(() => {
    if (cur) {
      lastRef.current[cur.key] = tool;
      setOpen(cur.key);
    }
  }, [tool]);
  const avail = (t) => !ctx || (t !== 'underlay' && t !== 'photo');
  const groups = TOOL_GROUPS.map((g) => ({ ...g, tools: g.tools.filter(avail) })).filter((g) => g.tools.length);
  const og = groups.find((g) => g.key === open);
  const pickGroup = (key) => {
    if (key === 'select') {
      setOpen(null);
      return onTool('select');
    }
    const g = groups.find((x) => x.key === key);
    if (!g) return;
    setOpen(g.key);
    const t = lastRef.current[g.key];
    onTool(g.tools.includes(t) ? t : g.tools[0]);
  };
  return (
    <div className="plan-tools" role="toolbar" aria-label="Werkzeuge">
      <div className="plan-groups">
        <Seg
          small
          value={tool === 'select' ? 'select' : cur?.key}
          onChange={pickGroup}
          options={[{ value: 'select', icon: 'cursor', title: 'Auswählen' }, ...groups.map((g) => ({ value: g.key, icon: g.icon, label: g.label, title: `${g.label}: ${g.tools.map((t) => TOOL_DEFS[t].label || TOOL_DEFS[t].title.split(' (')[0]).join(', ')}` }))]}
        />
      </div>
      {og && og.tools.length > 1 ? (
        <div className="plan-subtools" aria-label={og.label}>
          <Seg small value={tool} onChange={onTool} options={og.tools.map((t) => ({ value: t, ...TOOL_DEFS[t] }))} />
        </div>
      ) : null}
    </div>
  );
}

export function PlanEditor({ data }) {
  const ui = useUI();
  const floors = sortFloors(Object.values(data.floors));
  const isRoof = ui.floorId === 'roof';
  const isSite = ui.floorId === 'site';
  const ctxId = String(ui.floorId || '').startsWith('ctx:') ? ui.floorId.slice(4) : null;
  const ctxB = ctxId ? (data.house?.model?.context || []).find((b) => b.id === ctxId) : null;
  const floor = isRoof || isSite || ctxId ? null : data.floors[ui.floorId] || floors.find((f) => f.short === 'EG') || floors[0];
  useEffect(() => {
    if (!isRoof && floor && ui.floorId !== floor.id) setUI({ floorId: floor.id });
    if (ctxId && !ctxB) setUI({ floorId: 'site' });
  }, [floor?.id, isRoof, ctxId, !!ctxB]);

  const addFloor = (above) => {
    const ref = above ? floors[floors.length - 1] : floors[0];
    const nm = nextFloorName(floors, above);
    const id = uid('f-');
    const h = ref?.height ?? 2.75;
    const elevation = ref ? (above ? ref.elevation + ref.height : ref.elevation - 2.45) : 0;
    const walls = (ref?.walls || []).filter((w) => w.ext).map((w) => ({ ...w, id: uid('w'), openings: [] }));
    putDoc('floors', id, { id, name: nm.name, short: nm.short, level: (ref?.level ?? 0) + (above ? 1 : -1), elevation: r3(elevation), height: above ? h : 2.45, slab: 0.2, walls, rooms: [], items: [] }, 50);
    setUI({ floorId: id });
    toast(`${nm.name} angelegt – Außenwände übernommen`);
  };

  return (
    <Sheet
      className={`plan-sheet ${ui.planFull ? 'is-full' : ''}`}
      title="Grundriss"
      icon="plan"
      eyebrow={isRoof ? 'Dach' : isSite ? 'Grundstück' : ctxB ? `Nebengebäude · ${ctxB.name || ''}` : floor ? `${floor.short} · ${floor.name}` : 'Etagen'}
      onClose={() => go('modell')}
      actions={
        <Btn small kind="ghost" icon="cube" onClick={() => { setUI({ mode: isRoof || isSite || ctxId ? 'all' : 'floor', floorId: isRoof || isSite || ctxId ? null : floor?.id }); go('modell'); }}>
          Im 3D-Modell
        </Btn>
      }
    >
      <div className="plan-layout" style={{ margin: '-16px -18px -24px', height: 'calc(100% + 40px)' }}>
        <div className="plan-floors">
          <button className={`fp-row ${isSite ? 'is-on' : ''}`} onClick={() => setUI({ floorId: 'site' })}>
            <span className="fp-short">
              <Icon name="tree" size={15} />
            </span>
            <span className="fp-name">
              <b>Grundstück</b>
              <span>{(data.house?.model?.context || []).filter((b) => b.kind !== 'neighbor').length} Nebengebäude</span>
            </span>
          </button>
          {(data.house?.model?.context || [])
            .filter((b) => b.kind !== 'neighbor' && ((b.walls || []).length || b.id === ctxId))
            .map((b) => (
              <button key={b.id} className={`fp-row fp-sub ${ctxId === b.id ? 'is-on' : ''}`} onClick={() => setUI({ floorId: 'ctx:' + b.id })}>
                <span className="fp-short">
                  <Icon name="home" size={13} />
                </span>
                <span className="fp-name">
                  <b>{b.name || 'Nebengebäude'}</b>
                  <span>{(b.rooms || []).length} Räume</span>
                </span>
              </button>
            ))}
          <button className={`fp-row ${isRoof ? 'is-on' : ''}`} onClick={() => setUI({ floorId: 'roof' })}>
            <span className="fp-short">
              <Icon name="roof" size={15} />
            </span>
            <span className="fp-name">
              <b>Dach</b>
              <span>{(data.house?.model?.roofSections || []).length} Flächen</span>
            </span>
          </button>
          {[...floors].reverse().map((f) => (
            <button key={f.id} className={`fp-row ${floor?.id === f.id ? 'is-on' : ''}`} onClick={() => setUI({ floorId: f.id })}>
              <span className="fp-short">{f.short}</span>
              <span className="fp-name">
                <b>{f.name}</b>
                <span>{(f.rooms || []).length} Räume</span>
              </span>
            </button>
          ))}
          <Btn small kind="ghost" icon="plus" onClick={() => addFloor(true)}>
            Etage oben
          </Btn>
          <Btn small kind="ghost" icon="plus" onClick={() => addFloor(false)}>
            Etage unten
          </Btn>
        </div>
        {ctxB ? <CtxFloorEditor key={ctxB.id} data={data} b={ctxB} /> : isSite ? <SiteEditor data={data} floors={floors} /> : isRoof ? <RoofEditor data={data} floors={floors} /> : floor ? <FloorEditor key={floor.id} data={data} floor={floor} floors={floors} /> : <Empty title="Keine Etage" />}
      </div>
    </Sheet>
  );
}

// Properties column; on phones a bottom panel over the plan that opens when something is selected.
// phone: a sheet over the plan that opens when what it shows changes (closed: startOpen false)
function PropsPanel({ title, openKey, startOpen = true, tone, children }) {
  const [open, setOpen] = useState(!!openKey && startOpen);
  useEffect(() => setOpen(!!openKey && startOpen), [openKey]);
  return (
    <div className={`plan-props ${open ? 'is-open' : ''} ${tone ? 'tone-' + tone : ''}`}>
      <button type="button" className="props-handle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span>{title}</span>
        <Icon name={open ? 'chevD' : 'chevU'} size={16} />
      </button>
      <div className="props-body">{children}</div>
    </div>
  );
}
function FullBtn() {
  const ui = useUI();
  return <IconBtn icon={ui.planFull ? 'collapse' : 'expand'} label={ui.planFull ? 'Vollbild beenden' : 'Vollbild'} size={16} onClick={() => setUI({ planFull: !ui.planFull })} />;
}

// =====================================================================
function useViewport(boxRef, fitPoints, key) {
  const [size, setSize] = useState({ w: 600, h: 500 });
  const [view, setView] = useState(null);
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth || 600, h: el.clientHeight || 500 }));
    ro.observe(el);
    setSize({ w: el.clientWidth || 600, h: el.clientHeight || 500 });
    return () => ro.disconnect();
  }, []);
  const fit = useCallback(() => {
    const pts = fitPoints();
    const bb = pts.length ? bbox(pts) : { minX: 0, minY: 0, w: 10, h: 8 };
    const pad = 46;
    const s = Math.max(8, Math.min(220, Math.min((size.w - 2 * pad) / Math.max(bb.w, 2), (size.h - 2 * pad) / Math.max(bb.h, 2))));
    setView({ s, tx: (size.w - bb.w * s) / 2 - bb.minX * s, ty: (size.h - bb.h * s) / 2 - bb.minY * s });
  }, [size.w, size.h, fitPoints]);
  useEffect(() => {
    if (size.w > 50) fit();
  }, [key, size.w > 50 ? Math.round(size.w / 80) : 0, size.h > 50 ? Math.round(size.h / 80) : 0]);
  return { size, view: view || { s: 40, tx: 40, ty: 40 }, setView, fit };
}

function Grid({ view, size }) {
  const { s, tx, ty } = view;
  const x0 = -tx / s,
    y0 = -ty / s,
    x1 = (size.w - tx) / s,
    y1 = (size.h - ty) / s;
  const step = s > 90 ? 0.1 : s > 30 ? 0.5 : 1;
  const lines = [];
  const startX = Math.floor(x0 / step) * step,
    startY = Math.floor(y0 / step) * step;
  let guard = 0;
  for (let x = startX; x <= x1 && guard < 600; x += step, guard++) {
    const major = Math.abs(x - Math.round(x)) < 1e-6;
    lines.push(<line key={'x' + guard} x1={x} x2={x} y1={y0} y2={y1} className={major ? 'svg-grid-major' : 'svg-grid-minor'} vectorEffect="non-scaling-stroke" />);
  }
  for (let y = startY; y <= y1 && guard < 1200; y += step, guard++) {
    const major = Math.abs(y - Math.round(y)) < 1e-6;
    lines.push(<line key={'y' + guard} y1={y} y2={y} x1={x0} x2={x1} className={major ? 'svg-grid-major' : 'svg-grid-minor'} vectorEffect="non-scaling-stroke" />);
  }
  return <g strokeWidth="1">{lines}</g>;
}

function usePanZoom(svgRef, view, setView) {
  const pointers = useRef(new Map());
  const pinch = useRef(null);
  const onWheel = useCallback(
    (e) => {
      e.preventDefault();
      const rect = svgRef.current.getBoundingClientRect();
      const mx = e.clientX - rect.left,
        my = e.clientY - rect.top;
      const f = Math.exp(-e.deltaY * 0.0015);
      setView((v) => {
        const s = Math.max(6, Math.min(400, v.s * f));
        const k = s / v.s;
        return { s, tx: mx - (mx - v.tx) * k, ty: my - (my - v.ty) * k };
      });
    },
    [setView],
  );
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [onWheel]);
  return { pointers, pinch };
}

// =====================================================================
function FloorEditor({ data, floor, floors, persist, guide, ctx }) {
  const boxRef = useRef(null);
  const svgRef = useRef(null);
  const [tool, setTool] = useState('select');
  const [sel, setSel] = useState(null);
  const [chain, setChain] = useState(null); // {pts:[...]} walls or room polygon
  const [cursor, setCursor] = useState(null); // {p, kind}
  const [drag, setDrag] = useState(null);
  const [measure, setMeasure] = useState(null);
  const [typed, setTyped] = useState('');
  const [defaults, setDefaults] = useState({ t: 0.115, ext: false });
  const [grid, setGrid] = useState(0.05);
  const [ortho, setOrtho] = useState(true);
  const [calib, setCalib] = useState(null); // {pts:[]}
  const [lineOpts, setLineOpts] = useState({ kind: 'strom', zone: 'unten', z: 0.3, status: 'bestand', rFrom: 0, rTo: null });
  const [fixOpts, setFixOpts] = useState({ kind: 'steckdose', z: null, status: 'bestand', count: 1, switches: 1, sockets: 1 });
  const [elecOpen, setElecOpen] = useState(false);
  // connection tool: the point just set (still "new") vs. an existing one picked to edit
  const [placedId, setPlacedId] = useState(null);
  // editing ended: back to setting new ones with the plan free (the phone sheet stays closed)
  const [fxBack, setFxBack] = useState(false);
  const [furnKey, setFurnKey] = useState('sofa3');
  const [hlSide, setHlSide] = useState(null); // {roomId, i, wallIds} while a room side length is edited
  const ui = useUI();
  // a selected room becomes the focus (shared with the 3D model): it stays as it is, the rest is faded
  useEffect(() => {
    if (ctx || sel?.kind !== 'room') return;
    const cur = getUI().selection;
    if (cur?.type === 'room' && cur.roomId === sel.id) return;
    setUI({ selection: { type: 'room', floorId: floor.id, roomId: sel.id } });
  }, [sel?.kind, sel?.id]);
  const clearFocus = () => {
    if (getUI().selection?.type === 'room') setUI({ selection: null });
  };
  // "show in plan" from a photo spot elsewhere
  useEffect(() => {
    const ps = ui.planSpot;
    if (!ps || ps.floorId !== floor.id) return;
    setTool('select');
    setSel({ kind: 'photo', id: ps.spotId });
    setUI({ planSpot: null, planPhotos: true });
  }, [ui.planSpot, floor.id]);
  const showLines = ui.planLines !== false || tool === 'line' || tool === 'riser' || tool === 'fixture';
  const showFurn = ui.planFurniture !== false || tool === 'furniture';
  const showPhotos = !ctx && (ui.planPhotos !== false || tool === 'photo');
  const photoSpots = ctx ? [] : floor.photoSpots || [];
  const fresh = useRef(null); // a spot just set: removed again if it gets no photo
  const hist = useRef({ undo: [], redo: [] });
  const floorRef = useRef(floor);
  floorRef.current = floor;
  const walls = floor.walls || [];
  const lines = floor.lines || [];
  const points = floor.points || [];
  // filter Bestand / geplant: only what is shown can be clicked
  const instF = ui.installFilter || 'alle';
  const visLines = instF === 'alle' ? lines : lines.filter((l) => statusShown(instF, l.status));
  const visPoints = instF === 'alle' ? points : points.filter((q) => statusShown(instF, q.status));
  const dims = floor.dims || [];
  const furniture = floor.furniture || [];
  const photoCounts = new Map();
  if (photoSpots.length) for (const d of photoDocs(data)) if (d.spot?.floorId === floor.id) photoCounts.set(d.spot.spotId, (photoCounts.get(d.spot.spotId) || 0) + 1);
  const fitPts = useCallback(() => walls.flatMap((w) => [w.a, w.b]).concat(guide ? [[guide.x - 1, guide.y - 1], [guide.x + guide.w + 1, guide.y + guide.d + 1]] : []).concat(floor.underlay ? [[floor.underlay.x, floor.underlay.y], [floor.underlay.x + floor.underlay.w, floor.underlay.y + floor.underlay.w * (floor.underlay.aspect || 0.7)]] : []), [floor.id]);
  const { size, view, setView, fit } = useViewport(boxRef, fitPts, floor.id);
  const { pointers, pinch } = usePanZoom(svgRef, view, setView);
  const below = floors[floors.findIndex((f) => f.id === floor.id) - 1];

  // floors are documents; an outbuilding plan is stored inside its site entry
  const write = (n, delay) => (persist ? persist(n, delay) : putDoc('floors', n.id, n, delay));
  const save = (next, { undo = true, refresh = true, from } = {}) => {
    const cur = floorRef.current;
    const n = relink(refresh ? refreshRooms(next) : next);
    if (undo) {
      hist.current.undo.push(JSON.stringify(from || cur));
      if (hist.current.undo.length > 60) hist.current.undo.shift();
      hist.current.redo = [];
    }
    return write({ ...n, example: false }, 350) !== false;
  };
  // false when the change was refused (it would alter a room marked as measured)
  const mutate = (fn, opts) => save(fn(deepClone(floorRef.current)), opts);
  const undo = () => {
    const h = hist.current;
    if (!h.undo.length) return;
    h.redo.push(JSON.stringify(floorRef.current));
    write(JSON.parse(h.undo.pop()), 200);
    setSel(null);
  };
  const redo = () => {
    const h = hist.current;
    if (!h.redo.length) return;
    h.undo.push(JSON.stringify(floorRef.current));
    write(JSON.parse(h.redo.pop()), 200);
    setSel(null);
  };

  // connect fixtures drawn before the automatic connection pieces existed
  useEffect(() => {
    const n = relink(floor);
    if (JSON.stringify(n.lines || []) !== JSON.stringify(floor.lines || [])) write(n, 600);
  }, [floor.id]);

  // a photo spot that was just set and got no photo disappears again when something else is selected
  useEffect(() => {
    const id = fresh.current;
    if (!id || sel?.id === id) return;
    fresh.current = null;
    setTimeout(() => {
      const f = floorRef.current;
      if (!(f.photoSpots || []).some((q) => q.id === id) || spotBusy(id)) return;
      if (photoDocs(getState()).some((d) => d.spot?.floorId === f.id && d.spot?.spotId === id)) return;
      mutate((x) => ({ ...x, photoSpots: (x.photoSpots || []).filter((q) => q.id !== id) }), { undo: false, refresh: false });
    }, 800);
  }, [sel?.id]);

  const toWorld = (e) => {
    const r = svgRef.current.getBoundingClientRect();
    return [(e.clientX - r.left - view.tx) / view.s, (e.clientY - r.top - view.ty) / view.s];
  };
  const wiring = tool === 'line' || tool === 'riser' || tool === 'select' || tool === 'measure';
  const measuring = tool === 'measure' || (tool === 'select' && sel?.kind === 'dim');
  // inner corners of the rooms (where the wall faces meet) as snap points for dimensions
  const innerCorners = measuring ? (floor.rooms || []).flatMap((r) => (r.poly?.length > 2 ? r.poly.map((q) => [q[0], q[1]]) : [])) : [];
  const snapOpts = (from) => ({
    from, walls, s: view.s, grid, ortho,
    extra: [...(chain?.pts || []), ...(wiring ? [...points.map((q) => [q.x, q.y]), ...lines.filter((l) => !l.auto).flatMap((l) => linePlanPts(l))] : []), ...(measuring ? [...jambPoints(walls), ...innerCorners] : [])],
    // dimensions also snap onto the inner and outer faces of the walls
    faces: measuring,
  });

  const deleteSelection = () => {
    if (!sel) return;
    if (sel.kind === 'wall') mutate((f) => ({ ...f, walls: f.walls.filter((w) => w.id !== sel.id) }));
    if (sel.kind === 'opening') mutate((f) => ({ ...f, walls: f.walls.map((w) => (w.id === sel.wallId ? { ...w, openings: w.openings.filter((o) => o.id !== sel.id) } : w)) }), { refresh: false });
    if (sel.kind === 'room') mutate((f) => ({ ...f, rooms: f.rooms.filter((r) => r.id !== sel.id) }), { refresh: false });
    if (sel.kind === 'item') mutate((f) => ({ ...f, items: f.items.filter((r) => r.id !== sel.id) }), { refresh: false });
    if (sel.kind === 'line') mutate((f) => ({ ...f, lines: (f.lines || []).filter((l) => l.id !== sel.id) }), { refresh: false });
    if (sel.kind === 'dim') mutate((f) => ({ ...f, dims: (f.dims || []).filter((d) => d.id !== sel.id) }), { refresh: false });
    if (sel.kind === 'point') mutate((f) => ({ ...f, points: (f.points || []).filter((q) => q.id !== sel.id), lines: (f.lines || []).filter((l) => l.stubFor !== sel.id) }), { refresh: false });
    if (sel.kind === 'furn') mutate((f) => ({ ...f, furniture: (f.furniture || []).filter((x) => x.id !== sel.id) }), { refresh: false });
    if (sel.kind === 'photo') deleteSpot(floor.id, sel.id);
    setSel(null);
  };

  const setFurn = (id, patch) => mutate((f) => ({ ...f, furniture: (f.furniture || []).map((x) => (x.id === id ? { ...x, ...patch } : x)) }), { refresh: false });

  // adds a point to the line being drawn; a changed height first adds a vertical piece
  const lineStep = (pts, sp, z) => {
    const last = pts[pts.length - 1];
    const next = [...pts];
    if (last && Math.abs((last[2] ?? 0) - z) > 0.005) next.push([last[0], last[1], r3(z)]);
    next.push([r3(sp[0]), r3(sp[1]), r3(z)]);
    return next;
  };
  const changeLineOpts = (next) => {
    setLineOpts(next);
    if (tool === 'line' && chain?.pts.length) {
      const z = zoneZ(next, floor);
      const last = chain.pts[chain.pts.length - 1];
      if (Math.abs((last[2] ?? 0) - z) > 0.005) setChain({ ...chain, pts: [...chain.pts, [last[0], last[1], r3(z)]] });
    }
  };

  const finishChain = () => {
    if (tool === 'line' && chain && linePlanPts({ pts: chain.pts }).length >= 2) {
      const id = uid('l');
      const pts = wireEnds(chain.pts, points, walls);
      mutate((f) => ({ ...f, lines: [...(f.lines || []), { id, kind: lineOpts.kind, status: lineOpts.status, pts, label: '', notes: '' }] }), { refresh: false });
      toast(`${lineKind(lineOpts.kind).name}: ${fmtFixed(lineLength({ pts }), 2)} m eingezeichnet`);
    }
    if (tool === 'roomPoly' && chain?.pts.length >= 3) {
      const poly = chain.pts.map(P3);
      const id = uid('r');
      mutate((f) => ({ ...f, rooms: [...(f.rooms || []), { id, name: `Raum ${(f.rooms || []).length + 1}`, type: 'sonstiges', poly, manual: true, area: null, notes: '' }] }), { refresh: false });
      setSel({ kind: 'room', id });
      setTool('select');
    }
    setChain(null);
    setTyped('');
  };

  useEffect(() => {
    const onKey = (e) => {
      const tag = document.activeElement?.tagName;
      const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(tag) && document.activeElement?.id !== 'plan-typed';
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        if (typing) return;
        e.preventDefault();
        e.shiftKey ? redo() : undo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        if (typing) return;
        e.preventDefault();
        redo();
        return;
      }
      if (typing) return;
      if (e.key === 'Escape') {
        if (chain) finishChain();
        else if (measure) setMeasure(null);
        else if (calib) setCalib(null);
        else if (sel) setSel(null);
        else clearFocus();
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && sel && document.activeElement?.id !== 'plan-typed') {
        e.preventDefault();
        deleteSelection();
      }
      if (e.key === 'Enter' && chain) finishChain();
      if (sel?.kind === 'furn' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const fi = furniture.find((x) => x.id === sel.id);
        if (!fi) return;
        const step = e.shiftKey ? 0.1 : 0.01;
        const mv = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
        if (e.key.toLowerCase() === 'r') {
          e.preventDefault();
          setFurn(fi.id, { rot: normRot((fi.rot || 0) + (e.shiftKey ? -90 : 90)) });
        } else if (e.key.toLowerCase() === 'm') {
          e.preventDefault();
          setFurn(fi.id, { mirror: !fi.mirror });
        } else if (mv) {
          e.preventDefault();
          setFurn(fi.id, { x: r3(fi.x + mv[0]), y: r3(fi.y + mv[1]) });
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // ---------- pointer handling ----------
  const onDown = (e) => {
    svgRef.current.setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      pinch.current = { d: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, view: { ...view } };
      setDrag(null);
      return;
    }
    const p = toWorld(e);
    const tolM = 8 / view.s;
    if (e.button === 1 || e.button === 2 || tool === 'hand') {
      if (e.button === 2 && chain) return finishChain();
      setDrag({ kind: 'pan', x0: e.clientX, y0: e.clientY, view: { ...view } });
      return;
    }
    const selF = sel?.kind === 'furn' && showFurn && (tool === 'select' || tool === 'furniture') ? furniture.find((x) => x.id === sel.id) : null;
    if (selF) {
      const hh = furnHandles(selF, view.s);
      if (dist(p, hh.rot) < 12 / view.s) return setDrag({ kind: 'furnRot', id: selF.id, from: deepClone(floor) });
      if (dist(p, hh.size) < 10 / view.s) {
        const { w, d } = furnSize(selF);
        return setDrag({ kind: 'furnSize', id: selF.id, anchor: furnToPlan(selF, -w / 2, -d / 2), from: deepClone(floor) });
      }
    }
    if (tool === 'furniture') {
      const hf = hitFurniture(p, furniture, 6 / view.s);
      if (hf) {
        setSel({ kind: 'furn', id: hf.id });
        setDrag({ kind: 'furnMove', id: hf.id, p0: p, x0: hf.x, y0: hf.y, from: deepClone(floor) });
        return;
      }
      const nf = { id: uid('fu'), ...placeFurniture(furnKey, p, walls, grid, furniture) };
      mutate((f) => ({ ...f, furniture: [...(f.furniture || []), nf] }), { refresh: false });
      setSel({ kind: 'furn', id: nf.id });
      setCursor(null);
      return;
    }
    if (tool === 'photo') {
      const hs = hitSpot(p, photoSpots, 12 / view.s);
      if (hs) {
        setSel({ kind: 'photo', id: hs.id });
        setDrag({ kind: 'spotMove', id: hs.id, p0: p, x0: hs.x, y0: hs.y, from: deepClone(floor) });
        return;
      }
      const id = uid('ps');
      mutate((f) => ({ ...f, photoSpots: [...(f.photoSpots || []), { id, x: r3(p[0]), y: r3(p[1]), label: '', createdAt: Date.now() }] }), { refresh: false });
      fresh.current = id;
      setSel({ kind: 'photo', id });
      return;
    }
    if (tool === 'line') {
      const sp = snapPoint(p, snapOpts(chain?.pts[chain.pts.length - 1])).p;
      const z = zoneZ(lineOpts, floor);
      if (!chain) return setChain({ pts: [[r3(sp[0]), r3(sp[1]), r3(z)]] });
      const last = chain.pts[chain.pts.length - 1];
      if (dist(last, sp) < 0.05) return finishChain();
      setChain({ pts: lineStep(chain.pts, sp, z) });
      return;
    }
    if (tool === 'fixture') {
      const hp = hitPoint(p, visPoints, 9 / view.s);
      if (hp) {
        // an existing connection is picked for editing (the one just set stays "new" while it is dragged)
        if (hp.id !== placedId) setPlacedId(null);
        setSel({ kind: 'point', id: hp.id });
        setDrag({ kind: 'ptMove', id: hp.id, from: deepClone(floor) });
        return;
      }
      // while an existing connection is being edited, a click elsewhere only ends editing - nothing is added by accident
      if (sel?.kind === 'point' && sel.id !== placedId) {
        setSel(null);
        setFxBack(true);
        return;
      }
      const sf = snapFixture(p, fixOpts.kind, walls, grid);
      const id = uid('pt');
      const k = fixtureKind(fixOpts.kind);
      mutate((f) => ({ ...f, points: [...(f.points || []), { id, kind: fixOpts.kind, x: sf.p[0], y: sf.p[1], z: r3(fixOpts.z ?? fixtureZ(fixOpts.kind, floor)), rot: sf.rot, status: fixOpts.status, count: k.multi ? fixOpts.count || 1 : 1, ...(k.combo ? comboParts(fixOpts) : {}), label: '', notes: '' }] }), { refresh: false });
      setPlacedId(id);
      setSel({ kind: 'point', id });
      return;
    }
    if (tool === 'riser') {
      const sp = snapPoint(p, snapOpts()).p;
      const id = uid('l');
      const z0 = lineOpts.rFrom ?? 0,
        z1 = lineOpts.rTo ?? floor.height;
      mutate((f) => ({ ...f, lines: [...(f.lines || []), { id, kind: lineOpts.kind, status: lineOpts.status, riser: true, pts: [[r3(sp[0]), r3(sp[1]), r3(Math.min(z0, z1))], [r3(sp[0]), r3(sp[1]), r3(Math.max(z0, z1))]], label: '', notes: '' }] }), { refresh: false });
      setSel({ kind: 'line', id });
      setTool('select');
      return;
    }
    if (tool === 'wall') {
      const sp = snapPoint(p, snapOpts(chain?.pts[chain.pts.length - 1])).p;
      if (!chain) return setChain({ pts: [sp] });
      const last = chain.pts[chain.pts.length - 1];
      if (dist(last, sp) < 0.05) return finishChain();
      const id = uid('w');
      mutate((f) => ({ ...f, walls: [...f.walls, { id, a: P3(last), b: P3(sp), t: defaults.t, ext: defaults.ext, ...(defaults.build ? { build: defaults.build } : {}), openings: [] }] }));
      if (same(sp, chain.pts[0]) && chain.pts.length > 1) return finishChain();
      setChain({ pts: [...chain.pts, sp] });
      setTyped('');
      return;
    }
    if (tool === 'roomPoly') {
      const sp = snapPoint(p, snapOpts(chain?.pts[chain.pts.length - 1])).p;
      if (chain && chain.pts.length >= 3 && dist(sp, chain.pts[0]) < 12 / view.s) return finishChain();
      setChain({ pts: [...(chain?.pts || []), sp] });
      return;
    }
    if (tool === 'room') {
      const existing = (floor.rooms || []).find((r) => r.poly && pointInPoly(p, r.poly));
      if (existing) {
        setSel({ kind: 'room', id: existing.id });
        return;
      }
      const f = faceAt(p, walls);
      if (!f) return toast('Kein geschlossener Bereich. Schließe die Wände oder zeichne den Raum als Polygon.', 'warn', 4200);
      const id = uid('r');
      const poly = roomInnerPolygon(f.poly, walls).map(P3);
      mutate((fl) => ({ ...fl, rooms: [...(fl.rooms || []), { id, name: `Raum ${(fl.rooms || []).length + 1}`, type: 'sonstiges', poly, area: null, notes: '' }] }), { refresh: false });
      setSel({ kind: 'room', id, focus: true });
      return;
    }
    if (tool === 'window' || tool === 'door' || tool === 'opening') {
      const w = hitWall(p, walls, 0.35);
      if (!w) return toast('Klicke auf eine Wand, um die Öffnung zu setzen.', 'warn');
      const { L } = wallFrame(w);
      const d = { ...OPENING_DEFAULTS[tool] };
      if (tool === 'door' && w.ext) d.w = 1.01;
      if (d.w > L - 0.1) d.w = Math.max(0.4, L - 0.1);
      let pos = distToSeg(p, w.a, w.b).t * L;
      pos = Math.max(d.w / 2 + 0.05, Math.min(L - d.w / 2 - 0.05, Math.round(pos / 0.01) * 0.01));
      const id = uid('o');
      mutate((f) => ({ ...f, walls: f.walls.map((x) => (x.id === w.id ? { ...x, openings: [...(x.openings || []), { id, type: tool, pos: r3(pos), ...d }] } : x)) }), { refresh: false });
      setSel({ kind: 'opening', id, wallId: w.id });
      return;
    }
    if (tool === 'stairs') {
      const sp = snapPoint(p, { ...snapOpts(), walls: [] }).p;
      setDrag({ kind: 'newStairs', a: sp, b: sp });
      return;
    }
    if (tool === 'measure') {
      const sp = snapPoint(p, snapOpts(measure && !measure.b ? measure.a : null)).p;
      if (!measure || measure.b) return setMeasure({ a: sp, b: null });
      if (dist(measure.a, sp) < 0.02) return;
      const id = uid('d');
      mutate((f) => ({ ...f, dims: [...(f.dims || []), { id, a: P3(measure.a), b: P3(sp), value: null, label: '' }] }), { refresh: false });
      setMeasure(null);
      setSel({ kind: 'dim', id, focus: true });
      return;
    }
    if (tool === 'underlay' && floor.underlay) {
      if (calib) {
        const pts = [...calib.pts, p];
        if (pts.length === 2) setCalib({ pts, ask: true });
        else setCalib({ pts });
        return;
      }
      setDrag({ kind: 'underlay', p0: p, u0: { ...floor.underlay }, from: deepClone(floor) });
      return;
    }
    // select tool
    if (sel?.kind === 'dim') {
      const d = dims.find((x) => x.id === sel.id);
      const end = d && ['a', 'b'].find((k) => dist(p, d[k]) < 10 / view.s);
      if (end) return setDrag({ kind: 'dimPt', id: d.id, end, from: deepClone(floor) });
    }
    if (showPhotos) {
      const hs = hitSpot(p, photoSpots, 11 / view.s);
      if (hs) {
        setSel({ kind: 'photo', id: hs.id });
        setDrag({ kind: 'spotMove', id: hs.id, p0: p, x0: hs.x, y0: hs.y, from: deepClone(floor) });
        return;
      }
    }
    const hd = hitDim(p, dims, tolM);
    if (hd) {
      setSel({ kind: 'dim', id: hd.id });
      setDrag({ kind: 'dimMove', id: hd.id, p0: p, a0: [...hd.a], b0: [...hd.b], from: deepClone(floor) });
      return;
    }
    if (showLines) {
      const hp = hitPoint(p, visPoints, 9 / view.s);
      if (hp) {
        setSel({ kind: 'point', id: hp.id });
        setDrag({ kind: 'ptMove', id: hp.id, from: deepClone(floor) });
        return;
      }
    }
    if (sel?.kind === 'line' && showLines) {
      const l = lines.find((x) => x.id === sel.id);
      if (l) {
        const hp = linePlanPts(l).find((q) => dist(p, q) < 10 / view.s);
        if (hp) {
          const idx = l.pts.map((q, i) => (same(q, hp, 0.002) ? i : -1)).filter((i) => i >= 0);
          setDrag({ kind: 'linePt', id: l.id, idx, from: deepClone(floor) });
          return;
        }
        const hl = hitLine(p, [l], tolM);
        if (hl) {
          setDrag({ kind: 'lineMove', id: l.id, p0: p, pts0: l.pts.map((q) => [...q]), from: deepClone(floor) });
          return;
        }
      }
    }
    // a click right inside a piece of furniture beats a line running next to or under it
    if (showFurn && !hitWall(p, walls, 0)) {
      const hf = hitFurniture(p, furniture, 0);
      if (hf) {
        setSel({ kind: 'furn', id: hf.id });
        setDrag({ kind: 'furnMove', id: hf.id, p0: p, x0: hf.x, y0: hf.y, from: deepClone(floor) });
        return;
      }
    }
    if (showLines) {
      const hl = hitLine(p, visLines, tolM);
      if (hl) {
        setSel({ kind: 'line', id: hl.line.id });
        setDrag({ kind: 'lineMove', id: hl.line.id, p0: p, pts0: hl.line.pts.map((q) => [...q]), from: deepClone(floor) });
        return;
      }
    }
    if (sel?.kind === 'wall') {
      const w = walls.find((x) => x.id === sel.id);
      if (w) {
        for (const end of ['a', 'b'])
          if (dist(p, w[end]) < 10 / view.s) {
            setDrag({ kind: 'end', wallId: w.id, end, orig: [...w[end]], links: linkedEnds(walls, w[end]), from: deepClone(floor) });
            return;
          }
      }
    }
    if (showFurn && !hitWall(p, walls, 0)) {
      const hf = hitFurniture(p, furniture, 6 / view.s);
      if (hf) {
        setSel({ kind: 'furn', id: hf.id });
        setDrag({ kind: 'furnMove', id: hf.id, p0: p, x0: hf.x, y0: hf.y, from: deepClone(floor) });
        return;
      }
    }
    const ho = hitOpening(p, walls, tolM);
    if (ho) {
      setSel({ kind: 'opening', id: ho.opening.id, wallId: ho.wall.id });
      setDrag({ kind: 'opening', wallId: ho.wall.id, id: ho.opening.id, from: deepClone(floor) });
      return;
    }
    const hw = hitWall(p, walls, tolM);
    if (hw) {
      setSel({ kind: 'wall', id: hw.id });
      setDrag({ kind: 'wall', wallId: hw.id, p0: p, a0: [...hw.a], b0: [...hw.b], linksA: linkedEnds(walls, hw.a, hw.id), linksB: linkedEnds(walls, hw.b, hw.id), from: deepClone(floor) });
      return;
    }
    const st = (floor.items || []).find((it) => it.type === 'stairs' && pointInPoly(p, stairPoly(it)));
    if (st) {
      setSel({ kind: 'item', id: st.id });
      setDrag({ kind: 'item', id: st.id, p0: p, x0: st.x, y0: st.y, from: deepClone(floor) });
      return;
    }
    const rm = (floor.rooms || []).find((r) => r.poly && pointInPoly(p, r.poly));
    if (rm) {
      setSel({ kind: 'room', id: rm.id });
      return;
    }
    setDrag({ kind: 'pan', x0: e.clientX, y0: e.clientY, view: { ...view }, clear: true });
  };

  const onMove = (e) => {
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch.current && pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const pc = pinch.current;
      const rect = svgRef.current.getBoundingClientRect();
      const k = d / pc.d;
      const s = Math.max(6, Math.min(400, pc.view.s * k));
      const mx = pc.cx - rect.left,
        my = pc.cy - rect.top;
      const ncx = (a.x + b.x) / 2 - rect.left,
        ncy = (a.y + b.y) / 2 - rect.top;
      setView({ s, tx: ncx - (mx - pc.view.tx) * (s / pc.view.s), ty: ncy - (my - pc.view.ty) * (s / pc.view.s) });
      return;
    }
    const p = toWorld(e);
    if (!drag) {
      if (tool === 'wall' || tool === 'roomPoly' || tool === 'measure' || tool === 'stairs' || tool === 'line' || tool === 'riser') {
        const from = tool === 'measure' ? (measure && !measure.b ? measure.a : null) : chain?.pts[chain.pts.length - 1];
        setCursor(snapPoint(p, snapOpts(from)));
      } else if (tool === 'window' || tool === 'door' || tool === 'opening') {
        const w = hitWall(p, walls, 0.35);
        setCursor(w ? { p, wall: w } : null);
      } else if (tool === 'fixture' && e.pointerType !== 'touch') {
        // hovering an existing connection: it would be edited; elsewhere a preview of the new one
        const hp = hitPoint(p, visPoints, 9 / view.s);
        const editing = sel?.kind === 'point' && sel.id !== placedId;
        if (hp) setCursor({ p, hoverPt: hp.id });
        else if (editing) setCursor(null);
        else {
          const sf = snapFixture(p, fixOpts.kind, walls, grid);
          setCursor({ p, fix: { kind: fixOpts.kind, x: sf.p[0], y: sf.p[1] } });
        }
      } else if (tool === 'furniture' && e.pointerType !== 'touch') {
        setCursor(hitFurniture(p, furniture, 6 / view.s) ? null : { p, furn: { id: 'ghost', ...placeFurniture(furnKey, p, walls, grid, furniture) } });
      } else if (cursor) setCursor(null);
      return;
    }
    if (drag.kind === 'pan') {
      const dx = e.clientX - drag.x0,
        dy = e.clientY - drag.y0;
      if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
      setView({ ...drag.view, tx: drag.view.tx + dx, ty: drag.view.ty + dy });
      return;
    }
    const f = deepClone(drag.from);
    if (drag.kind === 'end') {
      const others = drag.from.walls.filter((w) => !drag.links.some((l) => l.id === w.id));
      const w0 = f.walls.find((w) => w.id === drag.wallId);
      const fixed = drag.end === 'a' ? w0.b : w0.a;
      const sp = snapPoint(p, { from: fixed, walls: others, s: view.s, grid, ortho }).p;
      for (const w of f.walls) for (const end of ['a', 'b']) if (drag.links.some((l) => l.id === w.id && l.end === end)) w[end] = sp;
      save(f, { undo: false });
      drag.moved = true;
      return;
    }
    if (drag.kind === 'wall') {
      const w = f.walls.find((x) => x.id === drag.wallId);
      const { n } = wallFrame({ a: drag.a0, b: drag.b0 });
      let d = sub(p, drag.p0);
      const along = d[0] * n[0] + d[1] * n[1];
      const step = Math.round(along / grid) * grid;
      d = mul(n, step);
      if (Math.abs(step) < 1e-6) return;
      const na = P3(add(drag.a0, d)),
        nb = P3(add(drag.b0, d));
      for (const x of f.walls) {
        for (const end of ['a', 'b']) {
          if (drag.linksA.some((l) => l.id === x.id && l.end === end)) x[end] = na;
          if (drag.linksB.some((l) => l.id === x.id && l.end === end)) x[end] = nb;
        }
      }
      w.a = na;
      w.b = nb;
      save(f, { undo: false });
      drag.moved = true;
      return;
    }
    if (drag.kind === 'opening') {
      const w = f.walls.find((x) => x.id === drag.wallId);
      const o = w.openings.find((x) => x.id === drag.id);
      const { L } = wallFrame(w);
      const pos = distToSeg(p, w.a, w.b).t * L;
      o.pos = r3(Math.max(o.w / 2, Math.min(L - o.w / 2, Math.round(pos / 0.01) * 0.01)));
      save(f, { undo: false, refresh: false });
      drag.moved = true;
      return;
    }
    if (drag.kind === 'linePt') {
      const l = f.lines.find((x) => x.id === drag.id);
      const sp = snapPoint(p, snapOpts()).p;
      for (const i of drag.idx) l.pts[i] = [r3(sp[0]), r3(sp[1]), l.pts[i][2] ?? 0];
      l.auto = false;
      save(f, { undo: false, refresh: false });
      drag.moved = true;
      return;
    }
    if (drag.kind === 'dimPt') {
      const d = f.dims.find((x) => x.id === drag.id);
      d[drag.end] = P3(snapPoint(p, snapOpts(d[drag.end === 'a' ? 'b' : 'a'])).p);
      save(f, { undo: false, refresh: false });
      drag.moved = true;
      return;
    }
    if (drag.kind === 'dimMove') {
      const d = f.dims.find((x) => x.id === drag.id);
      const dx = Math.round((p[0] - drag.p0[0]) / grid) * grid,
        dy = Math.round((p[1] - drag.p0[1]) / grid) * grid;
      if (!dx && !dy && !drag.moved) return;
      d.a = P3([drag.a0[0] + dx, drag.a0[1] + dy]);
      d.b = P3([drag.b0[0] + dx, drag.b0[1] + dy]);
      save(f, { undo: false, refresh: false });
      drag.moved = true;
      return;
    }
    if (drag.kind === 'ptMove') {
      const q = f.points.find((x) => x.id === drag.id);
      const sf = snapFixture(p, q.kind, f.walls || [], grid);
      if (!drag.moved && dist(sf.p, [q.x, q.y]) < 0.02) return;
      Object.assign(q, { x: sf.p[0], y: sf.p[1], rot: sf.rot });
      save(f, { undo: false, refresh: false });
      drag.moved = true;
      return;
    }
    if (drag.kind === 'lineMove') {
      const l = f.lines.find((x) => x.id === drag.id);
      const dx = Math.round((p[0] - drag.p0[0]) / grid) * grid,
        dy = Math.round((p[1] - drag.p0[1]) / grid) * grid;
      if (!dx && !dy && !drag.moved) return;
      l.pts = drag.pts0.map((q) => [r3(q[0] + dx), r3(q[1] + dy), q[2] ?? 0]);
      l.auto = false;
      save(f, { undo: false, refresh: false });
      drag.moved = true;
      return;
    }
    if (drag.kind === 'furnMove') {
      const it = (f.furniture || []).find((x) => x.id === drag.id);
      if (!it) return;
      const nx = r3(Math.round((drag.x0 + p[0] - drag.p0[0]) / grid) * grid),
        ny = r3(Math.round((drag.y0 + p[1] - drag.p0[1]) / grid) * grid);
      if (!drag.moved && Math.hypot(nx - drag.x0, ny - drag.y0) < 0.02) return;
      Object.assign(it, { x: nx, y: ny });
      // magnetic walls and neighbouring pieces (a row of kitchen cabinets closes up); hold Alt to place freely
      if (!e.altKey) {
        const sn = snapPiece(it, f.walls || [], f.furniture || []);
        Object.assign(it, { x: sn.x, y: sn.y });
      }
      save(f, { undo: false, refresh: false });
      drag.moved = true;
      return;
    }
    if (drag.kind === 'furnRot') {
      const it = (f.furniture || []).find((x) => x.id === drag.id);
      if (!it) return;
      const dx = p[0] - it.x,
        dy = p[1] - it.y;
      if (Math.hypot(dx, dy) < 0.05) return;
      const step = e.shiftKey ? 1 : 15;
      it.rot = normRot(Math.round(((Math.atan2(-dx, dy) * 180) / Math.PI) / step) * step);
      save(f, { undo: false, refresh: false });
      drag.moved = true;
      return;
    }
    if (drag.kind === 'furnSize') {
      const it = (f.furniture || []).find((x) => x.id === drag.id);
      if (!it) return;
      const r = ((it.rot || 0) * Math.PI) / 180;
      const ux = [Math.cos(r), Math.sin(r)],
        uy = [-Math.sin(r), Math.cos(r)];
      const rel = sub(p, drag.anchor);
      const step = Math.min(grid, 0.05);
      const w = Math.max(0.05, r3(Math.round((rel[0] * ux[0] + rel[1] * ux[1]) / step) * step));
      const d = Math.max(0.05, r3(Math.round((rel[0] * uy[0] + rel[1] * uy[1]) / step) * step));
      Object.assign(it, { w, d, x: r3(drag.anchor[0] + (ux[0] * w) / 2 + (uy[0] * d) / 2), y: r3(drag.anchor[1] + (ux[1] * w) / 2 + (uy[1] * d) / 2) });
      save(f, { undo: false, refresh: false });
      drag.moved = true;
      return;
    }
    if (drag.kind === 'spotMove') {
      const sp = (f.photoSpots || []).find((x) => x.id === drag.id);
      if (!sp) return;
      const nx = r3(drag.x0 + p[0] - drag.p0[0]),
        ny = r3(drag.y0 + p[1] - drag.p0[1]);
      if (!drag.moved && Math.hypot(nx - drag.x0, ny - drag.y0) < 0.03) return;
      Object.assign(sp, { x: nx, y: ny });
      save(f, { undo: false, refresh: false });
      drag.moved = true;
      return;
    }
    if (drag.kind === 'item') {
      const it = f.items.find((x) => x.id === drag.id);
      it.x = r3(Math.round((drag.x0 + p[0] - drag.p0[0]) / grid) * grid);
      it.y = r3(Math.round((drag.y0 + p[1] - drag.p0[1]) / grid) * grid);
      save(f, { undo: false, refresh: false });
      drag.moved = true;
      return;
    }
    if (drag.kind === 'underlay') {
      f.underlay = { ...drag.u0, x: r3(drag.u0.x + p[0] - drag.p0[0]), y: r3(drag.u0.y + p[1] - drag.p0[1]) };
      save(f, { undo: false, refresh: false });
      drag.moved = true;
      return;
    }
    if (drag.kind === 'newStairs') {
      setDrag({ ...drag, b: snapPoint(p, { ...snapOpts(), walls: [] }).p });
    }
  };

  const onUp = (e) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
    if (!drag) return;
    if (drag.kind === 'pan' && drag.clear && !drag.moved) {
      setSel(null);
      clearFocus();
    }
    if (drag.moved && drag.from) {
      hist.current.undo.push(JSON.stringify(drag.from));
      hist.current.redo = [];
    }
    if (drag.kind === 'newStairs') {
      const x = Math.min(drag.a[0], drag.b[0]),
        y = Math.min(drag.a[1], drag.b[1]);
      const W = Math.abs(drag.b[0] - drag.a[0]),
        H = Math.abs(drag.b[1] - drag.a[1]);
      if (W > 0.4 && H > 0.4) {
        const vertical = H >= W;
        const id = uid('s');
        mutate((f) => ({ ...f, items: [...(f.items || []), { id, type: 'stairs', x: r3(x), y: r3(y), w: r3(vertical ? W : H), l: r3(vertical ? H : W), dir: vertical ? 'n' : 'e' }] }), { refresh: false });
        setSel({ kind: 'item', id });
        setTool('select');
      }
    }
    setDrag(null);
  };

  // typed length while drawing a line: next point at that distance towards the cursor
  const applyTypedLine = () => {
    const L = parseNum(typed);
    if (!chain || !L || L <= 0) return;
    const last = chain.pts[chain.pts.length - 1];
    const target = cursor?.p || add(last, [1, 0]);
    const dir = norm(sub(target, [last[0], last[1]]));
    if (!len(dir)) return;
    const sp = P3(add([last[0], last[1]], mul(dir, L)));
    setChain({ pts: lineStep(chain.pts, sp, zoneZ(lineOpts, floor)) });
    setTyped('');
  };

  // typed length while drawing walls
  const applyTyped = () => {
    const L = parseNum(typed);
    if (!chain || !L || L <= 0) return;
    const last = chain.pts[chain.pts.length - 1];
    const target = cursor?.p || add(last, [1, 0]);
    const dir = norm(sub(target, last));
    if (!len(dir)) return;
    const sp = P3(add(last, mul(dir, L)));
    const id = uid('w');
    mutate((f) => ({ ...f, walls: [...f.walls, { id, a: P3(last), b: sp, t: defaults.t, ext: defaults.ext, ...(defaults.build ? { build: defaults.build } : {}), openings: [] }] }));
    setChain({ pts: [...chain.pts, sp] });
    setTyped('');
  };

  // ---------- underlay ----------
  const ulUrl = floor.underlay ? (floor.underlay.assetId ? blobUrl(floor.underlay.assetId) : data.underlays?.[floor.id]?.dataUrl) : null;
  const fileRef = useRef(null);
  const uploadUnderlay = async (file) => {
    if (!file.type.startsWith('image/')) return toast('Bitte ein Bild (JPG/PNG) hochladen. PDF-Pläne vorher als Bild exportieren oder fotografieren.', 'warn', 5000);
    const img = await new Promise((res) => {
      const u = URL.createObjectURL(file);
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = () => res(null);
      i.src = u;
    });
    if (!img) return toast('Bild konnte nicht gelesen werden.', 'err');
    const aspect = img.height / img.width;
    const bb = walls.length ? bbox(walls.flatMap((w) => [w.a, w.b])) : { minX: 0, minY: 0, w: 12 };
    // an underlay whose image is still missing keeps its calibration
    const keep = floor.underlay && !floor.underlay.assetId && !data.underlays?.[floor.id] ? floor.underlay : null;
    const base = keep
      ? { x: keep.x, y: keep.y, w: keep.w, aspect, rot: keep.rot || 0, opacity: keep.opacity ?? 0.55 }
      : { x: r3(bb.minX - 1), y: r3(bb.minY - 1), w: r3(Math.max(12, bb.w + 2)), aspect, rot: 0, opacity: 0.55 };
    const assets = await getAssets();
    try {
      if (assets) {
        if (!(await fileAllowed(file, ['image/png', 'image/jpeg', 'image/webp', 'image/gif']))) return toast('Als Grundriss-Vorlage gehen Bilder (JPG, PNG, WebP).', 'warn', 5000);
        const res = await assets.upload(file, { type: file.type });
        mutate((f) => ({ ...f, underlay: { ...base, assetId: res.id } }), { refresh: false });
      } else {
        const mode = getState().mode;
        const blob = await downscaleImage(file, mode === 'db' ? 1200 : 1800, mode === 'db' ? 0.6 : 0.75);
        const dataUrl = await new Promise((res) => {
          const r = new FileReader();
          r.onload = () => res(r.result);
          r.readAsDataURL(blob);
        });
        if (mode === 'db' && dataUrl.length > 240000) return toast('Das Bild ist zu groß. Verwende einen kleineren Ausschnitt.', 'warn');
        putDoc('underlays', floor.id, { id: floor.id, dataUrl }, 50);
        mutate((f) => ({ ...f, underlay: { ...base, assetId: null } }), { refresh: false });
      }
      setTool('underlay');
      if (keep) return toast('Plan geladen und an der gespeicherten Position eingepasst.');
      setCalib({ pts: [] });
      toast('Plan geladen. Klicke zwei Punkte mit bekanntem Abstand, um den Maßstab festzulegen.', 'ok', 6000);
    } catch (e) {
      toast('Hochladen fehlgeschlagen.', 'err');
    }
  };
  const applyCalibration = (meters) => {
    const [p1, p2] = calib.pts;
    const d = dist(p1, p2);
    if (!meters || d < 0.01) return setCalib(null);
    const k = meters / d;
    mutate((f) => {
      const u = f.underlay;
      // scale around p1 so the first clicked point stays in place
      return { ...f, underlay: { ...u, x: r3(p1[0] - (p1[0] - u.x) * k), y: r3(p1[1] - (p1[1] - u.y) * k), w: r3(u.w * k) } };
    }, { refresh: false });
    setCalib(null);
    toast(`Maßstab gesetzt: ${fmtFixed(meters, 2)} m`);
  };

  // ---------- render ----------
  const { s, tx, ty } = view;
  const px = (n) => n / s;
  const selWall = sel?.kind === 'wall' ? walls.find((w) => w.id === sel.id) : null;
  const selOpening = sel?.kind === 'opening' ? walls.find((w) => w.id === sel.wallId)?.openings?.find((o) => o.id === sel.id) : null;
  const selRoom = sel?.kind === 'room' ? (floor.rooms || []).find((r) => r.id === sel.id) : null;
  const selItem = sel?.kind === 'item' ? (floor.items || []).find((r) => r.id === sel.id) : null;
  const selLine = sel?.kind === 'line' ? lines.find((l) => l.id === sel.id) : null;
  const selPoint = sel?.kind === 'point' ? points.find((q) => q.id === sel.id) : null;
  const fixEditing = tool === 'fixture' && !!selPoint && selPoint.id !== placedId;
  const selDim = sel?.kind === 'dim' ? dims.find((d) => d.id === sel.id) : null;
  const selFurn = sel?.kind === 'furn' ? furniture.find((x) => x.id === sel.id) : null;
  const selSpot = sel?.kind === 'photo' ? photoSpots.find((x) => x.id === sel.id) : null;
  const hlRoom = hlSide ? (floor.rooms || []).find((r) => r.id === hlSide.roomId) || null : null;
  const focusSel = !ctx && ui.selection?.type === 'room' && ui.selection.floorId === floor.id ? ui.selection : null;
  const focus = focusSel ? roomFocus((floor.rooms || []).find((r) => r.id === focusSel.roomId), floor) : null;
  const fade = (belongs) => (focus && !belongs ? 'is-faded' : undefined);
  const focusDims = focus ? roomDims(focus.room, floor) : null;
  const hiddenSet = new Set(ui.hiddenWalls || []);
  const hints = {
    select: selFurn ? 'Möbel ziehen verschiebt es (rastet an Wänden und an Nachbarmöbeln ein, Alt = frei), runder Griff dreht, Eckquadrat ändert die Größe. R dreht um 90°, M spiegelt, Pfeiltasten verschieben um 1 cm.' : 'Klicken wählt Wände, Öffnungen, Räume, Treppen und Möbel. Wand ziehen verschiebt sie, Endpunkte ziehen ändert die Länge. Leere Fläche ziehen verschiebt die Ansicht.',
    furniture: `${furnType(furnKey).name} (${Math.round(furnType(furnKey).w * 100)} × ${Math.round(furnType(furnKey).d * 100)} cm): in den Grundriss klicken zum Platzieren. Ziehen verschiebt, runder Griff dreht, Eckquadrat ändert die Größe.`,
    wall: chain ? 'Weiter klicken für die nächste Wand · Länge eintippen + Enter · Esc oder Doppelklick beendet' : 'Startpunkt klicken. Punkte rasten an Wandenden und auf Wänden ein.',
    room: 'In einen geschlossenen Bereich klicken – der Raum wird aus den Wänden erkannt.',
    roomPoly: 'Eckpunkte klicken, ersten Punkt erneut klicken oder Enter zum Schließen.',
    window: 'Auf eine Wand klicken, um ein Fenster zu setzen.',
    door: 'Auf eine Wand klicken, um eine Tür zu setzen.',
    opening: 'Auf eine Wand klicken, um einen Durchgang zu setzen.',
    stairs: 'Rechteck aufziehen. Richtung danach rechts einstellen.',
    measure: measure && !measure.b ? 'Jetzt den Endpunkt klicken. Punkte rasten an Wänden, Tür- und Fensterkanten ein.' : 'Anfang und Ende klicken – z. B. Türbreite oder Abstand zwischen zwei Fenstern. Den vor Ort gemessenen Wert trägst du danach rechts ein.',
    line: chain ? 'Weiter klicken für den nächsten Punkt · Länge eintippen + Enter setzt das nächste Stück in Cursorrichtung · Höhe rechts ändern = senkrechtes Stück · Doppelklick beendet' : 'Startpunkt der Leitung klicken. Punkte rasten an Wänden ein. Art und Höhe stellst du rechts ein.',
    fixture: fixEditing
      ? 'Du bearbeitest einen vorhandenen Anschluss. Ein Klick ins Leere beendet das Bearbeiten – danach setzt jeder Klick einen neuen Anschluss.'
      : `Neu setzen: ${fixtureKind(fixOpts.kind).wall ? 'Klicke neben die Wand, an der der Anschluss sitzt – er rastet auf dieser Wandseite ein.' : 'Klicke die Stelle im Raum, an der die Lampe hängt.'} Einen vorhandenen Anschluss antippen, um ihn zu bearbeiten.`,
    riser: 'Klicke die Stelle, an der die Leitung senkrecht verläuft (z. B. Steigleitung, Fallrohr). Von- und Bis-Höhe stellst du rechts ein.',
    photo: 'Klicke die Stelle, die du fotografierst (z. B. eine Wand vor dem Verputzen). Rechts nimmst du dann Fotos auf – vorher, währenddessen und nachher. Ziehen verschiebt den Punkt.',
    underlay: calib ? (calib.pts.length ? 'Jetzt den zweiten Punkt klicken.' : 'Ersten Punkt einer bekannten Strecke auf dem Plan klicken (z. B. Außenmaß).') : 'Plan ziehen verschiebt ihn. Maßstab über „Kalibrieren“ festlegen.',
  };

  return (
    <>
      <div className="plan-main">
        <PlanToolbar
          tool={tool}
          ctx={!!ctx}
          onTool={(t) => {
            setTool(t);
            setFxBack(false);
            if (t !== 'select') setSel(null);
            setChain(null);
            setMeasure(null);
            setCalib(null);
            setCursor(null);
            if (t === 'line' || t === 'riser' || t === 'fixture') setUI({ planLines: true });
          }}
        />
        <div className="plan-canvas" ref={boxRef}>
          <div className="plan-quick">
            {elecOpen ? <ElecExportDialog data={data} floor={floor} filter={instF} roomId={focus?.room?.id || selRoom?.id || null} onClose={() => setElecOpen(false)} /> : null}
            {showLines && lines.length + points.length > 0 ? <InstallFilter className="plan-instfilter" /> : null}
            <IconBtn icon={showLines ? 'eye' : 'eyeOff'} label={showLines ? 'Leitungen und Anschlüsse ausblenden' : 'Leitungen und Anschlüsse einblenden'} active={showLines && lines.length + points.length > 0} onClick={() => setUI({ planLines: !showLines })} />
            <IconBtn icon="sofa" className={showFurn ? '' : 'is-struck'} label={showFurn ? 'Möbel ausblenden' : 'Möbel einblenden'} active={showFurn && furniture.length > 0} aria-pressed={showFurn} onClick={() => { if (showFurn && selFurn) setSel(null); setUI({ planFurniture: !showFurn }); }} />
            {photoSpots.length ? <IconBtn icon="camera" className={showPhotos ? '' : 'is-struck'} label={showPhotos ? 'Fotopunkte ausblenden' : 'Fotopunkte einblenden'} active={showPhotos} aria-pressed={showPhotos} onClick={() => { if (showPhotos && selSpot) setSel(null); setUI({ planPhotos: !showPhotos }); }} /> : null}
            {!ctx ? <IconBtn icon="download" label="Elektroplan exportieren (PDF oder JPEG)" className="plan-elec-btn" onClick={() => setElecOpen(true)} /> : null}
            <IconBtn icon="undo" label="Rückgängig (Strg+Z)" onClick={undo} disabled={!hist.current.undo.length} />
            <IconBtn icon="redo" label="Wiederholen (Strg+Y)" onClick={redo} disabled={!hist.current.redo.length} />
            <FullBtn />
          </div>
          {focus ? (
            <div className="plan-focus" role="status">
              <span className="plan-focus-dot" aria-hidden="true" />
              <span className="plan-focus-txt">
                Fokus: <b>{focus.room.name || roomType(focus.room.type).name}</b> · {fmtFixed(roomArea(focus.room), 1)} m²
                {focusDims ? ` · ${focusDims.rect ? '' : 'max. '}${fmtFixed(focusDims.width, 2)} × ${fmtFixed(focusDims.depth, 2)} m` : ''}
                {focusDims?.height ? ` · ${fmtFixed(focusDims.height, 2)} m hoch` : ''}
              </span>
              <RoomFixtures floor={floor} room={focus.room} filter={instF} compact />
              <button type="button" className="plan-focus-x" aria-label="Fokus aufheben" title="Fokus aufheben (Esc)" onClick={() => { setSel(null); clearFocus(); }}>
                <Icon name="x" size={14} />
              </button>
            </div>
          ) : null}
          <svg
            ref={svgRef}
            width={size.w}
            height={size.h}
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
            onDoubleClick={() => chain && finishChain()}
            onContextMenu={(e) => e.preventDefault()}
            style={{ cursor: tool === 'select' ? (drag?.kind === 'pan' ? 'grabbing' : 'default') : tool === 'underlay' && !calib ? 'move' : 'crosshair' }}
            role="application"
            aria-label={`Grundriss ${floor.name}`}
          >
            <g transform={`translate(${tx},${ty}) scale(${s})`}>
              <Grid view={view} size={size} />
              {ulUrl ? (
                <image
                  href={ulUrl}
                  x={floor.underlay.x}
                  y={floor.underlay.y}
                  width={floor.underlay.w}
                  height={floor.underlay.w * (floor.underlay.aspect || 0.7)}
                  opacity={floor.underlay.opacity ?? 0.5}
                  transform={floor.underlay.rot ? `rotate(${floor.underlay.rot} ${floor.underlay.x} ${floor.underlay.y})` : undefined}
                  preserveAspectRatio="none"
                  style={{ pointerEvents: 'none' }}
                />
              ) : null}
              {guide ? <rect x={guide.x} y={guide.y} width={guide.w} height={guide.d} fill="none" stroke="var(--ink-3)" strokeWidth={px(1.2)} strokeDasharray={`${px(6)} ${px(4)}`} /> : null}
              {below
                ? (below.walls || []).map((w) => <line key={'g' + w.id} x1={w.a[0]} y1={w.a[1]} x2={w.b[0]} y2={w.b[1]} className="svg-ghost" strokeWidth={w.t} opacity="0.35" />)
                : null}
              {(floor.rooms || []).map((r) => (
                <polygon
                  key={r.id}
                  points={ptsAttr(r.poly || [])}
                  fill={ROOM_COLORS[r.type] || ROOM_COLORS.sonstiges}
                  className={`svg-room ${sel?.id === r.id ? 'sel' : ''} ${focus ? (focus.room.id === r.id ? 'is-focus' : 'is-faded') : ''}`}
                  strokeWidth={sel?.id === r.id ? px(2) : focus?.room.id === r.id ? px(2.5) : 0}
                  vectorEffect="non-scaling-stroke"
                />
              ))}
              {showFurn ? <PlanFurniture list={furniture} sel={sel} px={px} faded={focus ? (f) => !focus.furn.has(f.id) : null} /> : null}
              {(floor.items || [])
                .filter((it) => it.type === 'stairs')
                .map((it) => {
                  const poly = stairPoly(it);
                  const steps = Math.max(3, Math.round(floor.height / 0.18));
                  const lines = [];
                  for (let k = 1; k < steps; k++) {
                    const t = k / steps;
                    if (it.dir === 'n' || it.dir === 's') lines.push(<line key={k} x1={it.x} x2={it.x + it.w} y1={it.y + it.l * t} y2={it.y + it.l * t} />);
                    else lines.push(<line key={k} y1={it.y} y2={it.y + it.w} x1={it.x + it.l * t} x2={it.x + it.l * t} />);
                  }
                  const c = [it.x + (it.dir === 'e' || it.dir === 'w' ? it.l : it.w) / 2, it.y + (it.dir === 'e' || it.dir === 'w' ? it.w : it.l) / 2];
                  const ang = { n: -90, s: 90, e: 0, w: 180 }[it.dir] || -90;
                  return (
                    <g key={it.id} className={fade(focus?.items.has(it.id))}>
                      <polygon points={ptsAttr(poly)} className="svg-stairs" strokeWidth={px(sel?.id === it.id ? 2.5 : 1)} style={sel?.id === it.id ? { stroke: 'var(--accent)' } : undefined} />
                      <g stroke="var(--ink-3)" strokeWidth={px(1)}>
                        {lines}
                      </g>
                      <g transform={`translate(${c[0]},${c[1]}) rotate(${ang})`}>
                        <line x1={-Math.min(it.l, 2) / 2.4} x2={Math.min(it.l, 2) / 2.4} y1={0} y2={0} stroke="var(--ink-2)" strokeWidth={px(1.5)} />
                        <path d={`M${Math.min(it.l, 2) / 2.4},0 l${-px(8)},${-px(5)} l0,${px(10)} z`} fill="var(--ink-2)" />
                      </g>
                    </g>
                  );
                })}
              {walls.map((w) => (
                <g key={w.id} className={fade(focus?.walls.has(w.id))}>
                  <title>{wallTitle(w)}</title>
                  {wallSolidPolys(w).map((poly, i) => (
                    <polygon key={i} points={ptsAttr(poly)} className={`svg-wall ${w.ext ? 'ext' : ''} ${sel?.kind === 'wall' && sel.id === w.id ? 'sel' : ''} ${!ctx && hiddenSet.has(w.id) ? 'is-hidden3d' : ''}`} style={w.build && !(sel?.kind === 'wall' && sel.id === w.id) ? { fill: wallBuild(w.build)?.color } : undefined} />
                  ))}
                  {(w.openings || []).map((o) => {
                    const { u, n } = wallFrame(w);
                    const c = add(w.a, mul(u, o.pos));
                    const h = w.t / 2;
                    const a0 = add(c, mul(u, -o.w / 2)),
                      a1 = add(c, mul(u, o.w / 2));
                    const isSel = sel?.kind === 'opening' && sel.id === o.id;
                    const rect = [add(a0, mul(n, h)), add(a1, mul(n, h)), add(a1, mul(n, -h)), add(a0, mul(n, -h))];
                    if (o.type === 'window')
                      return (
                        <g key={o.id}>
                          <polygon points={ptsAttr(rect)} className="svg-window" strokeWidth={px(isSel ? 2.5 : 1.2)} style={isSel ? { stroke: 'var(--accent)' } : undefined} />
                          <line x1={a0[0]} y1={a0[1]} x2={a1[0]} y2={a1[1]} stroke="var(--info)" strokeWidth={px(1.2)} />
                        </g>
                      );
                    if (o.type === 'door') {
                      const side = o.flip ? -1 : 1;
                      const hinge = o.hinge === 'b' ? a1 : a0;
                      const other = o.hinge === 'b' ? a0 : a1;
                      const leaf = add(hinge, mul(n, side * o.w));
                      const sweep = (o.hinge === 'b') !== (side < 0) ? 1 : 0;
                      return (
                        <g key={o.id}>
                          <polygon points={ptsAttr(rect)} fill="var(--surface-2)" stroke={isSel ? 'var(--accent)' : 'none'} strokeWidth={px(2.5)} />
                          <line x1={hinge[0]} y1={hinge[1]} x2={leaf[0]} y2={leaf[1]} className="svg-door" strokeWidth={px(1.6)} />
                          <path d={`M${leaf[0]},${leaf[1]} A${o.w},${o.w} 0 0 ${sweep} ${other[0]},${other[1]}`} className="svg-door" strokeWidth={px(1)} strokeDasharray={`${px(3)} ${px(2)}`} />
                        </g>
                      );
                    }
                    return <polygon key={o.id} points={ptsAttr(rect)} fill="var(--surface-2)" stroke={isSel ? 'var(--accent)' : 'var(--ink-3)'} strokeWidth={px(1)} strokeDasharray={`${px(3)} ${px(3)}`} />;
                  })}
                </g>
              ))}
              {(floor.rooms || []).map((r) => {
                if (!r.poly?.length) return null;
                const lp = labelPoint(r.poly);
                const fs = Math.min(px(13), 0.45);
                return (
                  <g key={'l' + r.id} className={fade(focus?.room.id === r.id)}>
                    <text x={lp[0]} y={lp[1] - fs * 0.15} textAnchor="middle" className="svg-room-label" fontSize={fs} fontWeight="600">
                      {r.name}
                    </text>
                    <text x={lp[0]} y={lp[1] + fs * 1.05} textAnchor="middle" className="svg-room-area" fontSize={fs * 0.82}>
                      {fmtFixed(roomArea(r), 2)} m²{r.locked ? ' · gemessen' : ''}
                    </text>
                  </g>
                );
              })}
              {showLines ? <PassingRisers floor={floor} floors={floors} px={px} filter={instF} /> : null}
              {showLines ? <PlanLines lines={visLines} sel={sel} px={px} faded={focus ? (l) => !focus.lines.has(l.id) : null} /> : null}
              {showLines ? <PlanPoints points={visPoints} sel={sel} px={px} faded={focus ? (q) => !focus.points.has(q.id) : null} editId={fixEditing ? selPoint.id : null} newId={tool === 'fixture' && !fixEditing ? placedId : null} /> : null}
              {focus ? <RoomDims room={focus.room} px={px} /> : null}
              {showPhotos && photoSpots.length ? <PlanPhotoSpots spots={photoSpots} counts={photoCounts} sel={sel} px={px} faded={focus ? (q) => !inRoom(focus.room, q.x, q.y) : null} /> : null}
              {chain && tool === 'line' ? <LinePreview pts={chain.pts} cursor={cursor?.p} kind={lineOpts.kind} px={px} /> : null}
              {cursor?.furn && tool === 'furniture' ? <FurnitureSymbol f={cursor.furn} px={px} ghost /> : null}
              {tool === 'fixture' && cursor?.fix ? <FixtureGhost {...cursor.fix} px={px} /> : null}
              {tool === 'fixture' && cursor?.hoverPt ? <FixtureHover pt={points.find((q) => q.id === cursor.hoverPt)} px={px} /> : null}
              {selFurn && showFurn ? <FurnitureHandles f={selFurn} px={px} s={s} /> : null}
              {selWall ? <WallDims w={selWall} px={px} /> : null}
              {hlRoom && hlRoom.poly?.[hlSide.i] ? <SideHighlight room={hlRoom} i={hlSide.i} walls={walls.filter((w) => (hlSide.wallIds || []).includes(w.id))} px={px} /> : null}
              {selWall
                ? ['a', 'b'].map((end) => <circle key={end} cx={selWall[end][0]} cy={selWall[end][1]} r={px(6)} className="svg-handle" strokeWidth={px(2)} />)
                : null}
              {chain && cursor && (tool === 'wall' || tool === 'roomPoly') ? (
                <DrawPreview chain={chain} cursor={cursor} px={px} t={tool === 'wall' ? defaults.t : null} />
              ) : null}
              {chain && tool === 'roomPoly' ? <polyline points={ptsAttr(chain.pts)} fill="none" className="svg-preview" strokeWidth={px(2)} /> : null}
              {cursor && (tool === 'wall' || tool === 'roomPoly' || tool === 'measure' || tool === 'stairs' || tool === 'line' || tool === 'riser') ? (
                <g>
                  <circle cx={cursor.p[0]} cy={cursor.p[1]} r={px(cursor.kind === 'end' ? 7 : 5)} className="svg-snap" strokeWidth={px(2)} />
                  {cursor.kind === 'on' ? <rect x={cursor.p[0] - px(4)} y={cursor.p[1] - px(4)} width={px(8)} height={px(8)} className="svg-snap" strokeWidth={px(1.5)} /> : null}
                </g>
              ) : null}
              {cursor?.wall && (tool === 'window' || tool === 'door' || tool === 'opening') ? <OpeningGhost w={cursor.wall} p={cursor.p} type={tool} px={px} /> : null}
              {drag?.kind === 'newStairs' ? (
                <rect x={Math.min(drag.a[0], drag.b[0])} y={Math.min(drag.a[1], drag.b[1])} width={Math.abs(drag.b[0] - drag.a[0])} height={Math.abs(drag.b[1] - drag.a[1])} className="svg-stairs" strokeWidth={px(1.5)} style={{ stroke: 'var(--accent)' }} />
              ) : null}
              <DimLines dims={dims} sel={sel} px={px} />
              {measure ? <MeasureLine a={measure.a} b={measure.b || cursor?.p} px={px} /> : null}
              {calib?.pts?.map((q, i) => <circle key={i} cx={q[0]} cy={q[1]} r={px(6)} fill="var(--warn)" />)}
              {calib?.pts?.length === 2 ? <line x1={calib.pts[0][0]} y1={calib.pts[0][1]} x2={calib.pts[1][0]} y2={calib.pts[1][1]} stroke="var(--warn)" strokeWidth={px(2)} /> : null}
            </g>
          </svg>
          {chain && tool === 'wall' ? (
            <div className="plan-len">
              <span>Länge</span>
              <input
                id="plan-typed"
                className="input"
                inputMode="decimal"
                value={typed}
                placeholder={cursor ? fmtFixed(dist(chain.pts[chain.pts.length - 1], cursor.p), 2) : ''}
                onChange={(e) => setTyped(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    if (typed.trim()) applyTyped();
                    else finishChain();
                  }
                }}
                aria-label="Wandlänge in Metern"
              />
              <span>m</span>
              <Btn small kind="ghost" onClick={finishChain}>
                Fertig
              </Btn>
            </div>
          ) : null}
          {chain && tool === 'line' ? (
            <div className="plan-len">
              <span className="dot" style={{ background: lineKind(lineOpts.kind).color }} />
              <span className="plan-len-info">
                {fmtFixed(lineLength({ pts: chain.pts }), 2)} m · Höhe {fmtFixed(zoneZ(lineOpts, floor), 2)} m
              </span>
              <input
                id="plan-typed"
                className="input"
                inputMode="decimal"
                value={typed}
                placeholder={cursor ? fmtFixed(dist(chain.pts[chain.pts.length - 1], cursor.p), 2) : 'Länge'}
                onChange={(e) => setTyped(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    if (typed.trim()) applyTypedLine();
                    else finishChain();
                  }
                }}
                aria-label="Länge des nächsten Stücks in Metern"
              />
              <span>m</span>
              <Btn small kind="ghost" onClick={finishChain}>
                Fertig
              </Btn>
            </div>
          ) : null}
          {calib?.ask ? <CalibrationPrompt onApply={applyCalibration} onCancel={() => setCalib(null)} /> : null}
          <div className="plan-hint">{hints[tool]}</div>
          <div className="plan-zoom">
            <IconBtn icon="minus" label="Herauszoomen" size={16} onClick={() => setView((v) => ({ ...v, s: v.s / 1.25, tx: size.w / 2 - (size.w / 2 - v.tx) / 1.25, ty: size.h / 2 - (size.h / 2 - v.ty) / 1.25 }))} />
            <IconBtn icon="target" label="Einpassen" size={16} onClick={fit} />
            <IconBtn icon="plus" label="Hineinzoomen" size={16} onClick={() => setView((v) => ({ ...v, s: v.s * 1.25, tx: size.w / 2 - (size.w / 2 - v.tx) * 1.25, ty: size.h / 2 - (size.h / 2 - v.ty) * 1.25 }))} />
          </div>
        </div>
      </div>
      <PropsPanel
        title={selSpot ? `Fotopunkt${selSpot.label ? ': ' + selSpot.label : ''}` : tool === 'photo' ? 'Fotos mit Ort' : selFurn && tool !== 'furniture' ? selFurn.label || furnName(selFurn) : tool === 'furniture' ? 'Möbel' : selDim ? `Maß${selDim.label ? ': ' + selDim.label : ''}` : selWall ? 'Wand' : selOpening ? OPENING_NAMES[selOpening.type] : selRoom ? `Raum: ${selRoom.name}` : selItem ? 'Treppe' : tool === 'fixture' ? (fixEditing ? `Bearbeiten: ${selPoint.label || fixtureKind(selPoint.kind).name}` : selPoint ? `Neu setzen · ✓ ${fixtureKind(selPoint.kind).name} gesetzt` : 'Neue Anschlüsse setzen') : selPoint ? fixtureKind(selPoint.kind).name : selLine ? 'Leitung' : tool === 'line' || tool === 'riser' ? 'Neue Leitung' : ctx ? 'Nebengebäude' : 'Etage & Einstellungen'}
        startOpen={!(tool === 'fixture' && !fixEditing && fxBack)}
        tone={tool === 'fixture' ? (fixEditing ? 'edit' : 'new') : null}
        openKey={tool === 'fixture' ? (fixEditing ? 'fxedit' + sel.id : fxBack ? 'fixture-back' : 'fixture') : sel ? sel.kind + sel.id : ['line', 'riser', 'wall', 'furniture', 'photo'].includes(tool) ? tool : null}
      >
        {selSpot ? (
          <PlanSpotProps data={data} floor={floor} spot={selSpot} onDelete={deleteSelection} />
        ) : tool === 'photo' ? (
          <PhotoToolInfo spots={photoSpots} counts={photoCounts} onSelect={(id) => setSel({ kind: 'photo', id })} />
        ) : tool === 'furniture' ? (
          <FurnitureToolProps type={furnKey} setType={(k) => { setFurnKey(k); setSel(null); }} selected={selFurn} others={furniture} walls={walls} mutate={mutate} onDelete={deleteSelection} onDetails={() => setTool('select')} />
        ) : selFurn ? (
          <FurnitureProps f={selFurn} floor={floor} mutate={mutate} onDelete={deleteSelection} onSelect={(id) => setSel({ kind: 'furn', id })} />
        ) : selWall ? (
          <WallProps w={selWall} walls={walls} floor={floor} mutate={mutate} onDelete={deleteSelection} onSelectOpening={(o) => setSel({ kind: 'opening', id: o.id, wallId: selWall.id })} can3d={!ctx} onHighlight={setHlSide} />
        ) : selOpening ? (
          <OpeningProps o={selOpening} w={walls.find((w) => w.id === sel.wallId)} mutate={mutate} onDelete={deleteSelection} />
        ) : selRoom ? (
          <RoomProps r={selRoom} floor={floor} mutate={mutate} onDelete={deleteSelection} focus={sel.focus} noDetails={ctx} onHighlight={setHlSide} filter={instF} />
        ) : selItem ? (
          <StairProps it={selItem} mutate={mutate} onDelete={deleteSelection} />
        ) : selDim ? (
          <DimProps d={selDim} floor={floor} mutate={mutate} onDelete={deleteSelection} focus={sel.focus} />
        ) : tool === 'fixture' ? (
          fixEditing ? (
            <FixtureEditProps pt={selPoint} floor={floor} data={data} mutate={mutate} onDelete={deleteSelection} onDone={() => { setSel(null); setFxBack(true); }} />
          ) : (
            <FixtureToolProps opts={fixOpts} setOpts={setFixOpts} floor={floor} placed={selPoint} onEdit={() => setPlacedId(null)} onDelete={deleteSelection} />
          )
        ) : selPoint ? (
          <FixtureProps pt={selPoint} floor={floor} data={data} mutate={mutate} onDelete={deleteSelection} />
        ) : selLine ? (
          <LineProps l={selLine} floor={floor} floors={floors} data={data} mutate={mutate} onDelete={deleteSelection} />
        ) : tool === 'line' || tool === 'riser' ? (
          <LineToolProps opts={lineOpts} setOpts={changeLineOpts} floor={floor} floors={floors} riser={tool === 'riser'} />
        ) : ctx ? (
          <CtxProps b={guide} floor={floor} grid={grid} setGrid={setGrid} ortho={ortho} setOrtho={setOrtho} mutate={mutate} lines={lines} points={points} onSelectFurn={(id) => setSel({ kind: 'furn', id })} />
        ) : (
          <FloorProps
            floor={floor}
            tool={tool}
            defaults={defaults}
            setDefaults={setDefaults}
            grid={grid}
            setGrid={setGrid}
            ortho={ortho}
            setOrtho={setOrtho}
            mutate={mutate}
            lines={lines}
            points={points}
            dims={dims}
            onSelectFurn={(id) => { setUI({ planFurniture: true }); setSel({ kind: 'furn', id }); }}
            ulUrl={ulUrl}
            onUpload={() => fileRef.current?.click()}
            onCalibrate={() => { setTool('underlay'); setCalib({ pts: [] }); }}
          />
        )}
        <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files[0]; e.target.value = ''; if (f) uploadUnderlay(f); }} />
      </PropsPanel>
    </>
  );
}

function PlanLines({ lines, sel, px, faded }) {
  return (
    <g>
      {lines.map((l) => {
        const k = lineKind(l.kind);
        const isSel = sel?.kind === 'line' && sel.id === l.id;
        const pp = linePlanPts(l);
        const dash = l.status === 'geplant' ? `${px(7)} ${px(4)}` : l.status === 'stillgelegt' ? `${px(2)} ${px(4)}` : undefined;
        // points where the line goes up or down
        const vert = [];
        for (let i = 1; i < (l.pts || []).length; i++) if (same(l.pts[i - 1], l.pts[i], 0.002) && Math.abs((l.pts[i][2] ?? 0) - (l.pts[i - 1][2] ?? 0)) > 0.005) vert.push(l.pts[i]);
        return (
          <g key={l.id} opacity={l.status === 'stillgelegt' ? 0.55 : 1} className={faded?.(l) ? 'is-faded' : undefined}>
            {isSel && pp.length > 1 ? <polyline points={ptsAttr(pp)} fill="none" stroke="var(--accent)" strokeOpacity="0.35" strokeWidth={px(10)} strokeLinecap="round" strokeLinejoin="round" /> : null}
            {pp.length > 1 ? <polyline points={ptsAttr(pp)} fill="none" stroke={k.color} strokeWidth={px(isSel ? 3.6 : 2.8)} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={dash} /> : null}
            {l.riser ? (
              <g>
                <circle cx={pp[0][0]} cy={pp[0][1]} r={px(7)} fill="var(--surface)" stroke={k.color} strokeWidth={px(2.5)} />
                <circle cx={pp[0][0]} cy={pp[0][1]} r={px(2.5)} fill={k.color} />
              </g>
            ) : null}
            {vert.map((q, i) => (
              <circle key={i} cx={q[0]} cy={q[1]} r={px(4)} fill="var(--surface)" stroke={k.color} strokeWidth={px(2)} />
            ))}
            {isSel ? pp.map((q, i) => <circle key={'h' + i} cx={q[0]} cy={q[1]} r={px(5.5)} className="svg-handle" strokeWidth={px(2)} />) : null}
          </g>
        );
      })}
    </g>
  );
}

function FixtureGlyph({ kind, size, color, strokeWidth = 2.1 }) {
  const k = fixtureKind(kind);
  const sc = size / 24;
  return <path d={ICON_PATHS[k.icon]} transform={`translate(${-size / 2},${-size / 2}) scale(${sc})`} fill="none" stroke={color || k.color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />;
}

function PlanPoints({ points, sel, px, faded, editId, newId }) {
  return (
    <g>
      {points.map((q) => {
        const k = fixtureKind(q.kind);
        const isSel = sel?.kind === 'point' && sel.id === q.id;
        // green: just set (new) · blue: an existing one being edited
        const hl = q.id === editId ? 'var(--info)' : 'var(--accent)';
        const r = px(9.5);
        return (
          <g key={q.id} transform={`translate(${q.x},${q.y})`} opacity={q.status === 'stillgelegt' ? 0.5 : 1} className={faded?.(q) ? 'is-faded' : undefined}>
            <title>{`${q.label ? q.label + ' · ' : ''}${k.combo || switchTypesOf(q).length ? fixtureLabel(q) : `${k.name}${q.count > 1 ? ` (${q.count}-fach)` : ''}`} · ${fmtFixed(q.z ?? 0, 2)} m`}</title>
            {isSel ? <circle r={r + px(4)} fill={hl} fillOpacity="0.25" /> : null}
            {q.id === editId ? <circle r={r + px(7)} fill="none" stroke={hl} strokeWidth={px(1.6)} strokeDasharray={`${px(4)} ${px(3)}`} /> : null}
            <circle r={r} fill="var(--surface)" stroke={isSel ? hl : k.color} strokeWidth={px(isSel ? 2.4 : 1.8)} strokeDasharray={q.status === 'geplant' ? `${px(3)} ${px(2)}` : undefined} />
            <FixtureGlyph kind={q.kind} size={px(13)} />
            {k.combo ? (
              // "1+2": switches + sockets
              <g transform={`translate(${r * 0.95},${-r * 0.85})`}>
                <rect x={-px(9.5)} y={-px(6)} width={px(19)} height={px(12)} rx={px(6)} fill={k.color} />
                <text y={px(3.2)} textAnchor="middle" fontSize={px(8.5)} fontWeight="700" fill="#fff">
                  {`${comboParts(q).switches}+${comboParts(q).sockets}`}
                </text>
              </g>
            ) : q.count > 1 ? (
              <g transform={`translate(${r * 0.85},${-r * 0.85})`}>
                <circle r={px(6)} fill={k.color} />
                <text y={px(3.2)} textAnchor="middle" fontSize={px(8.5)} fontWeight="700" fill="#fff">
                  {q.count}
                </text>
              </g>
            ) : null}
          </g>
        );
      })}
    </g>
  );
}

function FixtureKindSelect({ value, onChange }) {
  return (
    <div className="kind-grid" role="radiogroup" aria-label="Art des Anschlusses">
      {FIXTURE_KINDS.map((k) => (
        <button key={k.key} role="radio" aria-checked={value === k.key} className={`kind-btn ${value === k.key ? 'is-on' : ''}`} onClick={() => onChange(k.key)}>
          <span style={{ color: k.color, display: 'inline-flex' }}>
            <Icon name={k.icon} size={16} />
          </span>
          {k.name}
        </button>
      ))}
    </div>
  );
}

function fixturePresets(kind, floor) {
  const ceil = fixtureZ('lampe', floor);
  if (kind === 'lampe') return [{ label: 'Decke', z: r3(ceil) }, { label: 'Wand 2,0 m', z: 2.0 }];
  if (kind === 'schalter') return [{ label: 'Standard 1,05 m', z: 1.05 }, { label: 'Barrierefrei 0,85 m', z: 0.85 }];
  if (kind === 'kombi') return [{ label: 'Schalter auf 1,05 m', z: 1.05 }, { label: 'Barrierefrei 0,85 m', z: 0.85 }];
  if (kind === 'steckdose' || kind === 'netzwerk') return [{ label: 'Unten 0,30 m', z: 0.3 }, { label: 'Arbeitsplatte 1,15 m', z: 1.15 }, { label: 'Neben Schalter 1,05 m', z: 1.05 }];
  if (kind === 'wasser') return [{ label: 'Waschtisch 0,55 m', z: 0.55 }, { label: 'Spüle 0,50 m', z: 0.5 }, { label: 'Dusche 1,10 m', z: 1.1 }, { label: 'Waschmaschine 1,00 m', z: 1.0 }];
  return [{ label: 'Herd 0,50 m', z: 0.5 }, { label: 'Therme 1,20 m', z: 1.2 }];
}

function FixtureHeight({ kind, z, floor, onChange }) {
  return (
    <>
      <Field label={fixtureKind(kind).combo ? 'Höhe des Schalters (oben)' : 'Höhe über Fußboden'} hint={fixtureKind(kind).combo ? 'Die Steckdosen sitzen direkt darunter im selben Rahmen.' : undefined}>
        <NumInput value={z} onChange={(v) => v != null && onChange(v)} unit="m" digits={2} />
      </Field>
      <div className="chips">
        {fixturePresets(kind, floor).map((p) => (
          <button key={p.label} className={`chip ${Math.abs((z ?? -1) - p.z) < 0.005 ? 'is-on' : ''}`} onClick={() => onChange(p.z)}>
            {p.label}
          </button>
        ))}
      </div>
    </>
  );
}

// switches and sockets of a combination, each 1–5; with switch types set, the switches follow from them
function ComboCounts({ value, onChange, lockSwitches = false }) {
  return (
    <div className="grid2">
      <Field label="Schalter" hint={lockSwitches ? 'aus der Schalterart' : 'oben im Rahmen'}>
        {lockSwitches ? (
          <div className="fx-fixed">{value.switches}</div>
        ) : (
          <NumInput value={value.switches} onChange={(v) => v >= 1 && v <= 5 && onChange({ ...value, switches: Math.round(v) })} digits={0} min={1} max={5} />
        )}
      </Field>
      <Field label="Steckdosen" hint="direkt darunter">
        <NumInput value={value.sockets} onChange={(v) => v >= 1 && v <= 5 && onChange({ ...value, sockets: Math.round(v) })} digits={0} min={1} max={5} />
      </Field>
    </div>
  );
}

// The inserts of a switch or combination, top to bottom: what each one is (Wechsel-, Kreuz-, Serienschalter …).
// count: the switches set so far, used for the first suggestion
function SwitchTypesField({ value, onChange, count = 1 }) {
  const opts = SWITCH_TYPES.map((t) => ({ value: t.key, label: t.name }));
  const rockers = rockersOf(value);
  return (
    <Field label="Schalterart" hint={value.length ? `${value.length} ${value.length === 1 ? 'Einsatz' : 'Einsätze'} · ${rockers} ${rockers === 1 ? 'Wippe' : 'Wippen'}` : 'Welche Schalter-Einsätze hier sitzen, z. B. Wechsel- oder Kreuzschalter'}>
      {value.length ? (
        <div className="stack" style={{ gap: 6 }}>
          {value.map((key, i) => (
            <div key={i} className="hstack" style={{ gap: 6 }}>
              <Select value={key} onChange={(v) => onChange(value.map((x, j) => (j === i ? v : x)))} options={opts} aria-label={`Einsatz ${i + 1}`} style={{ flex: 1, minWidth: 0 }} />
              <IconBtn icon="x" label={`Einsatz ${i + 1} entfernen`} onClick={() => onChange(value.filter((_, j) => j !== i))} />
            </div>
          ))}
          <div>
            <Btn small icon="plus" onClick={() => onChange([...value, 'wechsel'])}>
              Einsatz
            </Btn>
          </div>
        </div>
      ) : (
        <div>
          <Btn small icon="plus" onClick={() => onChange(Array.from({ length: Math.max(1, count) }, () => 'wechsel'))}>
            Schalterart angeben
          </Btn>
        </div>
      )}
    </Field>
  );
}

// Connection tool, mode "Neu setzen": the settings for the next clicks; the connection just set is confirmed
// above them with its own buttons, so it is clear which fields belong to what.
function FixtureToolProps({ opts, setOpts, floor, placed, onEdit, onDelete }) {
  const k = fixtureKind(opts.kind);
  const pk = placed ? fixtureKind(placed.kind) : null;
  const room = placed ? roomOfPoint(floor, placed) : null;
  return (
    <div className="stack">
      <div className="fx-mode fx-new">
        <span className="fx-mode-ico">
          <Icon name="plus" size={16} stroke={2.2} />
        </span>
        <div>
          <b>Neu setzen</b>
          <span>Jeder Klick in den Grundriss setzt einen neuen Anschluss mit den Einstellungen unten. Einen vorhandenen Anschluss antippen, um ihn zu bearbeiten.</span>
        </div>
      </div>
      {placed ? (
        <div className="fx-placed" role="status">
          <span style={{ color: pk.color, display: 'inline-flex' }}>
            <Icon name={pk.icon} size={16} />
          </span>
          <span className="fx-placed-txt">
            <b>✓ {pk.name} gesetzt</b>
            {room ? room.name : 'außerhalb der Räume'}
          </span>
          <Btn small kind="ghost" icon="edit" onClick={onEdit}>
            Bearbeiten
          </Btn>
          <IconBtn icon="undo" size={15} label="Wieder entfernen" onClick={onDelete} />
        </div>
      ) : null}
      <div className="fx-next">
        <span className="field-label">Einstellungen für neue Anschlüsse</span>
        <FixtureKindSelect value={opts.kind} onChange={(kind) => setOpts({ ...opts, kind, z: null })} />
        <FixtureHeight kind={opts.kind} z={opts.z ?? fixtureZ(opts.kind, floor)} floor={floor} onChange={(z) => setOpts({ ...opts, z })} />
        {k.multi ? (
          <Field label="Anzahl" hint="z. B. 3 für eine Dreifach-Steckdose">
            <NumInput value={opts.count} onChange={(v) => v >= 1 && setOpts({ ...opts, count: Math.round(v) })} digits={0} min={1} max={12} />
          </Field>
        ) : null}
        {k.combo ? <ComboCounts value={comboParts(opts)} onChange={(c) => setOpts({ ...opts, ...c })} /> : null}
        <Field label="Zustand">
          <Seg small value={opts.status} onChange={(v) => setOpts({ ...opts, status: v })} options={LINE_STATUS} />
        </Field>
      </div>
      <p className="small muted">{k.wall ? 'Wandanschlüsse rasten auf der Wandseite ein, auf der du klickst – innen oder außen.' : 'Deckenlampen setzt du frei in den Raum.'} Liegt eine passende Leitung in der Nähe (z. B. Strom bei Steckdosen), wird automatisch ein kurzes Anschlussstück bis zum Anschluss ergänzt. Im 3D-Modell erscheinen Anschlüsse zusammen mit den Leitungen im Röntgenblick.</p>
    </div>
  );
}

// Connection tool, mode "Bearbeiten": an existing connection was picked; its own fields, nothing for new ones
function FixtureEditProps({ pt, floor, data, mutate, onDelete, onDone }) {
  return (
    <div className="stack">
      <div className="fx-mode fx-edit">
        <span className="fx-mode-ico">
          <Icon name="edit" size={16} />
        </span>
        <div>
          <b>Vorhandenen Anschluss bearbeiten</b>
          <span>Änderungen gelten nur für diesen Anschluss. Neue setzt du wieder nach „Fertig“ oder mit einem Klick ins Leere.</span>
        </div>
      </div>
      <FixtureProps pt={pt} floor={floor} data={data} mutate={mutate} onDelete={onDelete} />
      <Btn kind="primary" icon="check" onClick={onDone}>
        Fertig – neue Anschlüsse setzen
      </Btn>
    </div>
  );
}

// preview of the connection the next click would set
function FixtureGhost({ kind, x, y, px }) {
  const r = px(9.5);
  return (
    <g className="fx-ghost" transform={`translate(${x},${y})`} opacity="0.7" style={{ pointerEvents: 'none' }}>
      <circle r={r} fill="var(--surface)" stroke="var(--accent)" strokeWidth={px(1.8)} strokeDasharray={`${px(3)} ${px(2)}`} />
      <FixtureGlyph kind={kind} size={px(13)} />
      <g transform={`translate(${r * 0.95},${-r * 0.95})`}>
        <circle r={px(6)} fill="var(--accent)" />
        <path d={`M${-px(3)} 0H${px(3)}M0 ${-px(3)}V${px(3)}`} stroke="#fff" strokeWidth={px(1.6)} strokeLinecap="round" />
      </g>
    </g>
  );
}

// an existing connection under the cursor: clicking it edits it
function FixtureHover({ pt, px }) {
  if (!pt) return null;
  const r = px(9.5);
  return (
    <g className="fx-hover" transform={`translate(${pt.x},${pt.y})`} style={{ pointerEvents: 'none' }}>
      <circle r={r + px(5)} fill="none" stroke="var(--info)" strokeWidth={px(2)} strokeDasharray={`${px(4)} ${px(3)}`} />
      <text y={-(r + px(9))} textAnchor="middle" fontSize={px(11)} fontWeight="600" fill="var(--info)" stroke="var(--surface)" strokeWidth={px(3)} paintOrder="stroke">
        bearbeiten
      </text>
    </g>
  );
}

function FixtureProps({ pt, floor, data, mutate, onDelete }) {
  const set = (patch) => mutate((f) => ({ ...f, points: (f.points || []).map((x) => (x.id === pt.id ? { ...x, ...patch } : x)) }), { refresh: false });
  const k = fixtureKind(pt.kind);
  const room = roomOfPoint(floor, pt);
  const photos = Object.values(data.documents || {}).filter((d) => d.lineId === pt.id);
  // switch types decide the number of switches (rockers); none set: the count stays as it was
  const types = switchTypesOf(pt);
  const setTypes = (list) => set(list.length ? { switchTypes: list, ...(k.combo ? { switches: Math.min(5, rockersOf(list)) } : { count: rockersOf(list) }) } : { switchTypes: undefined });
  return (
    <div className="stack">
      <div className="spread">
        <h4 className="hstack" style={{ gap: 6 }}>
          <span style={{ color: k.color, display: 'inline-flex' }}>
            <Icon name={k.icon} size={17} />
          </span>
          {k.name}
        </h4>
        <ConfirmBtn onConfirm={onDelete}>{''}</ConfirmBtn>
      </div>
      <FixtureKindSelect value={pt.kind} onChange={(kind) => set({ kind, z: r3(fixtureZ(kind, floor)), count: fixtureKind(kind).multi ? pt.count || 1 : 1, ...(fixtureKind(kind).combo ? comboParts(pt) : {}) })} />
      <Field label="Bezeichnung">
        <TextInput id={'pt-label-' + pt.id} value={pt.label} onChange={(v) => set({ label: v })} placeholder={{ steckdose: 'z. B. Herd, Waschmaschine, Außensteckdose', schalter: 'z. B. Serienschalter Flur', kombi: 'z. B. Eingang Wohnzimmer, neben der Tür', lampe: 'z. B. Esstisch', netzwerk: 'z. B. LAN 2× Cat7', wasser: 'z. B. Waschtisch, Außenhahn', gas: 'z. B. Herd, Therme' }[pt.kind]} />
      </Field>
      <FixtureHeight kind={pt.kind} z={pt.z ?? 0} floor={floor} onChange={(z) => set({ z })} />
      {k.multi && !(pt.kind === 'schalter' && types.length) ? (
        <Field label="Anzahl" hint="Mehrfachdose">
          <NumInput value={pt.count || 1} onChange={(v) => v >= 1 && set({ count: Math.round(v) })} digits={0} min={1} max={12} />
        </Field>
      ) : null}
      {k.combo ? <ComboCounts value={comboParts(pt)} onChange={(c) => set(c)} lockSwitches={types.length > 0} /> : null}
      {pt.kind === 'schalter' || k.combo ? <SwitchTypesField value={types} count={k.combo ? comboParts(pt).switches : pt.count || 1} onChange={setTypes} /> : null}
      <Field label="Zustand">
        <Seg small value={pt.status || 'bestand'} onChange={(v) => set({ status: v })} options={LINE_STATUS} />
      </Field>
      <div className="kv">
        <span>Raum</span>
        <b>{room ? room.name : pt.rot != null ? 'außen / nicht zugeordnet' : '–'}</b>
      </div>
      <Field label="Notizen">
        <TextInput multiline rows={3} value={pt.notes} onChange={(v) => set({ notes: v })} placeholder={pt.kind === 'steckdose' || pt.kind === 'kombi' ? 'Stromkreis, Sicherung, Schuko/CEE …' : pt.kind === 'gas' ? 'Absperrung, Prüfung, Leitung …' : 'Details …'} />
      </Field>
      <div className="divider" />
      <div className="spread">
        <span className="field-label">Fotos ({photos.length})</span>
        <UploadButton small lineId={pt.id} label="Foto" accept="image/*" />
      </div>
      {photos.length ? <DocList data={data} filter={(d) => d.lineId === pt.id} compact /> : null}
    </div>
  );
}

// risers drawn on other floors that run through this one
// dimension lines along the sides of the focused room (inner measures)
function RoomDims({ room, px }) {
  const d = roomDims(room);
  if (!d) return null;
  const P = room.poly;
  const off = px(17);
  const tick = px(5);
  return (
    <g className="svg-roomdims" style={{ pointerEvents: 'none' }}>
      {d.sides.map((sd, i) => {
        const n = inwardNormal(P, sd);
        const a = [sd.a[0] + n[0] * off, sd.a[1] + n[1] * off];
        const b = [sd.b[0] + n[0] * off, sd.b[1] + n[1] * off];
        const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        let ang = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
        if (ang > 90) ang -= 180;
        if (ang <= -90) ang += 180;
        const fs = px(11.5);
        const short = sd.length < fs * 4.2;
        return (
          <g key={i}>
            <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} className="svg-roomdim" strokeWidth={px(1.3)} />
            {[a, b].map((q, k) => (
              <line key={k} x1={q[0] - n[0] * tick} y1={q[1] - n[1] * tick} x2={q[0] + n[0] * tick} y2={q[1] + n[1] * tick} className="svg-roomdim" strokeWidth={px(1.3)} />
            ))}
            <text
              x={m[0] + (short ? n[0] * fs * 1.1 : 0)}
              y={m[1] + (short ? n[1] * fs * 1.1 : 0)}
              transform={`rotate(${ang} ${m[0] + (short ? n[0] * fs * 1.1 : 0)} ${m[1] + (short ? n[1] * fs * 1.1 : 0)})`}
              textAnchor="middle"
              dominantBaseline="central"
              fontSize={fs}
              strokeWidth={px(3.5)}
              className="svg-roomdim-label"
            >
              {fmtFixed(sd.length, 2)} m
            </text>
          </g>
        );
      })}
    </g>
  );
}

function PassingRisers({ floor, floors, px, filter = 'alle' }) {
  const lo = floor.elevation,
    hi = floor.elevation + floor.height;
  const items = [];
  for (const f of floors) {
    if (f.id === floor.id) continue;
    for (const l of f.lines || []) {
      if (!l.riser || !(l.pts || []).length || !statusShown(filter, l.status)) continue;
      const zs = l.pts.map((q) => f.elevation + (q[2] ?? 0));
      if (Math.min(hi, Math.max(...zs)) - Math.max(lo, Math.min(...zs)) > 0.05) items.push({ l, f });
    }
  }
  return (
    <g>
      {items.map(({ l, f }) => {
        const k = lineKind(l.kind);
        const q = l.pts[0];
        return (
          <g key={l.id}>
            <title>{`${l.label || k.name} – Steigleitung aus ${f.name}`}</title>
            <circle cx={q[0]} cy={q[1]} r={px(7)} fill="none" stroke={k.color} strokeWidth={px(2)} strokeDasharray={`${px(3)} ${px(2.5)}`} />
            <circle cx={q[0]} cy={q[1]} r={px(2)} fill={k.color} opacity="0.7" />
          </g>
        );
      })}
    </g>
  );
}

// From/to heights of a riser, relative to the floor of this storey (negative = below, above the storey height = upper floors)
function RiserHeights({ from, to, floor, floors, onChange }) {
  const fl = [...floors].sort((a, b) => a.elevation - b.elevation);
  const top = fl[fl.length - 1],
    low = fl[0];
  const presets = [
    { label: 'Diese Etage', v: [0, floor.height] },
    { label: 'Bis oben', v: [0, r3(top.elevation + top.height - floor.elevation)] },
    { label: 'Ab Keller', v: [r3(low.elevation - floor.elevation), floor.height] },
  ].filter((p, i, arr) => arr.findIndex((x) => x.v[0] === p.v[0] && x.v[1] === p.v[1]) === i);
  const abs = (z) => `${z + floor.elevation >= 0 ? '+' : '−'}${fmtFixed(Math.abs(z + floor.elevation), 2)} m`;
  return (
    <>
      <div className="grid2">
        <Field label="Von (über Fußboden)">
          <NumInput value={from} onChange={(v) => v != null && onChange(v, to)} unit="m" digits={2} />
        </Field>
        <Field label="Bis (über Fußboden)">
          <NumInput value={to} onChange={(v) => v != null && onChange(from, v)} unit="m" digits={2} />
        </Field>
      </div>
      <div className="chips">
        {presets.map((p) => (
          <button key={p.label} className={`chip ${from === p.v[0] && to === p.v[1] ? 'is-on' : ''}`} onClick={() => onChange(p.v[0], p.v[1])}>
            {p.label}
          </button>
        ))}
      </div>
      <p className="small muted">
        Bezogen auf den EG-Fußboden: {abs(Math.min(from, to))} bis {abs(Math.max(from, to))}. Negative Werte führen nach unten, Werte über der Geschosshöhe ({fmtFixed(floor.height, 2)} m) in die Etagen darüber.
      </p>
    </>
  );
}

// Length of a drawn line; a new value moves the end (or the start) so plan and 3D match the real length.
function LineLength({ l, set }) {
  const [atStart, setAtStart] = useState(false);
  const L = lineLength(l);
  // applied on Enter or when leaving the field – shortening while typing would cut pieces off
  const [text, setText] = useState(null);
  const apply = () => {
    const v = parseNum(text ?? '');
    setText(null);
    if (v > 0.02 && Math.abs(v - L) > 0.0005) set({ pts: resizeLine(l.pts, v, atStart) });
  };
  return (
    <>
      <Field label="Länge" hint={l.riser ? 'Ändert die obere Höhe der Steigleitung · Enter übernimmt' : 'Neue Länge verlängert oder kürzt die Leitung am gewählten Ende · Enter übernimmt'}>
        <span className="input-wrap">
          <input
            id={'ln-len-' + l.id}
            className="input num"
            style={{ paddingRight: 21 }}
            inputMode="decimal"
            value={text ?? fmtNum(L, 2)}
            onChange={(e) => setText(e.target.value)}
            onBlur={apply}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                e.currentTarget.blur();
              }
              if (e.key === 'Escape') setText(null);
            }}
          />
          <span className="input-unit">m</span>
        </span>
      </Field>
      {!l.riser ? (
        <Field label="Anpassen">
          <Seg small value={atStart ? 'start' : 'end'} onChange={(v) => setAtStart(v === 'start')} options={[{ value: 'end', label: 'am Ende' }, { value: 'start', label: 'am Anfang' }]} />
        </Field>
      ) : null}
    </>
  );
}

function LinePreview({ pts, cursor, kind, px }) {
  const k = lineKind(kind);
  const pp = linePlanPts({ pts });
  const all = cursor ? [...pp, cursor] : pp;
  return all.length > 1 ? <polyline points={ptsAttr(all)} fill="none" stroke={k.color} strokeWidth={px(2.8)} strokeLinecap="round" strokeLinejoin="round" strokeOpacity="0.8" /> : null;
}

function HeightPicker({ opts, setOpts, floor }) {
  return (
    <>
      <Field label="Höhe über Fußboden">
        <Select
          value={opts.zone}
          onChange={(v) => setOpts({ ...opts, zone: v, z: v === 'custom' ? zoneZ(opts, floor) : opts.z })}
          options={[...LINE_ZONES.map((z) => ({ value: z.key, label: `${z.name} – ${fmtFixed(z.z(floor), 2)} m` })), { value: 'custom', label: 'Eigene Höhe' }]}
        />
      </Field>
      {opts.zone === 'custom' ? (
        <Field label="Eigene Höhe">
          <NumInput value={opts.z} onChange={(v) => v != null && setOpts({ ...opts, z: v })} unit="m" digits={2} />
        </Field>
      ) : null}
    </>
  );
}

function KindSelect({ value, onChange }) {
  return (
    <div className="kind-grid" role="radiogroup" aria-label="Art der Leitung">
      {LINE_KINDS.map((k) => (
        <button key={k.key} role="radio" aria-checked={value === k.key} className={`kind-btn ${value === k.key ? 'is-on' : ''}`} onClick={() => onChange(k.key)}>
          <span className="dot" style={{ background: k.color }} />
          {k.name}
        </button>
      ))}
    </div>
  );
}

function LineToolProps({ opts, setOpts, floor, floors, riser }) {
  return (
    <div className="stack">
      <h4>{riser ? 'Neue Steigleitung' : 'Neue Leitung'}</h4>
      <KindSelect value={opts.kind} onChange={(kind) => setOpts({ ...opts, kind, zone: riser ? opts.zone : defaultZone(kind) })} />
      {!riser ? <HeightPicker opts={opts} setOpts={setOpts} floor={floor} /> : <RiserHeights from={opts.rFrom ?? 0} to={opts.rTo ?? floor.height} floor={floor} floors={floors} onChange={(a, b) => setOpts({ ...opts, rFrom: a, rTo: b })} />}
      <Field label="Zustand">
        <Seg small value={opts.status} onChange={(v) => setOpts({ ...opts, status: v })} options={LINE_STATUS} />
      </Field>
      <p className="small muted">
        {riser
          ? 'Eine Steigleitung läuft senkrecht – auch über mehrere Etagen. In den anderen Etagen erscheint sie im Grundriss als gestrichelter Kreis.'
          : 'Zeichne die Leitung dort, wo sie wirklich liegt – z. B. in der Wandachse. Im 3D-Modell blendest du sie über „Leitungen“ mit Röntgenblick ein. Tipp: Kabel liegen nach DIN 18015-3 waagerecht in Zonen 30 cm unter der Decke, 30 cm über dem Boden oder auf 1,15 m.'}
      </p>
    </div>
  );
}

function LineProps({ l, floor, floors, data, mutate, onDelete }) {
  const set = (patch) => mutate((f) => ({ ...f, lines: (f.lines || []).map((x) => (x.id === l.id ? { ...x, ...patch, auto: false } : x)) }), { refresh: false });
  const k = lineKind(l.kind);
  const zs = (l.pts || []).map((q) => q[2] ?? 0);
  const zMin = Math.min(...zs),
    zMax = Math.max(...zs);
  const flat = zMax - zMin < 0.005;
  const [zAll, setZAll] = useState(r3(zMin));
  const setAllZ = (z) => {
    // keep the shape: collapse vertical pieces, then put every point on the new height
    const pp = linePlanPts(l).map((q) => [q[0], q[1], r3(z)]);
    set({ pts: pp });
  };
  return (
    <div className="stack">
      <div className="spread">
        <h4>
          <span className="dot" style={{ background: k.color, marginRight: 6 }} />
          {l.riser ? 'Steigleitung' : l.stubFor ? 'Anschlussleitung' : 'Leitung'}
        </h4>
        <ConfirmBtn onConfirm={onDelete}>{''}</ConfirmBtn>
      </div>
      {l.auto ? <p className="small muted">Automatisch erzeugt: verbindet die Leitung in der Wand mit dem Anschluss. Sie passt sich an, wenn du den Anschluss verschiebst – sobald du sie hier änderst, bleibt sie so.</p> : null}
      <KindSelect value={l.kind} onChange={(kind) => set({ kind })} />
      <Field label="Bezeichnung">
        <TextInput id={'ln-label-' + l.id} value={l.label} onChange={(v) => set({ label: v })} placeholder={l.riser ? 'z. B. Fallrohr Bad' : 'z. B. Zuleitung Küche, NYM 5×2,5'} />
      </Field>
      <Field label="Zustand">
        <Seg small value={l.status || 'bestand'} onChange={(v) => set({ status: v })} options={LINE_STATUS} />
      </Field>
      <LineLength l={l} set={set} />
      <div>
        <div className="kv">
          <span>Höhe über Fußboden</span>
          <b>{flat ? `${fmtFixed(zMin, 2)} m` : `${fmtFixed(zMin, 2)} – ${fmtFixed(zMax, 2)} m`}</b>
        </div>
      </div>
      {l.riser ? (
        <RiserHeights
          from={r3(zMin)}
          to={r3(zMax)}
          floor={floor}
          floors={floors}
          onChange={(a, b) => {
            const q = l.pts[0];
            set({ pts: [[q[0], q[1], r3(Math.min(a, b))], [q[0], q[1], r3(Math.max(a, b))]] });
          }}
        />
      ) : null}
      {!l.riser ? (
        <Field label={flat ? 'Höhe ändern' : 'Alle Punkte auf eine Höhe setzen'}>
          <div className="inline-form">
            <NumInput value={zAll} onChange={(v) => v != null && setZAll(v)} unit="m" digits={2} />
            <Btn small onClick={() => setAllZ(zAll)}>
              Übernehmen
            </Btn>
          </div>
        </Field>
      ) : null}
      <Field label="Notizen">
        <TextInput multiline rows={3} value={l.notes} onChange={(v) => set({ notes: v })} placeholder="Querschnitt, Material, Absicherung, Baujahr …" />
      </Field>
      <div className="divider" />
      <div className="spread">
        <span className="field-label">Fotos ({Object.values(data.documents || {}).filter((d) => d.lineId === l.id).length})</span>
        <UploadButton small lineId={l.id} label="Foto" accept="image/*" />
      </div>
      {Object.values(data.documents || {}).some((d) => d.lineId === l.id) ? <DocList data={data} filter={(d) => d.lineId === l.id} compact /> : null}
      <p className="small muted">Fotografiere offene Wände, bevor sie geschlossen werden – so weißt du später genau, wo die Leitung verläuft.</p>
    </div>
  );
}

function linkedEnds(walls, pt, exceptId) {
  const out = [];
  for (const w of walls) {
    if (w.id === exceptId) continue;
    for (const end of ['a', 'b']) if (same(w[end], pt, 0.002)) out.push({ id: w.id, end });
  }
  return out;
}

function WallDims({ w, px }) {
  const { L, u, n } = wallFrame(w);
  const off = w.t / 2 + px(18);
  const a = add(w.a, mul(n, off)),
    b = add(w.b, mul(n, off));
  const m = add(w.a, add(mul(u, L / 2), mul(n, off + px(4))));
  const ang = (Math.atan2(u[1], u[0]) * 180) / Math.PI;
  const rot = ang > 90 || ang < -90 ? ang + 180 : ang;
  return (
    <g>
      <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} className="svg-dim-line" strokeWidth={px(1.2)} />
      <line x1={a[0] - n[0] * px(5)} y1={a[1] - n[1] * px(5)} x2={a[0] + n[0] * px(5)} y2={a[1] + n[1] * px(5)} className="svg-dim-line" strokeWidth={px(1.2)} />
      <line x1={b[0] - n[0] * px(5)} y1={b[1] - n[1] * px(5)} x2={b[0] + n[0] * px(5)} y2={b[1] + n[1] * px(5)} className="svg-dim-line" strokeWidth={px(1.2)} />
      <text x={m[0]} y={m[1]} textAnchor="middle" className="svg-dim" fontSize={px(12)} transform={`rotate(${rot} ${m[0]} ${m[1]})`}>
        {fmtFixed(L, 3)} m
      </text>
    </g>
  );
}

function DrawPreview({ chain, cursor, px, t }) {
  const last = chain.pts[chain.pts.length - 1];
  const L = dist(last, cursor.p);
  const m = [(last[0] + cursor.p[0]) / 2, (last[1] + cursor.p[1]) / 2];
  return (
    <g>
      <line x1={last[0]} y1={last[1]} x2={cursor.p[0]} y2={cursor.p[1]} className="svg-preview" strokeWidth={t || px(2)} strokeOpacity={t ? 0.35 : 1} />
      <line x1={last[0]} y1={last[1]} x2={cursor.p[0]} y2={cursor.p[1]} className="svg-preview" strokeWidth={px(1.5)} />
      <rect x={m[0] - px(30)} y={m[1] - px(22)} width={px(60)} height={px(17)} rx={px(4)} fill="var(--surface)" stroke="var(--accent)" strokeWidth={px(1)} />
      <text x={m[0]} y={m[1] - px(9.5)} textAnchor="middle" className="svg-dim" fontSize={px(11.5)}>
        {fmtFixed(L, 2)} m
      </text>
    </g>
  );
}

// Saved dimension lines: ticks at both ends, the measured value (or the plan length) above the line.
function DimLines({ dims, sel, px }) {
  return (
    <g>
      {dims.map((d) => {
        const isSel = sel?.kind === 'dim' && sel.id === d.id;
        const L = dimLength(d);
        if (L < 0.005) return null;
        const u = [(d.b[0] - d.a[0]) / L, (d.b[1] - d.a[1]) / L];
        const n = [-u[1], u[0]];
        const m = [(d.a[0] + d.b[0]) / 2, (d.a[1] + d.b[1]) / 2];
        const ang = (Math.atan2(u[1], u[0]) * 180) / Math.PI;
        const rot = ang > 90 || ang < -90 ? ang + 180 : ang;
        const tick = (q) => `M${q[0] + (u[0] + n[0]) * px(5)},${q[1] + (u[1] + n[1]) * px(5)} L${q[0] - (u[0] + n[0]) * px(5)},${q[1] - (u[1] + n[1]) * px(5)}`;
        const ext = (q) => `M${q[0] + n[0] * px(7)},${q[1] + n[1] * px(7)} L${q[0] - n[0] * px(7)},${q[1] - n[1] * px(7)}`;
        const off = d.value != null && Math.abs(d.value - L) > 0.02;
        const text = `${d.label ? d.label + ': ' : ''}${fmtFixed(d.value ?? L, 2)} m`;
        const tp = [m[0] - n[0] * px(9), m[1] - n[1] * px(9)];
        return (
          <g key={d.id} className="svg-dimline">
            {isSel ? <line x1={d.a[0]} y1={d.a[1]} x2={d.b[0]} y2={d.b[1]} stroke="var(--accent)" strokeOpacity="0.3" strokeWidth={px(10)} strokeLinecap="round" /> : null}
            <line x1={d.a[0]} y1={d.a[1]} x2={d.b[0]} y2={d.b[1]} stroke="var(--violet)" strokeWidth={px(1.6)} />
            <path d={`${tick(d.a)} ${tick(d.b)} ${ext(d.a)} ${ext(d.b)}`} stroke="var(--violet)" strokeWidth={px(1.6)} fill="none" />
            <text x={tp[0]} y={tp[1]} textAnchor="middle" fontSize={px(11.5)} fontWeight="700" fill="var(--violet)" stroke="var(--surface)" strokeWidth={px(3)} paintOrder="stroke" transform={`rotate(${rot} ${tp[0]} ${tp[1]})`}>
              {text}
              {off ? <tspan fontWeight="400" fontSize={px(10)}>{` (Plan ${fmtFixed(L, 2)})`}</tspan> : null}
            </text>
            {isSel ? ['a', 'b'].map((k) => <circle key={k} cx={d[k][0]} cy={d[k][1]} r={px(5.5)} className="svg-handle" strokeWidth={px(2)} />) : null}
          </g>
        );
      })}
    </g>
  );
}

function DimProps({ d, floor, mutate, onDelete, focus }) {
  const set = (patch) => mutate((f) => ({ ...f, dims: (f.dims || []).map((x) => (x.id === d.id ? { ...x, ...patch } : x)) }), { refresh: false });
  const L = dimLength(d);
  const ref = useRef(null);
  useEffect(() => {
    // after the click on the plan has finished moving the focus
    if (!focus) return;
    const t = setTimeout(() => ref.current?.querySelector('input')?.focus(), 60);
    return () => clearTimeout(t);
  }, [d.id]);
  const room = (floor.rooms || []).find((r) => r.poly?.length && pointInPoly([(d.a[0] + d.b[0]) / 2, (d.a[1] + d.b[1]) / 2], r.poly));
  const fit = () => {
    const k = d.value / L;
    set({ b: P3([d.a[0] + (d.b[0] - d.a[0]) * k, d.a[1] + (d.b[1] - d.a[1]) * k]) });
  };
  return (
    <div className="stack">
      <div className="spread">
        <h4>Maß</h4>
        <ConfirmBtn onConfirm={onDelete}>{''}</ConfirmBtn>
      </div>
      <div ref={ref}>
        <Field label="Gemessen (vor Ort)" hint="Leer = Länge aus dem Plan">
          <NumInput value={d.value} onChange={(v) => set({ value: v > 0 ? v : null })} unit="m" digits={3} />
        </Field>
      </div>
      <Field label="Bezeichnung">
        <TextInput id={'dim-label-' + d.id} value={d.label} onChange={(v) => set({ label: v })} placeholder="z. B. Türbreite Bad, Abstand Fenster" />
      </Field>
      <div>
        <div className="kv">
          <span>Länge im Plan</span>
          <b className="mono">{fmtFixed(L, 3)} m</b>
        </div>
        {d.value != null ? (
          <div className="kv">
            <span>Abweichung</span>
            <b className="mono" style={{ color: Math.abs(d.value - L) > 0.05 ? 'var(--warn-ink)' : undefined }}>
              {d.value - L >= 0 ? '+' : '−'}
              {fmtFixed(Math.abs(d.value - L) * 100, 1)} cm
            </b>
          </div>
        ) : null}
        {room ? (
          <div className="kv">
            <span>Raum</span>
            <b>{room.name}</b>
          </div>
        ) : null}
      </div>
      {d.value != null && Math.abs(d.value - L) > 0.005 ? (
        <Btn small icon="ruler" onClick={fit}>
          Linie auf {fmtFixed(d.value, 2)} m anpassen
        </Btn>
      ) : null}
      <p className="small muted">Maßlinien halten fest, was du vor Ort gemessen hast – z. B. Türbreiten oder Abstände zwischen Fenstern. Weicht der Plan ab, passe Wand oder Öffnung an oder ziehe die Linie zurecht. Endpunkte ziehen ändert die Linie, die Linie ziehen verschiebt sie.</p>
    </div>
  );
}

function DimSummary({ dims }) {
  if (!dims.length) return null;
  return (
    <>
      <div className="divider" />
      <h4>Maße in dieser Etage</h4>
      <ul className="legend-list">
        {dims.map((d) => (
          <li key={d.id}>
            <Icon name="ruler" size={13} />
            <span>{d.label || 'Maß'}</span>
            <b>{fmtFixed(d.value ?? dimLength(d), 2)} m</b>
          </li>
        ))}
      </ul>
    </>
  );
}

function MeasureLine({ a, b, px }) {
  if (!a) return null;
  if (!b) return <circle cx={a[0]} cy={a[1]} r={px(5)} fill="var(--violet)" />;
  const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  return (
    <g>
      <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke="var(--violet)" strokeWidth={px(2)} strokeDasharray={`${px(6)} ${px(4)}`} />
      <circle cx={a[0]} cy={a[1]} r={px(4)} fill="var(--violet)" />
      <circle cx={b[0]} cy={b[1]} r={px(4)} fill="var(--violet)" />
      <rect x={m[0] - px(34)} y={m[1] - px(24)} width={px(68)} height={px(18)} rx={px(4)} fill="var(--surface)" stroke="var(--violet)" strokeWidth={px(1)} />
      <text x={m[0]} y={m[1] - px(11)} textAnchor="middle" fontSize={px(12)} fill="var(--violet)" fontFamily="var(--font-mono)">
        {fmtFixed(dist(a, b), 3)} m
      </text>
    </g>
  );
}

function OpeningGhost({ w, p, type, px }) {
  const { L, u, n } = wallFrame(w);
  const d = OPENING_DEFAULTS[type];
  const ow = Math.min(d.w, L - 0.1);
  let pos = distToSeg(p, w.a, w.b).t * L;
  pos = Math.max(ow / 2, Math.min(L - ow / 2, pos));
  const c = add(w.a, mul(u, pos));
  const h = w.t / 2 + px(3);
  const a0 = add(c, mul(u, -ow / 2)),
    a1 = add(c, mul(u, ow / 2));
  return <polygon points={ptsAttr([add(a0, mul(n, h)), add(a1, mul(n, h)), add(a1, mul(n, -h)), add(a0, mul(n, -h))])} fill="var(--accent-soft)" stroke="var(--accent)" strokeWidth={px(1.5)} />;
}

function CalibrationPrompt({ onApply, onCancel }) {
  const [v, setV] = useState('');
  return (
    <div className="plan-len" style={{ top: 56 }}>
      <span>Echter Abstand</span>
      <input
        className="input"
        autoFocus
        inputMode="decimal"
        value={v}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && onApply(parseNum(v))}
        placeholder="z. B. 10,49"
        aria-label="Abstand in Metern"
      />
      <span>m</span>
      <Btn small kind="primary" onClick={() => onApply(parseNum(v))}>
        Übernehmen
      </Btn>
      <IconBtn icon="x" label="Abbrechen" size={15} onClick={onCancel} />
    </div>
  );
}

// ---------- property panels ----------
function WallProps({ w, walls = [], floor, mutate, onDelete, onSelectOpening, can3d, onHighlight }) {
  const ui = useUI();
  const hidden3d = (ui.hiddenWalls || []).includes(w.id);
  const { L, u } = wallFrame(w);
  const pieces = useMemo(() => splitAtJunctions(walls, w.id).length - walls.length + 1, [walls, w.id]);
  const set = (patch, opts) => mutate((f) => ({ ...f, walls: f.walls.map((x) => (x.id === w.id ? { ...x, ...patch } : x)) }), opts);
  const setLength = (v) => {
    if (!v || v < 0.05) return;
    mutate((f) => {
      const nb = P3(add(w.a, mul(u, v)));
      return { ...f, walls: f.walls.map((x) => {
        if (x.id === w.id) return { ...x, b: nb, openings: (x.openings || []).map((o) => ({ ...o, pos: Math.min(o.pos, v - o.w / 2) })) };
        const y = { ...x };
        if (same(x.a, w.b, 0.002)) y.a = nb;
        if (same(x.b, w.b, 0.002)) y.b = nb;
        return y;
      }) };
    });
  };
  const addOpening = (type) => {
    const d = { ...OPENING_DEFAULTS[type] };
    if (type === 'door' && w.ext) d.w = 1.01;
    if (d.w > L - 0.1) d.w = Math.max(0.4, L - 0.1);
    const id = uid('o');
    set({ openings: [...(w.openings || []), { id, type, pos: r3(L / 2), ...d }] }, { refresh: false });
    setTimeout(() => onSelectOpening({ id }), 0);
  };
  const preset = THICKNESS.find((t) => Math.abs(t.value - w.t) < 1e-4);
  return (
    <div className="stack">
      <div className="spread">
        <h4>{w.ext ? 'Außenwand' : 'Innenwand'}</h4>
        <ConfirmBtn onConfirm={onDelete}>{''}</ConfirmBtn>
      </div>
      {floor ? <WallInnerSides w={w} floor={floor} mutate={mutate} onHighlight={onHighlight} /> : null}
      <Field label="Länge (Achsmaß)" hint="Von Wandmitte zu Wandmitte – für Innenmaße das Feld darüber nutzen.">
        <NumInput id={'w-len-' + w.id} value={r3(L)} onChange={setLength} unit="m" digits={3} />
      </Field>
      {pieces > 1 ? (
        <div className="panel wall-split">
          <span className="small">Diese Wand läuft an {pieces} Abschnitten entlang (andere Wände stoßen an). Geteilt lässt sich jeder Abschnitt einzeln auswählen und verschieben.</span>
          <Btn small icon="split" onClick={() => mutate((f) => ({ ...f, walls: splitAtJunctions(f.walls, w.id) }))}>
            An Raumgrenzen teilen
          </Btn>
        </div>
      ) : null}
      <Field label="Dicke">
        <Select id={'w-t-' + w.id} value={preset ? String(preset.value) : 'custom'} onChange={(v) => v !== 'custom' && set({ t: Number(v) })} options={[...THICKNESS.map((t) => ({ value: String(t.value), label: t.label })), { value: 'custom', label: 'Eigene' }]} />
      </Field>
      {!preset ? (
        <Field label="Eigene Dicke">
          <NumInput value={w.t * 100} onChange={(v) => v && set({ t: v / 100 })} unit="cm" digits={1} />
        </Field>
      ) : null}
      <WallBuildFields w={w} set={set} />
      <Toggle checked={w.ext} onChange={(v) => set({ ext: v })} label="Außenwand" />
      {can3d ? <Toggle checked={hidden3d} onChange={(v) => (v ? hideWall(w.id) : showWall(w.id))} label="Im 3D-Modell ausblenden" /> : null}
      {w.ext ? (
        <Field label="Außenseite grenzt an" hint="Für den Heizlast-Check">
          <Select value={w.adj || ''} onChange={(v) => set({ adj: v || undefined }, { refresh: false })} options={[{ value: '', label: 'Automatisch (aus Lageplan)' }, ...ADJ.map((a) => ({ value: a.key, label: a.name }))]} />
        </Field>
      ) : null}
      <Field label="Höhe" hint="Leer = Geschosshöhe">
        <NumInput value={w.h} onChange={(v) => set({ h: v }, { refresh: false })} unit="m" digits={2} />
      </Field>
      <div className="divider" />
      <span className="field-label">Öffnungen ({(w.openings || []).length})</span>
      <div className="chips">
        {(w.openings || []).map((o) => (
          <button key={o.id} className="chip" onClick={() => onSelectOpening(o)}>
            <Icon name={o.type === 'window' ? 'window' : o.type === 'door' ? 'door' : 'split'} size={13} /> {OPENING_NAMES[o.type]} {fmtFixed(o.w, 2)}
          </button>
        ))}
      </div>
      <div className="hstack">
        <Btn small icon="window" onClick={() => addOpening('window')}>
          Fenster
        </Btn>
        <Btn small icon="door" onClick={() => addOpening('door')}>
          Tür
        </Btn>
      </div>
    </div>
  );
}

const wallTitle = (w) => {
  const b = wallBuild(w.build);
  return [w.ext ? 'Außenwand' : 'Innenwand', b ? b.name : 'Bauart nicht erfasst', w.bearing === 'ja' ? 'tragend' : w.bearing === 'nein' ? 'nicht tragend' : null, `${fmtNum(w.t * 100, 1)} cm`, w.buildNote || null].filter(Boolean).join(' · ');
};

// what the wall is made of: construction, load-bearing, details
function WallBuildFields({ w, set }) {
  const b = wallBuild(w.build);
  const save = (patch) => set(patch, { refresh: false });
  return (
    <div className="wall-build">
      <span className="field-label">Beschaffenheit</span>
      <div className="wall-build-sel">
        <span className={`wb-swatch ${b ? '' : 'is-empty'}`} style={b ? { background: b.color } : undefined} aria-hidden="true" />
        <Select
          id={'w-build-' + w.id}
          value={w.build || ''}
          onChange={(v) => save({ build: v || undefined })}
          options={[{ value: '', label: 'Nicht erfasst' }, ...WALL_BUILDS.map((x) => ({ value: x.key, label: x.sub ? `${x.name} – ${x.sub}` : x.name }))]}
          aria-label="Bauart der Wand"
        />
      </div>
      <Seg small value={w.bearing || ''} onChange={(v) => save({ bearing: v || undefined })} options={[{ value: 'ja', label: 'Tragend' }, { value: 'nein', label: 'Nicht tragend' }, { value: '', label: 'Unklar' }]} />
      <TextInput id={'w-buildnote-' + w.id} value={w.buildNote || ''} onChange={(v) => save({ buildNote: v || undefined })} placeholder={b?.note ? `Aufbau, ${b.note}` : 'Aufbau: Material, Beplankung, Dämmung, Putz …'} aria-label="Aufbau der Wand" />
      {w.build === 'trockenbau' && w.t > 0.2 ? <p className="small muted">Trockenbauwände sind meist 7,5–15 cm dick – passt die Dicke ({fmtNum(w.t * 100, 1)} cm)?</p> : null}
      {w.bearing === 'ja' ? <p className="small muted">Tragende Wand: Durchbrüche und Schlitze nur nach Rücksprache mit einem Tragwerksplaner.</p> : null}
    </div>
  );
}

function OpeningProps({ o, w, mutate, onDelete }) {
  if (!w) return null;
  const { L } = wallFrame(w);
  const set = (patch) =>
    mutate((f) => ({ ...f, walls: f.walls.map((x) => (x.id === w.id ? { ...x, openings: x.openings.map((y) => (y.id === o.id ? { ...y, ...patch } : y)) } : x)) }), { refresh: false });
  return (
    <div className="stack">
      <div className="spread">
        <h4>{OPENING_NAMES[o.type]}</h4>
        <ConfirmBtn onConfirm={onDelete}>{''}</ConfirmBtn>
      </div>
      <Seg small value={o.type} onChange={(v) => set({ type: v, sill: v === 'window' ? o.sill || 0.8 : 0 })} options={Object.entries(OPENING_NAMES).map(([k, v]) => ({ value: k, label: v }))} />
      <div className="grid2">
        <Field label="Breite">
          <NumInput value={o.w} onChange={(v) => v && set({ w: Math.min(v, L) })} unit="m" digits={3} />
        </Field>
        <Field label="Höhe">
          <NumInput value={o.h} onChange={(v) => v && set({ h: v })} unit="m" digits={3} />
        </Field>
        {o.type === 'window' ? (
          <Field label="Brüstung">
            <NumInput value={o.sill} onChange={(v) => set({ sill: v ?? 0 })} unit="m" digits={2} />
          </Field>
        ) : null}
        <Field label="Abstand Mitte" hint="vom Wandanfang">
          <NumInput value={o.pos} onChange={(v) => v != null && set({ pos: Math.max(o.w / 2, Math.min(L - o.w / 2, v)) })} unit="m" digits={3} />
        </Field>
      </div>
      {o.type === 'door' ? (
        <div className="hstack">
          <Btn small icon="split" onClick={() => set({ flip: !o.flip })}>
            Aufschlag wechseln
          </Btn>
          <Btn small icon="rotR" onClick={() => set({ hinge: o.hinge === 'b' ? 'a' : 'b' })}>
            Band links/rechts
          </Btn>
        </div>
      ) : null}
      <p className="small muted">
        Wandlänge {fmtFixed(L, 2)} m · Öffnung {fmtFixed(o.w * o.h, 2)} m²
      </p>
    </div>
  );
}

function RoomProps({ r, floor, mutate, onDelete, focus, noDetails, onHighlight, filter = 'alle' }) {
  const set = (patch) => mutate((f) => ({ ...f, rooms: f.rooms.map((x) => (x.id === r.id ? { ...x, ...patch } : x)) }), { refresh: false });
  const ref = useRef(null);
  useEffect(() => {
    if (focus) ref.current?.select();
  }, [r.id]);
  return (
    <div className="stack">
      <div className="spread">
        <h4>Raum</h4>
        {r.locked ? null : <ConfirmBtn onConfirm={onDelete}>{''}</ConfirmBtn>}
      </div>
      <RoomLock r={r} onChange={set} />
      <Field label="Name">
        <input ref={ref} id={'pr-name-' + r.id} className="input" value={r.name} onChange={(e) => set({ name: e.target.value })} />
      </Field>
      <Field label="Typ">
        <Select value={r.type} onChange={(v) => set({ type: v })} options={ROOM_TYPES.map((t) => ({ value: t.key, label: t.name }))} />
      </Field>
      <div className="kv">
        <span>Fläche (Innenmaß)</span>
        <b className="mono">{fmtFixed(Math.abs(polyArea(r.poly || [])), 2)} m²</b>
      </div>
      {r.manual ? <p className="small muted">Als Polygon gezeichnet – folgt Wandänderungen nicht automatisch.</p> : <p className="small muted">Folgt automatisch den umgebenden Wänden.</p>}
      <RoomFixtures floor={floor} room={r} filter={filter} />
      <RoomSides r={r} floor={floor} mutate={mutate} onHighlight={onHighlight} />
      {noDetails ? null : (
        <Btn small icon="edit" onClick={() => openDrawer({ type: 'room', floorId: floor.id, roomId: r.id })}>
          Ausstattung & Details
        </Btn>
      )}
    </div>
  );
}

// Side lengths of a room (inner dimensions). Typing a length moves the wall at one end of that side;
// only the part of the wall along this room moves, so long walls are split at the room corners.
function RoomSides({ r, floor, mutate, onHighlight }) {
  const north = getState().house?.northAngle || 0;
  const sides = useMemo(() => (r.poly?.length >= 3 ? roomSides(floor, r, north) : []), [floor.walls, floor.rooms, r.poly, north]);
  useEffect(() => () => onHighlight?.(null), [r.id]);
  if (!sides.length) return null;
  return (
    <div className="room-sides">
      <span className="field-label">Seitenlängen (innen)</span>
      {sides.map((sd) => (
        <SideRow key={r.id + sd.i} r={r} s={sd} label={sd.dir} mutate={mutate} onHighlight={onHighlight} />
      ))}
      {r.locked ? <p className="small muted">Die Maße sind gemessen und gesperrt. Zum Ändern oben „Entsperren“ antippen.</p> : <p className="small muted">Neue Länge eintippen und Enter: Die gewählte Wand an der Seitenkante wird verschoben – nur das Stück an diesem Raum. Räume dahinter werden entsprechend kleiner, Anschlüsse und Möbel an dieser Wand wandern mit. Rückgängig mit Strg+Z oder über „Frühere Versionen“.</p>}
    </div>
  );
}

// one room side: its inner length, editable; the wall at the chosen end of the side is moved
function SideRow({ r, s, label, title, mutate, onHighlight }) {
  const [chosen, setChosen] = useState(null);
  const okEnds = s.ends.filter((e) => e.ok);
  // default: move an inner wall rather than the outside wall
  const end = (s.ends.find((e) => e.end === chosen && e.ok) || s.ends.find((e) => e.ok && !e.ext) || s.ends.find((e) => e.ok))?.end || null;
  const light = (en = end) => onHighlight?.({ roomId: r.id, i: s.i, wallIds: s.ends.find((e) => e.end === en)?.wallIds || [] });
  const apply = (v) => {
    if (r.locked) return;
    if (!end) return toast(s.ends[0].reason || 'Diese Seite lässt sich nicht anpassen.', 'warn', 5000);
    let err = null;
    const stored = mutate((f) => {
      try {
        return setRoomSide(f, r.id, s.i, v, end);
      } catch (e) {
        err = e;
        return f;
      }
    });
    if (err) toast(err.message, 'warn', 5000);
    else if (stored === false) return; // refused: a room marked as measured would change (the notice comes from the store)
    else toast(`${r.name || 'Raum'}, Seite ${s.dir}: ${fmtFixed(v, 2)} m innen – ${s.ends.find((e) => e.end === end).label} verschoben.`, 'ok', 4000);
  };
  return (
    <div className={`side-row ${title ? 'has-title' : ''}`} onMouseEnter={() => light()} onMouseLeave={() => onHighlight?.(null)}>
      {title ? <span className="side-title">{title}</span> : null}
      <span className="side-dir" title="Lage der Seite (Himmelsrichtung)">
        {label}
      </span>
      <SideLength value={s.length} disabled={!okEnds.length || !!r.locked} onFocus={() => light()} onCommit={apply} />
      {r.locked ? (
        <span className="side-end-txt">
          <Icon name="lock" size={12} /> gemessen – gesperrt
        </span>
      ) : okEnds.length > 1 ? (
        <select
          className="input select side-end"
          value={end || ''}
          onChange={(e) => {
            setChosen(e.target.value);
            light(e.target.value);
          }}
          aria-label="Welche Wand verschoben wird"
        >
          {okEnds.map((e) => (
            <option key={e.end} value={e.end}>
              verschiebt: {e.label}
            </option>
          ))}
        </select>
      ) : (
        <span className="side-end-txt">{okEnds.length ? `verschiebt: ${okEnds[0].label}` : s.ends[0].reason}</span>
      )}
    </div>
  );
}

// the inner measures of the rooms along a wall (room sides lying on one of the wall's faces)
function WallInnerSides({ w, floor, mutate, onHighlight }) {
  const north = getState().house?.northAngle || 0;
  const rows = useMemo(() => {
    const L = dist(w.a, w.b);
    if (L < 0.01) return [];
    const u = [(w.b[0] - w.a[0]) / L, (w.b[1] - w.a[1]) / L];
    const n = [-u[1], u[0]];
    const out = [];
    for (const r of floor.rooms || []) {
      if (!r.poly || r.poly.length < 3) continue;
      for (const sd of roomSides(floor, r, north)) {
        const e = [sd.b[0] - sd.a[0], sd.b[1] - sd.a[1]];
        const el = Math.hypot(e[0], e[1]);
        if (el < 0.02 || Math.abs(u[0] * e[1] - u[1] * e[0]) / el > 0.02) continue;
        const off = (sd.a[0] - w.a[0]) * n[0] + (sd.a[1] - w.a[1]) * n[1];
        if (Math.abs(Math.abs(off) - w.t / 2) > 0.05) continue;
        const s0 = (sd.a[0] - w.a[0]) * u[0] + (sd.a[1] - w.a[1]) * u[1];
        const s1 = (sd.b[0] - w.a[0]) * u[0] + (sd.b[1] - w.a[1]) * u[1];
        if (Math.min(Math.max(s0, s1), L) - Math.max(Math.min(s0, s1), 0) > 0.05) out.push({ r, s: sd });
      }
    }
    return out;
  }, [w, floor.walls, floor.rooms, north]);
  useEffect(() => () => onHighlight?.(null), [w.id]);
  if (!rows.length) return null;
  return (
    <div className="room-sides wall-inner">
      <span className="field-label">Innenmaß (gemessen im Raum)</span>
      {rows.map(({ r, s: sd }) => (
        <SideRow key={r.id + ':' + sd.i} r={r} s={sd} label={sd.dir} title={r.name || roomType(r.type).name} mutate={mutate} onHighlight={onHighlight} />
      ))}
      <p className="small muted">Das Maß, das du im Raum von Wandoberfläche zu Wandoberfläche misst. Eintippen und Enter: Die Wand am gewählten Ende wird so verschoben, dass der Raum genau dieses Innenmaß hat. Rückgängig mit Strg+Z.</p>
    </div>
  );
}

// length field that applies on Enter or when leaving it, so the wall does not jump while typing
function SideLength({ value, onCommit, onFocus, disabled }) {
  const [text, setText] = useState(null);
  const commit = () => {
    const v = parseNum(text ?? '');
    setText(null);
    if (v >= 0.05 && v < 40 && Math.abs(v - value) > 0.004) onCommit(v);
  };
  return (
    <span className="input-wrap side-len">
      <input
        className="input num"
        style={{ paddingRight: 21 }}
        inputMode="decimal"
        disabled={disabled}
        value={text ?? fmtNum(value, 2)}
        onFocus={onFocus}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.currentTarget.blur();
          }
          if (e.key === 'Escape') setText(null);
        }}
        aria-label="Seitenlänge in Metern"
      />
      <span className="input-unit">m</span>
    </span>
  );
}

function SideHighlight({ room, i, walls, px }) {
  const P = room.poly;
  const a = P[i],
    b = P[(i + 1) % P.length];
  return (
    <g style={{ pointerEvents: 'none' }}>
      {walls.map((w) => (
        <line key={w.id} x1={w.a[0]} y1={w.a[1]} x2={w.b[0]} y2={w.b[1]} stroke="var(--warn)" strokeOpacity="0.55" strokeWidth={w.t + px(4)} strokeDasharray={`${px(8)} ${px(5)}`} />
      ))}
      <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke="var(--accent)" strokeWidth={px(5)} strokeLinecap="round" />
      <circle cx={a[0]} cy={a[1]} r={px(4)} fill="var(--accent)" />
      <circle cx={b[0]} cy={b[1]} r={px(4)} fill="var(--accent)" />
    </g>
  );
}

function StairProps({ it, mutate, onDelete }) {
  const set = (patch) => mutate((f) => ({ ...f, items: f.items.map((x) => (x.id === it.id ? { ...x, ...patch } : x)) }), { refresh: false });
  return (
    <div className="stack">
      <div className="spread">
        <h4>Treppe</h4>
        <ConfirmBtn onConfirm={onDelete}>{''}</ConfirmBtn>
      </div>
      <Field label="Laufrichtung (aufwärts)">
        <Seg small value={it.dir} onChange={(v) => set({ dir: v })} options={[{ value: 'n', label: '↑' }, { value: 'e', label: '→' }, { value: 's', label: '↓' }, { value: 'w', label: '←' }]} />
      </Field>
      <div className="grid2">
        <Field label="Breite">
          <NumInput value={it.w} onChange={(v) => v && set({ w: v })} unit="m" digits={2} />
        </Field>
        <Field label="Lauflänge">
          <NumInput value={it.l} onChange={(v) => v && set({ l: v })} unit="m" digits={2} />
        </Field>
      </div>
      <p className="small muted">In der Etage darüber wird automatisch eine Deckenöffnung ausgespart.</p>
    </div>
  );
}

// ---------- connections in a room ----------
const FILTER_LABEL = { alle: 'Bestand + geplant', bestand: 'nur Bestand', geplant: 'nur geplant' };
// the connections of a room after the Bestand/geplant filter: per kind (how many boxes, how many gangs) and
// the totals an electrician counts (sockets and switches including those in combinations)
function roomFixtureCounts(floor, room, filter) {
  const pts = (floor.points || []).filter((q) => statusShown(filter, q.status || 'bestand') && roomOfPoint(floor, q)?.id === room.id);
  // one group per kind and size: "Steckdose 3-fach", "Steckdose einfach", "Schalter + Steckdose (1 + 2)" …
  const by = new Map();
  const tot = { sockets: 0, switches: 0, lamps: 0, net: 0, water: 0, gas: 0 };
  // switch inserts by type ("2× Kreuzschalter") and the switches without a type
  const inserts = new Map();
  let untyped = 0;
  for (const q of pts) {
    const k = fixtureKind(q.kind);
    const c = k.combo ? comboParts(q) : null;
    const size = k.multi ? Math.max(1, q.count || 1) : 1;
    const types = switchTypesOf(q);
    if (q.kind === 'schalter' || c) {
      for (const t of types) inserts.set(t, (inserts.get(t) || 0) + 1);
      if (!types.length) untyped += c ? c.switches : size;
    }
    const tk = types.length ? ':' + types.join('+') : '';
    const key = (c ? `${k.key}:${c.switches}+${c.sockets}` : `${k.key}:${size}`) + tk;
    const e = by.get(key) || { key, kind: k, order: FIXTURE_KINDS.indexOf(k), size, combo: c, types, n: 0 };
    e.n++;
    by.set(key, e);
    if (c) {
      tot.switches += c.switches;
      tot.sockets += c.sockets;
    } else if (q.kind === 'steckdose') tot.sockets += size;
    else if (q.kind === 'schalter') tot.switches += size;
    else if (q.kind === 'netzwerk') tot.net += size;
    else if (q.kind === 'lampe') tot.lamps += 1;
    else if (q.kind === 'wasser') tot.water += 1;
    else if (q.kind === 'gas') tot.gas += 1;
  }
  const list = [...by.values()].sort((a, b) => a.order - b.order || (a.combo && b.combo ? b.combo.sockets + b.combo.switches - (a.combo.sockets + a.combo.switches) : b.size - a.size));
  const ins = SWITCH_TYPES.filter((t) => inserts.has(t.key)).map((t) => ({ type: t, n: inserts.get(t.key) }));
  return { list, tot, n: pts.length, inserts: ins, untyped };
}
// "2× Doppelwechselschalter, 2× Kreuzschalter" (+ "3 Schalter ohne Schalterart")
const insertsText = (c) => [...c.inserts.map((e) => `${e.n}× ${e.type.name}`), ...(c.inserts.length && c.untyped ? [`${c.untyped} Schalter ohne Schalterart`] : [])].join(', ');
// "Steckdose 3-fach", "Lichtschalter einfach", "Schalter + Steckdose" (+ "1 Schalter, 2 Steckdosen")
const UNIT = { steckdose: ['Steckdose', 'Steckdosen'], schalter: ['Schalter', 'Schalter'], netzwerk: ['Anschluss', 'Anschlüsse'] };
function groupLabel(e) {
  const types = (e.types || []).map((k) => switchType(k).short).join(' + ');
  if (e.combo) return { name: e.kind.name, note: `${types || `${e.combo.switches} Schalter`}, ${e.combo.sockets} Steckdose${e.combo.sockets === 1 ? '' : 'n'}` };
  if (types) return { name: e.kind.name, note: types };
  if (!e.kind.multi) return { name: e.kind.name, note: '' };
  const u = UNIT[e.kind.key] || ['', ''];
  return { name: `${e.kind.name} ${e.size === 1 ? 'einfach' : `${e.size}-fach`}`, note: e.size > 1 ? `= ${e.n * e.size} ${u[1]}` : '' };
}
const breakdown = (c) =>
  c.list
    .map((e) => {
      const g = groupLabel(e);
      return `${e.n}× ${g.name}${e.combo || e.types?.length ? ` (${g.note})` : ''}`;
    })
    .join(', ');
const TOTALS = [
  { key: 'sockets', icon: 'socket', one: 'Steckdose', many: 'Steckdosen' },
  { key: 'switches', icon: 'switch', one: 'Schalter', many: 'Schalter' },
  { key: 'lamps', icon: 'lamp', one: 'Leuchte', many: 'Leuchten' },
  { key: 'net', icon: 'network', one: 'LAN-Dose', many: 'LAN-Dosen' },
  { key: 'water', icon: 'tap', one: 'Wasseranschluss', many: 'Wasseranschlüsse' },
  { key: 'gas', icon: 'valve', one: 'Gasanschluss', many: 'Gasanschlüsse' },
];
const totalText = (t) => TOTALS.filter((x) => t[x.key]).map((x) => `${t[x.key]} ${t[x.key] === 1 ? x.one : x.many}`).join(' · ');

// compact: icons with numbers (focus bar); otherwise a list per kind with the totals below (room panel)
function RoomFixtures({ floor, room, filter = 'alle', compact = false }) {
  const c = roomFixtureCounts(floor, room, filter);
  if (compact)
    return c.n ? (
      <span className="room-fx-chips" title={`Anschlüsse (${FILTER_LABEL[filter] || FILTER_LABEL.alle}): ${totalText(c.tot)} – ${breakdown(c)}${c.inserts.length ? ` – Schalter-Einsätze: ${insertsText(c)}` : ''}`}>
        {TOTALS.filter((x) => c.tot[x.key]).map((x) => (
          <span key={x.key} className="room-fx-chip">
            <Icon name={x.icon} size={13} />
            {c.tot[x.key]}
          </span>
        ))}
      </span>
    ) : null;
  return (
    <div className="room-fx">
      <span className="field-label">Anschlüsse im Raum · {FILTER_LABEL[filter] || FILTER_LABEL.alle}</span>
      {c.n ? (
        <>
          <ul className="legend-list">
            {c.list.map((e) => {
              const g = groupLabel(e);
              return (
                <li key={e.key}>
                  <span style={{ color: e.kind.color, display: 'inline-flex' }}>
                    <Icon name={e.kind.icon} size={14} />
                  </span>
                  <span>
                    {g.name}
                    {g.note ? <small className="muted"> · {g.note}</small> : null}
                  </span>
                  <b>{e.n}×</b>
                </li>
              );
            })}
          </ul>
          <p className="small room-fx-total">
            <b>Gesamt:</b> {totalText(c.tot)}
          </p>
          {c.inserts.length ? (
            <p className="small room-fx-total">
              <b>Schalter-Einsätze:</b> {insertsText(c)}
            </p>
          ) : null}
        </>
      ) : (
        <p className="small muted">{filter === 'alle' ? 'Noch keine Anschlüsse eingezeichnet.' : `Keine Anschlüsse (${FILTER_LABEL[filter]}).`}</p>
      )}
    </div>
  );
}

function LineSummary({ lines, points = [] }) {
  if (!lines.length && !points.length) return null;
  const by = new Map();
  for (const l of lines) by.set(l.kind, (by.get(l.kind) || 0) + lineLength(l));
  const pc = new Map();
  let combo = { switches: 0, sockets: 0 };
  for (const q of points) {
    pc.set(q.kind, (pc.get(q.kind) || 0) + (fixtureKind(q.kind).combo ? 1 : q.count || 1));
    if (fixtureKind(q.kind).combo) {
      const c = comboParts(q);
      combo = { switches: combo.switches + c.switches, sockets: combo.sockets + c.sockets };
    }
  }
  return (
    <>
      <div className="divider" />
      {lines.length ? (
        <>
          <h4>Leitungen in dieser Etage</h4>
          <ul className="legend-list">
            {LINE_KINDS.filter((k) => by.has(k.key)).map((k) => (
              <li key={k.key}>
                <span className="dot" style={{ background: k.color }} />
                <span>{k.name}</span>
                <b>{fmtFixed(by.get(k.key), 1)} m</b>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {points.length ? (
        <>
          <h4>Anschlüsse in dieser Etage</h4>
          <ul className="legend-list">
            {FIXTURE_KINDS.filter((k) => pc.has(k.key)).map((k) => (
              <li key={k.key}>
                <span style={{ color: k.color, display: 'inline-flex' }}>
                  <Icon name={k.icon} size={14} />
                </span>
                <span>
                  {k.name}
                  {k.combo ? <small className="muted"> · {combo.switches} Schalter, {combo.sockets} Steckdosen</small> : null}
                </span>
                <b>{pc.get(k.key)}</b>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </>
  );
}

// colours of the walls by construction (only once at least one wall has it)
function WallBuildLegend({ walls }) {
  const counts = new Map();
  for (const w of walls) counts.set(w.build || '', (counts.get(w.build || '') || 0) + 1);
  if (![...counts.keys()].some(Boolean)) return null;
  return (
    <div className="wb-legend">
      <span className="field-label">Wände nach Bauart</span>
      <div className="wb-legend-list">
        {WALL_BUILDS.filter((b) => counts.has(b.key)).map((b) => (
          <span key={b.key}>
            <i style={{ background: b.color }} />
            {b.name} {counts.get(b.key)}
          </span>
        ))}
        {counts.has('') ? (
          <span>
            <i className="is-empty" />
            nicht erfasst {counts.get('')}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function FloorProps({ floor, tool, defaults, setDefaults, grid, setGrid, ortho, setOrtho, mutate, ulUrl, onUpload, onCalibrate, lines = [], points = [], dims = [], onSelectFurn }) {
  const set = (patch) => mutate((f) => ({ ...f, ...patch }), { refresh: false });
  const ul = floor.underlay;
  return (
    <div className="stack">
      {tool === 'wall' ? (
        <div className="panel" style={{ padding: 10 }}>
          <span className="field-label">Neue Wände</span>
          <div className="stack" style={{ gap: 8, marginTop: 6 }}>
            <Select value={String(defaults.t)} onChange={(v) => setDefaults({ ...defaults, t: Number(v) })} options={THICKNESS.map((t) => ({ value: String(t.value), label: t.label }))} />
            <Toggle checked={defaults.ext} onChange={(v) => setDefaults({ ...defaults, ext: v, t: v && defaults.t < 0.24 ? 0.365 : !v && defaults.t > 0.24 ? 0.115 : defaults.t })} label="Außenwand" />
            <Select
              value={defaults.build || ''}
              onChange={(v) => setDefaults({ ...defaults, build: v || undefined, ...(v === 'trockenbau' && !defaults.ext ? { t: 0.1 } : {}) })}
              options={[{ value: '', label: 'Bauart: nicht erfasst' }, ...WALL_BUILDS.map((x) => ({ value: x.key, label: `Bauart: ${x.name}` }))]}
              aria-label="Bauart neuer Wände"
            />
          </div>
        </div>
      ) : null}
      <WallBuildLegend walls={floor.walls || []} />
      <h4>Etage</h4>
      <div className="grid2">
        <Field label="Name">
          <TextInput id={'fl-name-' + floor.id} value={floor.name} onChange={(v) => set({ name: v })} />
        </Field>
        <Field label="Kürzel">
          <TextInput id={'fl-short-' + floor.id} value={floor.short} onChange={(v) => set({ short: v.slice(0, 4) })} />
        </Field>
        <Field label="Fußbodenhöhe" hint="OKFF zu EG ±0">
          <NumInput value={floor.elevation} onChange={(v) => v != null && set({ elevation: v })} unit="m" digits={2} />
        </Field>
        <Field label="Geschosshöhe">
          <NumInput value={floor.height} onChange={(v) => v && set({ height: v })} unit="m" digits={2} />
        </Field>
        <Field label="Deckenstärke">
          <NumInput value={floor.slab ?? 0.2} onChange={(v) => v != null && set({ slab: v })} unit="m" digits={2} />
        </Field>
        <Field label="Kniestock" hint="Nur Dachgeschoss">
          <NumInput value={floor.kneeWall ?? null} onChange={(v) => set({ kneeWall: v })} unit="m" digits={2} disabled={!floor.underRoof} />
        </Field>
      </div>
      <Toggle checked={!!floor.underRoof} onChange={(v) => set({ underRoof: v, kneeWall: v ? floor.kneeWall ?? 1.0 : floor.kneeWall })} label="Dachgeschoss (Wände unter Dachschräge)" />
      <LineSummary lines={lines} points={points} />
      <FurnitureSummary list={floor.furniture} floor={floor} onSelect={onSelectFurn} />
      <DimSummary dims={dims} />
      <div className="divider" />
      <h4>Raster & Fang</h4>
      <Field label="Raster">
        <Select value={String(grid)} onChange={(v) => setGrid(Number(v))} options={[{ value: '0.01', label: '1 cm' }, { value: '0.05', label: '5 cm' }, { value: '0.1', label: '10 cm' }, { value: '0.25', label: '25 cm' }, { value: '0.5', label: '50 cm' }]} />
      </Field>
      <Toggle checked={ortho} onChange={setOrtho} label="Rechte Winkel bevorzugen" />
      <div className="divider" />
      <h4>Plan-Unterlage</h4>
      <p className="small muted">Lade deinen Grundriss als Bild hoch, lege den Maßstab über eine bekannte Strecke fest und zeichne die Wände darüber nach.</p>
      {ul && ulUrl ? (
        <>
          <Field label="Deckkraft">
            <input type="range" min="0.1" max="1" step="0.05" value={ul.opacity ?? 0.5} onChange={(e) => set({ underlay: { ...ul, opacity: Number(e.target.value) } })} />
          </Field>
          <div className="grid2">
            <Field label="Breite">
              <NumInput value={ul.w} onChange={(v) => v && set({ underlay: { ...ul, w: v } })} unit="m" digits={2} />
            </Field>
            <Field label="Drehung">
              <NumInput value={ul.rot || 0} onChange={(v) => set({ underlay: { ...ul, rot: v || 0 } })} unit="°" digits={1} />
            </Field>
          </div>
          <div className="hstack">
            <Btn small icon="ruler" onClick={onCalibrate}>
              Kalibrieren
            </Btn>
            <Btn small kind="ghost" icon="image" onClick={onUpload}>
              Ersetzen
            </Btn>
            <ConfirmBtn onConfirm={() => set({ underlay: null })}>Entfernen</ConfirmBtn>
          </div>
        </>
      ) : (
        <Btn small icon="upload" onClick={onUpload}>
          Grundriss-Bild laden
        </Btn>
      )}
      {isSupabaseMode() ? <FloorHistory floor={floor} /> : null}
    </div>
  );
}

// Earlier versions of this floor (kept by the database for 60 days); restoring one saves it as the newest
// version, so the state before the restore stays in the list as well.
function FloorHistory({ floor }) {
  const [list, setList] = useState(null);
  const [busy, setBusy] = useState(false);
  const [more, setMore] = useState(false);
  const load = async () => {
    setBusy(true);
    try {
      const { data, error } = await supa().rpc('hausakte_history', { p_collection: 'floors', p_id: floor.id });
      if (error) throw error;
      setList(data || []);
    } catch (e) {
      toast('Verlauf konnte nicht geladen werden: ' + (e?.message || 'Server nicht erreichbar'), 'err', 6000);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => setList(null), [floor.id]);
  const when = (t) => new Date(t).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
  const restore = async (h) => {
    const { data, error } = await supa().from('hausakte_docs_history').select('data').eq('hid', h.hid).maybeSingle();
    if (error || !data?.data) return toast('Diese Version konnte nicht geladen werden.', 'err');
    putDoc('floors', floor.id, { ...data.data, id: floor.id }, 50);
    toast(`Stand vom ${when(h.saved_at)} wiederhergestellt. Der Stand davor bleibt im Verlauf.`, 'ok', 6000);
    setTimeout(load, 1500);
  };
  const shown = (list || []).slice(0, more ? 300 : 12);
  return (
    <>
      <div className="divider" />
      <div className="spread">
        <h4>Frühere Versionen</h4>
        <Btn small kind="ghost" icon="clock" onClick={load} disabled={busy}>
          {list ? 'Aktualisieren' : 'Anzeigen'}
        </Btn>
      </div>
      {list ? (
        list.length ? (
          <div className="hist-list">
            {shown.map((h) => (
              <div key={h.hid} className="hist-row">
                <span className="hist-txt">
                  <b>{when(h.saved_at)}</b>
                  <span>
                    {h.rooms} Räume · {h.walls} Wände · {h.furniture} Möbel · {h.points} Anschlüsse{h.lines ? ` · ${h.lines} Leitungen` : ''}
                  </span>
                </span>
                <ConfirmBtn icon="undo" confirmText="Wirklich zurückholen?" onConfirm={() => restore(h)}>
                  Zurückholen
                </ConfirmBtn>
              </div>
            ))}
            {list.length > shown.length ? (
              <button className="link small" onClick={() => setMore(true)}>
                {list.length - shown.length} ältere anzeigen
              </button>
            ) : null}
          </div>
        ) : (
          <p className="small muted">Noch keine früheren Versionen – sie entstehen ab jetzt bei jeder Änderung.</p>
        )
      ) : (
        <p className="small muted">Jede Änderung an dieser Etage wird 60 Tage aufbewahrt (ältere als ein Tag stündlich). Hier kannst du einen früheren Stand zurückholen.</p>
      )}
    </>
  );
}

// =====================================================================
function RoofEditor({ data, floors }) {
  const boxRef = useRef(null);
  const svgRef = useRef(null);
  const [sel, setSel] = useState(null);
  const [tool, setTool] = useState('select');
  const [drag, setDrag] = useState(null);
  const hist = useRef({ undo: [], redo: [] });
  const house = data.house;
  const sections = house?.model?.roofSections || [];
  const top = floors[floors.length - 1];
  const outline = top ? outerOutline(top.walls || []) : null;
  const fitPts = useCallback(() => (outline || []).concat(sections.flatMap((s) => [[s.x - 1, s.y - 1], [s.x + s.w + 1, s.y + s.d + 1]])), [top?.id]);
  const { size, view, setView, fit } = useViewport(boxRef, fitPts, 'roof');
  const { pointers } = usePanZoom(svgRef, view, setView);
  const baseAuto = autoRoofBase(floors);
  const saveSections = (next, undo = true) => {
    if (undo) {
      hist.current.undo.push(JSON.stringify(sections));
      hist.current.redo = [];
    }
    updateHouse((h) => ({ ...h, model: { ...h.model, roofSections: next } }), 300);
  };
  const toWorld = (e) => {
    const r = svgRef.current.getBoundingClientRect();
    return [(e.clientX - r.left - view.tx) / view.s, (e.clientY - r.top - view.ty) / view.s];
  };
  const snap = (p) => {
    const pts = outline || [];
    for (const q of pts) if (dist(p, q) < 12 / view.s) return [...q];
    return [Math.round(p[0] / 0.05) * 0.05, Math.round(p[1] / 0.05) * 0.05].map(r3);
  };
  const fromOutline = () => {
    if (!outline) return;
    const bb = bbox(outline);
    const s = { id: uid('rs'), x: r3(bb.minX), y: r3(bb.minY), w: r3(bb.w), d: r3(bb.h), type: 'gable', pitch: 35, ridge: bb.w >= bb.h ? 'x' : 'y', overhang: 0.45, base: null };
    saveSections([s]);
    setSel(s.id);
  };
  const onDown = (e) => {
    svgRef.current.setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, true);
    const p = toWorld(e);
    if (tool === 'rect') return setDrag({ kind: 'new', a: snap(p), b: snap(p) });
    const hit = [...sections].reverse().find((s) => p[0] >= s.x && p[0] <= s.x + s.w && p[1] >= s.y && p[1] <= s.y + s.d);
    if (hit) {
      setSel(hit.id);
      return setDrag({ kind: 'move', id: hit.id, p0: p, x0: hit.x, y0: hit.y, from: JSON.stringify(sections) });
    }
    setSel(null);
    setDrag({ kind: 'pan', x0: e.clientX, y0: e.clientY, view: { ...view } });
  };
  const onMove = (e) => {
    if (!drag) return;
    const p = toWorld(e);
    if (drag.kind === 'pan') return setView({ ...drag.view, tx: drag.view.tx + e.clientX - drag.x0, ty: drag.view.ty + e.clientY - drag.y0 });
    if (drag.kind === 'new') return setDrag({ ...drag, b: snap(p) });
    if (drag.kind === 'move') {
      drag.moved = true;
      saveSections(sections.map((s) => (s.id === drag.id ? { ...s, x: r3(Math.round((drag.x0 + p[0] - drag.p0[0]) / 0.05) * 0.05), y: r3(Math.round((drag.y0 + p[1] - drag.p0[1]) / 0.05) * 0.05) } : s)), false);
    }
  };
  const onUp = (e) => {
    pointers.current.delete(e.pointerId);
    if (drag?.kind === 'new') {
      const x = Math.min(drag.a[0], drag.b[0]),
        y = Math.min(drag.a[1], drag.b[1]);
      const w = Math.abs(drag.b[0] - drag.a[0]),
        d = Math.abs(drag.b[1] - drag.a[1]);
      if (w > 0.5 && d > 0.5) {
        const s = { id: uid('rs'), x: r3(x), y: r3(y), w: r3(w), d: r3(d), type: 'gable', pitch: 35, ridge: w >= d ? 'x' : 'y', overhang: 0.45, base: null };
        saveSections([...sections, s]);
        setSel(s.id);
        setTool('select');
      }
    }
    if (drag?.kind === 'move' && drag.moved) {
      hist.current.undo.push(drag.from);
      hist.current.redo = [];
    }
    setDrag(null);
  };
  const undo = () => {
    if (!hist.current.undo.length) return;
    hist.current.redo.push(JSON.stringify(sections));
    saveSections(JSON.parse(hist.current.undo.pop()), false);
  };
  const redo = () => {
    if (!hist.current.redo.length) return;
    hist.current.undo.push(JSON.stringify(sections));
    saveSections(JSON.parse(hist.current.redo.pop()), false);
  };
  const s = sections.find((x) => x.id === sel);
  const setSec = (patch) => saveSections(sections.map((x) => (x.id === s.id ? { ...x, ...patch } : x)));
  const { s: sc, tx, ty } = view;
  const px = (n) => n / sc;
  return (
    <>
      <div className="plan-main">
        <div className="plan-tools">
          <Seg small value={tool} onChange={setTool} options={[{ value: 'select', icon: 'cursor', label: 'Auswählen' }, { value: 'rect', icon: 'roof', label: 'Dachfläche zeichnen' }]} />
          <Btn small kind="ghost" icon="magic" onClick={fromOutline} disabled={!outline}>
            Aus Außenwänden
          </Btn>
        </div>
        <div className="plan-canvas" ref={boxRef}>
          <div className="plan-quick">
            <IconBtn icon="undo" label="Rückgängig" onClick={undo} disabled={!hist.current.undo.length} />
            <IconBtn icon="redo" label="Wiederholen" onClick={redo} disabled={!hist.current.redo.length} />
            <FullBtn />
          </div>
          <svg ref={svgRef} width={size.w} height={size.h} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} style={{ cursor: tool === 'rect' ? 'crosshair' : 'default' }} role="application" aria-label="Dachflächen">
            <g transform={`translate(${tx},${ty}) scale(${sc})`}>
              <Grid view={view} size={size} />
              {floors.map((f) => {
                const ol = outerOutline(f.walls || []);
                return ol ? <polygon key={f.id} points={ptsAttr(ol)} fill={f.id === top?.id ? 'var(--surface)' : 'none'} stroke="var(--ink-3)" strokeWidth={px(1)} strokeDasharray={f.id === top?.id ? 'none' : `${px(4)} ${px(3)}`} /> : null;
              })}
              {sections.map((x) => {
                const geo = sectionGeometry(x, x.base ?? baseAuto, house.northAngle || 0);
                const o = x.overhang ?? 0.45;
                const ridgeX = (x.ridge || (x.w >= x.d ? 'x' : 'y')) === 'x';
                return (
                  <g key={x.id}>
                    <rect x={x.x - o} y={x.y - o} width={x.w + 2 * o} height={x.d + 2 * o} fill="none" stroke="var(--warn)" strokeWidth={px(1)} strokeDasharray={`${px(3)} ${px(3)}`} />
                    <rect x={x.x} y={x.y} width={x.w} height={x.d} className={`svg-roof ${sel === x.id ? 'sel' : ''}`} strokeWidth={px(sel === x.id ? 2.5 : 1.5)} />
                    {x.type !== 'flat' && x.type !== 'shed' ? (
                      ridgeX ? <line x1={x.x + (x.type === 'hip' ? x.d / 2 : 0)} x2={x.x + x.w - (x.type === 'hip' ? x.d / 2 : 0)} y1={x.y + x.d / 2} y2={x.y + x.d / 2} stroke="var(--warn)" strokeWidth={px(2.5)} /> : <line y1={x.y + (x.type === 'hip' ? x.w / 2 : 0)} y2={x.y + x.d - (x.type === 'hip' ? x.w / 2 : 0)} x1={x.x + x.w / 2} x2={x.x + x.w / 2} stroke="var(--warn)" strokeWidth={px(2.5)} />
                    ) : null}
                    <text x={x.x + x.w / 2} y={x.y + x.d / 2 - px(8)} textAnchor="middle" fontSize={px(12)} className="svg-room-label" fontWeight="600">
                      {ROOF_TYPES.find((t) => t.key === x.type)?.name} · {fmtNum(x.pitch, 0)}°
                    </text>
                    <text x={x.x + x.w / 2} y={x.y + x.d / 2 + px(10)} textAnchor="middle" fontSize={px(11)} className="svg-room-area">
                      First {fmtFixed(geo.ridgeZ, 2)} m
                    </text>
                  </g>
                );
              })}
              {drag?.kind === 'new' ? <rect x={Math.min(drag.a[0], drag.b[0])} y={Math.min(drag.a[1], drag.b[1])} width={Math.abs(drag.b[0] - drag.a[0])} height={Math.abs(drag.b[1] - drag.a[1])} className="svg-roof sel" strokeWidth={px(2)} /> : null}
            </g>
          </svg>
          <div className="plan-hint">{tool === 'rect' ? 'Rechteck über dem Grundriss aufziehen (inkl. Außenwände, ohne Überstand).' : 'Dachfläche anklicken zum Bearbeiten, ziehen zum Verschieben.'}</div>
          <div className="plan-zoom">
            <IconBtn icon="target" label="Einpassen" size={16} onClick={fit} />
          </div>
        </div>
      </div>
      <PropsPanel title={s ? 'Dachfläche' : 'Dach'} openKey={s?.id || (tool === 'rect' ? 'rect' : null)}>
        {s ? (
          <div className="stack">
            <div className="spread">
              <h4>Dachfläche</h4>
              <ConfirmBtn onConfirm={() => { saveSections(sections.filter((x) => x.id !== s.id)); setSel(null); }}>{''}</ConfirmBtn>
            </div>
            <Field label="Dachform">
              <Select value={s.type} onChange={(v) => setSec({ type: v })} options={ROOF_TYPES.map((t) => ({ value: t.key, label: t.name }))} />
            </Field>
            {s.type !== 'flat' ? (
              <Field label="Neigung">
                <NumInput value={s.pitch} onChange={(v) => v && setSec({ pitch: v })} unit="°" digits={1} min={3} max={70} />
              </Field>
            ) : null}
            {s.type !== 'flat' ? (
              <Field label={s.type === 'shed' ? 'Gefälle' : 'Firstrichtung'}>
                <Seg small value={s.ridge || (s.w >= s.d ? 'x' : 'y')} onChange={(v) => setSec({ ridge: v })} options={[{ value: 'x', label: s.type === 'shed' ? 'Nord–Süd' : 'Ost–West' }, { value: 'y', label: s.type === 'shed' ? 'Ost–West' : 'Nord–Süd' }]} />
              </Field>
            ) : null}
            {s.type === 'shed' ? <Toggle checked={!!s.flip} onChange={(v) => setSec({ flip: v })} label="Hohe Seite tauschen" /> : null}
            <div className="grid2">
              <Field label="Links (x)">
                <NumInput value={s.x} onChange={(v) => v != null && setSec({ x: v })} unit="m" digits={3} />
              </Field>
              <Field label="Oben (y)">
                <NumInput value={s.y} onChange={(v) => v != null && setSec({ y: v })} unit="m" digits={3} />
              </Field>
              <Field label="Breite">
                <NumInput value={s.w} onChange={(v) => v && setSec({ w: v })} unit="m" digits={3} />
              </Field>
              <Field label="Tiefe">
                <NumInput value={s.d} onChange={(v) => v && setSec({ d: v })} unit="m" digits={3} />
              </Field>
              <Field label="Überstand">
                <NumInput value={s.overhang} onChange={(v) => setSec({ overhang: v ?? 0 })} unit="m" digits={2} />
              </Field>
              <Field label="Traufhöhe" hint={`Leer = automatisch (${fmtFixed(baseAuto, 2)} m)`}>
                <NumInput value={s.base} onChange={(v) => setSec({ base: v })} unit="m" digits={2} />
              </Field>
            </div>
          </div>
        ) : (
          <div className="stack">
            <h4>Dach</h4>
            <p className="small muted">Das Dach besteht aus rechteckigen Dachflächen. Ein L-förmiges Haus bekommt zwei Flächen, z. B. zwei Satteldächer.</p>
            <p className="small muted">Ist das oberste Geschoss ein Dachgeschoss, schneidet die Dachschräge seine Wände automatisch ab.</p>
            {!sections.length ? (
              <Btn icon="magic" onClick={fromOutline} disabled={!outline}>
                Dach aus Außenwänden erzeugen
              </Btn>
            ) : null}
          </div>
        )}
      </PropsPanel>
    </>
  );
}

// =====================================================================
// Plot with outbuildings (garage, carport, shed …) and neighbouring houses as simple boxes.
const CTX_KINDS = [
  { value: 'outbuilding', label: 'Nebengebäude' },
  { value: 'neighbor', label: 'Nachbarhaus' },
];
function SiteEditor({ data, floors }) {
  const boxRef = useRef(null);
  const svgRef = useRef(null);
  const [sel, setSel] = useState(null);
  const [tool, setTool] = useState('select');
  const [drag, setDrag] = useState(null);
  const hist = useRef({ undo: [], redo: [] });
  const model = data.house?.model || {};
  const list = model.context || [];
  const plot = model.plot?.poly || [];
  const ground = floors.find((f) => f.short === 'EG') || floors.find((f) => f.elevation >= -0.01) || floors[0];
  const outline = ground ? outerOutline(ground.walls || []) : null;
  const fitPts = useCallback(() => {
    const pts = [...plot, ...(outline || [])];
    for (const b of list) if (b.kind !== 'neighbor') pts.push([b.x - 1, b.y - 1], [b.x + b.w + 1, b.y + b.d + 1]);
    return pts;
  }, [ground?.id, plot.length]);
  const { size, view, setView, fit } = useViewport(boxRef, fitPts, 'site');
  const { pointers } = usePanZoom(svgRef, view, setView);
  const save = (next, undo = true) => {
    if (undo) {
      hist.current.undo.push(JSON.stringify(list));
      hist.current.redo = [];
    }
    updateHouse((h) => ({ ...h, model: { ...h.model, context: next } }), 300);
  };
  const toWorld = (e) => {
    const r = svgRef.current.getBoundingClientRect();
    return [(e.clientX - r.left - view.tx) / view.s, (e.clientY - r.top - view.ty) / view.s];
  };
  const snap = (v) => r3(Math.round(v / 0.05) * 0.05);
  const inside = (p, b) => p[0] >= b.x && p[0] <= b.x + b.w && p[1] >= b.y && p[1] <= b.y + b.d;
  const onDown = (e) => {
    svgRef.current.setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, true);
    const p = toWorld(e);
    if (tool === 'rect') return setDrag({ kind: 'new', a: [snap(p[0]), snap(p[1])], b: [snap(p[0]), snap(p[1])] });
    const cur = list.find((b) => b.id === sel);
    if (cur && dist(p, [cur.x + cur.w, cur.y + cur.d]) < 10 / view.s) return setDrag({ kind: 'size', id: cur.id, from: JSON.stringify(list) });
    // outbuildings are picked before neighbours
    const hit = [...list.filter((b) => b.kind !== 'neighbor'), ...list.filter((b) => b.kind === 'neighbor')].reverse().find((b) => inside(p, b));
    if (hit) {
      setSel(hit.id);
      return setDrag({ kind: 'move', id: hit.id, p0: p, x0: hit.x, y0: hit.y, from: JSON.stringify(list) });
    }
    setDrag({ kind: 'pan', x0: e.clientX, y0: e.clientY, view: { ...view }, clear: true });
  };
  const onMove = (e) => {
    if (!drag) return;
    const p = toWorld(e);
    if (drag.kind === 'pan') {
      if (Math.abs(e.clientX - drag.x0) + Math.abs(e.clientY - drag.y0) > 3) drag.moved = true;
      return setView({ ...drag.view, tx: drag.view.tx + e.clientX - drag.x0, ty: drag.view.ty + e.clientY - drag.y0 });
    }
    if (drag.kind === 'new') return setDrag({ ...drag, b: [snap(p[0]), snap(p[1])] });
    if (drag.kind === 'move') {
      drag.moved = true;
      save(list.map((b) => (b.id === drag.id ? { ...b, x: snap(drag.x0 + p[0] - drag.p0[0]), y: snap(drag.y0 + p[1] - drag.p0[1]) } : b)), false);
    }
    if (drag.kind === 'size') {
      drag.moved = true;
      save(list.map((b) => (b.id === drag.id ? { ...b, w: Math.max(0.5, snap(p[0] - b.x)), d: Math.max(0.5, snap(p[1] - b.y)) } : b)), false);
    }
  };
  const onUp = (e) => {
    pointers.current.delete(e.pointerId);
    if (drag?.kind === 'pan' && drag.clear && !drag.moved) setSel(null);
    if (drag?.kind === 'new') {
      const x = Math.min(drag.a[0], drag.b[0]),
        y = Math.min(drag.a[1], drag.b[1]);
      const w = Math.abs(drag.b[0] - drag.a[0]),
        d = Math.abs(drag.b[1] - drag.a[1]);
      if (w > 0.5 && d > 0.5) {
        const b = { id: uid('ctx-'), kind: 'outbuilding', name: 'Nebengebäude', x: r3(x), y: r3(y), w: r3(w), d: r3(d), h: 2.4, roof: 'flat', notes: '' };
        save([...list, b]);
        setSel(b.id);
        setTool('select');
      }
    }
    if ((drag?.kind === 'move' || drag?.kind === 'size') && drag.moved) {
      hist.current.undo.push(drag.from);
      hist.current.redo = [];
    }
    setDrag(null);
  };
  const undo = () => {
    if (!hist.current.undo.length) return;
    hist.current.redo.push(JSON.stringify(list));
    save(JSON.parse(hist.current.undo.pop()), false);
  };
  const redo = () => {
    if (!hist.current.redo.length) return;
    hist.current.undo.push(JSON.stringify(list));
    save(JSON.parse(hist.current.redo.pop()), false);
  };
  const b = list.find((x) => x.id === sel);
  const setB = (patch) => save(list.map((x) => (x.id === b.id ? { ...x, ...patch } : x)));
  const { s: sc, tx, ty } = view;
  const px = (n) => n / sc;
  const outbuildings = list.filter((x) => x.kind !== 'neighbor');
  return (
    <>
      <div className="plan-main">
        <div className="plan-tools">
          <Seg small value={tool} onChange={setTool} options={[{ value: 'select', icon: 'cursor', label: 'Auswählen' }, { value: 'rect', icon: 'plus', label: 'Nebengebäude zeichnen' }]} />
        </div>
        <div className="plan-canvas" ref={boxRef}>
          <div className="plan-quick">
            <IconBtn icon="undo" label="Rückgängig" onClick={undo} disabled={!hist.current.undo.length} />
            <IconBtn icon="redo" label="Wiederholen" onClick={redo} disabled={!hist.current.redo.length} />
            <FullBtn />
          </div>
          <svg ref={svgRef} width={size.w} height={size.h} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} style={{ cursor: tool === 'rect' ? 'crosshair' : 'default' }} role="application" aria-label="Grundstück">
            <g transform={`translate(${tx},${ty}) scale(${sc})`}>
              <Grid view={view} size={size} />
              {plot.length >= 3 ? <polygon points={ptsAttr(plot)} fill="var(--accent-soft)" fillOpacity="0.55" stroke="var(--accent)" strokeWidth={px(1.5)} strokeDasharray={`${px(6)} ${px(4)}`} /> : null}
              {(model.paving || []).map((pv, i) => (
                <polygon key={i} points={ptsAttr(pv.poly || [])} fill="var(--surface-3)" stroke="var(--line-2)" strokeWidth={px(1)} />
              ))}
              {outline ? <polygon points={ptsAttr(outline)} fill="var(--ink-3)" fillOpacity="0.85" stroke="var(--ink-2)" strokeWidth={px(1)} /> : null}
              {outline ? (
                <text x={labelPoint(outline)[0]} y={labelPoint(outline)[1] + px(4)} textAnchor="middle" fontSize={px(12)} fontWeight="700" fill="#fff">
                  Wohnhaus
                </text>
              ) : null}
              {[...list.filter((x) => x.kind === 'neighbor'), ...outbuildings].map((x) => {
                const nb = x.kind === 'neighbor';
                const isSel = sel === x.id;
                return (
                  <g key={x.id}>
                    <rect
                      x={x.x}
                      y={x.y}
                      width={x.w}
                      height={x.d}
                      fill={nb ? 'var(--surface-2)' : x.color || '#c9b79e'}
                      fillOpacity={nb ? 0.9 : x.open ? 0.35 : 0.85}
                      stroke={isSel ? 'var(--accent)' : nb ? 'var(--line-2)' : '#8a7356'}
                      strokeWidth={px(isSel ? 2.5 : 1.2)}
                      strokeDasharray={x.open && !isSel ? `${px(5)} ${px(3)}` : undefined}
                    />
                    {x.name ? (
                      <text x={x.x + x.w / 2} y={x.y + x.d / 2 - (nb ? 0 : px(3))} textAnchor="middle" fontSize={px(nb ? 11 : 12)} className="svg-room-label" fontWeight={nb ? 500 : 700}>
                        {x.name}
                      </text>
                    ) : null}
                    {!nb ? (
                      <text x={x.x + x.w / 2} y={x.y + x.d / 2 + px(11)} textAnchor="middle" fontSize={px(10.5)} className="svg-room-area">
                        {fmtFixed(x.w, 2)} × {fmtFixed(x.d, 2)} m
                      </text>
                    ) : null}
                    {isSel ? <circle cx={x.x + x.w} cy={x.y + x.d} r={px(6)} className="svg-handle" strokeWidth={px(2)} style={{ cursor: 'nwse-resize' }} /> : null}
                  </g>
                );
              })}
              {drag?.kind === 'new' ? <rect x={Math.min(drag.a[0], drag.b[0])} y={Math.min(drag.a[1], drag.b[1])} width={Math.abs(drag.b[0] - drag.a[0])} height={Math.abs(drag.b[1] - drag.a[1])} fill="var(--accent-soft)" stroke="var(--accent)" strokeWidth={px(2)} /> : null}
            </g>
          </svg>
          <div className="plan-hint">{tool === 'rect' ? 'Rechteck für das neue Nebengebäude aufziehen.' : 'Gebäude anklicken zum Bearbeiten, ziehen zum Verschieben, Eckpunkt ziehen ändert die Größe.'}</div>
          <div className="plan-zoom">
            <IconBtn icon="minus" label="Herauszoomen" size={16} onClick={() => setView((v) => ({ ...v, s: v.s / 1.25, tx: size.w / 2 - (size.w / 2 - v.tx) / 1.25, ty: size.h / 2 - (size.h / 2 - v.ty) / 1.25 }))} />
            <IconBtn icon="target" label="Einpassen" size={16} onClick={fit} />
            <IconBtn icon="plus" label="Hineinzoomen" size={16} onClick={() => setView((v) => ({ ...v, s: v.s * 1.25, tx: size.w / 2 - (size.w / 2 - v.tx) * 1.25, ty: size.h / 2 - (size.h / 2 - v.ty) * 1.25 }))} />
          </div>
        </div>
      </div>
      <PropsPanel title={b ? b.name || 'Nebengebäude' : 'Grundstück'} openKey={b?.id || null}>
        {b ? (
          <div className="stack">
            <div className="spread">
              <h4>{b.kind === 'neighbor' ? 'Nachbarhaus' : 'Nebengebäude'}</h4>
              <ConfirmBtn onConfirm={() => { save(list.filter((x) => x.id !== b.id)); setSel(null); }}>{''}</ConfirmBtn>
            </div>
            <Field label="Name">
              <TextInput id={'ctx-name-' + b.id} value={b.name} onChange={(v) => setB({ name: v })} placeholder="z. B. Garage, Schuppen" />
            </Field>
            <Field label="Art">
              <Seg small value={b.kind === 'neighbor' ? 'neighbor' : 'outbuilding'} onChange={(v) => setB({ kind: v })} options={CTX_KINDS} />
            </Field>
            {b.kind !== 'neighbor' ? (
              <Btn small kind="primary" icon="plan" onClick={() => setUI({ floorId: 'ctx:' + b.id })}>
                {(b.walls || []).length ? 'Grundriss bearbeiten' : 'Wände, Räume & Leitungen zeichnen'}
              </Btn>
            ) : null}
            {b.kind !== 'neighbor' ? <Toggle checked={!!b.open} onChange={(v) => setB({ open: v })} label="Offen (Carport, Überdachung)" /> : null}
            <div className="grid2">
              <Field label="Breite (x)">
                <NumInput value={b.w} onChange={(v) => v > 0.2 && setB({ w: v })} unit="m" digits={2} />
              </Field>
              <Field label="Tiefe (y)">
                <NumInput value={b.d} onChange={(v) => v > 0.2 && setB({ d: v })} unit="m" digits={2} />
              </Field>
              <Field label="Wandhöhe">
                <NumInput value={b.h} onChange={(v) => v > 0.5 && setB({ h: v })} unit="m" digits={2} />
              </Field>
              <Field label="Grundfläche">
                <div className="input" style={{ display: 'flex', alignItems: 'center', background: 'var(--surface-2)' }}>
                  {fmtFixed(b.w * b.d, 1)} m²
                </div>
              </Field>
              <Field label="Links (x)">
                <NumInput value={b.x} onChange={(v) => v != null && setB({ x: v })} unit="m" digits={2} />
              </Field>
              <Field label="Oben (y)">
                <NumInput value={b.y} onChange={(v) => v != null && setB({ y: v })} unit="m" digits={2} />
              </Field>
            </div>
            <Field label="Dachform">
              <Select value={b.roof || 'flat'} onChange={(v) => setB({ roof: v, pitch: v === 'flat' ? b.pitch : b.pitch ?? (v === 'shed' ? 10 : 30) })} options={ROOF_TYPES.map((t) => ({ value: t.key, label: t.name }))} />
            </Field>
            {b.roof && b.roof !== 'flat' ? (
              <div className="grid2">
                <Field label="Neigung">
                  <NumInput value={b.pitch ?? 30} onChange={(v) => v && setB({ pitch: v })} unit="°" digits={0} min={3} max={60} />
                </Field>
                <Field label={b.roof === 'shed' ? 'Gefälle' : 'First'}>
                  <Seg small value={b.ridge || (b.w >= b.d ? 'x' : 'y')} onChange={(v) => setB({ ridge: v })} options={[{ value: 'x', label: 'quer' }, { value: 'y', label: 'längs' }]} />
                </Field>
              </div>
            ) : null}
            {b.roof === 'shed' ? <Toggle checked={!!b.flip} onChange={(v) => setB({ flip: v })} label="Hohe Seite tauschen" /> : null}
            <Toggle checked={b.label !== false} onChange={(v) => setB({ label: v ? undefined : false })} label="Beschriftung im 3D-Modell" />
            <Field label="Notizen">
              <TextInput multiline rows={3} value={b.notes || ''} onChange={(v) => setB({ notes: v })} placeholder="Boden, Elektrik, Zustand, Nutzung …" />
            </Field>
          </div>
        ) : (
          <div className="stack">
            <h4>Grundstück</h4>
            <p className="small muted">Garage, Carport, Schuppen und Gartenhaus stehen hier als einfache Baukörper. Sie werfen im 3D-Modell Schatten und fließen in die PV-Verschattung ein.</p>
            <span className="field-label">Nebengebäude ({outbuildings.length})</span>
            <div className="chips">
              {outbuildings.map((x) => (
                <button key={x.id} className="chip" onClick={() => setSel(x.id)}>
                  {x.name || 'Ohne Namen'} · {fmtFixed(x.w * x.d, 0)} m²
                </button>
              ))}
            </div>
            <div>
              <Btn small icon="plus" onClick={() => setTool('rect')}>
                Nebengebäude zeichnen
              </Btn>
            </div>
          </div>
        )}
      </PropsPanel>
    </>
  );
}

// =====================================================================
// Floor plan of an outbuilding: the regular editor, stored inside the site entry.
function CtxFloorEditor({ data, b }) {
  const ground = data.house?.model?.groundLevel ?? 0;
  const floor = { id: b.id, name: b.name || 'Nebengebäude', short: 'NG', elevation: r3(ground + (b.z ?? 0)), height: b.h ?? 2.4, slab: 0, walls: b.walls || [], rooms: b.rooms || [], items: b.items || [], lines: b.lines || [], points: b.points || [], dims: b.dims || [], furniture: b.furniture || [] };
  const persist = (n, delay) =>
    updateHouse(
      (h) => ({
        ...h,
        model: { ...h.model, context: (h.model?.context || []).map((x) => (x.id === b.id ? { ...x, walls: n.walls || [], rooms: n.rooms || [], items: n.items || [], lines: n.lines || [], points: n.points || [], dims: n.dims || [], furniture: n.furniture || [] } : x)) },
      }),
      delay,
    );
  return <FloorEditor data={data} floor={floor} floors={[floor]} persist={persist} guide={b} ctx />;
}

function CtxProps({ b, floor, grid, setGrid, ortho, setOrtho, mutate, lines, points, onSelectFurn }) {
  const [t, setT] = useState(0.24);
  const setB = (patch) => updateHouse((h) => ({ ...h, model: { ...h.model, context: (h.model?.context || []).map((x) => (x.id === b.id ? { ...x, ...patch } : x)) } }), 300);
  const outlineWalls = () => {
    const h = t / 2;
    const c = [[b.x + h, b.y + h], [b.x + b.w - h, b.y + h], [b.x + b.w - h, b.y + b.d - h], [b.x + h, b.y + b.d - h]].map(P3);
    mutate((f) => ({ ...f, walls: [...(f.walls || []), ...c.map((a, i) => ({ id: uid('w'), a, b: c[(i + 1) % 4], t, ext: true, openings: [] }))] }));
    toast('Außenwände erzeugt – setze jetzt Türen und Fenster und klicke mit „Raum“ in die Fläche.');
  };
  return (
    <div className="stack">
      <div className="spread">
        <h4>{b.name || 'Nebengebäude'}</h4>
        <Btn small kind="ghost" icon="chevL" onClick={() => setUI({ floorId: 'site' })}>
          Grundstück
        </Btn>
      </div>
      <Field label="Name">
        <TextInput id={'ctxp-name-' + b.id} value={b.name} onChange={(v) => setB({ name: v })} />
      </Field>
      <div className="grid2">
        <Field label="Wandhöhe">
          <NumInput value={b.h} onChange={(v) => v > 0.5 && setB({ h: v })} unit="m" digits={2} />
        </Field>
        <Field label="Grundfläche">
          <div className="input" style={{ display: 'flex', alignItems: 'center', background: 'var(--surface-2)' }}>
            {fmtFixed(b.w * b.d, 1)} m²
          </div>
        </Field>
      </div>
      {!(floor.walls || []).length ? (
        <div className="panel" style={{ padding: 10 }}>
          <span className="field-label">Außenwände aus dem Umriss</span>
          <div className="stack" style={{ gap: 8, marginTop: 6 }}>
            <Select value={String(t)} onChange={(v) => setT(Number(v))} options={THICKNESS.map((x) => ({ value: String(x.value), label: x.label }))} />
            <Btn small icon="magic" onClick={outlineWalls}>
              Außenwände erzeugen
            </Btn>
          </div>
        </div>
      ) : null}
      <p className="small muted">Der gestrichelte Rahmen ist der Umriss aus dem Lageplan. Wände, Räume, Türen, Leitungen und Anschlüsse zeichnest du wie im Wohnhaus. Lage und Größe änderst du unter „Grundstück“.</p>
      <LineSummary lines={lines} points={points} />
      <FurnitureSummary list={floor.furniture} floor={floor} onSelect={onSelectFurn} />
      <div className="divider" />
      <h4>Raster & Fang</h4>
      <Field label="Raster">
        <Select value={String(grid)} onChange={(v) => setGrid(Number(v))} options={[{ value: '0.01', label: '1 cm' }, { value: '0.05', label: '5 cm' }, { value: '0.1', label: '10 cm' }, { value: '0.25', label: '25 cm' }, { value: '0.5', label: '50 cm' }]} />
      </Field>
      <Toggle checked={ortho} onChange={setOrtho} label="Rechte Winkel bevorzugen" />
    </div>
  );
}
