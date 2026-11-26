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
  {
    version: 2,
    name: 'lan_tests',
    sql: `
      CREATE TABLE lan_tests (
        id               INTEGER PRIMARY KEY,
        started_at       TEXT    NOT NULL,
        duration_ms      INTEGER NOT NULL,
        status           TEXT    NOT NULL CHECK (status IN ('completed', 'failed', 'cancelled', 'timeout')),
        error_code       TEXT,
        error_message    TEXT,
        role             TEXT    NOT NULL CHECK (role IN ('client', 'server')),
        remote_host      TEXT,
        port             INTEGER,
        protocol         TEXT    CHECK (protocol IN ('tcp', 'udp')),
        direction        TEXT    CHECK (direction IN ('upload', 'download')),
        duration_s       INTEGER,
        streams          INTEGER,
        udp_target_mbps  REAL,
        sent_mbps        REAL,
        received_mbps    REAL,
        retransmits      INTEGER,
        jitter_ms        REAL,
        lost_percent     REAL,
        interface_name   TEXT,
        interface_type   TEXT,
        link_speed_mbps  REAL,
        iperf_version    TEXT,
        details_json     TEXT    NOT NULL
      ) STRICT;
      CREATE INDEX idx_lan_tests_started_at ON lan_tests (started_at);
    `,
  },
  {
    version: 3,
    name: 'diagnostics',
    sql: `
      CREATE TABLE diagnostics (
        id             INTEGER PRIMARY KEY,
        started_at     TEXT    NOT NULL,
        duration_ms    INTEGER NOT NULL,
        tool           TEXT    NOT NULL CHECK (tool IN ('ping', 'traceroute', 'dns', 'tcp', 'http', 'guided')),
        target         TEXT,
        status         TEXT    NOT NULL CHECK (status IN ('completed', 'failed', 'cancelled', 'timeout')),
        outcome        TEXT    CHECK (outcome IN ('ok', 'warn', 'fail')),
        summary        TEXT,
        error_code     TEXT,
        error_message  TEXT,
        details_json   TEXT    NOT NULL
      ) STRICT;
      CREATE INDEX idx_diagnostics_started_at ON diagnostics (started_at);
    `,
  },
]);
