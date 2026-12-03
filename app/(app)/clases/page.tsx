'use client';

import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/lib/auth';
import { DIAS, MODALIDAD_LABEL, PLANTELES } from '@/lib/config';
import { fmtDate, fmtDateTime, hhmm, todayISO } from '@/lib/format';
import type { Clase, ClaseNota, Modalidad, Profile } from '@/lib/types';
import Modal from '@/components/Modal';
import CalendarioFechas from '@/components/CalendarioFechas';

const VACIO = {
  profesor_id: '',
  materia: '',
  grupo: '',
  ciclo_escolar: '',
  plantel: '',
  dia_semana: 1,
  hora_inicio: '08:00',
  hora_fin: '10:00',
  modalidad: 'presencial' as Modalidad,
};

export default function ClasesPage() {
  const { profile } = useAuth();
  const esControl = profile?.role === 'control_escolar';

  const [profes, setProfes] = useState<Profile[]>([]);
  const [clases, setClases] = useState<Clase[]>([]);
  const [fechas, setFechas] = useState<Record<string, string[]>>({});
  const [notas, setNotas] = useState<ClaseNota[]>([]);
  const [filtro, setFiltro] = useState('');
  const [filtroCiclo, setFiltroCiclo] = useState('');
  const [verTerminadas, setVerTerminadas] = useState(false);
  const [msg, setMsg] = useState<{ t: 'ok' | 'err'; m: string } | null>(null);
  const [form, setForm] = useState({ ...VACIO });
  const [formFechas, setFormFechas] = useState<string[]>([]);
  const [editId, setEditId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Notas
  const [notaClase, setNotaClase] = useState<Clase | null>(null);
  const [notaFecha, setNotaFecha] = useState('');
  const [notaTexto, setNotaTexto] = useState('');
  const [notaErr, setNotaErr] = useState('');
  const [notaBusy, setNotaBusy] = useState(false);

  const hoy = todayISO();

  const load = useCallback(async () => {
    const [p, c, f, n] = await Promise.all([
      supabase.from('profiles').select('*').eq('role', 'profesor').order('full_name'),
      supabase.from('clases').select('*, profiles(full_name)').order('dia_semana').order('hora_inicio'),
      supabase.from('clase_fechas').select('clase_id, fecha').limit(20000),
      supabase.from('clase_notas').select('*').order('created_at', { ascending: false }),
    ]);
    setProfes((p.data as Profile[]) || []);
    setClases((c.data as Clase[]) || []);
    const mapa: Record<string, string[]> = {};
    ((f.data as { clase_id: string; fecha: string }[]) || []).forEach((x) => (mapa[x.clase_id] ||= []).push(x.fecha));
    Object.values(mapa).forEach((a) => a.sort());
    setFechas(mapa);
    setNotas((n.data as ClaseNota[]) || []);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const ciclos = useMemo(
    () => Array.from(new Set(clases.map((c) => c.ciclo_escolar).filter((x): x is string => !!x))).sort().reverse(),
    [clases]
  );

  function startEdit(c: Clase) {
    setEditId(c.id);
    setMsg(null);
    setForm({
      profesor_id: c.profesor_id,
      materia: c.materia,
      grupo: c.grupo,
      ciclo_escolar: c.ciclo_escolar || '',
      plantel: c.plantel,
      dia_semana: c.dia_semana,
      hora_inicio: hhmm(c.hora_inicio),
      hora_fin: hhmm(c.hora_fin),
      modalidad: c.modalidad,
    });
    setFormFechas(fechas[c.id] || []);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function cancelEdit() {
    setEditId(null);
    setForm({ ...VACIO });
    setFormFechas([]);
    setMsg(null);
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setMsg(null);
    if (!form.profesor_id) return setMsg({ t: 'err', m: 'Selecciona un profesor.' });
    if (!form.plantel) return setMsg({ t: 'err', m: 'Selecciona el plantel.' });
    if (form.hora_fin <= form.hora_inicio) return setMsg({ t: 'err', m: 'La hora de fin debe ser posterior a la de inicio.' });
    const teniaCalendario = editId ? (fechas[editId] || []).length > 0 : false;
    if (formFechas.length === 0 && (!editId || teniaCalendario)) {
      return setMsg({ t: 'err', m: 'Habilita al menos una fecha de clase en el calendario.' });
    }

    setSaving(true);
    const { error } = await supabase.rpc('clase_guardar', {
      p_id: editId,
      p: { ...form, dia_semana: Number(form.dia_semana) },
      p_fechas: formFechas,
    });
    setSaving(false);
    if (error) return setMsg({ t: 'err', m: error.message });

    if (editId) {
      setMsg({ t: 'ok', m: 'Cambios guardados. Lo ya registrado en asistencias conserva el horario con el que se registró.' });
      setEditId(null);
      setForm({ ...VACIO });
      setFormFechas([]);
    } else {
      setMsg({ t: 'ok', m: 'Clase agregada.' });
      setForm({ ...form, materia: '', grupo: '' });
      setFormFechas([]);
    }
    load();
  }

  // ---------- Notas ----------
  function abrirNotas(c: Clase) {
    setNotaClase(c);
    setNotaFecha('');
    setNotaTexto('');
    setNotaErr('');
  }

  async function guardarNota() {
    if (!notaClase) return;
    setNotaBusy(true);
    setNotaErr('');
    const { error } = await supabase.rpc('clase_nota_agregar', {
      p_clase: notaClase.id,
      p_fecha: notaFecha || null,
      p_nota: notaTexto,
    });
    setNotaBusy(false);
    if (error) return setNotaErr(error.message);
    setNotaTexto('');
    setNotaFecha('');
    await load();
  }

  async function borrarNota(id: number) {
    if (!confirm('¿Eliminar esta nota? Si tenía fecha, esa clase volverá a considerarse programada.')) return;
    setNotaBusy(true);
    const { error } = await supabase.rpc('clase_nota_eliminar', { p_id: id });
    setNotaBusy(false);
    if (error) return setNotaErr(error.message);
    await load();
  }

  // ---------- Lista ----------
  const vigencia = (c: Clase) => {
    const f = fechas[c.id] || [];
    if (!c.activo) return { tipo: 'fin' as const, txt: 'Desactivada', n: f.length };
    if (f.length === 0) return { tipo: 'sin' as const, txt: 'Sin calendario', n: 0 };
    const fin = f[f.length - 1];
    return {
      tipo: fin < hoy ? ('fin' as const) : ('ok' as const),
      txt: `${fmtDate(f[0])} – ${fmtDate(fin)}`,
      n: f.length,
    };
  };

  const lista = clases.filter(
    (c) =>
      (!filtro || c.profesor_id === filtro) &&
      (!filtroCiclo || (filtroCiclo === '__sin' ? !c.ciclo_escolar : c.ciclo_escolar === filtroCiclo)) &&
      (verTerminadas || vigencia(c).tipo !== 'fin')
  );
  const ocultas = clases.filter(
    (c) => (!filtro || c.profesor_id === filtro) && (!filtroCiclo || c.ciclo_escolar === filtroCiclo) && vigencia(c).tipo === 'fin'
  ).length;

  // Para altas solo profesores activos; al editar se conserva el asignado aunque esté inactivo
  const opcionesProfe = profes.filter((p) => p.active || p.id === form.profesor_id);
  const sinCalendario = !!editId && (fechas[editId] || []).length === 0;

  const notasDe = (id: string) => notas.filter((n) => n.clase_id === id);
  const fechasNota = notaClase ? (fechas[notaClase.id] || []).filter((f) => !notasDe(notaClase.id).some((n) => n.fecha === f)) : [];

  return (
    <>
      <h1>Clases y horarios</h1>
      <p className="sub">El profesor solo verá y podrá registrar las clases que le asignes aquí, en las fechas que habilites en el calendario.</p>

      {msg && <div className={`msg ${msg.t}`}>{msg.m}</div>}

      <div className="card" style={editId ? { borderColor: 'var(--accent)', borderWidth: 2 } : undefined}>
        <h2>{editId ? 'Editando clase' : 'Nueva clase'}</h2>
        <form onSubmit={onSubmit} className="form-grid">
          <div>
            <label>Profesor</label>
            <select required value={form.profesor_id} onChange={(e) => setForm({ ...form, profesor_id: e.target.value })}>
              <option value="">Selecciona…</option>
              {opcionesProfe.map((p) => (
                <option key={p.id} value={p.id}>{p.full_name}{p.active ? '' : ' (inactivo)'}</option>
              ))}
            </select>
          </div>
          <div>
            <label>Materia</label>
            <input required value={form.materia} onChange={(e) => setForm({ ...form, materia: e.target.value })} />
          </div>
          <div>
            <label>Grupo / programa</label>
            <input required value={form.grupo} onChange={(e) => setForm({ ...form, grupo: e.target.value })} />
          </div>
          <div>
            <label>Ciclo escolar</label>
            <input
              required
              list="ciclos-lista"
              placeholder="Ej. 2026-2"
              value={form.ciclo_escolar}
              onChange={(e) => setForm({ ...form, ciclo_escolar: e.target.value })}
            />
            <datalist id="ciclos-lista">{ciclos.map((c) => <option key={c} value={c} />)}</datalist>
          </div>
          <div>
            <label>Plantel</label>
            <select required value={form.plantel} onChange={(e) => setForm({ ...form, plantel: e.target.value })}>
              <option value="">Selecciona…</option>
              {Array.from(new Set([...PLANTELES, ...(form.plantel ? [form.plantel] : [])])).map((p) => (
                <option key={p} value={p}>{PLANTELES.includes(p) ? p : `${p} (anterior: elige uno nuevo)`}</option>
              ))}
            </select>
          </div>
          <div>
            <label>Modalidad</label>
            <select value={form.modalidad} onChange={(e) => setForm({ ...form, modalidad: e.target.value as Modalidad })}>
              <option value="presencial">{MODALIDAD_LABEL.presencial}</option>
              <option value="en_linea">{MODALIDAD_LABEL.en_linea} (pide contraseña al abrir)</option>
            </select>
          </div>
          <div>
            <label>Día</label>
            <select value={form.dia_semana} onChange={(e) => setForm({ ...form, dia_semana: Number(e.target.value) })}>
              {DIAS.slice(1).map((d, i) => <option key={d} value={i + 1}>{d}</option>)}
            </select>
          </div>
          <div>
            <label>Inicio</label>
            <input type="time" required value={form.hora_inicio} onChange={(e) => setForm({ ...form, hora_inicio: e.target.value })} />
          </div>
          <div>
            <label>Fin</label>
            <input type="time" required value={form.hora_fin} onChange={(e) => setForm({ ...form, hora_fin: e.target.value })} />
          </div>

          <div className="span-all">
            <label>Fechas de clase (calendario)</label>
            {sinCalendario && (
              <div className="msg" style={{ marginBottom: 10 }}>
                Esta clase todavía no tiene calendario: se repite cada {DIAS[form.dia_semana].toLowerCase()} sin fecha de término.
                Habilita las fechas para que termine sola al final del ciclo.
              </div>
            )}
            <CalendarioFechas value={formFechas} onChange={setFormFechas} diaSemana={Number(form.dia_semana)} />
          </div>

          <div className="row span-all" style={{ gap: 8, justifyContent: 'flex-end' }}>
            {editId && (
              <button type="button" className="btn ghost" onClick={cancelEdit} disabled={saving}>Cancelar</button>
            )}
            <button className="btn" disabled={saving} style={{ minWidth: 200 }}>
              {saving ? 'Guardando…' : editId ? 'Guardar cambios' : 'Agregar clase'}
            </button>
          </div>
        </form>
      </div>

      <div className="card">
        <div className="row between" style={{ marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
          <h2 style={{ margin: 0 }}>Horarios ({lista.length})</h2>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <select value={filtroCiclo} onChange={(e) => setFiltroCiclo(e.target.value)} className="filter-select" aria-label="Ciclo escolar">
              <option value="">Todos los ciclos</option>
              {ciclos.map((c) => <option key={c} value={c}>{c}</option>)}
              <option value="__sin">Sin ciclo</option>
            </select>
            <select value={filtro} onChange={(e) => setFiltro(e.target.value)} className="filter-select" aria-label="Profesor">
              <option value="">Todos los profesores</option>
              {profes.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}
            </select>
          </div>
        </div>
        {ocultas > 0 && (
          <label className="check-line">
            <input type="checkbox" checked={verTerminadas} onChange={(e) => setVerTerminadas(e.target.checked)} />
            Mostrar clases terminadas ({ocultas})
          </label>
        )}
        <div className="table-wrap">
          <table className="stack">
            <thead>
              <tr>
                <th>Profesor</th>
                <th>Materia</th>
                <th>Grupo</th>
                <th>Ciclo escolar</th>
                <th>Plantel</th>
                <th>Modalidad</th>
                <th>Día</th>
                <th>Horario</th>
                <th>Fechas</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {lista.length === 0 && <tr><td colSpan={10} className="empty">No hay clases vigentes con estos filtros.</td></tr>}
              {lista.map((c) => {
                const v = vigencia(c);
                const nn = notasDe(c.id).length;
                return (
                  <tr key={c.id} style={{ opacity: v.tipo === 'fin' ? 0.6 : 1, outline: c.id === editId ? '2px solid var(--accent)' : undefined }}>
                    <td data-label="Profesor"><strong>{c.profiles?.full_name}</strong></td>
                    <td data-label="Materia">{c.materia}</td>
                    <td data-label="Grupo">{c.grupo}</td>
                    <td data-label="Ciclo escolar">{c.ciclo_escolar || <span className="meta">—</span>}</td>
                    <td data-label="Plantel">{c.plantel}</td>
                    <td data-label="Modalidad">
                      <span className={`badge ${c.modalidad === 'en_linea' ? 'warn' : ''}`}>{MODALIDAD_LABEL[c.modalidad]}</span>
                    </td>
                    <td data-label="Día">{DIAS[c.dia_semana]}</td>
                    <td data-label="Horario">{hhmm(c.hora_inicio)} – {hhmm(c.hora_fin)}</td>
                    <td data-label="Fechas">
                      {v.tipo === 'sin' ? (
                        <span className="badge warn">Sin calendario</span>
                      ) : (
                        <>
                          {v.txt}
                          <small className="block">{v.n} fecha(s){v.tipo === 'fin' ? ' · terminada' : ''}</small>
                        </>
                      )}
                    </td>
                    <td className="actions">
                      <button className="btn sm ghost" onClick={() => abrirNotas(c)}>Notas{nn ? ` (${nn})` : ''}</button>
                      <button className="btn sm" onClick={() => startEdit(c)}>Editar</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {notaClase && (
        <Modal
          title="Notas de la clase"
          subtitle={`${notaClase.materia} · ${notaClase.grupo} · ${notaClase.profiles?.full_name ?? ''}`}
          onClose={() => !notaBusy && setNotaClase(null)}
          locked={notaBusy}
        >
          <div className="notas-lista">
            {notasDe(notaClase.id).length === 0 && <p className="sub" style={{ margin: 0 }}>Todavía no hay notas.</p>}
            {notasDe(notaClase.id).map((n) => (
              <div className="nota" key={n.id}>
                <div className="nota-head">
                  {n.fecha ? <span className="badge warn">Sin clase el {fmtDate(n.fecha)}</span> : <span className="badge">Nota general</span>}
                  {esControl && <button className="link" onClick={() => borrarNota(n.id)} disabled={notaBusy}>Eliminar</button>}
                </div>
                <p>{n.nota}</p>
                <small>{n.created_by_nombre || 'Control escolar'} · {fmtDateTime(n.created_at)}</small>
              </div>
            ))}
          </div>

          {esControl ? (
            <>
              <label>¿Qué día no habrá clase? (opcional)</label>
              {fechasNota.length > 0 ? (
                <select value={notaFecha} onChange={(e) => setNotaFecha(e.target.value)}>
                  <option value="">Nota general (sin fecha)</option>
                  {fechasNota.map((f) => <option key={f} value={f}>{fmtDate(f)}</option>)}
                </select>
              ) : (
                <input type="date" value={notaFecha} onChange={(e) => setNotaFecha(e.target.value)} />
              )}
              <label style={{ marginTop: 10 }}>Motivo por el que el docente no dará clase</label>
              <textarea
                value={notaTexto}
                onChange={(e) => setNotaTexto(e.target.value)}
                maxLength={500}
                placeholder="Ej. El docente está en un curso fuera de la ciudad."
              />
              <p className="sub" style={{ fontSize: '0.8rem' }}>
                Con fecha, ese día deja de contar como falta y no aparece en Apertura de clases.
              </p>
              {notaErr && <div className="msg err">{notaErr}</div>}
              <div className="modal-actions">
                <button className="btn ghost" onClick={() => setNotaClase(null)} disabled={notaBusy}>Cerrar</button>
                <button className="btn" onClick={guardarNota} disabled={notaBusy || notaTexto.trim().length < 5}>
                  {notaBusy ? 'Guardando…' : 'Guardar nota'}
                </button>
              </div>
            </>
          ) : (
            <>
              <p className="sub" style={{ fontSize: '0.85rem' }}>Solo Control escolar puede agregar notas.</p>
              {notaErr && <div className="msg err">{notaErr}</div>}
              <div className="modal-actions">
                <button className="btn ghost" onClick={() => setNotaClase(null)}>Cerrar</button>
              </div>
            </>
          )}
        </Modal>
      )}
    </>
  );
}
