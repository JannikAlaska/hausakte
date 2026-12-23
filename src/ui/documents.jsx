import { Icon } from './icons.jsx';
import { NotesPanel } from './notes.jsx';
import { ContactsPanel } from './contacts.jsx';
import { AllPhotos } from './photos.jsx';
import { matchContact } from '../contacts.js';
import { Btn, IconBtn, Select, Sheet, Empty, ConfirmBtn, Pill, Field, TextInput } from './common.jsx';
import { AiRunner } from './ai-ui.jsx';
import { toast, go, openDrawer, useUI, setUI } from './state.js';
import { DOC_TYPES } from '../catalog.js';
import { saveTextFile } from '../native.js';
import { saveFileStatus } from '../download.js';
import { putDoc, updateDoc, deleteDoc, getAssets, fileUrl, getState, exportData, clearAll, loadDataset, clearOfflineCopy } from '../store.js';
import { aiReadImage } from '../ai.js';
import { scanOf, docAssetIds } from '../invoices.js';
import { isSupabaseMode, supa, signOut, updatePassword, listMembers, listInvites, createInvite, deleteInvite, authErrorText, MIN_PW } from '../supa.js';
import { addCost, addMilestone } from '../actions.js';
import { uid, todayISO, fmtDate, fmtEuro, isISO } from '../util.js';

const { useState, useRef, useEffect } = React;

// no SVG: it can carry scripts. The storage bucket allows the same list.
export const ASSET_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf', 'video/mp4', 'video/webm', 'text/plain', 'text/csv', 'text/markdown', 'application/json'];

// The browser guesses a file's type from its name; this checks the first bytes, so a renamed file
// ("rechnung.pdf" that is really a web page or a program) is not stored.
const SIGNATURES = {
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/png': (b) => [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((x, i) => b[i] === x),
  'image/gif': (b) => ascii(b, 0, 6) === 'GIF87a' || ascii(b, 0, 6) === 'GIF89a',
  'image/webp': (b) => ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP',
  'application/pdf': (b) => ascii(b, 0, b.length).includes('%PDF-'),
  'video/mp4': (b) => ascii(b, 4, 8) === 'ftyp',
  'video/webm': (b) => b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3,
};
const ascii = (b, from, to) => String.fromCharCode(...b.slice(from, to));
const TEXT_TYPES = ['text/plain', 'text/csv', 'text/markdown', 'application/json'];
export async function fileAllowed(file, types = ASSET_TYPES) {
  if (!file || !types.includes(file.type)) return false;
  const head = new Uint8Array(await file.slice(0, 1024).arrayBuffer());
  if (TEXT_TYPES.includes(file.type)) return !/^\s*<(!doctype|html|script|svg|\?xml)/i.test(ascii(head, 0, head.length));
  const check = SIGNATURES[file.type];
  return !!check && head.length >= 4 && check(head);
}
// what the file pickers offer: the types above (photos and scans, PDF, short videos, text files)
export const FILE_ACCEPT = 'image/*,application/pdf,video/mp4,video/webm,text/plain,text/csv,text/markdown,application/json,.txt,.csv,.md,.json';
export const NOT_ALLOWED = 'Dieser Dateityp wird nicht unterstützt oder der Inhalt passt nicht zur Dateiendung. Lade PDF oder Bilder (JPG, PNG, WebP, GIF) hoch.';

function guessType(file) {
  const n = file.name.toLowerCase();
  if (/angebot|offer|kostenvoranschlag/.test(n)) return 'angebot';
  if (/rechnung|invoice/.test(n)) return 'rechnung';
  if (/grundriss|plan|schnitt|ansicht/.test(n)) return 'plan';
  if (/bescheid|antrag|kfw|bafa|förder|foerder/.test(n)) return 'foerderung';
  if (/vertrag/.test(n)) return 'vertrag';
  if (/ausweis|gutachten/.test(n)) return 'gutachten';
  if (file.type.startsWith('image/')) return 'foto';
  return 'sonstiges';
}

export function downscaleImage(file, max = 1600, quality = 0.82) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const s = Math.min(1, max / Math.max(img.width, img.height));
      const cv = document.createElement('canvas');
      cv.width = Math.round(img.width * s);
      cv.height = Math.round(img.height * s);
      cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
      URL.revokeObjectURL(url);
      cv.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob'))), 'image/jpeg', quality);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Bild konnte nicht gelesen werden'));
    };
    img.src = url;
  });
}

const readDataUrl = (blob) =>
  new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = rej;
    r.readAsDataURL(blob);
  });

// Stores one file as artifact asset (or storage object) when possible, otherwise as compressed data URL.
// Returns the fields to put on a document ({ assetId, contentType, size } or { dataUrl, contentType }) or null.
export async function storeFile(file, { quiet } = {}) {
  const assets = await getAssets();
  const mode = getState().mode;
  try {
    if (!(await fileAllowed(file))) {
      if (!quiet) toast(`„${file.name}“: ${NOT_ALLOWED}`, 'warn', 6000);
      return null;
    }
    if (assets) {
      const res = await assets.upload(file, { type: file.type });
      return { assetId: res.id, contentType: res.contentType, size: res.sizeBytes };
    }
    let blob = file;
    if (file.type.startsWith('image/')) blob = await downscaleImage(file, mode === 'db' ? 1100 : 1600, 0.78);
    const dataUrl = await readDataUrl(blob);
    const limit = mode === 'db' ? 230000 : 2500000;
    if (dataUrl.length > limit) {
      if (!quiet) toast(`„${file.name}“ ist zu groß für diesen Speicher. Öffne die Hausakte in claude.ai als Besitzer, um größere Dateien abzulegen.`, 'warn', 6000);
      return null;
    }
    return { dataUrl, contentType: blob.type || file.type, size: blob.size };
  } catch (e) {
    const msg = e?.code === 'too_large' ? 'Datei ist zu groß (max. 20 MB).' : e?.code === 'quota_or_state' ? 'Der Dateispeicher ist voll.' : e?.code === 'unsupported_type' ? 'Dateityp wird nicht unterstützt.' : 'Hochladen fehlgeschlagen.';
    if (!quiet) toast(`„${file.name}“: ${msg}`, 'err', 5000);
    return null;
  }
}

export async function uploadFiles(files, meta = {}) {
  let ok = 0;
  for (const file of files) {
    const id = uid('d-');
    const base = { id, name: meta.name || file.name, type: meta.type || guessType(file), size: file.size, contentType: file.type, projectId: meta.projectId || null, componentId: meta.componentId || null, lineId: meta.lineId || null, contactId: meta.contactId || null, meetingId: meta.meetingId || null, date: todayISO(), notes: '' };
    const stored = await storeFile(file);
    if (!stored) continue;
    putDoc('documents', id, { ...base, ...stored }, 50);
    ok++;
    meta.ids?.push(id);
  }
  if (ok && !meta.silent) toast(ok === 1 ? 'Dokument abgelegt' : `${ok} Dokumente abgelegt`);
  return ok;
}

export async function attachFile(doc, file) {
  const assets = await getAssets();
  if (!assets) return toast('Dateien kannst du hier nicht ablegen.', 'warn');
  if (!(await fileAllowed(file))) return toast(NOT_ALLOWED, 'warn', 6000);
  try {
    const res = await assets.upload(file, { type: file.type });
    updateDoc('documents', doc.id, (d) => ({ ...d, assetId: res.id, contentType: res.contentType, size: res.sizeBytes, dataUrl: undefined, fileMissing: undefined }), 50);
    toast('Datei angehängt');
  } catch (e) {
    toast(e?.code === 'too_large' ? 'Datei ist zu groß.' : 'Hochladen fehlgeschlagen.', 'err');
  }
}

function AttachButton({ doc }) {
  const ref = useRef(null);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <Btn small icon="upload" disabled={busy} onClick={() => ref.current?.click()}>
        {busy ? 'Lädt …' : 'Datei anhängen'}
      </Btn>
      <input
        ref={ref}
        type="file"
        hidden
        accept={doc.contentType || 'image/*,application/pdf'}
        onChange={async (e) => {
          const f = e.target.files[0];
          e.target.value = '';
          if (!f) return;
          setBusy(true);
          await attachFile(doc, f);
          setBusy(false);
        }}
      />
    </>
  );
}

export function UploadButton({ projectId, componentId, lineId, small, label = 'Hochladen', accept }) {
  const ref = useRef(null);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <Btn small={small} icon="upload" disabled={busy} onClick={() => ref.current?.click()}>
        {busy ? 'Lädt …' : label}
      </Btn>
      <input
        ref={ref}
        type="file"
        multiple
        hidden
        accept={accept || 'image/*,application/pdf'}
        onChange={async (e) => {
          const files = [...e.target.files];
          e.target.value = '';
          if (!files.length) return;
          setBusy(true);
          await uploadFiles(files, { projectId, componentId, lineId, type: lineId ? 'foto' : undefined });
          setBusy(false);
        }}
      />
    </>
  );
}

// deletes a document together with its stored file
export async function removeDocument(doc) {
  const ids = docAssetIds(doc);
  if (ids.length) {
    const a = await getAssets();
    for (const id of ids)
      try {
        await a?.delete(id);
      } catch {}
  }
  deleteDoc('documents', doc.id);
}

// the meeting a document is attached to: { project, meeting } or null
export function meetingOfDoc(doc, data) {
  if (!doc?.meetingId) return null;
  const projects = doc.projectId && data.projects?.[doc.projectId] ? [data.projects[doc.projectId]] : Object.values(data.projects || {});
  for (const p of projects) {
    const m = (p.meetings || []).find((x) => x.id === doc.meetingId);
    if (m) return { project: p, meeting: m };
  }
  return null;
}

// a picture in full size above everything (also above an open project); Esc or the Android back key close
// only the picture, not the project behind it
export function Lightbox({ doc, onClose }) {
  useEffect(() => {
    const k = (e) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, []);
  return ReactDOM.createPortal(
    <div className="qn-overlay doc-lightbox" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="panel lb-panel" role="dialog" aria-modal="true" aria-label={doc.name}>
        <div className="spread">
          <b>{doc.name}</b>
          <IconBtn icon="x" label="Schließen" onClick={onClose} />
        </div>
        <img src={fileUrl(scanOf(doc) || doc)} alt={doc.name} />
      </div>
    </div>,
    document.body,
  );
}

function DocAi({ doc, data }) {
  const isImg = (doc.contentType || '').startsWith('image/');
  if (!isImg) return <p className="small muted">KI-Auslesen funktioniert für Fotos und Scans (JPG, PNG). PDFs kannst du als Foto/Screenshot hochladen.</p>;
  const project = doc.projectId ? data.projects[doc.projectId] : null;
  return (
    <AiRunner
      title="Dokument mit KI auslesen"
      icon="file"
      desc="Erkennt Firma, Datum, Summe, Kostenpositionen und Fristen."
      cta="Auslesen"
      saved={doc.ai}
      run={async (signal) => {
        const url = fileUrl(doc);
        if (!url) throw { code: 'file_missing' };
        const res = await fetch(url);
        const blob = await res.blob();
        return aiReadImage(blob, 'document', { signal });
      }}
      onSave={(rec) => updateDoc('documents', doc.id, (d) => ({ ...d, ai: rec, type: rec.data?.docType && DOC_TYPES.some((t) => t.key === rec.data.docType) ? rec.data.docType : d.type, contactId: d.contactId || (rec.data?.vendor ? matchContact(rec.data.vendor) : null) }))}
      render={(r) => (
        <div className="stack" style={{ gap: 8 }}>
          {r.summary ? <p className="ai-summary">{r.summary}</p> : null}
          <div className="ai-meta">
            {r.vendor ? <Pill>{r.vendor}</Pill> : null}
            {isISO(r.date) ? <span>{fmtDate(r.date)}</span> : null}
            {r.total ? <b>{fmtEuro(r.total)}</b> : null}
          </div>
          {(r.items || []).length ? (
            <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
              {r.items.map((it, i) => (
                <li key={i}>
                  {it.label}: {fmtEuro(it.amount)}
                </li>
              ))}
            </ul>
          ) : null}
          {project && (r.items || []).length ? (
            <div className="ai-actions">
              <Btn
                small
                icon="plus"
                onClick={() => {
                  const field = r.docType === 'rechnung' ? 'actual' : 'offer';
                  for (const it of r.items) addCost(project.id, { label: it.label, [field]: Number(it.amount) || null, vendor: r.vendor || '' });
                  toast(`${r.items.length} Positionen in „${project.title}“ übernommen`);
                }}
              >
                {r.docType === 'rechnung' ? 'Als Ist-Kosten übernehmen' : 'Als Angebot übernehmen'}
              </Btn>
              {(r.deadlines || []).filter((d) => isISO(d.date)).length ? (
                <Btn small kind="ghost" icon="flag" onClick={() => { r.deadlines.filter((d) => isISO(d.date)).forEach((d) => addMilestone(project.id, d.title, d.date)); toast('Fristen als Meilensteine übernommen'); }}>
                  Fristen übernehmen
                </Btn>
              ) : null}
            </div>
          ) : !project ? (
            <p className="small muted">Ordne das Dokument einem Projekt zu, um die Positionen zu übernehmen.</p>
          ) : null}
          {(r.warnings || []).length ? (
            <ul className="small" style={{ margin: 0, paddingLeft: 18, color: 'var(--warn-ink)' }}>
              {r.warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          ) : null}
        </div>
      )}
    />
  );
}

// a file kept inside the document itself (data: URL) as a Blob - browsers refuse to open data: links in a new tab
function dataUrlBlob(u) {
  const i = u.indexOf(',');
  const mime = u.slice(5, i).split(';')[0] || 'application/octet-stream';
  const bin = atob(u.slice(i + 1));
  const bytes = new Uint8Array(bin.length);
  for (let k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k);
  return new Blob([bytes], { type: mime });
}

function DocCard({ doc, data, compact, onOpen }) {
  const [open, setOpen] = useState(false);
  const url = fileUrl(doc);
  const isImg = (doc.contentType || '').startsWith('image/');
  const set = (patch) => updateDoc('documents', doc.id, (d) => ({ ...d, ...patch }));
  const remove = async () => {
    await removeDocument(doc);
    toast('Dokument gelöscht');
  };
  const meet = meetingOfDoc(doc, data);
  const meetText = meet && !doc.ink ? `Anhang der Besprechung „${meet.meeting.title || 'Besprechung'}“${isISO(meet.meeting.date) ? ` vom ${fmtDate(meet.meeting.date)}` : ''}` : '';
  const typeName = DOC_TYPES.find((t) => t.key === doc.type)?.name || 'Dokument';
  const missing = !doc.assetId && !doc.dataUrl;
  const openIt = () => isImg && onOpen(doc);
  // files kept in the document (e.g. a parts list put here by the assistant) are saved or shared instead
  const inline = !isImg && !doc.assetId && !!doc.dataUrl;
  const saveInline = async () => {
    try {
      const blob = dataUrlBlob(doc.dataUrl);
      const st = await saveFileStatus(doc.name, doc.contentType || blob.type, blob);
      if (st === 'failed') toast('Datei konnte nicht gespeichert werden.', 'err');
      else if (st === 'old-app') toast('Deine Android-App ist zu alt für diese Datei – lade die neue App.', 'warn', 6000);
      else if (st === 'tap') toast('Tippe noch einmal auf die Datei, um sie zu teilen oder zu sichern.');
    } catch {
      toast('Datei konnte nicht geöffnet werden.', 'err');
    }
  };
  const thumb = isImg && url ? <img src={fileUrl(scanOf(doc) || doc) || url} alt="" loading="lazy" /> : <Icon name="file" size={26} />;
  const Opener = ({ className, style, children }) =>
    isImg || !url || inline ? (
      <button className={className} style={{ border: 0, padding: 0, ...style }} onClick={inline ? saveInline : openIt} aria-label={`${doc.name} ${inline ? 'speichern' : 'öffnen'}`}>
        {children}
      </button>
    ) : (
      <a className={className} style={style} href={url} target="_blank" rel="noopener noreferrer" aria-label={`${doc.name} öffnen`}>
        {children}
      </a>
    );
  if (compact)
    return (
      <div className="stack" style={{ gap: 6 }}>
        <div className="doc-mini">
          <Opener className="doc-ico">{thumb}</Opener>
          <div>
            <b>{doc.name}</b>
            <span>
              {typeName} · {fmtDate(doc.date)}
              {meet && !doc.ink ? ' · aus Besprechung' : ''}
            </span>
          </div>
          {!isImg && url && doc.assetId ? (
            <a className="icon-btn" href={url} target="_blank" rel="noopener noreferrer" aria-label="Öffnen">
              <Icon name="eye" size={16} />
            </a>
          ) : null}
          {missing ? <AttachButton doc={doc} /> : null}
          <IconBtn icon="sparkles" label="Mit KI auslesen" active={open} onClick={() => setOpen(!open)} size={16} />
        </div>
        {open ? <DocAi doc={doc} data={data} /> : null}
      </div>
    );
  return (
    <div className="doc">
      <Opener className="doc-thumb" style={{ width: '100%' }}>
        {thumb}
      </Opener>
      <div className="doc-body">
        <b title={doc.name}>{doc.name}</b>
        <span>
          {fmtDate(doc.date)}
          {doc.size ? ` · ${(doc.size / 1024 / 1024).toFixed(1).replace('.', ',')} MB` : ''}
        </span>
        <Select value={doc.type} onChange={(v) => set({ type: v, ...(v === 'rechnung' && !doc.inv ? { inv: { status: 'offen', items: [] } } : {}) })} options={DOC_TYPES.map((t) => ({ value: t.key, label: t.name }))} aria-label="Art" />
        {doc.type === 'rechnung' ? (
          <Btn small icon="euro" onClick={() => openDrawer({ type: 'invoice', id: doc.id })}>
            Rechnungsdaten
          </Btn>
        ) : null}
        <Select
          value={doc.projectId || ''}
          placeholder="Kein Projekt"
          onChange={(v) => set({ projectId: v || null })}
          options={Object.values(data.projects).map((p) => ({ value: p.id, label: p.archived ? `${p.title} (deaktiviert)` : p.title }))}
          aria-label="Projekt"
        />
        {meetText ? (
          <button type="button" className="link small doc-meet" onClick={() => openDrawer({ type: 'project', id: meet.project.id, tab: 'besprechungen' })} title={meetText}>
            <Icon name="link" size={12} /> {meetText}
          </button>
        ) : null}
        {missing ? (
          <div className="hstack" style={{ justifyContent: 'space-between' }}>
            <span className="small muted">Datei fehlt</span>
            <AttachButton doc={doc} />
          </div>
        ) : null}
        <div className="hstack" style={{ justifyContent: 'space-between' }}>
          {missing ? <span /> : !isImg && url && doc.assetId ? (
            <a className="link" href={url} target="_blank" rel="noopener noreferrer">
              Öffnen
            </a>
          ) : (
            <button className="link" onClick={openIt}>
              Ansehen
            </button>
          )}
          <IconBtn icon="sparkles" label="Mit KI auslesen" active={open} onClick={() => setOpen(!open)} size={16} />
          <ConfirmBtn onConfirm={remove}>{''}</ConfirmBtn>
        </div>
        {open ? <DocAi doc={doc} data={data} /> : null}
      </div>
    </div>
  );
}

export function DocList({ data, filter = () => true, compact, projectId }) {
  const [box, setBox] = useState(null);
  // applications have their own tab (Anträge); their uploaded papers stay in the list
  const docs = Object.values(data.documents)
    .filter((d) => d.type !== 'antrag' && d.type !== 'entscheidung')
    .filter(filter)
    .sort((a, b) => (a.date < b.date ? 1 : -1));
  if (!docs.length)
    return compact ? (
      <p className="small muted">Noch keine Dokumente. Lade Angebote, Rechnungen, Fotos oder Förderbescheide hoch.</p>
    ) : (
      <Empty icon="folder" title="Noch keine Dokumente">
        Lege Grundrisse, Energieausweis, Angebote, Rechnungen, Förderbescheide und Fotos hier ab.
      </Empty>
    );
  return (
    <>
      <div className={compact ? 'stack' : 'docs'} style={compact ? { gap: 8 } : undefined}>
        {docs.map((d) => (
          <DocCard key={d.id} doc={d} data={data} compact={compact} onOpen={setBox} />
        ))}
      </div>
      {box ? <Lightbox doc={box} onClose={() => setBox(null)} /> : null}
    </>
  );
}

function Backup({ data }) {
  const fileRef = useRef(null);
  const [armed, setArmed] = useState(null);
  const doExport = async () => {
    const json = JSON.stringify(exportData(), null, 1);
    const dl = window.claude?.use ? await window.claude.use('downloads').catch(() => null) : null;
    if (dl) {
      try {
        await dl.save({ filename: `hausakte-${todayISO()}.json`, data: json });
        toast('Sicherung gespeichert');
      } catch (e) {
        if (e?.code !== 'declined') toast('Export nicht möglich: ' + (e?.message || e?.code), 'err');
      }
      return;
    }
    if (saveTextFile(`hausakte-${todayISO()}.json`, 'application/json', json)) return;
    if (!window.claude) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      a.download = `hausakte-${todayISO()}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      toast('Sicherung heruntergeladen');
      return;
    }
    try {
      await navigator.clipboard.writeText(json);
      toast('Sicherung als JSON in die Zwischenablage kopiert');
    } catch {
      toast('Export ist hier nicht möglich. Öffne die Hausakte in claude.ai.', 'warn');
    }
  };
  return (
    <div className="panel">
      <div className="panel-head">
        <h3>Sicherung</h3>
        <div className="hstack">
          <Btn small icon="download" onClick={doExport}>
            Exportieren (JSON)
          </Btn>
          <Btn small kind="ghost" icon="upload" onClick={() => fileRef.current?.click()}>
            Importieren
          </Btn>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            hidden
            onChange={async (e) => {
              const f = e.target.files[0];
              e.target.value = '';
              if (!f) return;
              try {
                const obj = JSON.parse(await f.text());
                if (!obj.house) throw new Error();
                setArmed(obj);
              } catch {
                toast('Die Datei ist keine gültige Hausakte-Sicherung.', 'err');
              }
            }}
          />
        </div>
      </div>
      <p className="small muted">Exportiert alle Hausdaten, Grundrisse, Projekte und Verbräuche. Hochgeladene Dateien bleiben in der Hausakte und sind im Export nur verlinkt.</p>
      {armed ? (
        <div className="callout callout-warn" style={{ marginTop: 10 }}>
          <Icon name="alert" size={16} />
          <div style={{ flex: 1 }}>
            <b>Import ersetzt alle aktuellen Daten.</b>
            <div className="hstack" style={{ marginTop: 8 }}>
              <Btn
                small
                kind="danger"
                onClick={() => {
                  clearAll();
                  const obj = armed;
                  setTimeout(() => loadDataset(obj), 500);
                  setArmed(null);
                  toast('Sicherung wird importiert');
                }}
              >
                Ersetzen
              </Btn>
              <Btn small onClick={() => setArmed(null)}>
                Abbrechen
              </Btn>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

// Supabase mode: who has access, invitations, password, sign-out.
function Account() {
  const [me, setMe] = useState(null);
  const [members, setMembers] = useState([]);
  const [invites, setInvites] = useState([]);
  const [email, setEmail] = useState('');
  const [code, setCode] = useState(null);
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const load = async () => {
    try {
      const [{ data: u }, m, i] = await Promise.all([supa().auth.getUser(), listMembers(), listInvites()]);
      setMe(u?.user || null);
      setMembers(m);
      setInvites(i);
    } catch {}
  };
  useEffect(() => {
    load();
  }, []);
  const invite = async () => {
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return toast('Bitte eine gültige E-Mail-Adresse eingeben.', 'warn');
    setBusy(true);
    try {
      setCode({ email: email.trim().toLowerCase(), code: await createInvite(email) });
      setEmail('');
      load();
    } catch (e) {
      toast('Einladung fehlgeschlagen: ' + (e?.message || ''), 'err');
    }
    setBusy(false);
  };
  const changePw = async () => {
    if (pw.length < MIN_PW) return toast(`Das Passwort muss mindestens ${MIN_PW} Zeichen haben.`, 'warn');
    try {
      await updatePassword(pw);
      setPw('');
      toast('Passwort geändert');
    } catch (e) {
      toast(authErrorText(e), 'err');
    }
  };
  return (
    <div className="panel">
      <div className="panel-head">
        <h3>Konto & Zugriff</h3>
        <Btn small kind="ghost" icon="x" onClick={async () => { await clearOfflineCopy(); await signOut(); location.reload(); }}>
          Abmelden
        </Btn>
      </div>
      <div className="stack" style={{ gap: 10 }}>
        <p className="small muted" style={{ margin: 0 }}>
          Angemeldet als <b>{me?.email || '…'}</b>. Zugriff haben:
        </p>
        <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
          {members.map((m) => (
            <li key={m.user_id}>{m.email}</li>
          ))}
          {invites.map((i) => (
            <li key={i.email} className="muted">
              {i.email} – eingeladen, gültig bis {fmtDate(i.expires_at.slice(0, 10))}{' '}
              <button className="link" onClick={async () => { await deleteInvite(i.email); load(); }}>
                zurückziehen
              </button>
            </li>
          ))}
        </ul>
        <Field label="Person einladen (z. B. Partner:in)">
          <div className="inline-form">
            <TextInput value={email} onChange={setEmail} placeholder="E-Mail-Adresse" type="email" />
            <Btn small icon="plus" disabled={busy} onClick={invite}>
              Einladen
            </Btn>
          </div>
        </Field>
        {code ? (
          <div className="callout">
            <Icon name="info" size={16} />
            <div>
              Einladungscode für <b>{code.email}</b>: <code style={{ fontSize: 15, letterSpacing: 1 }}>{code.code}</code>
              <br />
              <span className="small muted">Gib den Code zusammen mit dem Link zu dieser Seite weiter. Er wird nur jetzt angezeigt und gilt 14 Tage.</span>
            </div>
          </div>
        ) : null}
        <Field label="Neues Passwort">
          <div className="inline-form">
            <TextInput value={pw} onChange={setPw} placeholder={`mind. ${MIN_PW} Zeichen`} type="password" />
            <Btn small onClick={changePw}>
              Ändern
            </Btn>
          </div>
        </Field>
      </div>
    </div>
  );
}

// Ablage: files, photos, notes and contacts (invoices, tax and applications are in the area "Finanzen")
export function DocumentsSheet({ data }) {
  const ui = useUI();
  const tab = ['notizen', 'kontakte', 'fotos'].includes(ui.docTab) ? ui.docTab : 'dateien';
  const [type, setType] = useState('alle');
  const [over, setOver] = useState(false);
  const docs = Object.values(data.documents).filter((d) => d.type !== 'antrag' && d.type !== 'entscheidung');
  const notes = Object.values(data.notes || {});
  const contacts = Object.values(data.contacts || {});
  const photos = docs.filter((d) => d.type === 'foto');
  const counts = Object.fromEntries(DOC_TYPES.map((t) => [t.key, docs.filter((d) => d.type === t.key).length]));
  return (
    <Sheet
      title="Ablage"
      icon="folder"
      eyebrow={`${docs.length} Dateien · ${notes.length} Notizen · ${contacts.length} Kontakte`}
      onClose={() => go('modell')}
      actions={tab === 'dateien' ? <UploadButton /> : null}
      tabs={[
        { key: 'dateien', label: 'Dateien', icon: 'file', count: docs.length },
        { key: 'fotos', label: 'Fotos', icon: 'camera', count: photos.length || null },
        { key: 'notizen', label: 'Notizen', icon: 'edit', count: notes.length },
        { key: 'kontakte', label: 'Kontakte', icon: 'tag', count: contacts.length },
      ]}
      tab={tab}
      onTab={(t) => setUI({ docTab: t })}
    >
      {tab === 'kontakte' ? <ContactsPanel data={data} /> : tab === 'notizen' ? <NotesPanel data={data} /> : tab === 'fotos' ? <AllPhotos data={data} /> : (
      <div className="stack">
        <div
          className={`dropzone ${over ? 'is-over' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={async (e) => {
            e.preventDefault();
            setOver(false);
            const files = [...e.dataTransfer.files];
            if (files.length) await uploadFiles(files);
          }}
        >
          <Icon name="upload" size={22} />
          <span>Dateien hierher ziehen – Grundrisse, Energieausweis, Angebote, Rechnungen, Förderbescheide, Fotos (PDF, JPG, PNG).</span>
        </div>
        <div className="chips">
          <button className={`chip ${type === 'alle' ? 'is-on' : ''}`} onClick={() => setType('alle')}>
            Alle <span className="tab-count">{docs.length}</span>
          </button>
          {DOC_TYPES.filter((t) => counts[t.key]).map((t) => (
            <button key={t.key} className={`chip ${type === t.key ? 'is-on' : ''}`} onClick={() => setType(t.key)}>
              {t.name} <span className="tab-count">{counts[t.key]}</span>
            </button>
          ))}
        </div>
        <DocList data={data} filter={(d) => type === 'alle' || d.type === type} />
        <Backup data={data} />
        {isSupabaseMode() ? <Account /> : null}
      </div>
      )}
    </Sheet>
  );
}
