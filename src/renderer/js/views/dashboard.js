/**
 * Panel principal.
 *
 * Fase 3: solo la velocidad contratada (declarada por el usuario) es un dato real disponible.
 * El resto de tarjetas indica explícitamente qué módulo las alimentará; no se muestran valores de ejemplo.
 */
import { api } from '../api.js';
import { el } from '../dom.js';
import { icon } from '../components/icons.js';
import { metricCard, sourceBadge } from '../components/metric-card.js';
import { formatMbps } from '../lib/format.js';

const pendingCard = (label, source, phase, what) =>
  metricCard({ label, source, state: 'unavailable', reason: 'No implementado', note: `${what} (Fase ${phase}).` });

function contractedCard(label, value) {
  if (value === null) {
    return metricCard({
      label,
      source: 'user',
      state: 'unavailable',
      reason: 'No declarada',
      note: el('a', { href: '#/configuracion', text: 'Declarar en Configuración' }),
    });
  }
  return metricCard({ label, source: 'user', value: formatMbps(value), unit: 'Mbps', note: 'Según su plan contratado.' });
}

function section(id, title, description, cards) {
  return el(
    'section',
    { class: 'section', 'aria-labelledby': id },
    el('div', { class: 'section-header' }, el('h2', { id, text: title }), el('p', { text: description })),
    el('div', { class: 'grid' }, cards),
  );
}

const LEGEND = [
  ['os', 'Velocidad de enlace', 'Velocidad negociada por el adaptador con el switch o el punto de acceso. Es un máximo teórico del enlace local, no la velocidad de Internet.'],
  ['measured', 'Throughput medido', 'Datos realmente transferidos durante una prueba de V-RAPTOR, en LAN (iperf3) o hacia Internet.'],
  ['user', 'Velocidad contratada', 'La que figura en su plan con el proveedor. V-RAPTOR no la mide: la declara usted.'],
  ['measured', 'Velocidad efectiva de Internet', 'Resultado de una prueba de Internet contra un servidor identificado. Depende del servidor, la hora y la red local.'],
];

export async function render() {
  const settings = await api.settings.get();

  return el(
    'div',
    { class: 'page' },
    el('header', { class: 'page-header' }, el('h1', { tabindex: '-1', text: 'Panel' }), el('p', { text: 'Estado de la conexión y resumen de rendimiento.' })),

    el(
      'div',
      { class: 'status-banner', role: 'status', dataset: { tone: 'neutral' } },
      icon('activity', 22),
      el('div', {}, el('h2', { text: 'Estado general de conectividad: sin determinar' }), el('p', { text: 'La detección de interfaces, gateway e Internet se incorpora en la Fase 4.' })),
    ),

    section('dash-connection', 'Conexión', 'Datos reportados por el sistema operativo.', [
      pendingCard('Interfaz activa', 'os', 4, 'Información de red'),
      pendingCard('Tipo de conexión', 'os', 4, 'Información de red'),
      pendingCard('Velocidad de enlace', 'os', 4, 'Información de red'),
      pendingCard('Dirección IP local', 'os', 4, 'Información de red'),
      pendingCard('Gateway', 'os', 4, 'Información de red'),
      pendingCard('Servidores DNS', 'os', 4, 'Información de red'),
      pendingCard('Estado de Internet', 'measured', 4, 'Comprobación de conectividad'),
    ]),

    section('dash-performance', 'Rendimiento', 'Mediciones de V-RAPTOR y velocidad declarada.', [
      pendingCard('Download', 'measured', 5, 'Medición de Internet'),
      pendingCard('Upload', 'measured', 5, 'Medición de Internet'),
      pendingCard('Latencia', 'measured', 5, 'Medición de Internet'),
      pendingCard('Última medición', 'measured', 5, 'Medición de Internet'),
      contractedCard('Contratada · bajada', settings.contractedDownloadMbps),
      contractedCard('Contratada · subida', settings.contractedUploadMbps),
    ]),

    el(
      'section',
      { class: 'panel', 'aria-labelledby': 'legend-title' },
      el('div', { class: 'panel-header' }, el('h2', { id: 'legend-title', text: 'Cómo leer las velocidades' }), el('p', { text: 'Cada valor indica su origen. Estos cuatro conceptos no son equivalentes.' })),
      el(
        'ul',
        { class: 'legend' },
        LEGEND.map(([source, title, text]) => el('li', {}, el('div', { class: 'card-head' }, el('strong', { text: title }), sourceBadge(source)), el('p', { text }))),
      ),
    ),
  );
}
