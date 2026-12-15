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
 * - Todavía no se consulta ningún equipo por API: las consultas llegan con los adaptadores (15.9).
 */
import { api } from '../api.js';
import { el } from '../dom.js';
import { errorState, infoAlert } from '../components/states.js';
import { toneBadge } from '../components/metric-card.js';
import { formatDateTime } from '../lib/format.js';
import { API_ADAPTER, API_AUTH_KIND, API_DEFAULT_PORT, TLS_PIN_STATUS, labelOf } from '../lib/labels.js';
import { check, field, selectField, setError } from './topology-forms.js';

const printable = (s) => /^[\x20-\x7e]+$/.test(s);
const DEFAULT_PORT = 443;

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

/**
 * @param {{ signal: AbortSignal }} ctx
 * @returns {{ node: HTMLElement, load: (networkId: number|null) => Promise<void> }}
 */
export function createApiPanel({ signal }) {
  let networkId = null;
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
  }

  const node = el(
    'section',
    { class: 'panel', id: 'topo-api', 'aria-labelledby': 'topo-api-title' },
    el(
      'div',
      { class: 'panel-header' },
      el('h2', { id: 'topo-api-title', text: 'API de los equipos (solo lectura)' }),
      el('p', { text: 'Credenciales y certificados para leer firewalls y routers Juniper y Fortinet por su API REST, solo con consultas de lectura. Todavía no se consulta ningún equipo por API: aquí se preparan las credenciales y se aceptan las huellas.' }),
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
  );

  async function load(id) {
    if (id !== networkId) {
      networkId = id;
      credMsg.replaceChildren();
      pinMsg.replaceChildren();
      probed = null;
      certSlot.replaceChildren();
      if (!credForm.hidden) closeCredForm();
    }
    probeBtn.disabled = !networkId;
    await loadAll();
  }

  return { node, load };
}
