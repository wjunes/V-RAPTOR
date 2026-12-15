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
  {
    // Fase 14 (análisis Wi-Fi e informe para el cliente). Un escaneo puede no estar asociado a
    // una red (network_id nulo). Lo visto en cada escaneo es inmutable, como las observaciones.
    // Nunca se guardan los IE en crudo (pueden traer nombres o modelos de equipos).
    // activity_log se reconstruye para las acciones nuevas, como en v5 y v6.
    version: 7,
    name: 'wifi-and-client-report',
    rebuildsTables: true,
    sql: `
      CREATE TABLE wifi_scans (
        id               INTEGER PRIMARY KEY,
        network_id       INTEGER REFERENCES networks (id) ON DELETE SET NULL,
        location         TEXT    CHECK (location IS NULL OR length(trim(location)) > 0),
        source           TEXT    CHECK (source IS NULL OR source IN ('wlanapi', 'netsh', 'nmcli')),
        fresh            INTEGER NOT NULL CHECK (fresh IN (0, 1)),
        status           TEXT    NOT NULL CHECK (status IN ('completed', 'failed', 'cancelled', 'timeout')),
        message          TEXT,
        interfaces_json  TEXT    NOT NULL,
        errors_json      TEXT    NOT NULL,
        bss_count        INTEGER NOT NULL CHECK (bss_count >= 0),
        started_at       TEXT    NOT NULL,
        duration_ms      INTEGER
      ) STRICT;
      CREATE INDEX idx_wifi_scans_network ON wifi_scans (network_id, started_at);
      CREATE INDEX idx_wifi_scans_started ON wifi_scans (started_at);

      CREATE TABLE wifi_bss (
        id                   INTEGER PRIMARY KEY,
        scan_id              INTEGER NOT NULL REFERENCES wifi_scans (id) ON DELETE CASCADE,
        interface            TEXT,
        ssid                 TEXT,
        hidden               INTEGER NOT NULL CHECK (hidden IN (0, 1)),
        bssid                TEXT,
        rssi_dbm             INTEGER CHECK (rssi_dbm IS NULL OR rssi_dbm < 0),
        signal_percent       INTEGER CHECK (signal_percent IS NULL OR signal_percent BETWEEN 0 AND 100),
        frequency_mhz        INTEGER,
        band                 TEXT    CHECK (band IS NULL OR band IN ('2.4', '5', '6')),
        channel              INTEGER,
        width_mhz            INTEGER CHECK (width_mhz IS NULL OR width_mhz IN (20, 40, 80, 160, 320)),
        center_channel       INTEGER,
        security_protocol    TEXT    CHECK (security_protocol IS NULL OR security_protocol IN ('open', 'owe', 'wep', 'wpa', 'wpa2', 'wpa3', 'wpa2/wpa3')),
        security_auth        TEXT    CHECK (security_auth IS NULL OR security_auth IN ('personal', 'enterprise')),
        ciphers_json         TEXT,
        standard             TEXT,
        stations             INTEGER,
        utilization_percent  REAL,
        connected            INTEGER NOT NULL CHECK (connected IN (0, 1))
      ) STRICT;
      CREATE INDEX idx_wifi_bss_scan ON wifi_bss (scan_id);
      CREATE INDEX idx_wifi_bss_bssid ON wifi_bss (bssid);
      CREATE TRIGGER wifi_bss_immutable BEFORE UPDATE ON wifi_bss
      BEGIN SELECT RAISE(ABORT, 'lo visto en un escaneo no se modifica'); END;

      CREATE TABLE network_ssids (
        id          INTEGER PRIMARY KEY,
        network_id  INTEGER NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
        ssid        TEXT    NOT NULL CHECK (length(ssid) BETWEEN 1 AND 32),
        guest       INTEGER NOT NULL DEFAULT 0 CHECK (guest IN (0, 1)),
        note        TEXT,
        created_at  TEXT    NOT NULL,
        updated_at  TEXT    NOT NULL,
        UNIQUE (network_id, ssid)
      ) STRICT;

      CREATE TABLE wifi_bssid_approvals (
        id           INTEGER PRIMARY KEY,
        network_id   INTEGER NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
        bssid        TEXT    NOT NULL CHECK (bssid GLOB '[0-9A-F][0-9A-F]:[0-9A-F][0-9A-F]:[0-9A-F][0-9A-F]:[0-9A-F][0-9A-F]:[0-9A-F][0-9A-F]:[0-9A-F][0-9A-F]'),
        ssid         TEXT,
        approved_at  TEXT    NOT NULL,
        note         TEXT,
        UNIQUE (network_id, bssid)
      ) STRICT;

      CREATE TABLE client_reports (
        id            INTEGER PRIMARY KEY,
        network_id    INTEGER NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
        kind          TEXT    NOT NULL CHECK (kind IN ('draft', 'generated')),
        options_json  TEXT    NOT NULL,
        conclusions   TEXT,
        format        TEXT    CHECK (format IS NULL OR format IN ('pdf', 'markdown', 'json')),
        sha256        TEXT    CHECK (sha256 IS NULL OR length(sha256) = 64),
        created_at    TEXT    NOT NULL,
        updated_at    TEXT    NOT NULL,
        CHECK ((kind = 'generated') = (format IS NOT NULL AND sha256 IS NOT NULL))
      ) STRICT;
      CREATE UNIQUE INDEX idx_client_reports_draft ON client_reports (network_id) WHERE kind = 'draft';
      CREATE INDEX idx_client_reports_network ON client_reports (network_id, created_at);
      CREATE TRIGGER client_reports_generated_immutable BEFORE UPDATE ON client_reports WHEN OLD.kind = 'generated'
      BEGIN SELECT RAISE(ABORT, 'un informe generado no se modifica'); END;

      CREATE TABLE activity_log_v7 (
        id           INTEGER PRIMARY KEY,
        at           TEXT    NOT NULL,
        network_id   INTEGER REFERENCES networks (id) ON DELETE SET NULL,
        action       TEXT    NOT NULL CHECK (action IN ('network-created', 'network-updated', 'network-deleted', 'run-authorized', 'run-finished', 'proposal-version-created', 'proposal-accepted', 'plan-generated', 'export', 'credential-created', 'credential-updated', 'credential-deleted', 'baseline-approved', 'baseline-removed', 'schedule-created', 'schedule-updated', 'schedule-deleted', 'run-skipped', 'wifi-scan-finished', 'wifi-scan-deleted', 'ssid-added', 'ssid-updated', 'ssid-removed', 'bssid-approved', 'bssid-removed', 'report-generated')),
        detail_json  TEXT    NOT NULL
      ) STRICT;
      INSERT INTO activity_log_v7 SELECT * FROM activity_log;
      DROP TABLE activity_log;
      ALTER TABLE activity_log_v7 RENAME TO activity_log;
      CREATE INDEX idx_activity_log_at ON activity_log (at);
      CREATE TRIGGER activity_log_immutable BEFORE UPDATE OF at, action, detail_json ON activity_log
      BEGIN SELECT RAISE(ABORT, 'el registro de actividad no se modifica'); END;
    `,
  },
  {
    // Fase 15 (Network Intelligence), bloque 15.2. Valores permitidos: src/core/topology-model.js.
    // observations admite el método 'api' y activity_log las acciones de credenciales de API y de
    // huellas TLS (se reconstruyen, como en v5 a v7). Tablas nuevas:
    // - api_credentials: credenciales de API de solo lectura; el secreto solo cifrado por
    //   safeStorage (secret_blob), como snmp_credentials. Se usan desde el bloque 15.8.
    // - tls_pins: huella SHA-256 del certificado de un equipo, aceptada por el usuario (N-D5).
    // - intel_discrepancies: solo el estado que el usuario da a una discrepancia; la discrepancia
    //   misma se recalcula al leer (desde 15.6).
    version: 8,
    name: 'network-intelligence',
    rebuildsTables: true,
    sql: `
      CREATE TABLE observations_v8 (
        id           INTEGER PRIMARY KEY,
        run_id       INTEGER NOT NULL REFERENCES discovery_runs (id) ON DELETE CASCADE,
        observed_at  TEXT    NOT NULL,
        method       TEXT    NOT NULL CHECK (method IN ('interface', 'route', 'neighbor', 'icmp', 'tcp', 'dns', 'snmp', 'api')),
        ip           TEXT,
        mac          TEXT,
        hostname     TEXT,
        data_json    TEXT    NOT NULL
      ) STRICT;
      INSERT INTO observations_v8 SELECT * FROM observations;
      DROP TABLE observations;
      ALTER TABLE observations_v8 RENAME TO observations;
      CREATE INDEX idx_observations_run ON observations (run_id);
      CREATE INDEX idx_observations_ip ON observations (ip);
      CREATE TRIGGER observations_immutable BEFORE UPDATE ON observations
      BEGIN SELECT RAISE(ABORT, 'las observaciones no se modifican'); END;

      CREATE TABLE activity_log_v8 (
        id           INTEGER PRIMARY KEY,
        at           TEXT    NOT NULL,
        network_id   INTEGER REFERENCES networks (id) ON DELETE SET NULL,
        action       TEXT    NOT NULL CHECK (action IN ('network-created', 'network-updated', 'network-deleted', 'run-authorized', 'run-finished', 'proposal-version-created', 'proposal-accepted', 'plan-generated', 'export', 'credential-created', 'credential-updated', 'credential-deleted', 'baseline-approved', 'baseline-removed', 'schedule-created', 'schedule-updated', 'schedule-deleted', 'run-skipped', 'wifi-scan-finished', 'wifi-scan-deleted', 'ssid-added', 'ssid-updated', 'ssid-removed', 'bssid-approved', 'bssid-removed', 'report-generated', 'api-credential-created', 'api-credential-updated', 'api-credential-deleted', 'tls-pin-accepted', 'tls-pin-changed')),
        detail_json  TEXT    NOT NULL
      ) STRICT;
      INSERT INTO activity_log_v8 SELECT * FROM activity_log;
      DROP TABLE activity_log;
      ALTER TABLE activity_log_v8 RENAME TO activity_log;
      CREATE INDEX idx_activity_log_at ON activity_log (at);
      CREATE TRIGGER activity_log_immutable BEFORE UPDATE OF at, action, detail_json ON activity_log
      BEGIN SELECT RAISE(ABORT, 'el registro de actividad no se modifica'); END;

      CREATE TABLE api_credentials (
        id           INTEGER PRIMARY KEY,
        network_id   INTEGER NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
        name         TEXT    NOT NULL COLLATE NOCASE CHECK (length(trim(name)) > 0),
        adapter      TEXT    NOT NULL CHECK (length(adapter) BETWEEN 2 AND 40 AND adapter NOT GLOB '*[^a-z0-9-]*'),
        auth_kind    TEXT    NOT NULL CHECK (auth_kind IN ('token', 'basic')),
        user_name    TEXT,
        port         INTEGER CHECK (port IS NULL OR port BETWEEN 1 AND 65535),
        secret_blob  BLOB    NOT NULL CHECK (length(secret_blob) > 0),
        created_at   TEXT    NOT NULL,
        updated_at   TEXT    NOT NULL,
        UNIQUE (network_id, name),
        CHECK ((auth_kind = 'basic') = (user_name IS NOT NULL AND length(trim(user_name)) > 0))
      ) STRICT;
      CREATE INDEX idx_api_credentials_network ON api_credentials (network_id);

      CREATE TABLE tls_pins (
        id           INTEGER PRIMARY KEY,
        network_id   INTEGER NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
        ip           TEXT    NOT NULL CHECK (length(ip) > 0),
        port         INTEGER NOT NULL CHECK (port BETWEEN 1 AND 65535),
        sha256       TEXT    NOT NULL CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
        note         TEXT,
        accepted_at  TEXT    NOT NULL,
        UNIQUE (network_id, ip, port)
      ) STRICT;

      CREATE TABLE intel_discrepancies (
        id           INTEGER PRIMARY KEY,
        network_id   INTEGER NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
        fingerprint  TEXT    NOT NULL CHECK (length(fingerprint) > 0),
        status       TEXT    NOT NULL CHECK (status IN ('open', 'reviewed', 'expected', 'false-positive')),
        note         TEXT,
        updated_at   TEXT    NOT NULL,
        UNIQUE (network_id, fingerprint)
      ) STRICT;
    `,
  },
  {
    // Fase 15, bloque 15.9.1 (decisión A-D1): discovery_runs admite el tipo 'api', la consulta por
    // API de los equipos. Se reconstruye como en v5, con las mismas columnas en el mismo orden
    // (schedule_id, de v6, al final). Ningún dato cambia.
    version: 9,
    name: 'api-runs',
    rebuildsTables: true,
    sql: `
      CREATE TABLE discovery_runs_v9 (
        id                  INTEGER PRIMARY KEY,
        network_id          INTEGER NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
        kind                TEXT    NOT NULL CHECK (kind IN ('discovery', 'isolation', 'snmp', 'api')),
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
        details_json        TEXT    NOT NULL,
        schedule_id         INTEGER REFERENCES monitor_schedules (id) ON DELETE SET NULL
      ) STRICT;
      INSERT INTO discovery_runs_v9 SELECT * FROM discovery_runs;
      DROP TABLE discovery_runs;
      ALTER TABLE discovery_runs_v9 RENAME TO discovery_runs;
      CREATE INDEX idx_discovery_runs_network ON discovery_runs (network_id, started_at);
    `,
  },
  {
    // Fase 15, bloque 15.9.2: el VDOM de FortiOS que lee una credencial de API (nulo = 'root').
    // No es un secreto: se cambia sin volver a escribir el token. Columna nueva, sin reconstruir.
    version: 10,
    name: 'api-credential-vdom',
    sql: `
      ALTER TABLE api_credentials ADD COLUMN vdom TEXT CHECK (vdom IS NULL OR (length(vdom) BETWEEN 1 AND 31 AND vdom NOT GLOB '*[^A-Za-z0-9_-]*'));
    `,
  },
]);
