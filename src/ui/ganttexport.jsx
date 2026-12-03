// Dialog "Zeitplan exportieren": which projects, which period, with or without milestones (labelled) and
// dependency arrows, as PDF or JPEG on A4 or A3 landscape.
import { Icon } from './icons.jsx';
import { Btn, IconBtn, Field, Seg, Toggle, DateInput } from './common.jsx';
import { toast } from './state.js';
import { useExportSave, ExportResult } from './exportsave.jsx';
import { ganttPages, ganttPdf, ganttSpan } from '../ganttplan.js';
import { drawToBlob } from '../drawimg.js';
import { isIOS } from '../download.js';
import { liveProjects } from '../metrics.js';
import { status as statusOf } from '../catalog.js';
import { todayISO, addDays, fmtDate, isISO } from '../util.js';

const { useState, useEffect } = React;

const monthStart = (iso) => iso.slice(0, 8) + '01';
const plusMonths = (iso, n) => {
  const d = new Date(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1 + n, 1, 12);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
};

export function GanttExportDialog({ data, onClose }) {
  const all = liveProjects(data.projects).sort((a, b) => ((a.start || '9') < (b.start || '9') ? -1 : 1));
  const [picked, setPicked] = useState(() => new Set(all.map((p) => p.id)));
  const [range, setRange] = useState('alle');
  const today = todayISO();
  const chosen = all.filter((p) => picked.has(p.id));
  const span = ganttSpan(chosen.length ? chosen : all);
  const [own, setOwn] = useState({ from: span.from, to: span.to });
  const [milestones, setMilestones] = useState(true);
  const [deps, setDeps] = useState(true);
  const [format, setFormat] = useState('pdf');
  const [paper, setPaper] = useState('A4');
  const save = useExportSave(onClose);
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const y = Number(today.slice(0, 4));
  const period =
    range === 'alle'
      ? span
      : range === '12m'
        ? { from: monthStart(today), to: addDays(plusMonths(today, 12), -1) }
        : range === 'jahr'
          ? { from: `${y}-01-01`, to: `${y}-12-31` }
          : range === 'naechstes'
            ? { from: `${y + 1}-01-01`, to: `${y + 1}-12-31` }
            : own;
  const valid = isISO(period.from) && isISO(period.to) && period.from <= period.to;
  const opts = { projectIds: [...picked], from: period.from, to: period.to, milestones, deps, paper };
  const info = valid ? ganttPages(data, opts) : { rows: 0, outside: 0, pageCount: 0 };
  const msCount = chosen.reduce((n, p) => n + (p.milestones || []).filter((m) => isISO(m.date) && valid && m.date >= period.from && m.date <= period.to).length, 0);
  const fileBase = `Zeitplan_${period.from}_bis_${period.to}`;

  const go = (fmt = format) =>
    save.run(async () => {
      if (fmt === 'pdf') return [{ name: `${fileBase}.pdf`, mime: 'application/pdf', data: ganttPdf(data, opts) }];
      const { pages } = ganttPages(data, opts);
      const out = [];
      for (let i = 0; i < pages.length; i++) out.push({ name: pages.length === 1 ? `${fileBase}.jpg` : `${fileBase}_Seite-${i + 1}.jpg`, mime: 'image/jpeg', data: await drawToBlob(pages[i], { paper }) });
      return out;
    });
  const toggle = (id) =>
    setPicked((cur) => {
      const n = new Set(cur);
      n.has(id) ? n.delete(id) : n.add(id);
      return n;
    });

  return ReactDOM.createPortal(
    <div className="qn-overlay" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="qn-modal" role="dialog" aria-modal="true" aria-label="Zeitplan exportieren">
        <div className="panel stack elec-export gantt-export">
          <div className="spread">
            <h3 className="hstack" style={{ gap: 8 }}>
              <Icon name="gantt" size={18} /> Zeitplan exportieren
            </h3>
            <IconBtn icon="x" label="Schließen" onClick={onClose} />
          </div>
          <p className="small muted">Das Balkendiagramm zum Ausdrucken oder Verschicken – mit Kalenderleiste, Farben nach Stand, beschrifteten Meilensteinen, Abhängigkeiten und der Heute-Linie.</p>

          <Field label={`Projekte (${picked.size} von ${all.length})`}>
            <div className="gx-pick-head">
              <button type="button" className="link small" onClick={() => setPicked(new Set(all.map((p) => p.id)))}>
                Alle
              </button>
              <button type="button" className="link small" onClick={() => setPicked(new Set())}>
                Keine
              </button>
            </div>
            <div className="gx-pick" role="group" aria-label="Projekte">
              {all.map((p) => (
                <label key={p.id} className="gx-row">
                  <input type="checkbox" checked={picked.has(p.id)} onChange={() => toggle(p.id)} />
                  <span className="gx-title">{p.title}</span>
                  <span className="small muted gx-dates">{p.start && p.end ? `${fmtDate(p.start)} – ${fmtDate(p.end)}` : statusOf(p.status).name}</span>
                </label>
              ))}
            </div>
          </Field>

          <Field label="Zeitraum" hint={valid ? `${fmtDate(period.from)} – ${fmtDate(period.to)}` : 'Bitte einen gültigen Zeitraum wählen'}>
            <Seg
              value={range}
              onChange={(v) => {
                if (v === 'eigen' && range !== 'eigen') setOwn({ from: period.from, to: period.to });
                setRange(v);
              }}
              options={[
                { value: 'alle', label: 'Alle Termine' },
                { value: '12m', label: '12 Monate ab jetzt' },
                { value: 'jahr', label: String(y) },
                { value: 'naechstes', label: String(y + 1) },
                { value: 'eigen', label: 'Eigener' },
              ]}
            />
          </Field>
          {range === 'eigen' ? (
            <div className="grid2">
              <Field label="Von">
                <DateInput value={own.from} onChange={(v) => v && setOwn((o) => ({ ...o, from: v }))} />
              </Field>
              <Field label="Bis">
                <DateInput value={own.to} onChange={(v) => v && setOwn((o) => ({ ...o, to: v }))} />
              </Field>
            </div>
          ) : null}

          <div className="stack" style={{ gap: 8 }}>
            <Toggle checked={milestones} onChange={setMilestones} label={`Meilensteine mit Beschriftung${valid ? ` (${msCount} im Zeitraum)` : ''}`} />
            <Toggle checked={deps} onChange={setDeps} label="Abhängigkeiten als Pfeile" />
          </div>
          <Field label="Format" hint={format === 'jpg' ? `Bild ca. ${paper === 'A3' ? '2980 × 2100' : '2100 × 1490'} Pixel${info.pageCount > 1 ? `, ${info.pageCount} Bilder` : ''} – ${isIOS ? 'über „Bild sichern“ landet es in den Fotos' : 'zum Verschicken per Messenger oder Mail'}` : 'Gestochen scharf beim Zoomen und Drucken'}>
            <Seg value={format} onChange={setFormat} options={[{ value: 'pdf', label: 'PDF' }, { value: 'jpg', label: 'JPEG (Bild)' }]} />
          </Field>
          <Field label="Papier" hint={paper === 'A3' ? 'Größer – mehr Platz für lange Zeiträume und Beschriftungen' : 'Passt in jeden Drucker'}>
            <Seg value={paper} onChange={setPaper} options={[{ value: 'A4', label: 'A4 quer' }, { value: 'A3', label: 'A3 quer' }]} />
          </Field>

          <div className="elec-sum">
            <div className="kv">
              <span>Im Diagramm</span>
              <b>
                {info.rows} Projekt{info.rows === 1 ? '' : 'e'}
                {info.pageCount > 1 ? ` auf ${info.pageCount} Seiten` : ''}
              </b>
            </div>
            {info.outside ? (
              <div className="kv">
                <span>Außerhalb des Zeitraums</span>
                <b>{info.outside} (nicht im Diagramm)</b>
              </div>
            ) : null}
          </div>

          <ExportResult save={save} what="Der Zeitplan" onPdf={() => { setFormat('pdf'); go('pdf'); }} />
          <div className="hstack" style={{ justifyContent: 'flex-end', gap: 8 }}>
            <Btn kind="ghost" onClick={onClose}>
              Abbrechen
            </Btn>
            <Btn kind="primary" icon="download" onClick={() => (picked.size ? go() : toast('Wähle mindestens ein Projekt.', 'warn'))} disabled={save.busy || !valid || !picked.size}>
              {save.busy ? 'Wird erstellt …' : format === 'pdf' ? 'PDF erstellen' : info.pageCount > 1 ? `${info.pageCount} Bilder erstellen` : 'Bild erstellen'}
            </Btn>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
