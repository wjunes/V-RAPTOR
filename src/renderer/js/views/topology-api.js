/**
 * Panel de las APIs de los equipos en la pestaña Relevamiento (fase 15, bloque 15.8.2;
 * especificación §7.1, N-D5 y E-D1).
 *
 * - Credenciales de API de la red (token, o usuario y contraseña, de un perfil de solo lectura):
 *   crear, cambiar y borrar. El secreto se escribe aquí, viaja una sola vez al proceso principal
 *   (que lo cifra con safeStorage) y nunca vuelve. Sin almacén seguro no se guardan.
 * - Huella del certificado de un equipo: se lee con solo el saludo TLS (sin petición ni
 *   credencial), el usuario la compara con la que muestra el equipo y la acepta. Sin huella
 *   aceptada no se consulta nada.
 * - Consulta por API (15.9.3.2): equipos (IP y credencial) con aviso si falta la huella, autorización
 *   registrada, progreso por ruta y cancelación. Solo GET a las rutas que declara el adaptador.
 * - Consultas anteriores: por equipo, el adaptador, la versión leída y el estado de cada ruta.
 */
import { api } from '../api.js';
import { el } from '../dom.js';
import { errorState, infoAlert } from '../components/states.js';
import { toneBadge } from '../components/metric-card.js';
import { formatDateTime, formatMs } from '../lib/format.js';
import { API_ADAPTER, API_AUTH_KIND, API_DEFAULT_PORT, API_REASON, API_ROUTE_STATUS, API_STEP, SNMP_STATUS, TEST_STATUS, TLS_PIN_STATUS, labelOf, toneOf } from '../lib/labels.js';
import { check, field, selectField, setError } from './topology-forms.js';

const printable = (s) => /^[\x20-\x7e]+$/.test(s);
const DEFAULT_PORT = 443;
/** Destinos por consulta (API_RUN_LIMITS.maxTargets). */
export const MAX_API_TARGETS = 32;
const IP_TEXT = /^[0-9A-Fa-f.:]+$/;

/** Huella en pares hexadecimales separados por «:», en mayúsculas, como la muestran los equipos. */
export function formatFingerprint(sha256) {
  return (sha256 ?? '').toUpperCase().match(/.{2}/g)?.join(':') ?? '';
}

/** Puerto escrito por el usuario: vacío = el de omisión (null); si no, un entero de 1 a 65535. */
export function parsePort(text) {
  const t = String(text ?? '').trim();
  if (t === '') return { port: null };
  if (!/^\d{1,5}$/.test(t) || Number(t) < 1 || Number(t) > 65535) return { error: 'El puerto es un número de 1 a 65535.' };
  return { port: Number(t) };
}

/** Puerto de omisión del adaptador (Junos 3443, FortiOS 443). */
export const defaultPortOf = (adapter) => API_DEFAULT_PORT[adapter] ?? DEFAULT_PORT;
const VDOM = /^[A-Za-z0-9_-]{1,31}$/;

/** VDOM escrito por el usuario: vacío = `root` (null); si no, letras, dígitos, «_» y «-», hasta 31. */
export function parseVdom(text) {
  const t = String(text ?? '').trim();
  if (t === '') return { vdom: null };
  return VDOM.test(t) ? { vdom: t } : { error: 'El VDOM tiene letras, dígitos, «_» o «-», hasta 31.' };
}

/** Texto de una credencial guardada (sin secretos: la interfaz nunca los recibe). */
export function apiCredentialText(c) {
  const parts = [labelOf(API_ADAPTER, c.adapter), c.kind === 'basic' ? `usuario ${c.user}` : 'token', `puerto ${c.port ?? defaultPortOf(c.adapter)}`];
  if (c.adapter === 'fortinet') parts.push(`VDOM ${c.vdom ?? 'root'}`);
  return parts.join(' · ');
}

/** Puerto con que se consulta un equipo con una credencial: el de la credencial o el del adaptador. */
export const credentialPort = (c) => c.port ?? defaultPortOf(c.adapter);

/** Si hay una huella aceptada para esa IP y el puerto de la credencial (sin huella no se envía nada). */
export const hasPin = (pins, ip, c) => pins.some((p) => p.ip === ip && p.port === credentialPort(c));

/** Resumen del estado de las rutas de un equipo: «8 leídas, 1 no soportada…». */
export function routeSummary(routeStatus) {
  const counts = {};
  for (const r of Object.values(routeStatus ?? {})) counts[r.status] = (counts[r.status] ?? 0) + 1;
  return Object.entries(counts).map(([k, n]) => `${n} ${labelOf(API_ROUTE_STATUS, k).toLowerCase()}`).join(', ') || '—';
}

/**
 * @param {{ signal: AbortSignal, initialRunning?: object|null, onBusyChange?: (busy: boolean) => void, onFinished?: () => void }} ctx
 * @returns {{ node: HTMLElement, load: (networkId: number|null) => Promise<void> }}
 */
export function createApiPanel({ signal, initialRunning = null, onBusyChange = () => {}, onFinished = () => {} }) {
  let networkId = null;
  let jobId = initialRunning?.kind === 'api' ? initialRunning.jobId : null;
  let chosen = []; // destinos de la consulta: { ip, credentialId }
  let credentials = [];
  let pins = [];
  let storage = { available: false, reason: null };
  let probed = null; // última lectura de un certificado

  /* ---------- Credenciales ---------- */
  const storageSlot = el('div');
  const credList = el('div', { id: 'topo-api-creds' });
  const credMsg = el('div', { role: 'alert' });
  const newCredBtn = el('button', { type: 'button', class: 'btn', id: 'topo-api-new-cred', text: 'Nueva credencial de API' });
  const cName = field('topo-api-c-name', 'Nombre', { maxLength: 80, required: true, placeholder: 'p. ej. Firewall de la sede' });
  const cAdapter = selectField('topo-api-c-adapter', 'Equipo', Object.entries(API_ADAPTER));
  const cKind = selectField('topo-api-c-kind', 'Autenticación', Object.entries(API_AUTH_KIND));
  const cUser = field('topo-api-c-user', 'Usuario', { maxLength: 64 });
  const cSecret = field('topo-api-c-secret', 'Token', { type: 'password', maxLength: 512 });
  const cPort = field('topo-api-c-port', 'Puerto (opcional)', { maxLength: 5, inputMode: 'numeric', placeholder: String(DEFAULT_PORT), hint: `Vacío: ${DEFAULT_PORT}.` });
  const cVdom = field('topo-api-c-vdom', 'VDOM (opcional)', { maxLength: 31, placeholder: 'root', hint: 'Vacío: root. Solo FortiGate.' });
  const cChangeSecret = check('topo-api-c-change', 'Cambiar el equipo, la autenticación o el secreto (se escribe completo de nuevo)', false);
  const cSave = el('button', { type: 'button', class: 'btn btn-primary', text: 'Guardar credencial' });
  const cCancel = el('button', { type: 'button', class: 'btn', text: 'Cancelar' });
  const cTitle = el('h4', { id: 'topo-api-c-title' });
  const cFormMsg = el('div', { role: 'alert' });
  const cDefSlot = el('div', { class: 'stack' }, el('div', { class: 'form-row' }, cAdapter.node, cKind.node), el('div', { class: 'form-row' }, cUser.node, cSecret.node));
  const credForm = el(
    'div',
    { class: 'stack', id: 'topo-api-cred-form', role: 'group', 'aria-labelledby': 'topo-api-c-title', hidden: true },
    cTitle,
    el('div', { class: 'form-row' }, cName.node, cPort.node, cVdom.node),
    cChangeSecret.node,
    cDefSlot,
    el('p', { class: 'field-hint', text: 'Use un usuario o un perfil de API de solo lectura, limitado a la dirección de este equipo. El secreto se cifra con el almacén seguro del sistema y no se vuelve a mostrar.' }),
    el('div', { class: 'form-actions' }, cSave, cCancel),
    cFormMsg,
  );
  let editing = null;
  const syncKind = () => {
    const basic = cKind.control.value === 'basic';
    cUser.node.hidden = !basic;
    cSecret.node.querySelector('label').textContent = basic ? 'Contraseña' : 'Token';
  };
  cKind.control.addEventListener('change', syncKind);
  /** El equipo que queda: el elegido si se escribe la definición; si no, el de la credencial que se cambia. */
  const effectiveAdapter = () => (!editing || cChangeSecret.control.checked ? cAdapter.control.value : editing.adapter);
  const syncAdapter = () => {
    const adapter = effectiveAdapter();
    const p = String(defaultPortOf(adapter));
    cPort.control.placeholder = p;
    cPort.hint.textContent = `Vacío: ${p}.`;
    cVdom.node.hidden = adapter !== 'fortinet';
  };
  cAdapter.control.addEventListener('change', syncAdapter);
  cChangeSecret.control.addEventListener('change', () => {
    cDefSlot.hidden = !cChangeSecret.control.checked;
    syncAdapter();
  });
  syncKind();

  const clearSecret = () => {
    cSecret.control.value = '';
    setError(cSecret, null);
  };
  const openCredForm = (c = null) => {
    editing = c;
    cTitle.textContent = c ? `Cambiar «${c.name}»` : 'Nueva credencial de API';
    cName.control.value = c?.name ?? '';
    cPort.control.value = c?.port ? String(c.port) : '';
    cVdom.control.value = c?.vdom ?? '';
    cAdapter.control.value = c?.adapter ?? 'juniper';
    cKind.control.value = c?.kind ?? 'token';
    cUser.control.value = c?.user ?? '';
    for (const f of [cName, cPort, cVdom, cUser]) setError(f, null);
    clearSecret();
    syncKind();
    cChangeSecret.node.hidden = !c;
    cChangeSecret.control.checked = false;
    cDefSlot.hidden = Boolean(c);
    syncAdapter();
    cFormMsg.replaceChildren();
    credForm.hidden = false;
    cName.control.focus();
  };
  const closeCredForm = () => {
    clearSecret();
    credForm.hidden = true;
    editing = null;
    newCredBtn.focus();
  };
  newCredBtn.addEventListener('click', () => openCredForm(null));
  cCancel.addEventListener('click', closeCredForm);
  cSave.addEventListener('click', async () => {
    cFormMsg.replaceChildren();
    const name = cName.control.value.trim();
    setError(cName, name ? null : 'Indique el nombre.');
    const p = parsePort(cPort.control.value);
    setError(cPort, p.error ?? null);
    const fortinet = effectiveAdapter() === 'fortinet';
    const v = fortinet ? parseVdom(cVdom.control.value) : { vdom: null };
    setError(cVdom, v.error ?? null);
    let credential = null;
    let ok = Boolean(name) && !p.error && !v.error;
    if (!editing || cChangeSecret.control.checked) {
      const kind = cKind.control.value;
      const user = cUser.control.value.trim();
      const secret = cSecret.control.value;
      const userOk = kind !== 'basic' || (user.length > 0 && printable(user) && !user.includes(':'));
      const secretOk = secret.length > 0 && printable(secret);
      setError(cUser, userOk ? null : 'Indique el usuario (sin «:» ni acentos).');
      setError(cSecret, secretOk ? null : kind === 'basic' ? 'Indique la contraseña (caracteres imprimibles, sin acentos).' : 'Indique el token (caracteres imprimibles).');
      ok = ok && userOk && secretOk;
      credential = { adapter: cAdapter.control.value, kind, ...(kind === 'basic' ? { user } : {}), secret };
    }
    if (!ok) return;
    try {
      if (editing) await api.intel.updateApiCredential({ id: editing.id, name, port: p.port, ...(fortinet ? { vdom: v.vdom } : {}), ...(credential ? { credential } : {}) });
      else await api.intel.createApiCredential({ networkId, name, port: p.port, ...(fortinet ? { vdom: v.vdom } : {}), credential });
      closeCredForm();
      await loadAll();
      credMsg.replaceChildren(infoAlert('Credencial guardada', el('p', { text: `«${name}» quedó guardada con el secreto cifrado.` })));
    } catch (err) {
      cFormMsg.replaceChildren(errorState(err, { title: 'No se pudo guardar la credencial' }));
    }
  });

  function paintCredentials() {
    storageSlot.replaceChildren(
      storage.available
        ? el('p', { class: 'field-hint', text: 'Los secretos se guardan cifrados con el almacén seguro del sistema; la interfaz nunca los vuelve a recibir.' })
        : infoAlert('Las credenciales de API no se pueden guardar', el('p', { text: storage.reason === 'basic_text' ? 'Este sistema no tiene un llavero que proteja los secretos (modo «basic_text»): para no guardarlos en texto claro, V-RAPTOR no los guarda.' : 'No hay un almacén seguro disponible para cifrar los secretos.' })),
    );
    newCredBtn.disabled = !storage.available || !networkId;
    if (!credentials.length) return credList.replaceChildren(el('p', { class: 'field-hint', text: networkId ? 'Esta red no tiene credenciales de API.' : 'Elija una red.' }));
    credList.replaceChildren(
      el(
        'ul',
        { class: 'scope-list' },
        credentials.map((c) => {
          const change = el('button', { type: 'button', class: 'btn', text: 'Cambiar', 'aria-label': `Cambiar la credencial de API ${c.name}` });
          const del = el('button', { type: 'button', class: 'btn btn-danger', text: 'Eliminar', 'aria-label': `Eliminar la credencial de API ${c.name}` });
          change.addEventListener('click', () => openCredForm(c));
          del.addEventListener('click', () => {
            const yes = el('button', { type: 'button', class: 'btn btn-danger', text: 'Eliminar' });
            const no = el('button', { type: 'button', class: 'btn', text: 'Cancelar', onClick: () => credMsg.replaceChildren() });
            yes.addEventListener('click', async () => {
              try {
                await api.intel.deleteApiCredential(c.id);
                credMsg.replaceChildren(infoAlert('Credencial eliminada', el('p', { text: `Se eliminó «${c.name}».` })));
                await loadAll();
              } catch (err) {
                credMsg.replaceChildren(errorState(err, { title: 'No se pudo eliminar la credencial' }));
              }
            });
            credMsg.replaceChildren(el('div', { class: 'alert alert-error', role: 'alertdialog', 'aria-label': 'Confirmar eliminación' }, el('div', { class: 'alert-body' }, el('strong', { text: `¿Eliminar la credencial de API «${c.name}»?` }), el('div', { class: 'alert-actions' }, yes, no))));
            no.focus();
          });
          return el('li', { dataset: { credentialId: String(c.id) } }, el('strong', { text: c.name }), ` · ${apiCredentialText(c)} `, change, ' ', del);
        }),
      ),
    );
  }

  /* ---------- Huella del certificado ---------- */
  const pIp = field('topo-api-ip', 'Dirección IP del equipo', { maxLength: 45, placeholder: '192.168.1.1' });
  const pPort = field('topo-api-port', 'Puerto', { maxLength: 5, inputMode: 'numeric', placeholder: String(DEFAULT_PORT), hint: `Vacío: ${DEFAULT_PORT}.` });
  const probeBtn = el('button', { type: 'button', class: 'btn', id: 'topo-api-probe', text: 'Leer huella' });
  const certSlot = el('div', { id: 'topo-api-cert', 'aria-live': 'polite' });
  const pinMsg = el('div', { role: 'alert' });
  const pinsSlot = el('div', { id: 'topo-api-pins' });

  probeBtn.addEventListener('click', async () => {
    pinMsg.replaceChildren();
    const ip = pIp.control.value.trim();
    setError(pIp, /^[0-9A-Fa-f.:]+$/.test(ip) ? null : 'Indique una dirección IP.');
    const p = parsePort(pPort.control.value);
    setError(pPort, p.error ?? null);
    if (!/^[0-9A-Fa-f.:]+$/.test(ip) || p.error || !networkId) return;
    probeBtn.disabled = true;
    certSlot.replaceChildren(el('p', { class: 'field-hint', text: 'Leyendo el certificado (solo el saludo TLS, sin enviar ninguna consulta ni credencial)…' }));
    try {
      probed = await api.intel.probeCertificate({ networkId, ip, port: p.port ?? DEFAULT_PORT });
      paintCertificate();
    } catch (err) {
      probed = null;
      certSlot.replaceChildren(errorState(err, { title: 'No se pudo leer el certificado' }));
    } finally {
      probeBtn.disabled = false;
    }
  });

  function paintCertificate() {
    if (!probed) return certSlot.replaceChildren();
    const c = probed.certificate;
    const confirm = check('topo-api-confirm', 'Comparé esta huella con la que muestra el equipo (en su consola o su interfaz web) y es la misma.', false);
    const note = field('topo-api-note', 'Nota (opcional)', { maxLength: 500, placeholder: 'p. ej. comparada en la consola del equipo' });
    const acceptBtn = el('button', { type: 'button', class: 'btn btn-primary', id: 'topo-api-accept', text: probed.status === 'changed' ? 'Aceptar la huella nueva' : 'Aceptar huella', disabled: true });
    confirm.control.addEventListener('change', () => (acceptBtn.disabled = !confirm.control.checked));
    acceptBtn.addEventListener('click', async () => {
      acceptBtn.disabled = true;
      try {
        const r = await api.intel.acceptTlsPin({ networkId, ip: probed.ip, port: probed.port, sha256: c.sha256, note: note.control.value.trim() || null });
        const what = r.change === 'changed' ? 'reemplazó a la anterior' : r.change === 'unchanged' ? 'ya estaba aceptada' : 'quedó aceptada';
        pinMsg.replaceChildren(infoAlert('Huella aceptada', el('p', { text: `La huella de ${probed.ip}:${probed.port} ${what}.` })));
        probed = null;
        certSlot.replaceChildren();
        await loadPins();
      } catch (err) {
        pinMsg.replaceChildren(errorState(err, { title: 'No se pudo aceptar la huella' }));
        acceptBtn.disabled = !confirm.control.checked;
      }
    });
    const tone = probed.status === 'same' ? 'ok' : probed.status === 'changed' ? 'warn' : 'info';
    certSlot.replaceChildren(
      el(
        'div',
        { class: 'stack', dataset: { sha256: c.sha256, status: probed.status } },
        probed.status === 'changed'
          ? infoAlert('El certificado no es el que se aceptó', el('p', { text: `La huella aceptada el ${formatDateTime(probed.pinned.acceptedAt)} era otra. Puede ser una renovación del certificado o alguien en el medio: verifíquelo en el equipo antes de aceptar la nueva.` }))
          : null,
        el(
          'dl',
          { class: 'kv' },
          el('dt', { text: 'Equipo' }),
          el('dd', { text: `${probed.ip}:${probed.port}` }),
          el('dt', { text: 'Huella SHA-256' }),
          el('dd', {}, el('code', { class: 'fingerprint', text: formatFingerprint(c.sha256) })),
          el('dt', { text: 'Sujeto' }),
          el('dd', { text: c.subject || '—' }),
          el('dt', { text: 'Emisor' }),
          el('dd', { text: `${c.issuer || '—'}${c.selfSigned ? ' (autofirmado)' : ''}` }),
          el('dt', { text: 'Válido' }),
          el('dd', { text: `del ${formatDateTime(c.validFrom)} al ${formatDateTime(c.validTo)}` }),
          el('dt', { text: 'Estado' }),
          el('dd', {}, toneBadge(labelOf(TLS_PIN_STATUS, probed.status), tone)),
        ),
        probed.status === 'same' ? null : el('div', { class: 'stack' }, confirm.node, note.node, el('div', { class: 'form-actions' }, acceptBtn)),
      ),
    );
  }

  function paintPins() {
    if (!pins.length) return pinsSlot.replaceChildren(el('p', { class: 'field-hint', text: networkId ? 'Esta red no tiene huellas aceptadas.' : 'Elija una red.' }));
    pinsSlot.replaceChildren(
      el(
        'div',
        { class: 'table-wrap' },
        el(
        'table',
        { class: 'data-table' },
        el('caption', { class: 'visually-hidden', text: 'Huellas aceptadas' }),
        el('thead', {}, el('tr', {}, ['Equipo', 'Huella SHA-256', 'Aceptada', 'Nota'].map((h) => el('th', { scope: 'col', text: h })))),
        el(
          'tbody',
          {},
          pins.map((p) => el('tr', { dataset: { ip: p.ip, port: String(p.port) } }, el('td', { text: `${p.ip}:${p.port}` }), el('td', {}, el('code', { class: 'fingerprint', text: formatFingerprint(p.sha256) })), el('td', { text: formatDateTime(p.acceptedAt) }), el('td', { text: p.note ?? '' }))),
        ),
      ),
      ),
    );
  }

  async function loadPins() {
    if (!networkId) {
      pins = [];
      return paintPins();
    }
    try {
      const id = networkId;
      const list = await api.intel.listTlsPins(id);
      if (signal.aborted || id !== networkId) return;
      pins = list;
      paintPins();
      paintQuery();
    } catch (err) {
      pinsSlot.replaceChildren(errorState(err, { title: 'No se pudieron leer las huellas' }));
    }
  }

  async function loadAll() {
    if (!networkId) {
      credentials = [];
      paintCredentials();
      return loadPins();
    }
    try {
      const id = networkId;
      const [st, list] = await Promise.all([api.intel.getApiStorage(), api.intel.listApiCredentials(id)]);
      if (signal.aborted || id !== networkId) return;
      storage = st;
      credentials = list;
      paintCredentials();
    } catch (err) {
      credList.replaceChildren(errorState(err, { title: 'No se pudieron leer las credenciales de API' }));
    }
    await loadPins();
    paintQuery();
  }

  /* ---------- Consulta por API (15.9.3.2) ---------- */
  const qIp = field('topo-api-q-ip', 'Dirección IP del equipo', { maxLength: 45, placeholder: '192.168.1.1' });
  const qCred = selectField('topo-api-q-cred', 'Credencial', []);
  const qAdd = el('button', { type: 'button', class: 'btn', id: 'topo-api-q-add', text: 'Agregar equipo' });
  const qSuggest = el('button', { type: 'button', class: 'btn', id: 'topo-api-q-suggest', text: 'Agregar los equipos con huella aceptada' });
  const qList = el('div', { id: 'topo-api-q-targets' });
  const authBy = field('topo-api-auth-by', 'Autorizado por', { maxLength: 120, required: true, placeholder: 'Nombre y cargo de quien autorizó' });
  const authNote = field('topo-api-auth-note', 'Referencia (opcional)', { maxLength: 500 });
  const authOk = check('topo-api-auth-ok', 'Confirmo que tengo autorización para consultar estos equipos por su API, solo con lecturas.', false);
  const startBtn = el('button', { type: 'button', class: 'btn btn-primary', id: 'topo-api-start', text: 'Iniciar consulta por API' });
  const cancelBtn = el('button', { type: 'button', class: 'btn', id: 'topo-api-cancel', text: 'Cancelar', hidden: true });
  const stage = el('p', { class: 'field-hint', 'aria-live': 'polite' });
  const bar = el('progress', { max: '100', value: '0', 'aria-label': 'Progreso de la consulta por API' });
  const live = el('div', { class: 'stack', hidden: true }, stage, bar);
  const runMsg = el('div', { role: 'alert' });
  const runsSlot = el('div', { id: 'topo-api-runs' });
  const credById = (id) => credentials.find((c) => c.id === id) ?? null;

  function paintQuery() {
    const keep = qCred.control.value;
    qCred.control.replaceChildren(...credentials.map((c) => el('option', { value: String(c.id), selected: String(c.id) === keep, text: `${c.name} (${labelOf(API_ADAPTER, c.adapter)})` })));
    // Las credenciales borradas salen de la lista.
    chosen = chosen.filter((t) => credById(t.credentialId));
    const busy = Boolean(jobId);
    qAdd.disabled = busy || !credentials.length || !networkId;
    qSuggest.disabled = busy || !credentials.length || !pins.length;
    if (!chosen.length) {
      qList.replaceChildren(el('p', { class: 'field-hint', text: credentials.length ? 'Agregue los equipos a consultar: la dirección IP y la credencial de cada uno.' : 'Primero cargue una credencial de API.' }));
      return;
    }
    qList.replaceChildren(
      el(
        'ul',
        { class: 'scope-list' },
        chosen.map((t) => {
          const c = credById(t.credentialId);
          const pinned = hasPin(pins, t.ip, c);
          const remove = el('button', { type: 'button', class: 'btn', text: 'Quitar', disabled: busy, 'aria-label': `Quitar ${t.ip} de la consulta` });
          remove.addEventListener('click', () => {
            chosen = chosen.filter((x) => x !== t);
            paintQuery();
            qIp.control.focus();
          });
          return el(
            'li',
            { dataset: { ip: t.ip, pinned: String(pinned) } },
            el('span', { class: 'mono', text: `${t.ip}:${credentialPort(c)}` }),
            ` · ${c.name} (${labelOf(API_ADAPTER, c.adapter)}${c.adapter === 'fortinet' ? `, VDOM ${c.vdom ?? 'root'}` : ''}) `,
            pinned ? toneBadge('Huella aceptada', 'ok') : toneBadge('Sin huella aceptada: no se le enviará nada', 'warn'),
            ' ',
            remove,
          );
        }),
      ),
    );
  }

  qAdd.addEventListener('click', () => {
    runMsg.replaceChildren();
    const ip = qIp.control.value.trim();
    const credentialId = Number(qCred.control.value);
    let error = IP_TEXT.test(ip) ? null : 'Indique una dirección IP.';
    if (!error && chosen.some((t) => t.ip === ip)) error = 'Ese equipo ya está en la consulta.';
    if (!error && chosen.length >= MAX_API_TARGETS) error = `Como máximo ${MAX_API_TARGETS} equipos por consulta.`;
    setError(qIp, error);
    if (error || !credById(credentialId)) return;
    chosen.push({ ip, credentialId });
    qIp.control.value = '';
    paintQuery();
    qIp.control.focus();
  });
  qSuggest.addEventListener('click', () => {
    let added = 0;
    for (const p of pins) {
      if (chosen.length >= MAX_API_TARGETS || chosen.some((t) => t.ip === p.ip)) continue;
      const match = credentials.filter((c) => credentialPort(c) === p.port);
      // Solo si una sola credencial corresponde al puerto: si hay varias, la elige el usuario.
      if (match.length !== 1) continue;
      chosen.push({ ip: p.ip, credentialId: match[0].id });
      added++;
    }
    runMsg.replaceChildren(added ? '' : infoAlert('Sin equipos nuevos', el('p', { text: 'No hay huellas aceptadas que correspondan a una sola credencial y que no estén ya en la consulta. Agregue los equipos a mano.' })));
    paintQuery();
  });

  const setRunning = (on, { notify = true } = {}) => {
    startBtn.hidden = on;
    cancelBtn.hidden = !on;
    live.hidden = !on;
    for (const c of [qIp.control, qCred.control, authBy.control, authNote.control, authOk.control]) c.disabled = on;
    paintQuery();
    if (notify) onBusyChange(on);
  };

  startBtn.addEventListener('click', async () => {
    runMsg.replaceChildren();
    const problems = [];
    if (!networkId) problems.push('Elija una red.');
    if (!chosen.length) problems.push('Agregue al menos un equipo.');
    const by = authBy.control.value.trim();
    setError(authBy, by ? null : 'Indique quién autorizó la consulta.');
    if (!by) problems.push('Indique quién autorizó la consulta.');
    if (!authOk.control.checked) problems.push('Confirme que tiene autorización.');
    if (problems.length) return runMsg.replaceChildren(errorState({ message: problems.join(' ') }, { title: 'Faltan datos para iniciar' }));
    try {
      stage.textContent = 'Iniciando…';
      bar.value = '0';
      const started = await api.topo.startApi({ networkId, targets: chosen.map((t) => ({ ip: t.ip, credentialId: t.credentialId })), authorization: { by, note: authNote.control.value.trim() || null, confirmed: true } });
      jobId = started.jobId;
      setRunning(true);
      cancelBtn.focus();
    } catch (err) {
      runMsg.replaceChildren(errorState(err, { title: 'No se pudo iniciar la consulta por API' }));
    }
  });
  cancelBtn.addEventListener('click', () => jobId && api.topo.cancel(jobId));

  const unsubscribe = api.topo.onEvent((e) => {
    if (signal.aborted || e.kind !== 'api' || (jobId && e.jobId !== jobId)) return;
    if (e.type === 'progress') {
      const d = e.data;
      const route = d.step === 'route' ? ` · ${d.path} (${d.done} de ${d.total})` : '';
      stage.textContent = `Equipo ${d.index + 1} de ${d.total} (${d.ip}) · ${API_STEP[d.step] ?? d.step}${route}`;
      bar.value = d.total ? String(Math.round((d.index / d.total) * 100)) : '0';
    } else if (e.type === 'finished') {
      jobId = null;
      setRunning(false);
      const list = el('ul', { class: 'scope-list' }, (e.targets ?? []).map((t) => el('li', {}, el('span', { class: 'mono', text: t.ip }), ' ', toneBadge(labelOf(SNMP_STATUS, t.status), toneOf(SNMP_STATUS, t.status)), t.reason ? ` ${labelOf(API_REASON, t.reason)}` : '')));
      runMsg.replaceChildren(
        e.error && e.status !== 'cancelled'
          ? errorState(e.error, { title: 'La consulta por API terminó con error' })
          : infoAlert(`Consulta por API ${labelOf(TEST_STATUS, e.status).toLowerCase()}`, el('p', { text: 'Lo leído ya se ve en el inventario, el mapa y la seguridad.' }), list),
      );
      if (networkId === e.networkId) {
        loadRuns();
        onFinished();
      }
      startBtn.focus();
    }
  });
  signal.addEventListener('abort', unsubscribe);

  /* ---------- Consultas anteriores ---------- */
  function routesDetails(t) {
    const entries = Object.entries(t.routeStatus ?? {});
    if (!entries.length) return null;
    return el(
      'details',
      {},
      el('summary', { text: routeSummary(t.routeStatus) }),
      el(
        'ul',
        { class: 'scope-list' },
        entries.map(([path, r]) => el('li', { dataset: { path, status: r.status } }, el('code', { text: path }), ' ', toneBadge(labelOf(API_ROUTE_STATUS, r.status), toneOf(API_ROUTE_STATUS, r.status)), r.reason ? ` ${labelOf(API_REASON, r.reason)}${r.httpStatus ? ` (HTTP ${r.httpStatus})` : ''}` : '')),
      ),
    );
  }
  function runTable(run) {
    return el(
      'div',
      { class: 'table-wrap' },
      el(
        'table',
        { class: 'data-table', dataset: { runId: String(run.id) } },
        el('caption', { class: 'visually-hidden', text: `Equipos de la consulta por API del ${formatDateTime(run.startedAt)}` }),
        el('thead', {}, el('tr', {}, ['Equipo', 'Credencial', 'Resultado', 'Versión', 'Rutas', 'Pedidos'].map((h) => el('th', { scope: 'col', text: h })))),
        el(
          'tbody',
          {},
          (run.details.targets ?? []).map((t) =>
            el(
              'tr',
              {},
              el('th', { scope: 'row', class: 'wrap' }, el('span', { class: 'mono', text: `${t.ip}:${t.port}` }), t.system?.name ? el('div', { text: t.system.name }) : null, t.system?.model ? el('div', { class: 'field-hint', text: t.system.model }) : null, t.adapter ? el('div', { class: 'field-hint', dataset: { adapter: t.adapter.id }, text: `Adaptador: ${t.adapter.name}` }) : null),
              el('td', { class: 'wrap' }, t.credential?.name ?? '—', t.credential?.vdom ? el('div', { class: 'field-hint', text: `VDOM ${t.credential.vdom}` }) : null),
              el('td', { class: 'wrap' }, toneBadge(labelOf(SNMP_STATUS, t.status), toneOf(SNMP_STATUS, t.status)), t.reason ? el('div', { class: 'field-hint', text: labelOf(API_REASON, t.reason) }) : null),
              el('td', { text: t.version ?? '—' }),
              el('td', { class: 'wrap' }, routesDetails(t) ?? '—'),
              el('td', { text: `${t.requests ?? 0} pedidos · ${Math.round((t.bytes ?? 0) / 1024)} KB · ${formatMs(t.durationMs ?? 0)} ms` }),
            ),
          ),
        ),
      ),
    );
  }
  async function loadRuns() {
    if (!networkId) return runsSlot.replaceChildren();
    try {
      const id = networkId;
      const runs = await api.topo.listApiRuns(id);
      if (signal.aborted || id !== networkId) return;
      runsSlot.replaceChildren(
        el('h3', { text: `Consultas anteriores (${runs.length})` }),
        runs.length
          ? el('div', { class: 'stack' }, runs.slice(0, 10).map((r, i) => el('details', { open: i === 0, dataset: { runId: String(r.id) } }, el('summary', { text: `${formatDateTime(r.startedAt)} · ${labelOf(TEST_STATUS, r.status)} · ${r.scope.length} equipo(s) · autorizó: ${r.authorizedBy}` }), runTable(r))))
          : el('p', { text: 'Todavía no se consultó ningún equipo de esta red por API.' }),
      );
    } catch (err) {
      runsSlot.replaceChildren(errorState(err, { title: 'No se pudieron leer las consultas por API' }));
    }
  }

  const node = el(
    'section',
    { class: 'panel', id: 'topo-api', 'aria-labelledby': 'topo-api-title' },
    el(
      'div',
      { class: 'panel-header' },
      el('h2', { id: 'topo-api-title', text: 'API de los equipos (solo lectura)' }),
      el('p', { text: 'Lectura de firewalls y routers Juniper y Fortinet por su API REST, solo con consultas de lectura (GET): identificación, interfaces con su zona, vecinos LLDP, rutas, ARP, zonas y políticas. No se cambia ninguna configuración. Antes de consultar un equipo hay que cargar su credencial y aceptar la huella de su certificado.' }),
    ),
    el('h3', { text: 'Credenciales de API de esta red' }),
    storageSlot,
    credList,
    el('div', { class: 'form-actions' }, newCredBtn),
    credMsg,
    credForm,
    el('h3', { text: 'Certificado del equipo' }),
    el('p', { class: 'field-hint', text: 'La mayoría de los equipos usa un certificado propio. V-RAPTOR solo se conecta a un equipo cuyo certificado tiene exactamente la huella que usted aceptó; si cambia, no envía nada.' }),
    el('div', { class: 'form-row' }, pIp.node, pPort.node),
    el('div', { class: 'form-actions' }, probeBtn),
    certSlot,
    pinMsg,
    el('h4', { text: 'Huellas aceptadas' }),
    pinsSlot,
    el('h3', { text: 'Consulta por API' }),
    el('p', { class: 'field-hint', text: `Hasta ${MAX_API_TARGETS} equipos, de a uno y con pausas. Un equipo sin huella aceptada para la IP y el puerto de su credencial no se consulta: no se le envía nada.` }),
    el('div', { class: 'form-row' }, qIp.node, qCred.node),
    el('div', { class: 'form-actions form-actions-wrap' }, qAdd, qSuggest),
    qList,
    el('h4', { text: 'Autorización' }),
    el('p', { class: 'field-hint', text: 'La consulta queda registrada con quién la autorizó, los equipos y la credencial usada (sin el secreto).' }),
    el('div', { class: 'form-row' }, authBy.node, authNote.node),
    authOk.node,
    el('div', { class: 'form-actions' }, startBtn, cancelBtn),
    live,
    runMsg,
    runsSlot,
  );

  async function load(id) {
    if (id !== networkId) {
      networkId = id;
      credMsg.replaceChildren();
      pinMsg.replaceChildren();
      probed = null;
      certSlot.replaceChildren();
      if (!credForm.hidden) closeCredForm();
      chosen = [];
      runMsg.replaceChildren();
    }
    probeBtn.disabled = !networkId;
    startBtn.disabled = !networkId;
    await Promise.all([loadAll(), loadRuns()]);
  }

  if (jobId) setRunning(true, { notify: false });
  return { node, load };
}
