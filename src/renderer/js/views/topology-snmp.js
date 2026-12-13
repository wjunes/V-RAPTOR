/**
 * Panel SNMP de la pestaña Relevamiento (fase 12, bloque 11.5, §7 de la especificación).
 *
 * - Credenciales de la red: crear, cambiar y borrar. El secreto se escribe en la interfaz, viaja
 *   una sola vez al proceso principal (que lo cifra con safeStorage) y nunca vuelve. Sin almacén
 *   seguro no se guardan: se puede usar una credencial sin guardar, que vive solo en memoria
 *   durante la consulta.
 * - Consulta de solo lectura: destinos (sugeridos del inventario o escritos), autorización
 *   registrada, progreso por equipo y cancelación. No se modifica ningún equipo.
 * - Consultas anteriores, con el estado de cada equipo y de cada tabla.
 */
import { api } from '../api.js';
import { el } from '../dom.js';
import { errorState, infoAlert } from '../components/states.js';
import { toneBadge } from '../components/metric-card.js';
import { formatDateTime, formatMs } from '../lib/format.js';
import { SNMP_AUTH, SNMP_LEVEL, SNMP_PRIV, SNMP_REASON, SNMP_STATUS, SNMP_STEP, SNMP_VERSION, TEST_STATUS, labelOf, toneOf } from '../lib/labels.js';
import { check, field, selectField, setError } from './topology-forms.js';

const MAX_TARGETS = 32;
const INFRA = new Set(['router', 'switch', 'firewall', 'access-point']);
const printable = (s) => /^[\x20-\x7e]+$/.test(s);

/** Destinos escritos por el usuario: una IP por línea (se ignora lo que sigue a «#»). */
export function parseSnmpTargets(text) {
  const ips = [];
  const errors = [];
  for (const [n, raw] of text.split('\n').entries()) {
    const ip = raw.split('#')[0].trim();
    if (!ip) continue;
    if (!/^[0-9A-Fa-f.:]+$/.test(ip)) errors.push(`Línea ${n + 1}: «${ip}» no es una dirección IP.`);
    else if (!ips.includes(ip)) ips.push(ip);
  }
  if (ips.length > MAX_TARGETS) errors.push(`Como máximo ${MAX_TARGETS} destinos por consulta (hay ${ips.length}).`);
  return { ips, errors };
}

/** Texto de una credencial guardada (sin secretos: la interfaz nunca los recibe). */
export function credentialText(c) {
  if (c.version === '2c') return 'SNMPv2c (comunidad)';
  const parts = [`SNMPv3, usuario ${c.user}`, labelOf(SNMP_LEVEL, c.level).toLowerCase()];
  if (c.authProtocol) parts.push(labelOf(SNMP_AUTH, c.authProtocol));
  if (c.privProtocol) parts.push(labelOf(SNMP_PRIV, c.privProtocol));
  return parts.join(' · ');
}

/**
 * Campos de una credencial (versión, comunidad o usuario, nivel, protocolos y claves).
 * read() devuelve { credential, errors } sin tocar el DOM fuera de los errores de cada campo.
 */
function credentialFields(prefix) {
  const version = selectField(`${prefix}-version`, 'Versión', [['3', 'SNMPv3 (recomendada)'], ['2c', 'SNMPv2c']]);
  const community = field(`${prefix}-community`, 'Comunidad', { type: 'password', maxLength: 255, hint: 'En SNMPv2c la comunidad viaja en texto claro por la red.' });
  const user = field(`${prefix}-user`, 'Usuario', { maxLength: 32 });
  const level = selectField(`${prefix}-level`, 'Seguridad', Object.entries(SNMP_LEVEL).reverse());
  const authProtocol = selectField(`${prefix}-auth`, 'Autenticación', Object.entries(SNMP_AUTH).filter(([k]) => k !== 'md5').concat([['md5', 'MD5 (antiguo)']]));
  const authKey = field(`${prefix}-auth-key`, 'Clave de autenticación', { type: 'password', maxLength: 255, hint: 'Al menos 8 caracteres.' });
  const privProtocol = selectField(`${prefix}-priv`, 'Cifrado', Object.entries(SNMP_PRIV).filter(([k]) => k !== 'des').concat([['des', 'DES (antiguo, débil)']]));
  const privKey = field(`${prefix}-priv-key`, 'Clave de cifrado', { type: 'password', maxLength: 255, hint: 'Al menos 8 caracteres.' });
  authProtocol.control.value = 'sha256';
  privProtocol.control.value = 'aes128';
  const v2 = el('div', { class: 'form-row' }, community.node);
  const v3 = el('div', { class: 'stack' }, el('div', { class: 'form-row' }, user.node, level.node), el('div', { class: 'form-row' }, authProtocol.node, authKey.node), el('div', { class: 'form-row' }, privProtocol.node, privKey.node));
  const sync = () => {
    const is3 = version.control.value === '3';
    v2.hidden = is3;
    v3.hidden = !is3;
    const auth = level.control.value !== 'noAuthNoPriv';
    const priv = level.control.value === 'authPriv';
    authProtocol.node.hidden = !auth;
    authKey.node.hidden = !auth;
    privProtocol.node.hidden = !priv;
    privKey.node.hidden = !priv;
  };
  version.control.addEventListener('change', sync);
  level.control.addEventListener('change', sync);
  sync();
  const secrets = [community, authKey, privKey];
  return {
    node: el('div', { class: 'stack' }, el('div', { class: 'form-row' }, version.node), v2, v3),
    controls: [version.control, community.control, user.control, level.control, authProtocol.control, authKey.control, privProtocol.control, privKey.control],
    read() {
      const errors = [];
      const need = (f, ok, msg) => {
        setError(f, ok ? null : msg);
        if (!ok) errors.push(msg);
      };
      for (const f of [community, user, authKey, privKey]) setError(f, null);
      if (version.control.value === '2c') {
        const c = community.control.value;
        need(community, c.length > 0 && printable(c), 'Indique la comunidad (caracteres imprimibles, sin acentos).');
        return { credential: { version: '2c', community: c }, errors };
      }
      const lv = level.control.value;
      const u = user.control.value.trim();
      need(user, u.length > 0 && printable(u), 'Indique el usuario.');
      const credential = { version: '3', user: u, level: lv };
      if (lv !== 'noAuthNoPriv') {
        const k = authKey.control.value;
        need(authKey, k.length >= 8 && printable(k), 'La clave de autenticación tiene al menos 8 caracteres imprimibles.');
        Object.assign(credential, { authProtocol: authProtocol.control.value, authKey: k });
      }
      if (lv === 'authPriv') {
        const k = privKey.control.value;
        need(privKey, k.length >= 8 && printable(k), 'La clave de cifrado tiene al menos 8 caracteres imprimibles.');
        Object.assign(credential, { privProtocol: privProtocol.control.value, privKey: k });
      }
      return { credential, errors };
    },
    /** Borra los secretos escritos (después de usarlos o al cancelar). */
    clearSecrets() {
      for (const f of secrets) {
        f.control.value = '';
        setError(f, null);
      }
    },
    set(c) {
      version.control.value = c?.version ?? '3';
      user.control.value = c?.user ?? '';
      level.control.value = c?.level ?? 'authPriv';
      if (c?.authProtocol) authProtocol.control.value = c.authProtocol;
      if (c?.privProtocol) privProtocol.control.value = c.privProtocol;
      sync();
    },
  };
}

/**
 * @param {{ signal: AbortSignal, initialRunning?: object|null, onBusyChange?: (busy: boolean) => void, onFinished?: () => void }} ctx
 * @returns {{ node: HTMLElement, load: (networkId: number|null, devices?: object[]) => Promise<void> }}
 */
export function createSnmpPanel({ signal, initialRunning = null, onBusyChange = () => {}, onFinished = () => {} }) {
  let networkId = null;
  let devices = [];
  let credentials = [];
  let storage = { available: false, reason: null };
  let jobId = initialRunning?.kind === 'snmp' ? initialRunning.jobId : null;

  /* ---------- Credenciales ---------- */
  const storageSlot = el('div');
  const credList = el('div', { id: 'topo-snmp-creds' });
  const credMsg = el('div', { role: 'alert' });
  const newCredBtn = el('button', { type: 'button', class: 'btn', id: 'topo-snmp-new-cred', text: 'Nueva credencial' });
  const cName = field('topo-snmp-c-name', 'Nombre', { maxLength: 80, required: true, placeholder: 'p. ej. Switches de la oficina' });
  const cFields = credentialFields('topo-snmp-c');
  const cChangeSecret = check('topo-snmp-c-change', 'Cambiar la versión, el usuario o el secreto (se escribe completo de nuevo)', false);
  const cSave = el('button', { type: 'button', class: 'btn btn-primary', text: 'Guardar credencial' });
  const cCancel = el('button', { type: 'button', class: 'btn', text: 'Cancelar' });
  const cTitle = el('h4', { id: 'topo-snmp-c-title' });
  const cFormMsg = el('div', { role: 'alert' });
  const cDefSlot = el('div', {}, cFields.node);
  const credForm = el(
    'div',
    { class: 'stack', id: 'topo-snmp-cred-form', role: 'group', 'aria-labelledby': 'topo-snmp-c-title', hidden: true },
    cTitle,
    el('div', { class: 'form-row' }, cName.node),
    cChangeSecret.node,
    cDefSlot,
    el('p', { class: 'field-hint', text: 'El secreto se cifra con el almacén seguro del sistema y no se vuelve a mostrar. La app no prueba comunidades ni usuarios por su cuenta.' }),
    el('div', { class: 'form-actions' }, cSave, cCancel),
    cFormMsg,
  );
  let editingCred = null; // null = nueva; si no, la credencial que se cambia
  cChangeSecret.control.addEventListener('change', () => (cDefSlot.hidden = !cChangeSecret.control.checked));

  const openCredForm = (c = null) => {
    editingCred = c;
    cTitle.textContent = c ? `Cambiar «${c.name}»` : 'Nueva credencial';
    cName.control.value = c?.name ?? '';
    setError(cName, null);
    cFields.set(c);
    cFields.clearSecrets();
    cChangeSecret.node.hidden = !c;
    cChangeSecret.control.checked = false;
    cDefSlot.hidden = Boolean(c);
    cFormMsg.replaceChildren();
    credForm.hidden = false;
    cName.control.focus();
  };
  const closeCredForm = () => {
    cFields.clearSecrets();
    credForm.hidden = true;
    editingCred = null;
    newCredBtn.focus();
  };
  newCredBtn.addEventListener('click', () => openCredForm(null));
  cCancel.addEventListener('click', closeCredForm);
  cSave.addEventListener('click', async () => {
    cFormMsg.replaceChildren();
    const name = cName.control.value.trim();
    setError(cName, name ? null : 'Indique el nombre.');
    const withDefinition = !editingCred || cChangeSecret.control.checked;
    const { credential, errors } = withDefinition ? cFields.read() : { credential: null, errors: [] };
    if (!name || errors.length) return;
    try {
      if (editingCred) await api.snmp.updateCredential({ id: editingCred.id, name, ...(credential ? { credential } : {}) });
      else await api.snmp.createCredential({ networkId, name, credential });
      const saved = name;
      closeCredForm();
      await loadCredentials();
      credMsg.replaceChildren(infoAlert('Credencial guardada', el('p', { text: `«${saved}» quedó guardada con el secreto cifrado.` })));
    } catch (err) {
      cFormMsg.replaceChildren(errorState(err, { title: 'No se pudo guardar la credencial' }));
    }
  });

  function paintCredentials() {
    storageSlot.replaceChildren(
      storage.available
        ? el('p', { class: 'field-hint', text: 'Los secretos se guardan cifrados con el almacén seguro del sistema; la interfaz nunca los vuelve a recibir.' })
        : infoAlert(
            'Las credenciales no se pueden guardar',
            el('p', { text: storage.reason === 'basic_text' ? 'Este sistema no tiene un llavero que proteja los secretos (modo «basic_text»): para no guardarlos en texto claro, V-RAPTOR no los guarda.' : 'No hay un almacén seguro disponible para cifrar los secretos.' }),
            el('p', { text: 'Puede consultar igual con una credencial sin guardar: vive solo en memoria durante la consulta.' }),
          ),
    );
    newCredBtn.disabled = !storage.available || !networkId;
    credSelectPaint();
    if (!credentials.length) return credList.replaceChildren(el('p', { class: 'field-hint', text: networkId ? 'Esta red no tiene credenciales guardadas.' : 'Elija una red.' }));
    credList.replaceChildren(
      el(
        'ul',
        { class: 'scope-list' },
        credentials.map((c) => {
          const change = el('button', { type: 'button', class: 'btn', text: 'Cambiar', 'aria-label': `Cambiar la credencial ${c.name}` });
          const del = el('button', { type: 'button', class: 'btn btn-danger', text: 'Eliminar', 'aria-label': `Eliminar la credencial ${c.name}` });
          change.addEventListener('click', () => openCredForm(c));
          del.addEventListener('click', () => {
            const yes = el('button', { type: 'button', class: 'btn btn-danger', text: 'Eliminar' });
            const no = el('button', { type: 'button', class: 'btn', text: 'Cancelar', onClick: () => credMsg.replaceChildren() });
            yes.addEventListener('click', async () => {
              try {
                await api.snmp.deleteCredential(c.id);
                credMsg.replaceChildren(infoAlert('Credencial eliminada', el('p', { text: `Se eliminó «${c.name}». Las consultas anteriores la siguen nombrando.` })));
                await loadCredentials();
              } catch (err) {
                credMsg.replaceChildren(errorState(err, { title: 'No se pudo eliminar la credencial' }));
              }
            });
            credMsg.replaceChildren(el('div', { class: 'alert alert-error', role: 'alertdialog', 'aria-label': 'Confirmar eliminación' }, el('div', { class: 'alert-body' }, el('strong', { text: `¿Eliminar la credencial «${c.name}»?` }), el('div', { class: 'alert-actions' }, yes, no))));
            no.focus();
          });
          return el(
            'li',
            { dataset: { credentialId: String(c.id) } },
            el('strong', { text: c.name }),
            ` · ${credentialText(c)} `,
            c.version === '2c' ? toneBadge('Sin cifrar', 'warn') : c.level === 'authPriv' ? toneBadge('Cifrada', 'ok') : toneBadge('Sin cifrado', 'warn'),
            ' ',
            change,
            ' ',
            del,
          );
        }),
      ),
    );
  }
  async function loadCredentials() {
    if (!networkId) {
      credentials = [];
      return paintCredentials();
    }
    try {
      const id = networkId;
      const [st, list] = await Promise.all([api.snmp.getStorage(), api.snmp.listCredentials(id)]);
      if (signal.aborted || id !== networkId) return;
      storage = st;
      credentials = list;
      paintCredentials();
    } catch (err) {
      credList.replaceChildren(errorState(err, { title: 'No se pudieron leer las credenciales' }));
    }
  }

  /* ---------- Consulta ---------- */
  const targets = field('topo-snmp-targets', 'Destinos', { multiline: true, rows: 4, maxLength: 2000, placeholder: '192.168.1.1\n192.168.1.2 # switch del rack', hint: `Una dirección IP por línea (lo que sigue a «#» es un comentario). Solo direcciones privadas; hasta ${MAX_TARGETS}.` });
  const suggestBtn = el('button', { type: 'button', class: 'btn', text: 'Agregar sugeridos del inventario' });
  const credSelect = selectField('topo-snmp-cred', 'Credencial', []);
  const inlineFields = credentialFields('topo-snmp-i');
  const inlineBox = el('div', { class: 'stack', hidden: true }, el('p', { class: 'field-hint', text: 'Credencial sin guardar: se usa solo en esta consulta y no queda en ningún lado.' }), inlineFields.node);
  const authBy = field('topo-snmp-auth-by', 'Autorizado por', { maxLength: 120, required: true, placeholder: 'Nombre y cargo de quien autorizó' });
  const authNote = field('topo-snmp-auth-note', 'Referencia (opcional)', { maxLength: 500 });
  const authOk = check('topo-snmp-auth-ok', 'Confirmo que tengo autorización para consultar estos equipos por SNMP.', false);
  const startBtn = el('button', { type: 'button', class: 'btn btn-primary', id: 'topo-snmp-start', text: 'Iniciar consulta SNMP' });
  const cancelBtn = el('button', { type: 'button', class: 'btn', id: 'topo-snmp-cancel', text: 'Cancelar', hidden: true });
  const stage = el('p', { class: 'field-hint', 'aria-live': 'polite' });
  const bar = el('progress', { max: '100', value: '0', 'aria-label': 'Progreso de la consulta SNMP' });
  const live = el('div', { class: 'stack', hidden: true }, stage, bar);
  const runMsg = el('div', { role: 'alert' });
  const runsSlot = el('div', { id: 'topo-snmp-runs' });

  function credSelectPaint() {
    const keep = credSelect.control.value;
    credSelect.control.replaceChildren(
      ...credentials.map((c) => el('option', { value: String(c.id), text: `${c.name} (${labelOf(SNMP_VERSION, c.version)})`, selected: String(c.id) === keep })),
      el('option', { value: 'inline', text: 'Sin guardar (escribirla para esta consulta)', selected: keep === 'inline' || !credentials.length }),
    );
    inlineBox.hidden = credSelect.control.value !== 'inline';
  }
  credSelect.control.addEventListener('change', () => (inlineBox.hidden = credSelect.control.value !== 'inline'));

  suggestBtn.addEventListener('click', () => {
    const have = new Set(parseSnmpTargets(targets.control.value).ips);
    const add = devices
      .filter((d) => d.ip && !d.ip.includes(':') && !have.has(d.ip) && (INFRA.has(d.userType ?? d.inferredType) || d.snmp?.reading))
      .map((d) => `${d.ip} # ${[d.userName ?? d.hostname, (d.userType ?? d.inferredType) || null].filter(Boolean).join(', ')}`);
    if (!add.length) return runMsg.replaceChildren(infoAlert('Sin sugerencias nuevas', el('p', { text: 'No hay routers, switches, firewalls ni puntos de acceso en el inventario que no estén ya en la lista. Puede escribir las direcciones.' })));
    runMsg.replaceChildren();
    targets.control.value = [targets.control.value.trim(), ...add.slice(0, MAX_TARGETS)].filter(Boolean).join('\n');
  });

  const setRunning = (on, { notify = true } = {}) => {
    startBtn.hidden = on;
    cancelBtn.hidden = !on;
    live.hidden = !on;
    for (const c of [targets.control, suggestBtn, credSelect.control, authBy.control, authNote.control, authOk.control, newCredBtn, ...inlineFields.controls]) c.disabled = on;
    if (!on) newCredBtn.disabled = !storage.available || !networkId;
    if (notify) onBusyChange(on);
  };

  startBtn.addEventListener('click', async () => {
    runMsg.replaceChildren();
    const problems = [];
    const parsed = parseSnmpTargets(targets.control.value);
    problems.push(...parsed.errors);
    if (!parsed.ips.length && !parsed.errors.length) problems.push('Indique al menos un destino.');
    setError(targets, parsed.errors[0] ?? (parsed.ips.length ? null : 'Indique al menos un destino.'));
    const inline = credSelect.control.value === 'inline';
    const read = inline ? inlineFields.read() : { credential: null, errors: [] };
    problems.push(...read.errors);
    const by = authBy.control.value.trim();
    setError(authBy, by ? null : 'Indique quién autorizó la consulta.');
    if (!by) problems.push('Indique quién autorizó la consulta.');
    if (!authOk.control.checked) problems.push('Confirme que tiene autorización.');
    if (!networkId) problems.push('Elija una red.');
    if (problems.length) return runMsg.replaceChildren(errorState({ message: problems.join(' ') }, { title: 'Faltan datos para iniciar' }));
    const credentialId = inline ? null : Number(credSelect.control.value);
    try {
      stage.textContent = 'Iniciando…';
      bar.value = '0';
      ({ jobId } = await api.topo.startSnmp({
        networkId,
        targets: parsed.ips.map((ip) => ({ ip, credentialId })),
        credential: inline ? read.credential : null,
        authorization: { by, note: authNote.control.value.trim() || null, confirmed: true },
      }));
      // La credencial sin guardar ya está en el proceso principal: se borra de la pantalla.
      inlineFields.clearSecrets();
      setRunning(true);
      cancelBtn.focus();
    } catch (err) {
      runMsg.replaceChildren(errorState(err, { title: 'No se pudo iniciar la consulta SNMP' }));
    }
  });
  cancelBtn.addEventListener('click', () => jobId && api.topo.cancel(jobId));

  const unsubscribe = api.topo.onEvent((e) => {
    if (signal.aborted || e.kind !== 'snmp' || (jobId && e.jobId !== jobId)) return;
    if (e.type === 'progress') {
      const d = e.data;
      stage.textContent = `Equipo ${d.index + 1} de ${d.total} (${d.ip}) · ${SNMP_STEP[d.step] ?? d.step}${d.values ? ` · ${d.values} valores` : ''}`;
      bar.value = d.total ? String(Math.round((d.index / d.total) * 100)) : '0';
    } else if (e.type === 'finished') {
      jobId = null;
      setRunning(false);
      const list = el('ul', { class: 'scope-list' }, (e.targets ?? []).map((t) => el('li', {}, el('span', { class: 'mono', text: t.ip }), ' ', toneBadge(labelOf(SNMP_STATUS, t.status), toneOf(SNMP_STATUS, t.status)), t.reason ? ` ${labelOf(SNMP_REASON, t.reason)}` : '')));
      runMsg.replaceChildren(
        e.error && e.status !== 'cancelled'
          ? errorState(e.error, { title: 'La consulta SNMP terminó con error' })
          : infoAlert(`Consulta SNMP ${labelOf(TEST_STATUS, e.status).toLowerCase()}`, el('p', { text: 'Lo leído ya se ve en el inventario, el mapa, la segmentación y la seguridad.' }), list),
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
  function tablesText(tables) {
    const counts = {};
    for (const t of Object.values(tables ?? {})) counts[t.status] = (counts[t.status] ?? 0) + 1;
    return Object.entries(counts).map(([k, n]) => `${n} ${labelOf(SNMP_STATUS, k).toLowerCase()}`).join(', ') || '—';
  }
  /** Adaptador que interpretó la lectura (fase 15); las consultas anteriores a 1.6.0 no lo tienen. */
  function adapterText(a) {
    if (!a) return null;
    const text = a.fallback
      ? `Adaptador: ${a.name}. El adaptador «${a.fallback.from}» no pudo interpretar la lectura y se usó el genérico.`
      : `Adaptador: ${a.name}`;
    return el('div', { class: 'field-hint', dataset: { adapter: a.id }, text });
  }
  function runTable(run) {
    return el(
      'div',
      { class: 'table-wrap' },
      el(
        'table',
        { class: 'data-table', dataset: { runId: String(run.id) } },
        el('caption', { class: 'visually-hidden', text: `Equipos de la consulta SNMP del ${formatDateTime(run.startedAt)}` }),
        el('thead', {}, el('tr', {}, ['Equipo', 'Credencial', 'Resultado', 'Tablas', 'Pedidos y valores'].map((h) => el('th', { scope: 'col', text: h })))),
        el(
          'tbody',
          {},
          (run.details.targets ?? []).map((t) =>
            el(
              'tr',
              {},
              el('th', { scope: 'row', class: 'wrap' }, el('span', { class: 'mono', text: t.ip }), t.system?.name ? el('div', { text: t.system.name }) : null, t.system?.descr ? el('div', { class: 'field-hint', text: t.system.descr }) : null, adapterText(t.adapter)),
              el('td', { class: 'wrap' }, `${t.credential?.name ?? '—'} · ${labelOf(SNMP_VERSION, t.credential?.version)}`, t.credential?.stored === false ? el('div', { class: 'field-hint', text: 'Sin guardar' }) : null),
              el('td', { class: 'wrap' }, toneBadge(labelOf(SNMP_STATUS, t.status), toneOf(SNMP_STATUS, t.status)), t.reason ? el('div', { class: 'field-hint', text: labelOf(SNMP_REASON, t.reason) }) : null, t.truncated ? el('div', { class: 'field-hint', text: 'Se alcanzó el límite de valores.' }) : null),
              el('td', { class: 'wrap', text: tablesText(t.tables) }),
              el('td', { text: `${t.requests ?? 0} pedidos · ${t.values ?? 0} valores · ${formatMs(t.durationMs ?? 0)} ms` }),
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
      const runs = await api.topo.listSnmpRuns(id);
      if (signal.aborted || id !== networkId) return;
      runsSlot.replaceChildren(
        el('h3', { text: `Consultas anteriores (${runs.length})` }),
        runs.length
          ? el(
              'div',
              { class: 'stack' },
              runs.slice(0, 10).map((r, i) =>
                el(
                  'details',
                  { open: i === 0, dataset: { runId: String(r.id) } },
                  el('summary', { text: `${formatDateTime(r.startedAt)} · ${labelOf(TEST_STATUS, r.status)} · ${r.scope.length} equipo(s) · autorizó: ${r.authorizedBy}` }),
                  runTable(r),
                ),
              ),
            )
          : el('p', { text: 'Todavía no se consultó ningún equipo de esta red por SNMP.' }),
      );
    } catch (err) {
      runsSlot.replaceChildren(errorState(err, { title: 'No se pudieron leer las consultas SNMP' }));
    }
  }

  const node = el(
    'section',
    { class: 'panel', id: 'topo-snmp', 'aria-labelledby': 'topo-snmp-title' },
    el(
      'div',
      { class: 'panel-header' },
      el('h2', { id: 'topo-snmp-title', text: 'Lectura de switches y routers (SNMP)' }),
      el('p', { text: 'Solo lectura: se consultan las tablas estándar (sistema, interfaces, VLAN, tabla de reenvío, vecinos LLDP/CDP, ARP) por el puerto UDP 161, de a un equipo y con ritmo limitado. No se cambia ninguna configuración.' }),
    ),
    el('h3', { text: 'Credenciales de esta red' }),
    storageSlot,
    credList,
    el('div', { class: 'form-actions' }, newCredBtn),
    credMsg,
    credForm,
    el('h3', { text: 'Consulta' }),
    targets.node,
    el('div', { class: 'form-actions form-actions-wrap' }, suggestBtn),
    el('div', { class: 'form-row' }, credSelect.node),
    inlineBox,
    el('h3', { text: 'Autorización' }),
    el('p', { class: 'field-hint', text: 'La consulta queda registrada con quién la autorizó y la credencial usada (sin el secreto).' }),
    el('div', { class: 'form-row' }, authBy.node, authNote.node),
    authOk.node,
    el('div', { class: 'form-actions' }, startBtn, cancelBtn),
    live,
    runMsg,
    runsSlot,
  );

  async function load(id, inventory = devices) {
    if (id !== networkId) {
      networkId = id;
      credMsg.replaceChildren();
      if (!credForm.hidden) closeCredForm();
    }
    devices = inventory ?? [];
    startBtn.disabled = !networkId;
    await Promise.all([loadCredentials(), loadRuns()]);
  }

  if (jobId) setRunning(true, { notify: false });
  return { node, load };
}
