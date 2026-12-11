/**
 * Relevamientos programados de una red (fase 13, bloque 13.4; especificación §5.2).
 *
 * - Solo mientras la app está abierta: el temporizador vive en el proceso principal.
 * - La programación se arma desde un relevamiento completo de referencia (mismo alcance y mismos
 *   métodos) con una autorización propia: quién, referencia, intervalo y vigencia.
 * - El alcance no se cambia: para otro alcance, se elimina y se crea otra con otra autorización.
 */
import { api } from '../api.js';
import { el } from '../dom.js';
import { errorState, infoAlert } from '../components/states.js';
import { toneBadge } from '../components/metric-card.js';
import { formatDateTime } from '../lib/format.js';
import { SCHEDULE_STATUS, labelOf, toneOf } from '../lib/labels.js';
import { check, field, selectField, setError } from './topology-forms.js';

const METHOD_TEXT = { passive: 'pasivo', icmp: 'ping', tcp: 'TCP', dns: 'DNS' };
export const INTERVALS = Object.freeze([
  [60, 'Cada 1 hora'],
  [120, 'Cada 2 horas'],
  [240, 'Cada 4 horas'],
  [360, 'Cada 6 horas'],
  [720, 'Cada 12 horas'],
  [1440, 'Cada día'],
  [10080, 'Cada semana'],
]);
const MAX_DAYS = 90;
const DAY = 86_400_000;
const intervalText = (m) => INTERVALS.find(([v]) => v === m)?.[1] ?? `Cada ${m} minutos`;
const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Fin del día local elegido, sin pasar de 90 días desde ahora. */
export function validUntilFromDay(day, now = new Date()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day ?? '');
  if (!m) return null;
  const end = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59);
  return new Date(Math.min(end.getTime(), now.getTime() + MAX_DAYS * DAY)).toISOString();
}

/**
 * @param {{ signal: AbortSignal }} options
 * @returns {{ node: HTMLElement, load: (networkId: number|null, runs: object[]) => Promise<void> }}
 */
export function createSchedulePanel({ signal }) {
  let networkId = null;
  let runs = [];
  const slot = el('div', { id: 'topo-schedule' });
  const msg = el('div', { role: 'status' });

  const node = el(
    'div',
    { class: 'stack' },
    el('h3', { text: 'Relevamientos programados' }),
    el('p', {
      class: 'field-hint',
      text: 'Solo mientras V-RAPTOR está abierto: no se instala ningún servicio ni tarea del sistema, y una corrida que no se hizo con la app cerrada se hace una sola vez al abrirla. Antes de cada corrida se verifica que este equipo está conectado a la misma red (una subred del alcance y la MAC del gateway del relevamiento de referencia); si no, se omite. No se superpone con otra prueba (espera a que termine) y no corre si el equipo funciona con batería.',
    }),
    msg,
    slot,
  );

  function current(list) {
    return list.find((s) => s.status !== 'expired') ?? null;
  }

  function scheduleView(s) {
    const pause = el('button', { type: 'button', id: 'topo-schedule-toggle', class: 'btn', text: s.status === 'paused' ? 'Reanudar' : 'Pausar' });
    pause.addEventListener('click', async () => {
      try {
        await api.topo.updateSchedule(s.id, { status: s.status === 'paused' ? 'active' : 'paused' });
        msg.replaceChildren();
        await refresh();
      } catch (err) {
        msg.replaceChildren(errorState(err, { title: 'No se pudo cambiar la programación' }));
      }
    });
    const remove = el('button', { type: 'button', id: 'topo-schedule-delete', class: 'btn', text: 'Eliminar' });
    remove.addEventListener('click', () => {
      const yes = el('button', { type: 'button', class: 'btn btn-primary', text: 'Eliminar la programación' });
      const no = el('button', { type: 'button', class: 'btn', text: 'Cancelar', onClick: () => msg.replaceChildren() });
      yes.addEventListener('click', async () => {
        try {
          await api.topo.deleteSchedule(s.id);
          msg.replaceChildren(infoAlert('Programación eliminada', el('p', { text: 'Los relevamientos que ya hizo se conservan.' })));
          await refresh();
        } catch (err) {
          msg.replaceChildren(errorState(err, { title: 'No se pudo eliminar la programación' }));
        }
      });
      msg.replaceChildren(el('div', { class: 'alert', role: 'alertdialog', 'aria-label': 'Confirmar eliminación' }, el('div', { class: 'alert-body' }, el('strong', { text: '¿Eliminar la programación de esta red?' }), el('p', { text: 'No se hacen más relevamientos automáticos. Los que ya se hicieron se conservan.' }), el('div', { class: 'alert-actions' }, yes, no))));
      yes.focus();
    });
    const row = (k, v) => [el('dt', { text: k }), el('dd', {}, v)];
    return el(
      'div',
      { class: 'stack', id: 'topo-schedule-current', dataset: { status: s.status } },
      el(
        'dl',
        { class: 'kv' },
        row('Estado', toneBadge(labelOf(SCHEDULE_STATUS, s.status), toneOf(SCHEDULE_STATUS, s.status))),
        row('Alcance', el('span', { class: 'mono', text: s.scope.join(', ') })),
        row('Métodos', s.methods.map((m) => METHOD_TEXT[m] ?? m).join(', ')),
        row('Frecuencia', intervalText(s.intervalMinutes)),
        row('Próxima corrida', s.status === 'active' && s.nextRunAt ? formatDateTime(s.nextRunAt) : '—'),
        row('Vigente hasta', formatDateTime(s.validUntil)),
        row('Autorizado por', `${s.authorizedBy}${s.authorizationNote ? ` · ${s.authorizationNote}` : ''}`),
        row('MAC del gateway esperada', el('span', { class: 'mono', text: s.gatewayMac ?? '— (sin gateway)' })),
      ),
      s.skips?.length
        ? el('div', {}, el('h4', { text: 'Últimas corridas omitidas' }), el('ul', { class: 'scope-list', id: 'topo-schedule-skips' }, s.skips.map((k) => el('li', { text: `${formatDateTime(k.at)}: ${k.reason}` }))))
        : null,
      s.status === 'expired' ? null : el('div', { class: 'form-actions' }, pause, remove),
    );
  }

  function form() {
    const completed = runs.filter((r) => r.kind === 'discovery' && r.status === 'completed');
    if (!completed.length) return el('p', { class: 'field-hint', text: 'Para programar hace falta un relevamiento completo de esta red: se usa como referencia (alcance, métodos y MAC del gateway).' });
    const ref = selectField('topo-schedule-ref', 'Relevamiento de referencia', completed.map((r) => [String(r.id), `${formatDateTime(r.startedAt)} · ${r.scope.map((e) => e.text).join(', ')}`]), { hint: 'Mismo alcance y mismos métodos en cada corrida.' });
    const interval = selectField('topo-schedule-interval', 'Frecuencia', INTERVALS.map(([v, t]) => [String(v), t]));
    interval.control.value = '1440';
    const today = new Date();
    const until = field('topo-schedule-until', 'Vigente hasta', { type: 'date', value: isoDay(new Date(today.getTime() + 30 * DAY)), hint: `Fecha hasta la que vale la autorización (máximo ${MAX_DAYS} días). Después, la programación se detiene sola.` });
    until.control.min = isoDay(new Date(today.getTime() + DAY));
    until.control.max = isoDay(new Date(today.getTime() + MAX_DAYS * DAY));
    const by = field('topo-schedule-by', 'Autorizado por', { maxLength: 120, placeholder: 'Nombre y cargo de quien autorizó', required: true });
    const refNote = field('topo-schedule-note', 'Referencia (opcional)', { maxLength: 500, placeholder: 'p. ej. orden de trabajo, correo, contrato' });
    const ok = check('topo-schedule-ok', 'Confirmo que tengo autorización para relevar esta red con esta frecuencia hasta esa fecha.', false);
    const submit = el('button', { type: 'button', id: 'topo-schedule-create', class: 'btn btn-primary', text: 'Programar' });
    submit.addEventListener('click', async () => {
      setError(by, by.control.value.trim() ? null : 'Indique quién autorizó.');
      const validUntil = validUntilFromDay(until.control.value);
      setError(until, validUntil ? null : 'Indique una fecha.');
      if (!by.control.value.trim() || !validUntil) return;
      if (!ok.control.checked) {
        msg.replaceChildren(infoAlert('Falta la confirmación', el('p', { text: 'Confirme que tiene autorización.' })));
        return;
      }
      submit.disabled = true;
      try {
        await api.topo.createSchedule({ networkId, referenceRunId: Number(ref.control.value), intervalMinutes: Number(interval.control.value), validUntil, authorization: { by: by.control.value.trim(), note: refNote.control.value.trim() || null, confirmed: true } });
        msg.replaceChildren(infoAlert('Programación creada', el('p', { text: 'La primera corrida se hace al cumplirse el intervalo, mientras la app esté abierta.' })));
        await refresh();
      } catch (err) {
        msg.replaceChildren(errorState(err, { title: 'No se pudo programar' }));
      } finally {
        submit.disabled = false;
      }
    });
    return el('div', { class: 'stack', id: 'topo-schedule-form' }, el('div', { class: 'form-row' }, ref.node, interval.node, until.node), el('div', { class: 'form-row' }, by.node, refNote.node), ok.node, el('div', { class: 'form-actions' }, submit));
  }

  async function refresh() {
    if (!networkId) return slot.replaceChildren();
    try {
      const list = await api.topo.listSchedules(networkId);
      if (signal.aborted) return;
      const cur = current(list);
      const expired = list.filter((s) => s.status === 'expired');
      slot.replaceChildren(...(cur ? [scheduleView(cur)] : [form()]), ...(expired.length && !cur ? [el('h4', { text: 'Programaciones vencidas' }), ...expired.slice(-1).map(scheduleView)] : []));
    } catch (err) {
      slot.replaceChildren(errorState(err, { title: 'No se pudo leer la programación' }));
    }
  }

  async function load(id, list) {
    if (id !== networkId) msg.replaceChildren();
    networkId = id;
    runs = list ?? [];
    await refresh();
  }

  return { node, load };
}
