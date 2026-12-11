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
  {
    // Fase 12: topología y segmentación. Valores permitidos: src/core/topology-model.js.
    // Cada dato tiene un origen: observado (observations, inmutable), inferido (columnas inferred_*,
    // device_evidence), del usuario (columnas user_*, segments con origin 'user') o propuesto
    // (proposal_versions, inmutable). Una simulación nunca escribe en las tablas de lo observado.
    version: 4,
    name: 'topology',
    sql: `
      CREATE TABLE networks (
        id          INTEGER PRIMARY KEY,
        name        TEXT    NOT NULL COLLATE NOCASE UNIQUE CHECK (length(trim(name)) > 0),
        client      TEXT,
        location    TEXT,
        notes       TEXT,
        created_at  TEXT    NOT NULL,
        updated_at  TEXT    NOT NULL
      ) STRICT;

      CREATE TABLE discovery_runs (
        id                  INTEGER PRIMARY KEY,
        network_id          INTEGER NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
        kind                TEXT    NOT NULL CHECK (kind IN ('discovery', 'isolation')),
        started_at          TEXT    NOT NULL,
        duration_ms         INTEGER NOT NULL CHECK (duration_ms >= 0),
        status              TEXT    NOT NULL CHECK (status IN ('completed', 'partial', 'failed', 'cancelled', 'timeout')),
        error_code          TEXT,
        error_message       TEXT,
        scope_json          TEXT    NOT NULL,
        address_count       INTEGER NOT NULL CHECK (address_count >= 0),
        methods_json        TEXT    NOT NULL,
        authorized_by       TEXT    NOT NULL CHECK (length(trim(authorized_by)) > 0),
        authorization_note  TEXT,
        interface_name      TEXT,
        details_json        TEXT    NOT NULL
      ) STRICT;
      CREATE INDEX idx_discovery_runs_network ON discovery_runs (network_id, started_at);

      CREATE TABLE observations (
        id           INTEGER PRIMARY KEY,
        run_id       INTEGER NOT NULL REFERENCES discovery_runs (id) ON DELETE CASCADE,
        observed_at  TEXT    NOT NULL,
        method       TEXT    NOT NULL CHECK (method IN ('interface', 'route', 'neighbor', 'icmp', 'tcp', 'dns')),
        ip           TEXT,
        mac          TEXT,
        hostname     TEXT,
        data_json    TEXT    NOT NULL
      ) STRICT;
      CREATE INDEX idx_observations_run ON observations (run_id);
      CREATE INDEX idx_observations_ip ON observations (ip);
      CREATE TRIGGER observations_immutable BEFORE UPDATE ON observations
      BEGIN SELECT RAISE(ABORT, 'las observaciones no se modifican'); END;

      CREATE TABLE segments (
        id           INTEGER PRIMARY KEY,
        network_id   INTEGER NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
        cidr         TEXT    NOT NULL,
        family       INTEGER NOT NULL CHECK (family IN (4, 6)),
        origin       TEXT    NOT NULL CHECK (origin IN ('observed', 'user')),
        name         TEXT,
        gateway      TEXT,
        vlan_id      INTEGER CHECK (vlan_id BETWEEN 1 AND 4094),
        vlan_origin  TEXT    CHECK (vlan_origin IN ('observed', 'inferred', 'user')),
        profile_key  TEXT,
        notes        TEXT,
        created_at   TEXT    NOT NULL,
        updated_at   TEXT    NOT NULL,
        UNIQUE (network_id, cidr),
        CHECK ((vlan_id IS NULL) = (vlan_origin IS NULL))
      ) STRICT;

      CREATE TABLE devices (
        id                        INTEGER PRIMARY KEY,
        network_id                INTEGER NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
        identity                  TEXT    NOT NULL CHECK (identity GLOB 'mac:*' OR identity GLOB 'ip:*'),
        ip                        TEXT,
        mac                       TEXT,
        mac_random                INTEGER NOT NULL DEFAULT 0 CHECK (mac_random IN (0, 1)),
        hostname                  TEXT,
        first_seen_at             TEXT    NOT NULL,
        last_seen_at              TEXT    NOT NULL,
        last_run_id               INTEGER REFERENCES discovery_runs (id) ON DELETE SET NULL,
        inferred_type             TEXT    CHECK (inferred_type IN ('router', 'switch', 'firewall', 'access-point', 'server', 'workstation', 'printer', 'ip-camera', 'voip-phone', 'iot', 'unknown')),
        inferred_type_certainty   TEXT    CHECK (inferred_type_certainty IN ('confirmed', 'probable', 'possible', 'unverifiable')),
        inferred_os               TEXT,
        inferred_os_certainty     TEXT    CHECK (inferred_os_certainty IN ('confirmed', 'probable', 'possible', 'unverifiable')),
        user_name                 TEXT,
        user_type                 TEXT    CHECK (user_type IN ('router', 'switch', 'firewall', 'access-point', 'server', 'workstation', 'printer', 'ip-camera', 'voip-phone', 'iot', 'unknown')),
        user_criticality          TEXT    CHECK (user_criticality IN ('critical', 'normal', 'low')),
        user_notes                TEXT,
        updated_at                TEXT    NOT NULL,
        UNIQUE (network_id, identity),
        CHECK ((inferred_type IS NULL) = (inferred_type_certainty IS NULL)),
        CHECK ((inferred_os IS NULL) = (inferred_os_certainty IS NULL))
      ) STRICT;
      CREATE INDEX idx_devices_ip ON devices (network_id, ip);

      CREATE TABLE device_evidence (
        id          INTEGER PRIMARY KEY,
        device_id   INTEGER NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
        run_id      INTEGER NOT NULL REFERENCES discovery_runs (id) ON DELETE CASCADE,
        kind        TEXT    NOT NULL,
        detail      TEXT    NOT NULL,
        supports    TEXT,
        certainty   TEXT    NOT NULL CHECK (certainty IN ('confirmed', 'probable', 'possible', 'unverifiable'))
      ) STRICT;
      CREATE INDEX idx_device_evidence_device ON device_evidence (device_id);

      CREATE TABLE links (
        id           INTEGER PRIMARY KEY,
        network_id   INTEGER NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
        a_device_id  INTEGER NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
        b_device_id  INTEGER NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
        kind         TEXT    NOT NULL CHECK (kind IN ('physical', 'logical', 'inferred', 'unknown')),
        origin       TEXT    NOT NULL CHECK (origin IN ('observed', 'inferred', 'user')),
        run_id       INTEGER REFERENCES discovery_runs (id) ON DELETE SET NULL,
        a_port       TEXT,
        b_port       TEXT,
        notes        TEXT,
        created_at   TEXT    NOT NULL,
        CHECK (a_device_id <> b_device_id)
      ) STRICT;
      CREATE INDEX idx_links_network ON links (network_id);

      CREATE TABLE segment_profiles (
        id             INTEGER PRIMARY KEY,
        key            TEXT    NOT NULL UNIQUE CHECK (key GLOB '[a-z]*' AND key NOT GLOB '*[^a-z0-9-]*'),
        name           TEXT    NOT NULL,
        description    TEXT,
        builtin        INTEGER NOT NULL DEFAULT 0 CHECK (builtin IN (0, 1)),
        defaults_json  TEXT    NOT NULL,
        created_at     TEXT    NOT NULL,
        updated_at     TEXT    NOT NULL
      ) STRICT;

      CREATE TABLE proposals (
        id                INTEGER PRIMARY KEY,
        network_id        INTEGER NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
        name              TEXT    NOT NULL CHECK (length(trim(name)) > 0),
        description       TEXT,
        accepted_version  INTEGER,
        archived_at       TEXT,
        created_at        TEXT    NOT NULL,
        updated_at        TEXT    NOT NULL
      ) STRICT;
      CREATE INDEX idx_proposals_network ON proposals (network_id);

      CREATE TABLE proposal_versions (
        id                INTEGER PRIMARY KEY,
        proposal_id       INTEGER NOT NULL REFERENCES proposals (id) ON DELETE CASCADE,
        version           INTEGER NOT NULL CHECK (version >= 1),
        created_at        TEXT    NOT NULL,
        based_on_run_id   INTEGER REFERENCES discovery_runs (id) ON DELETE SET NULL,
        note              TEXT,
        document_json     TEXT    NOT NULL,
        validation_json   TEXT    NOT NULL,
        UNIQUE (proposal_id, version)
      ) STRICT;
      CREATE TRIGGER proposal_versions_immutable
      BEFORE UPDATE OF proposal_id, version, created_at, note, document_json, validation_json ON proposal_versions
      BEGIN SELECT RAISE(ABORT, 'las versiones de una propuesta no se modifican'); END;

      CREATE TABLE findings (
        id                   INTEGER PRIMARY KEY,
        network_id           INTEGER NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
        scope                TEXT    NOT NULL CHECK (scope IN ('current', 'proposal')),
        proposal_version_id  INTEGER REFERENCES proposal_versions (id) ON DELETE CASCADE,
        run_id               INTEGER REFERENCES discovery_runs (id) ON DELETE SET NULL,
        rule                 TEXT    NOT NULL,
        fingerprint          TEXT    NOT NULL,
        title                TEXT    NOT NULL,
        description          TEXT    NOT NULL,
        evidence_json        TEXT    NOT NULL,
        severity             TEXT    NOT NULL CHECK (severity IN ('critical', 'high', 'medium', 'low', 'info')),
        certainty            TEXT    NOT NULL CHECK (certainty IN ('confirmed', 'probable', 'possible', 'unverifiable')),
        impact               TEXT    NOT NULL,
        recommendation       TEXT    NOT NULL,
        limitations          TEXT    NOT NULL,
        status               TEXT    NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'accepted', 'resolved', 'false-positive')),
        status_note          TEXT,
        created_at           TEXT    NOT NULL,
        updated_at           TEXT    NOT NULL,
        CHECK ((scope = 'proposal') = (proposal_version_id IS NOT NULL))
      ) STRICT;
      CREATE UNIQUE INDEX idx_findings_current ON findings (network_id, fingerprint) WHERE scope = 'current';
      CREATE UNIQUE INDEX idx_findings_proposal ON findings (proposal_version_id, fingerprint) WHERE scope = 'proposal';

      CREATE TABLE plans (
        id                   INTEGER PRIMARY KEY,
        proposal_version_id  INTEGER NOT NULL REFERENCES proposal_versions (id) ON DELETE CASCADE,
        created_at           TEXT    NOT NULL,
        app_version          TEXT    NOT NULL,
        title                TEXT    NOT NULL,
        document_json        TEXT    NOT NULL
      ) STRICT;

      CREATE TABLE activity_log (
        id           INTEGER PRIMARY KEY,
        at           TEXT    NOT NULL,
        network_id   INTEGER REFERENCES networks (id) ON DELETE SET NULL,
        action       TEXT    NOT NULL CHECK (action IN ('network-created', 'network-updated', 'network-deleted', 'run-authorized', 'run-finished', 'proposal-version-created', 'proposal-accepted', 'plan-generated', 'export')),
        detail_json  TEXT    NOT NULL
      ) STRICT;
      CREATE INDEX idx_activity_log_at ON activity_log (at);
      CREATE TRIGGER activity_log_immutable BEFORE UPDATE OF at, action, detail_json ON activity_log
      BEGIN SELECT RAISE(ABORT, 'el registro de actividad no se modifica'); END;
    `,
  },
  {
    // Fase 12, bloque 11: SNMP. Valores permitidos: src/core/topology-model.js.
    // SQLite no permite cambiar un CHECK: se reconstruyen discovery_runs (kind 'snmp'),
    // observations (method 'snmp') y activity_log (acciones credential-*), con las claves
    // foráneas desactivadas (rebuildsTables, ver db.js). Las columnas no cambian de orden.
    // snmp_credentials guarda los secretos solo cifrados por safeStorage (secret_blob); ninguna
    // columna tiene un secreto en claro.
    version: 5,
    name: 'snmp',
    rebuildsTables: true,
    sql: `
      CREATE TABLE discovery_runs_v5 (
        id                  INTEGER PRIMARY KEY,
        network_id          INTEGER NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
        kind                TEXT    NOT NULL CHECK (kind IN ('discovery', 'isolation', 'snmp')),
        started_at          TEXT    NOT NULL,
        duration_ms         INTEGER NOT NULL CHECK (duration_ms >= 0),
        status              TEXT    NOT NULL CHECK (status IN ('completed', 'partial', 'failed', 'cancelled', 'timeout')),
        error_code          TEXT,
        error_message       TEXT,
        scope_json          TEXT    NOT NULL,
        address_count       INTEGER NOT NULL CHECK (address_count >= 0),
        methods_json        TEXT    NOT NULL,
        authorized_by       TEXT    NOT NULL CHECK (length(trim(authorized_by)) > 0),
        authorization_note  TEXT,
        interface_name      TEXT,
        details_json        TEXT    NOT NULL
      ) STRICT;
      INSERT INTO discovery_runs_v5 SELECT * FROM discovery_runs;
      DROP TABLE discovery_runs;
      ALTER TABLE discovery_runs_v5 RENAME TO discovery_runs;
      CREATE INDEX idx_discovery_runs_network ON discovery_runs (network_id, started_at);

      CREATE TABLE observations_v5 (
        id           INTEGER PRIMARY KEY,
        run_id       INTEGER NOT NULL REFERENCES discovery_runs (id) ON DELETE CASCADE,
        observed_at  TEXT    NOT NULL,
        method       TEXT    NOT NULL CHECK (method IN ('interface', 'route', 'neighbor', 'icmp', 'tcp', 'dns', 'snmp')),
        ip           TEXT,
        mac          TEXT,
        hostname     TEXT,
        data_json    TEXT    NOT NULL
      ) STRICT;
      INSERT INTO observations_v5 SELECT * FROM observations;
      DROP TABLE observations;
      ALTER TABLE observations_v5 RENAME TO observations;
      CREATE INDEX idx_observations_run ON observations (run_id);
      CREATE INDEX idx_observations_ip ON observations (ip);
      CREATE TRIGGER observations_immutable BEFORE UPDATE ON observations
      BEGIN SELECT RAISE(ABORT, 'las observaciones no se modifican'); END;

      CREATE TABLE activity_log_v5 (
        id           INTEGER PRIMARY KEY,
        at           TEXT    NOT NULL,
        network_id   INTEGER REFERENCES networks (id) ON DELETE SET NULL,
        action       TEXT    NOT NULL CHECK (action IN ('network-created', 'network-updated', 'network-deleted', 'run-authorized', 'run-finished', 'proposal-version-created', 'proposal-accepted', 'plan-generated', 'export', 'credential-created', 'credential-updated', 'credential-deleted')),
        detail_json  TEXT    NOT NULL
      ) STRICT;
      INSERT INTO activity_log_v5 SELECT * FROM activity_log;
      DROP TABLE activity_log;
      ALTER TABLE activity_log_v5 RENAME TO activity_log;
      CREATE INDEX idx_activity_log_at ON activity_log (at);
      CREATE TRIGGER activity_log_immutable BEFORE UPDATE OF at, action, detail_json ON activity_log
      BEGIN SELECT RAISE(ABORT, 'el registro de actividad no se modifica'); END;

      CREATE TABLE snmp_credentials (
        id             INTEGER PRIMARY KEY,
        network_id     INTEGER NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
        name           TEXT    NOT NULL COLLATE NOCASE CHECK (length(trim(name)) > 0),
        version        TEXT    NOT NULL CHECK (version IN ('2c', '3')),
        user_name      TEXT,
        level          TEXT    CHECK (level IN ('noAuthNoPriv', 'authNoPriv', 'authPriv')),
        auth_protocol  TEXT    CHECK (auth_protocol IN ('md5', 'sha', 'sha224', 'sha256', 'sha384', 'sha512')),
        priv_protocol  TEXT    CHECK (priv_protocol IN ('des', 'aes128', 'aes256b', 'aes256r')),
        secret_blob    BLOB    NOT NULL CHECK (length(secret_blob) > 0),
        created_at     TEXT    NOT NULL,
        updated_at     TEXT    NOT NULL,
        UNIQUE (network_id, name),
        CHECK (CASE version WHEN '3' THEN user_name IS NOT NULL AND level IS NOT NULL ELSE user_name IS NULL AND level IS NULL END),
        CHECK (version = '3' OR (auth_protocol IS NULL AND priv_protocol IS NULL)),
        CHECK (version = '2c' OR ((auth_protocol IS NULL) = (level = 'noAuthNoPriv'))),
        CHECK (version = '2c' OR ((priv_protocol IS NULL) = (level <> 'authPriv')))
      ) STRICT;
      CREATE INDEX idx_snmp_credentials_network ON snmp_credentials (network_id);
    `,
  },
  {
    // Fase 13 (monitoreo): línea base, eventos de cambio y programaciones. discovery_runs suma
    // schedule_id (nulo en los relevamientos manuales). activity_log se reconstruye para admitir
    // las acciones nuevas (el CHECK no se puede cambiar con ALTER TABLE), como en v5.
    version: 6,
    name: 'monitoring',
    rebuildsTables: true,
    sql: `
      CREATE TABLE monitor_schedules (
        id                  INTEGER PRIMARY KEY,
        network_id          INTEGER NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
        reference_run_id    INTEGER REFERENCES discovery_runs (id) ON DELETE SET NULL,
        scope_json          TEXT    NOT NULL,
        methods_json        TEXT    NOT NULL,
        interval_minutes    INTEGER NOT NULL CHECK (interval_minutes >= 60),
        valid_until         TEXT    NOT NULL,
        authorized_by       TEXT    NOT NULL CHECK (length(trim(authorized_by)) > 0),
        authorization_note  TEXT,
        gateway_mac         TEXT,
        status              TEXT    NOT NULL CHECK (status IN ('active', 'paused', 'expired')),
        next_run_at         TEXT,
        created_at          TEXT    NOT NULL,
        updated_at          TEXT    NOT NULL
      ) STRICT;
      CREATE INDEX idx_monitor_schedules_network ON monitor_schedules (network_id);

      ALTER TABLE discovery_runs ADD COLUMN schedule_id INTEGER REFERENCES monitor_schedules (id) ON DELETE SET NULL;

      CREATE TABLE baseline_devices (
        id           INTEGER PRIMARY KEY,
        network_id   INTEGER NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
        identity     TEXT    NOT NULL CHECK (identity GLOB 'mac:*' OR identity GLOB 'ip:*'),
        approved_at  TEXT    NOT NULL,
        note         TEXT,
        UNIQUE (network_id, identity)
      ) STRICT;

      CREATE TABLE monitor_events (
        id             INTEGER PRIMARY KEY,
        network_id     INTEGER NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
        before_run_id  INTEGER REFERENCES discovery_runs (id) ON DELETE SET NULL,
        after_run_id   INTEGER REFERENCES discovery_runs (id) ON DELETE SET NULL,
        kind           TEXT    NOT NULL CHECK (kind IN ('new', 'returned', 'missing', 'ip-changed', 'mac-changed', 'name-changed', 'ports-opened', 'ports-closed', 'type-changed', 'snmp-name-changed', 'snmp-location-changed', 'snmp-vlan-changed', 'snmp-link-added', 'snmp-link-removed')),
        identity       TEXT    NOT NULL,
        fingerprint    TEXT    NOT NULL,
        certainty      TEXT    NOT NULL CHECK (certainty IN ('confirmed', 'probable', 'possible', 'unverifiable')),
        detail_json    TEXT    NOT NULL,
        status         TEXT    NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'reviewed', 'expected')),
        status_note    TEXT,
        created_at     TEXT    NOT NULL,
        updated_at     TEXT    NOT NULL,
        UNIQUE (network_id, fingerprint)
      ) STRICT;
      CREATE INDEX idx_monitor_events_network ON monitor_events (network_id, status);

      CREATE TABLE activity_log_v6 (
        id           INTEGER PRIMARY KEY,
        at           TEXT    NOT NULL,
        network_id   INTEGER REFERENCES networks (id) ON DELETE SET NULL,
        action       TEXT    NOT NULL CHECK (action IN ('network-created', 'network-updated', 'network-deleted', 'run-authorized', 'run-finished', 'proposal-version-created', 'proposal-accepted', 'plan-generated', 'export', 'credential-created', 'credential-updated', 'credential-deleted', 'baseline-approved', 'baseline-removed', 'schedule-created', 'schedule-updated', 'schedule-deleted', 'run-skipped')),
        detail_json  TEXT    NOT NULL
      ) STRICT;
      INSERT INTO activity_log_v6 SELECT * FROM activity_log;
      DROP TABLE activity_log;
      ALTER TABLE activity_log_v6 RENAME TO activity_log;
      CREATE INDEX idx_activity_log_at ON activity_log (at);
      CREATE TRIGGER activity_log_immutable BEFORE UPDATE OF at, action, detail_json ON activity_log
      BEGIN SELECT RAISE(ABORT, 'el registro de actividad no se modifica'); END;
    `,
  },
]);
