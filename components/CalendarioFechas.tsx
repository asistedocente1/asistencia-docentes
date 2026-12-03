'use client';

import { useMemo, useState } from 'react';
import { DIAS } from '@/lib/config';
import { addDays, fmtDate, todayISO } from '@/lib/format';

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const pad = (n: number) => String(n).padStart(2, '0');
const isoWd = (iso: string) => ((new Date(iso + 'T00:00:00Z').getUTCDay() + 6) % 7) + 1; // 1=lunes … 7=domingo

interface Props {
  /** Fechas habilitadas (YYYY-MM-DD) */
  value: string[];
  onChange: (v: string[]) => void;
  /** Día habitual de la clase (1=lunes…7=domingo): solo se resalta, no se restringe */
  diaSemana?: number;
}

/** Calendario para habilitar, con un clic, las fechas en que hay clase */
export default function CalendarioFechas({ value, onChange, diaSemana }: Props) {
  const sel = useMemo(() => new Set(value), [value]);
  const sorted = useMemo(() => [...value].sort(), [value]);
  const hoy = todayISO();
  const base = sorted[0] || hoy;
  const [ym, setYm] = useState<{ y: number; m: number }>({ y: Number(base.slice(0, 4)), m: Number(base.slice(5, 7)) - 1 });
  const [rDesde, setRDesde] = useState('');
  const [rHasta, setRHasta] = useState('');

  const lead = (new Date(Date.UTC(ym.y, ym.m, 1)).getUTCDay() + 6) % 7;
  const dias = new Date(Date.UTC(ym.y, ym.m + 1, 0)).getUTCDate();
  const celdas: (string | null)[] = [...Array(lead).fill(null), ...Array.from({ length: dias }, (_, i) => `${ym.y}-${pad(ym.m + 1)}-${pad(i + 1)}`)];

  const mover = (d: number) => {
    const t = new Date(Date.UTC(ym.y, ym.m + d, 1));
    setYm({ y: t.getUTCFullYear(), m: t.getUTCMonth() });
  };
  const toggle = (iso: string) => {
    const n = new Set(sel);
    if (n.has(iso)) n.delete(iso);
    else n.add(iso);
    onChange([...n].sort());
  };
  const llenar = () => {
    if (!rDesde || !rHasta || rHasta < rDesde || !diaSemana) return;
    const n = new Set(sel);
    let d = rDesde;
    for (let i = 0; i < 400 && d <= rHasta; i++, d = addDays(d, 1)) if (isoWd(d) === diaSemana) n.add(d);
    onChange([...n].sort());
    setYm({ y: Number(rDesde.slice(0, 4)), m: Number(rDesde.slice(5, 7)) - 1 });
  };

  return (
    <div className="cal-wrap">
      <div className="cal">
        <div className="cal-head">
          <button type="button" className="icon-btn" onClick={() => mover(-1)} aria-label="Mes anterior">‹</button>
          <strong>{MESES[ym.m]} {ym.y}</strong>
          <button type="button" className="icon-btn" onClick={() => mover(1)} aria-label="Mes siguiente">›</button>
        </div>
        <div className="cal-grid cal-dow">
          {['L', 'M', 'M', 'J', 'V', 'S', 'D'].map((l, i) => <span key={i}>{l}</span>)}
        </div>
        <div className="cal-grid">
          {celdas.map((iso, i) =>
            iso ? (
              <button
                type="button"
                key={iso}
                className={`cal-day ${sel.has(iso) ? 'on' : ''} ${diaSemana && isoWd(iso) === diaSemana ? 'habitual' : ''} ${iso === hoy ? 'hoy' : ''}`}
                aria-pressed={sel.has(iso)}
                aria-label={fmtDate(iso)}
                onClick={() => toggle(iso)}
              >
                {Number(iso.slice(8))}
              </button>
            ) : (
              <span key={`v${i}`} />
            )
          )}
        </div>
      </div>

      <div className="cal-side">
        <div className="cal-resumen">
          <strong>{sorted.length}</strong> fecha(s) habilitada(s)
          {sorted.length > 0 && (
            <small>Del {fmtDate(sorted[0])} al {fmtDate(sorted[sorted.length - 1])}</small>
          )}
        </div>
        <p className="sub" style={{ margin: 0, fontSize: '0.8rem' }}>
          Toca un día para habilitarlo o quitarlo. Los días con borde punteado son {diaSemana ? `los ${DIAS[diaSemana].toLowerCase()}` : 'el día habitual'}.
          Cuando pase la última fecha, la clase se da por terminada automáticamente.
        </p>
        {diaSemana ? (
          <div className="cal-rango">
            <label>Agregar todos los {DIAS[diaSemana].toLowerCase()} entre</label>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              <input type="date" value={rDesde} onChange={(e) => setRDesde(e.target.value)} aria-label="Desde" />
              <input type="date" value={rHasta} onChange={(e) => setRHasta(e.target.value)} aria-label="Hasta" />
              <button type="button" className="btn sm ghost" onClick={llenar} disabled={!rDesde || !rHasta || rHasta < rDesde}>Agregar</button>
            </div>
          </div>
        ) : null}
        {sorted.length > 0 && (
          <button type="button" className="link" onClick={() => onChange([])}>Quitar todas las fechas</button>
        )}
      </div>
    </div>
  );
}
