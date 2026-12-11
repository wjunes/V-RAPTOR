/**
 * Programador de relevamientos (fase 13, bloque 13.4; especificación §5.2 y §6).
 *
 * - Vive en el proceso principal y solo corre mientras la app está abierta (M-D2): no instala
 *   servicios ni tareas del sistema.
 * - Cada minuto revisa las programaciones; una corrida vencida mientras la app estaba cerrada se
 *   hace una sola vez al abrirla (no se recuperan las que se perdieron).
 * - Con otra prueba en curso, posterga; con batería, omite esa vez (M-D3).
 * - Notificación del sistema genérica, sin datos de la red (M-D5), desactivable en Configuración.
 *
 * No importa 'electron': la batería y la notificación llegan como funciones.
 */
export const SCHEDULER_TICK_MS = 60_000;

/**
 * @param {object} deps
 * @param {{ runSchedules: Function }} deps.topology
 * @param {{ activeCount: number }} deps.jobs
 * @param {() => boolean} deps.isOnBattery
 * @param {(o: { title: string, body: string }) => void} deps.notify
 * @param {() => boolean} deps.notificationsEnabled
 * @param {(err: Error) => void} [deps.onError]  errores técnicos (al registro técnico); lo que pasa con
 *   cada programación queda en el registro de actividad de la base, no acá.
 */
export function createMonitorScheduler({ topology, jobs, isOnBattery = () => false, notify = () => {}, notificationsEnabled = () => true, onError = () => {}, tickMs = SCHEDULER_TICK_MS }) {
  let timer = null;
  let ticking = null;

  /** Texto de la notificación: solo la cantidad y el nombre que el usuario le dio a la red. */
  function messageFor(o) {
    if (o.action === 'ran' && o.monitor?.created > 0) return { title: 'V-RAPTOR', body: `V-RAPTOR detectó ${o.monitor.created} cambio(s) en la red ${o.network ?? ''}`.trim() };
    if (o.action === 'expired') return { title: 'V-RAPTOR', body: `Venció la programación de relevamientos de la red ${o.network ?? ''}`.trim() };
    return null;
  }

  async function tick() {
    if (ticking) return ticking;
    ticking = (async () => {
      let onBattery = false;
      try {
        onBattery = Boolean(isOnBattery());
      } catch {
        onBattery = false;
      }
      const outcomes = await topology.runSchedules({ busy: jobs.activeCount > 0, onBattery });
      for (const o of outcomes) {
        const msg = messageFor(o);
        if (msg && notificationsEnabled()) {
          try {
            notify(msg);
          } catch {
            /* la notificación es accesoria: un error no detiene el programador */
          }
        }
      }
      return outcomes;
    })().finally(() => {
      ticking = null;
    });
    return ticking;
  }

  return {
    tick,
    messageFor,
    start() {
      if (timer) return;
      timer = setInterval(() => tick().catch(onError), tickMs);
      timer.unref?.();
    },
    stop() {
      clearInterval(timer);
      timer = null;
    },
  };
}
