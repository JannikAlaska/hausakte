// Scans of photographed invoice pages: made in the background after a photo is taken (the AI only marks where
// the sheet lies, scan.js unwarps and evens out the photo's own pixels), shown instead of the photo, adjustable
// by hand. The photo is kept and stays one tap away.
import { Icon } from './icons.jsx';
import { Btn, IconBtn, Seg } from './common.jsx';
import { toast } from './state.js';
import { storeFile } from './documents.jsx';
import { useAiAvailable } from './ai-ui.jsx';
import { getState, updateDoc, getAssets, fileUrl } from '../store.js';
import { pagesOf, scanOf, isPhotoPage, pageKey } from '../invoices.js';
import { detectOutline, renderScan, straightMids, turnOutline } from '../scan.js';
import { aiErrorText, isHardAiError } from '../ai.js';

const { useState, useEffect, useRef } = React;

export const scanNote = (byHand) => `${byHand ? 'Die Blattkanten hast du selbst markiert.' : 'Die KI hat nur die Blattkanten markiert.'} Entzerren, Glätten von Knicken und Aufhellen geschieht rechnerisch aus deinem Foto – kein Zeichen wird neu erzeugt. Das Original-Foto bleibt gespeichert.`;

// scans made by an earlier version (before folds and creases were smoothed) are made again from their outline
const SCAN_VERSION = 3;

// ---------- progress ----------
const busy = new Map(); // doc id -> text; '*' -> the batch
const listeners = new Set();
const setBusy = (id, text) => {
  text ? busy.set(id, text) : busy.delete(id);
  listeners.forEach((fn) => fn());
};
export function useScanBusy(id) {
  const [, tick] = useState(0);
  useEffect(() => {
    const fn = () => tick((n) => n + 1);
    listeners.add(fn);
    return () => listeners.delete(fn);
  }, []);
  return busy.get(id) || null;
}

// ---------- files ----------
// the page's photo as a Blob (in the cloud version its address arrives a moment after asking)
export async function pageBlob(pg) {
  for (let i = 0; i < 60; i++) {
    const url = fileUrl(pg);
    if (url) {
      const r = await fetch(url);
      if (!r.ok) throw { code: 'file_missing' };
      return r.blob();
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw { code: 'file_missing' };
}
async function dropAsset(id) {
  if (!id) return;
  try {
    await (await getAssets())?.delete(id);
  } catch {}
}
// sets the scan of page k, whose photo is `key` (pages may have moved meanwhile, then the photo decides);
// returns the scan it replaces (undefined: the page is gone)
function putScan(docId, key, scan, k = -1) {
  let old;
  updateDoc(
    'documents',
    docId,
    (d) => {
      const extra = d.pages || [];
      const at = k === 0 && pageKey(d) === key ? 0 : k > 0 && pageKey(extra[k - 1]) === key ? k : pageKey(d) === key ? 0 : extra.findIndex((pg) => pageKey(pg) === key) + 1;
      if (at === 0 && pageKey(d) === key) {
        old = d.scan || null;
        return { ...d, scan };
      }
      if (at < 1) return d;
      old = extra[at - 1].scan || null;
      return { ...d, pages: extra.map((pg, j) => (j === at - 1 ? { ...pg, scan } : pg)) };
    },
    50,
  );
  return old;
}

// Makes the scan of one page. Without an outline the AI marks the sheet first. Returns 'made', 'flat' (the
// picture is already a scan or screenshot) or 'none' (no sheet found).
async function makeScan(docId, pg, k, blob, { outline = null, format = null, by = 'ki', aiOutline = null } = {}) {
  const key = pageKey(pg);
  if (!outline) {
    const det = await detectOutline(blob);
    if (!det.found || det.flat) {
      const res = det.flat ? 'flat' : 'none';
      putScan(docId, key, { skip: res, at: Date.now() }, k);
      return res;
    }
    outline = det.outline;
    format = det.format;
    aiOutline = det.outline;
  }
  const out = await renderScan(blob, outline, { format });
  const st = await storeFile(new File([out.blob], 'scan.jpg', { type: 'image/jpeg' }), { quiet: true });
  if (!st) throw { code: 'store_failed' };
  const old = putScan(docId, key, { ...st, outline, aiOutline, format: format || null, w: out.w, h: out.h, by, v: SCAN_VERSION, at: Date.now() }, k);
  // the replaced scan's file, or this one if the page was removed meanwhile
  await dropAsset(old === undefined ? st.assetId : old?.assetId);
  return 'made';
}

// Scans the photographed pages of an invoice that have none yet (force: also those skipped before).
// files: Map photo key -> File, so fresh photos need not be loaded again.
export async function scanDoc(docId, { files = null, force = false } = {}) {
  const d = getState().documents?.[docId];
  // already running for this invoice (e.g. right after the capture): nothing to do twice
  if (!d || busy.has(docId)) return { made: 0, flat: 0, total: 0 };
  const todo = pagesOf(d)
    .map((pg, k) => ({ pg, k }))
    .filter(({ pg }) => isPhotoPage(pg) && (force ? !scanOf(pg) && !['flat', 'removed'].includes(pg.scan?.skip) : !pg.scan));
  let made = 0;
  let flat = 0;
  try {
    for (const { pg, k } of todo) {
      setBusy(docId, todo.length > 1 ? `Scan von Seite ${k + 1} wird erstellt …` : 'Scan wird erstellt …');
      try {
        const blob = files?.get(pageKey(pg)) || (await pageBlob(pg));
        const r = await makeScan(docId, pg, k, blob);
        if (r === 'made') made++;
        if (r === 'flat') flat++;
      } catch (e) {
        // no AI here, or too many requests: stop; anything else only affects this page
        if (isHardAiError(e) || ['rate_limited', 'quota', 'images_unavailable', 'not_configured', 'no_credit', 'session_expired', 'not_member'].includes(e?.code)) throw e;
        putScan(docId, pageKey(pg), { skip: 'error', at: Date.now() }, k);
      }
    }
  } finally {
    setBusy(docId, null);
  }
  return { made, flat, total: todo.length };
}

// in the background after a capture: errors are only reported when the user asked for it
export function scanInBackground(docId, files, { loud = false } = {}) {
  scanDoc(docId, { files, force: loud })
    .then((r) => {
      if (loud && r.total && !r.made) toast(r.flat ? 'Das Bild ist schon ein Scan – es bleibt, wie es ist.' : 'Auf dem Foto wurde kein Blatt gefunden. Mit „Kanten selbst markieren“ legst du es von Hand fest.', 'warn', 6000);
    })
    .catch((e) => {
      if (loud) toast(`Scan nicht möglich: ${aiErrorText(e)}`, 'err', 6000);
    });
}

// Scans of an earlier version are made again from their stored outline: no AI is asked, nothing is marked anew.
async function refreshScans(docId) {
  const d = getState().documents?.[docId];
  if (!d || busy.has(docId)) return;
  const todo = pagesOf(d)
    .map((pg, k) => ({ pg, k }))
    .filter(({ pg }) => isPhotoPage(pg) && scanOf(pg)?.outline && (scanOf(pg).v || 1) < SCAN_VERSION);
  if (!todo.length) return;
  try {
    for (const { pg, k } of todo) {
      setBusy(docId, 'Scan wird mit geglätteten Knicken neu berechnet …');
      const sc = scanOf(pg);
      try {
        await makeScan(docId, pg, k, await pageBlob(pg), { outline: sc.outline, format: sc.format, by: sc.by || 'ki', aiOutline: sc.aiOutline || null });
      } catch {}
    }
  } finally {
    setBusy(docId, null);
  }
}

export const unscannedPages = (list) => list.reduce((n, d) => n + pagesOf(d).filter((pg) => isPhotoPage(pg) && !pg.scan).length, 0);

// ---------- invoices list: earlier photos as scans ----------
let stopBatch = false;
export function ScanBatch({ list }) {
  const avail = useAiAvailable();
  const run = useScanBusy('*');
  const n = unscannedPages(list);
  if (avail === false || (!n && !run)) return null;
  const start = async () => {
    stopBatch = false;
    const docs = list.filter((d) => pagesOf(d).some((pg) => isPhotoPage(pg) && !pg.scan)).map((d) => d.id);
    let done = 0;
    let made = 0;
    try {
      for (const id of docs) {
        if (stopBatch) break;
        setBusy('*', `Scans werden erstellt … ${done + 1} von ${docs.length}`);
        const r = await scanDoc(id);
        made += r.made;
        done++;
      }
      toast(stopBatch ? `Angehalten – ${made} Scan${made === 1 ? '' : 's'} erstellt.` : `${made} Scan${made === 1 ? '' : 's'} erstellt.`, 'ok', 5000);
    } catch (e) {
      toast(`Scans angehalten: ${aiErrorText(e)}`, 'err', 7000);
    } finally {
      setBusy('*', null);
    }
  };
  return (
    <div className="scan-batch">
      <Icon name="magic" size={16} />
      <span className="small">{run || `${n} Rechnungsfoto${n === 1 ? '' : 's'} noch nicht als Scan aufbereitet.`}</span>
      {run ? (
        <button className="link small" onClick={() => (stopBatch = true)}>
          Anhalten
        </button>
      ) : (
        <Btn small kind="ghost" icon="magic" onClick={start}>
          Als Scans aufbereiten
        </Btn>
      )}
    </div>
  );
}

// ---------- invoice drawer: scan or photo, state, actions ----------
export function ScanBar({ d, original, setOriginal, onEdit }) {
  const avail = useAiAvailable();
  const run = useScanBusy(d.id);
  useEffect(() => {
    refreshScans(d.id);
  }, [d.id]);
  const pages = pagesOf(d);
  const photos = pages.filter(isPhotoPage);
  if (!photos.length) return null;
  const scanned = photos.filter((pg) => scanOf(pg)).length;
  const open = photos.filter((pg) => !scanOf(pg) && pg.scan?.skip !== 'flat' && pg.scan?.skip !== 'removed').length;
  const firstPhoto = pages.findIndex(isPhotoPage);
  return (
    <div className="scan-bar">
      {run ? (
        <div className="scan-bar-row">
          <span className="spin-dot" /> <span className="small">{run}</span>
        </div>
      ) : null}
      {scanned ? (
        <div className="scan-bar-row">
          <Seg small value={original ? 'foto' : 'scan'} onChange={(v) => setOriginal(v === 'foto')} options={[{ value: 'scan', label: 'Scan', icon: 'magic' }, { value: 'foto', label: 'Foto', icon: 'image' }]} />
          <button className="link small" onClick={() => onEdit(pages.findIndex((pg) => scanOf(pg)))}>
            Kanten anpassen
          </button>
        </div>
      ) : null}
      {scanned && !original ? <p className="small muted scan-note">{scanNote(photos.every((pg) => !scanOf(pg) || scanOf(pg).by === 'hand'))}</p> : null}
      {!run && open ? (
        <div className="scan-bar-row">
          {avail !== false ? (
            <Btn small kind="ghost" icon="magic" onClick={() => scanInBackground(d.id, null, { loud: true })}>
              {scanned ? `${open} weitere Seite${open === 1 ? '' : 'n'} als Scan` : 'Als Scan aufbereiten'}
            </Btn>
          ) : null}
          {!scanned ? (
            <button className="link small" onClick={() => onEdit(firstPhoto)}>
              Kanten selbst markieren
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

// ---------- editor: move the corners and edge points by hand ----------
const FULL = { c: [[0, 0], [1, 0], [1, 1], [0, 1]], m: straightMids([[0, 0], [1, 0], [1, 1], [0, 1]]) };
const INSET = (() => {
  const c = [[0.08, 0.06], [0.92, 0.06], [0.92, 0.94], [0.08, 0.94]];
  return { c, m: straightMids(c) };
})();
const clone = (o) => ({ c: o.c.map((p) => [...p]), m: o.m.map((p) => [...p]) });
const edgePath = (o) => o.c.map((a, e) => `${e ? '' : `M${a[0]} ${a[1]}`} Q${2 * o.m[e][0] - (a[0] + o.c[(e + 1) % 4][0]) / 2} ${2 * o.m[e][1] - (a[1] + o.c[(e + 1) % 4][1]) / 2} ${o.c[(e + 1) % 4][0]} ${o.c[(e + 1) % 4][1]}`).join(' ') + ' Z';

export function ScanEditor({ d, k, onClose }) {
  const pg = pagesOf(d)[k];
  const avail = useAiAvailable();
  const scan = scanOf(pg);
  const [o, setO] = useState(() => clone(scan?.outline || INSET));
  const [drag, setDrag] = useState(null); // { kind: 'c'|'m', i, x, y }
  const [work, setWork] = useState(scan || !avail ? null : 'KI sucht die Blattkanten …');
  const [aiO, setAiO] = useState(scan?.aiOutline || null);
  const box = useRef(null);
  const url = fileUrl(pg);
  const total = pagesOf(d).length;
  useEffect(() => {
    const key = (e) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, []);
  // without a scan yet the AI suggests the edges first
  useEffect(() => {
    if (scan || avail === false || avail === null) {
      if (!scan && avail === false) setWork(null);
      return;
    }
    let alive = true;
    (async () => {
      try {
        setWork('KI sucht die Blattkanten …');
        const det = await detectOutline(await pageBlob(pg));
        if (!alive) return;
        if (det.found && !det.flat) {
          setO(clone(det.outline));
          setAiO(det.outline);
        } else toast(det.flat ? 'Das Bild sieht schon wie ein Scan aus – markiere die Kanten nur, wenn du es trotzdem entzerren willst.' : 'Die KI hat kein Blatt gefunden – setze die Ecken selbst.', 'warn', 6000);
      } catch (e) {
        if (alive) toast(`KI: ${aiErrorText(e)} Setze die Ecken selbst.`, 'warn', 6000);
      } finally {
        if (alive) setWork(null);
      }
    })();
    return () => (alive = false);
  }, [avail]);
  if (!pg) return null;

  const at = (e) => {
    const r = box.current.getBoundingClientRect();
    return [Math.max(-0.2, Math.min(1.2, (e.clientX - r.left) / r.width)), Math.max(-0.2, Math.min(1.2, (e.clientY - r.top) / r.height))];
  };
  const grab = (kind, i) => (e) => {
    e.preventDefault();
    e.stopPropagation();
    box.current.setPointerCapture?.(e.pointerId);
    const [x, y] = kind === 'c' ? o.c[i] : o.m[i];
    setDrag({ kind, i, x, y, px: at(e) });
  };
  const move = (e) => {
    if (!drag) return;
    const p = at(e);
    const dx = p[0] - drag.px[0];
    const dy = p[1] - drag.px[1];
    const next = clone(o);
    if (drag.kind === 'c') {
      const [ox, oy] = o.c[drag.i];
      next.c[drag.i] = [drag.x + dx, drag.y + dy];
      // the two edge points next to the corner follow halfway, so a bend is kept
      for (const e2 of [drag.i, (drag.i + 3) % 4]) next.m[e2] = [o.m[e2][0] + (next.c[drag.i][0] - ox) / 2, o.m[e2][1] + (next.c[drag.i][1] - oy) / 2];
    } else next.m[drag.i] = [drag.x + dx, drag.y + dy];
    setO(next);
  };
  const drop = () => setDrag(null);
  // arrow keys move a focused point (with Shift in larger steps)
  const nudge = (kind, i) => (e) => {
    const step = e.shiftKey ? 0.01 : 0.002;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (!d) return;
    e.preventDefault();
    const next = clone(o);
    const p = kind === 'c' ? next.c[i] : next.m[i];
    p[0] += d[0];
    p[1] += d[1];
    if (kind === 'c') for (const e2 of [i, (i + 3) % 4]) next.m[e2] = [next.m[e2][0] + d[0] / 2, next.m[e2][1] + d[1] / 2];
    setO(next);
  };
  const apply = async () => {
    setWork('Scan wird berechnet …');
    try {
      const blob = await pageBlob(pg);
      const r = await makeScan(d.id, pg, k, blob, { outline: o, format: scan?.format || null, by: 'hand', aiOutline: aiO });
      if (r === 'made') {
        toast(`Scan${total > 1 ? ` von Seite ${k + 1}` : ''} gespeichert`);
        onClose();
      }
    } catch (e) {
      toast(e?.code === 'store_failed' ? 'Der Scan konnte nicht gespeichert werden.' : 'Der Scan konnte nicht berechnet werden.', 'err', 5000);
    } finally {
      setWork(null);
    }
  };
  const remove = async () => {
    const old = putScan(d.id, pageKey(pg), { skip: 'removed', at: Date.now() }, k);
    await dropAsset(old?.assetId);
    toast('Scan entfernt – das Foto wird wieder angezeigt.');
    onClose();
  };
  const active = drag ? (drag.kind === 'c' ? o.c[drag.i] : o.m[drag.i]) : null;
  const r = box.current?.getBoundingClientRect();
  const Z = 3;
  return ReactDOM.createPortal(
    <div className="qn-overlay scan-overlay" onPointerDown={(e) => e.target === e.currentTarget && !work && onClose()}>
      <div className="panel scan-panel" role="dialog" aria-modal="true" aria-label="Blattkanten anpassen">
        <div className="spread">
          <b>Blattkanten{total > 1 ? ` · Seite ${k + 1}` : ''}</b>
          <IconBtn icon="x" label="Schließen" onClick={onClose} />
        </div>
        <p className="small muted">Zieh die runden Punkte auf die Ecken des Papiers, die kleinen auf die Mitte jeder Kante (bei gewölbtem Papier dorthin, wo die Kante verläuft). „Oben“ ist der Anfang des Textes.</p>
        <div className="scan-stage">
          {url ? (
            <div className="scan-box" ref={box} onPointerMove={move} onPointerUp={drop} onPointerCancel={drop}>
              <img src={url} alt="Foto der Rechnung" draggable={false} />
              <svg viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
                <path d={`M-1 -1H2V2H-1Z ${edgePath(o)}`} fillRule="evenodd" className="scan-shade" />
                <path d={edgePath(o)} className="scan-line" vectorEffect="non-scaling-stroke" />
                <path d={`M${o.c[0][0]} ${o.c[0][1]} Q${2 * o.m[0][0] - (o.c[0][0] + o.c[1][0]) / 2} ${2 * o.m[0][1] - (o.c[0][1] + o.c[1][1]) / 2} ${o.c[1][0]} ${o.c[1][1]}`} className="scan-top" vectorEffect="non-scaling-stroke" />
              </svg>
              <span className="scan-top-label" style={{ left: `${o.m[0][0] * 100}%`, top: `${o.m[0][1] * 100}%` }}>
                oben
              </span>
              {o.c.map((p, i) => (
                <button key={'c' + i} type="button" className={`scan-h is-corner ${drag?.kind === 'c' && drag.i === i ? 'is-on' : ''}`} style={{ left: `${p[0] * 100}%`, top: `${p[1] * 100}%` }} onPointerDown={grab('c', i)} onKeyDown={nudge('c', i)} aria-label={['Ecke oben links', 'Ecke oben rechts', 'Ecke unten rechts', 'Ecke unten links'][i]} />
              ))}
              {o.m.map((p, i) => (
                <button key={'m' + i} type="button" className={`scan-h is-mid ${drag?.kind === 'm' && drag.i === i ? 'is-on' : ''}`} style={{ left: `${p[0] * 100}%`, top: `${p[1] * 100}%` }} onPointerDown={grab('m', i)} onKeyDown={nudge('m', i)} aria-label={['Mitte oben', 'Mitte rechts', 'Mitte unten', 'Mitte links'][i]} />
              ))}
              {active && r ? (
                <span
                  className={`scan-loupe ${active[0] < 0.5 ? 'is-right' : 'is-left'}`}
                  style={{ backgroundImage: `url("${url}")`, backgroundSize: `${r.width * Z}px ${r.height * Z}px`, backgroundPosition: `${55 - active[0] * r.width * Z}px ${55 - active[1] * r.height * Z}px` }}
                />
              ) : null}
            </div>
          ) : (
            <p className="small muted">Das Foto wird geladen …</p>
          )}
          {work ? (
            <div className="scan-work">
              <span className="spin-dot" /> {work}
            </div>
          ) : null}
        </div>
        <div className="scan-actions">
          <Btn small kind="ghost" icon="refresh" disabled={!!work} onClick={() => setO(turnOutline(o))} title="Oben auf die nächste Kante legen – dreht den Scan um 90°">
            Drehen
          </Btn>
          {aiO ? (
            <Btn small kind="ghost" icon="sparkles" disabled={!!work} onClick={() => setO(clone(aiO))}>
              KI-Vorschlag
            </Btn>
          ) : null}
          <Btn small kind="ghost" icon="expand" disabled={!!work} onClick={() => setO(clone(FULL))}>
            Ganzes Bild
          </Btn>
          {scan ? (
            <Btn small kind="ghost" icon="trash" disabled={!!work} onClick={remove}>
              Scan entfernen
            </Btn>
          ) : null}
          <Btn kind="primary" icon="check" disabled={!!work || !url} onClick={apply}>
            {scan ? 'Scan neu berechnen' : 'Scan erstellen'}
          </Btn>
        </div>
      </div>
    </div>,
    document.body,
  );
}
