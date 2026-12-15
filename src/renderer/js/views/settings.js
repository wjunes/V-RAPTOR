/**
 * Configuración: tema, velocidad contratada, notificaciones del monitoreo (fase 13.4), antigüedad de la
 * tabla de reenvío (fase 15, N-D7) y «Elaborado por» del informe (fase 14).
 * El tema se aplica en el proceso principal (nativeTheme) y el CSS lo refleja al instante.
 */
import { api } from '../api.js';
import { el } from '../dom.js';
import { parseSpeedInput, speedToInput } from '../lib/format.js';

const THEME_OPTIONS = [
  ['system', 'Según el sistema'],
  ['light', 'Claro'],
  ['dark', 'Oscuro'],
];

function setStatus(node, text, tone) {
  node.textContent = text;
  if (tone) node.dataset.tone = tone;
  else delete node.dataset.tone;
}

function themePanel(settings) {
  const status = el('span', { class: 'form-status', role: 'status' });
  const group = el(
    'fieldset',
    { class: 'choice-group' },
    el('legend', { text: 'Tema' }),
    THEME_OPTIONS.map(([value, label]) =>
      el('label', { class: 'choice' }, el('input', { type: 'radio', name: 'theme', value, checked: settings.theme === value }), label),
    ),
  );

  group.addEventListener('change', async (e) => {
    const theme = e.target.value;
    setStatus(status, 'Aplicando…');
    try {
      await api.settings.update({ theme });
      setStatus(status, 'Tema aplicado.', 'ok');
    } catch (err) {
      setStatus(status, `No se pudo guardar: ${err.message}`, 'danger');
    }
  });

  return el(
    'section',
    { class: 'panel', 'aria-labelledby': 'theme-title' },
    el('div', { class: 'panel-header' }, el('h2', { id: 'theme-title', text: 'Apariencia' })),
    group,
    status,
  );
}

function speedField(id, label, value) {
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const input = el('input', {
    id,
    class: 'input',
    type: 'text',
    inputmode: 'decimal',
    autocomplete: 'off',
    value: speedToInput(value),
    'aria-describedby': `${hintId} ${errorId}`,
  });
  const error = el('span', { id: errorId, class: 'field-error' });
  const field = el(
    'div',
    { class: 'field' },
    el('label', { for: id, text: label }),
    el('div', { class: 'input-group' }, input, el('span', { class: 'card-unit', text: 'Mbps' })),
    el('span', { id: hintId, class: 'field-hint', text: 'Vacío si no la conoce.' }),
    error,
  );

  const read = () => {
    const r = parseSpeedInput(input.value);
    input.setAttribute('aria-invalid', String(!r.ok));
    error.textContent = r.ok ? '' : r.error;
    return r;
  };
  return { field, input, read };
}

function contractedPanel(settings) {
  const down = speedField('contracted-down', 'Bajada (download)', settings.contractedDownloadMbps);
  const up = speedField('contracted-up', 'Subida (upload)', settings.contractedUploadMbps);
  const status = el('span', { class: 'form-status', role: 'status' });
  const save = el('button', { type: 'submit', class: 'btn btn-primary', text: 'Guardar' });

  const form = el(
    'form',
    { class: 'form', novalidate: true },
    el('div', { class: 'form-row' }, down.field, up.field),
    el('div', { class: 'form-actions' }, save, status),
  );

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = down.read();
    const u = up.read();
    if (!d.ok || !u.ok) {
      setStatus(status, 'Revise los valores marcados.', 'danger');
      (d.ok ? up.input : down.input).focus();
      return;
    }
    save.disabled = true;
    setStatus(status, 'Guardando…');
    try {
      await api.settings.update({ contractedDownloadMbps: d.value, contractedUploadMbps: u.value });
      setStatus(status, 'Guardado.', 'ok');
    } catch (err) {
      setStatus(status, `No se pudo guardar: ${err.message}`, 'danger');
    } finally {
      save.disabled = false;
    }
  });

  return el(
    'section',
    { class: 'panel', 'aria-labelledby': 'contracted-title' },
    el(
      'div',
      { class: 'panel-header' },
      el('h2', { id: 'contracted-title', text: 'Velocidad contratada' }),
      el('p', { text: 'La que figura en su plan con el proveedor. Se usa solo como referencia para comparar con las mediciones; V-RAPTOR no la mide.' }),
    ),
    form,
  );
}

function notificationsPanel(settings) {
  const status = el('span', { class: 'form-status', role: 'status' });
  const box = el('input', { id: 'monitor-notifications', type: 'checkbox', checked: settings.monitorNotifications !== false });
  box.addEventListener('change', async () => {
    setStatus(status, 'Guardando…');
    try {
      await api.settings.update({ monitorNotifications: box.checked });
      setStatus(status, box.checked ? 'Notificaciones activadas.' : 'Notificaciones desactivadas.', 'ok');
    } catch (err) {
      setStatus(status, `No se pudo guardar: ${err.message}`, 'danger');
    }
  });
  return el(
    'section',
    { class: 'panel', 'aria-labelledby': 'notif-title' },
    el(
      'div',
      { class: 'panel-header' },
      el('h2', { id: 'notif-title', text: 'Notificaciones' }),
      el('p', { text: 'Cuando un relevamiento programado detecta cambios para revisar, o cuando vence una programación. El texto dice solo la cantidad y el nombre de la red, sin direcciones ni equipos, porque queda en el centro de notificaciones del sistema.' }),
    ),
    el('label', { class: 'choice', for: 'monitor-notifications' }, box, 'Mostrar notificaciones del sistema del monitoreo de redes'),
    status,
  );
}

/** Umbral de antigüedad de la tabla de reenvío (fase 15, N-D7): de 1 a 90 días. */
function fdbPanel(settings) {
  const status = el('span', { class: 'form-status', role: 'status' });
  const input = el('input', { id: 'fdb-stale-days', class: 'input input-inline', type: 'number', min: '1', max: '90', step: '1', value: String(settings.fdbStaleDays ?? 7), 'aria-describedby': 'fdb-stale-days-hint' });
  const save = el('button', { type: 'button', id: 'fdb-stale-days-save', class: 'btn', text: 'Guardar' });
  save.addEventListener('click', async () => {
    const n = Number(input.value);
    if (!Number.isInteger(n) || n < 1 || n > 90) return setStatus(status, 'Indique un número entero de días entre 1 y 90.', 'danger');
    setStatus(status, 'Guardando…');
    try {
      const next = await api.settings.update({ fdbStaleDays: n });
      input.value = String(next.fdbStaleDays);
      setStatus(status, 'Guardado.', 'ok');
    } catch (err) {
      setStatus(status, `No se pudo guardar: ${err.message}`, 'danger');
    }
  });
  return el(
    'section',
    { class: 'panel', 'aria-labelledby': 'fdb-title' },
    el(
      'div',
      { class: 'panel-header' },
      el('h2', { id: 'fdb-title', text: 'Tabla de reenvío (SNMP)' }),
      el('p', { text: 'SNMP no dice cuándo se aprendió cada MAC: lo único seguro es la fecha de la lectura. Pasado este plazo, la ubicación de un equipo en un puerto de switch se muestra como histórica y el plan de implementación no la usa.' }),
    ),
    el('div', { class: 'field' }, el('label', { for: 'fdb-stale-days', text: 'Días hasta que una ubicación es histórica' }), input, el('span', { id: 'fdb-stale-days-hint', class: 'field-hint', text: 'De 1 a 90. Por omisión, 7.' })),
    el('div', { class: 'form-actions' }, save, status),
  );
}

function reportPanel(settings) {
  const status = el('span', { class: 'form-status', role: 'status' });
  const input = el('input', { id: 'report-author', class: 'input', type: 'text', maxlength: 120, autocomplete: 'off', value: settings.reportAuthor ?? '', 'aria-describedby': 'report-author-hint' });
  const save = el('button', { type: 'button', id: 'report-author-save', class: 'btn', text: 'Guardar' });
  save.addEventListener('click', async () => {
    setStatus(status, 'Guardando…');
    try {
      const next = await api.settings.update({ reportAuthor: input.value.trim() || null });
      input.value = next.reportAuthor ?? '';
      setStatus(status, next.reportAuthor ? 'Guardado.' : 'Sin «Elaborado por»: la portada no lo muestra.', 'ok');
    } catch (err) {
      setStatus(status, `No se pudo guardar: ${err.message}`, 'danger');
    }
  });
  return el(
    'section',
    { class: 'panel', 'aria-labelledby': 'report-title' },
    el('div', { class: 'panel-header' }, el('h2', { id: 'report-title', text: 'Informe para el cliente' }), el('p', { text: 'Texto de la portada del informe (pestaña Informe de cada red en Topología).' })),
    el('div', { class: 'field' }, el('label', { for: 'report-author', text: 'Elaborado por' }), input, el('span', { id: 'report-author-hint', class: 'field-hint', text: 'Por ejemplo, su nombre o el de su empresa. En el informe anonimizado no aparece.' })),
    el('div', { class: 'form-actions' }, save, status),
  );
}

export async function render() {
  const settings = await api.settings.get();
  return el(
    'div',
    { class: 'page' },
    el('header', { class: 'page-header' }, el('h1', { tabindex: '-1', text: 'Configuración' }), el('p', { text: 'Los cambios se guardan en este equipo.' })),
    themePanel(settings),
    contractedPanel(settings),
    notificationsPanel(settings),
    fdbPanel(settings),
    reportPanel(settings),
  );
}
