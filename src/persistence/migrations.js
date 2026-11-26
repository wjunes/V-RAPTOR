/**
 * Migraciones del esquema SQLite. Orden estricto; una migración publicada no se modifica.
 * Documentación del esquema: docs/base-de-datos.md
 */
export const MIGRATIONS = Object.freeze([
  {
    version: 1,
    name: 'internet_tests',
    sql: `
      CREATE TABLE internet_tests (
        id                   INTEGER PRIMARY KEY,
        started_at           TEXT    NOT NULL,
        duration_ms          INTEGER NOT NULL,
        status               TEXT    NOT NULL CHECK (status IN ('completed', 'partial', 'failed', 'cancelled', 'timeout')),
        error_code           TEXT,
        error_message        TEXT,
        provider             TEXT    NOT NULL,
        server_machine       TEXT,
        server_site          TEXT,
        server_city          TEXT,
        server_country       TEXT,
        download_mbps        REAL,
        upload_mbps          REAL,
        latency_ms           REAL,
        jitter_ms            REAL,
        latency_samples      INTEGER,
        min_rtt_ms           REAL,
        download_retrans_pct REAL,
        packet_loss_pct      REAL,
        interface_name       TEXT,
        interface_type       TEXT,
        details_json         TEXT    NOT NULL
      ) STRICT;
      CREATE INDEX idx_internet_tests_started_at ON internet_tests (started_at);
    `,
  },
]);
