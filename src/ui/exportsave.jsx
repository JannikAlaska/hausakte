// Saving generated export files (PDF or images) from a dialog: tries at once; when that needs another tap
// (iPhone/iPad share sheet), the Android app is too old for images, or something failed, the dialog stays open
// with a box that explains it and offers the next step.
import { Icon } from './icons.jsx';
import { Btn } from './common.jsx';
import { saveFilesStatus } from '../download.js';

const { useState, useEffect, useMemo } = React;

// build(fmt) -> [{ name, mime, data }]; onDone closes the dialog
export function useExportSave(onDone) {
  const [busy, setBusy] = useState(false);
  // files that are made but not yet saved: { status: 'tap' | 'old-app' | 'failed', files, error }
  const [pending, setPending] = useState(null);
  const thumbs = useMemo(() => (pending?.files || []).map((f) => (f.mime.startsWith('image/') ? URL.createObjectURL(f.data) : null)), [pending]);
  useEffect(() => () => thumbs.forEach((u) => u && URL.revokeObjectURL(u)), [thumbs]);
  const deliver = async (files) => {
    const { status, saved } = await saveFilesStatus(files, { quiet: true });
    if (status === 'saved') return onDone();
    setPending(status === 'cancelled' ? null : { status, files: files.slice(saved) });
  };
  const wrap = async (fn) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setPending({ status: 'failed', files: [], error: String(e?.message || e) });
    }
    setBusy(false);
  };
  return {
    busy,
    pending,
    thumbs,
    run: (build) =>
      wrap(async () => {
        setPending(null);
        await deliver(await build());
      }),
    again: () => wrap(() => deliver(pending.files)),
  };
}

// the box under the options; onPdf: switch to PDF (offered when an old Android app cannot save images)
export function ExportResult({ save, what = 'Der Export', onPdf }) {
  const { pending, thumbs, busy, again } = save;
  if (!pending) return null;
  return (
    <div className={`elec-result is-${pending.status}`} role="status">
      {pending.status === 'tap' ? (
        <p>
          Fertig. Tippe auf <b>Teilen / Sichern</b> und wähle dann <b>{pending.files[0]?.mime === 'application/pdf' ? '„In Dateien sichern“' : '„Bild sichern“ oder „In Dateien sichern“'}</b>.
        </p>
      ) : pending.status === 'old-app' ? (
        <p>Deine Android-App ist zu alt, um Bilder zu speichern – das kann erst Version 1.0.4. Lade die neue App und installiere sie über die alte (deine Daten bleiben). Als PDF klappt es auch mit der alten App.</p>
      ) : (
        <p>
          {what} konnte nicht erstellt werden{pending.error ? `: ${pending.error}` : '.'}
        </p>
      )}
      {thumbs.some(Boolean) ? (
        <div className="elec-thumbs">
          {thumbs.map((u, i) => (u ? <img key={i} src={u} alt={pending.files[i].name} /> : null))}
        </div>
      ) : null}
      <div className="hstack" style={{ gap: 8, flexWrap: 'wrap' }}>
        {pending.status === 'tap' ? (
          <Btn kind="primary" icon="download" onClick={again} disabled={busy}>
            Teilen / Sichern
          </Btn>
        ) : null}
        {pending.status === 'old-app' ? (
          <>
            <a className="btn btn-primary" href="/hausakte.apk" download="Hausakte.apk">
              <Icon name="download" size={17} />
              <span>Neue App laden</span>
            </a>
            {onPdf ? (
              <Btn onClick={onPdf} disabled={busy}>
                Stattdessen als PDF
              </Btn>
            ) : null}
          </>
        ) : null}
      </div>
    </div>
  );
}
