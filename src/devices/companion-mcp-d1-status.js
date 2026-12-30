import { isCompanionQueueState, isCompanionReceiptDeliveryState, isCompanionObservationBlockedQueueState } from "./companion-receipt-diagnostics.js";

/**
 * Server-side D1 status reader for the MCP read-only tool.
 * This module does NOT authenticate requests. Only pass it to handleCompanionMcp
 * after a separately verified OAuth owner identity has been established.
 * Never accept a computer_id or database selector from the MCP caller.
 */
const DEVICE_LIMIT = 20;
export const COMPANION_OBSERVATION_HEARTBEAT_MAX_AGE_MS = 20_000;

export async function readCompanionStatusFromD1(env, now = Date.now()) {
  if (!env?.DB?.prepare) throw new Error("COMPANION_DB_UNAVAILABLE");
  const result = await env.DB.prepare(
    `SELECT name, halted, last_seen_at, id, platform,
      CASE WHEN json_valid(metadata)
        THEN json_extract(metadata, '$.association_archived_at') END AS archived_at,
      CASE WHEN platform = 'windows' AND json_valid(metadata)
        THEN json_extract(metadata, '$.engine_version') END AS engine_version,
      CASE WHEN platform = 'windows' AND json_valid(metadata)
        THEN json_extract(metadata, '$.engine_direct_heartbeat_at') END AS engine_seen,
      CASE WHEN platform = 'windows' AND json_valid(metadata)
        THEN json_extract(metadata, '$.local_control_grant') END AS local_control_grant,
      CASE WHEN platform = 'windows' AND json_valid(metadata)
        THEN json_extract(metadata, '$.engine_heartbeat_at') END AS observation_engine_seen,
      CASE WHEN platform = 'windows' AND json_valid(metadata)
        THEN json_extract(metadata, '$.supervisor_heartbeat_at') END AS supervisor_seen,
      CASE WHEN platform = 'windows' AND json_valid(metadata)
        THEN json_extract(metadata, '$.version') END AS supervisor_version,
      CASE WHEN platform = 'windows' AND json_valid(metadata)
        THEN json_extract(metadata, '$.heartbeat_diag.wake_state') END AS wake_state,
      CASE WHEN platform = 'windows' AND json_valid(metadata)
        THEN json_extract(metadata, '$.heartbeat_diag.wake_failure') END AS wake_failure,
      CASE WHEN platform = 'windows' AND json_valid(metadata)
        THEN json_extract(metadata, '$.heartbeat_diag.receipt_delivery') END AS receipt_delivery,
      CASE WHEN platform = 'windows' AND json_valid(metadata)
        THEN json_extract(metadata, '$.heartbeat_diag.receipt_failure') END AS receipt_failure
      , CASE WHEN platform = 'windows' AND json_valid(metadata)
        THEN json_extract(metadata, '$.heartbeat_diag.receipt_http_status') END AS receipt_http_status
      , CASE WHEN platform = 'windows' AND json_valid(metadata)
        THEN json_extract(metadata, '$.command_queue_diag.state') END AS command_queue_state
      , CASE WHEN platform = 'windows' AND json_valid(metadata)
        THEN json_extract(metadata, '$.command_queue_diag.received_at') END AS command_queue_seen
      , CASE WHEN platform = 'windows' AND json_valid(metadata)
        THEN json_extract(metadata, '$.engine_refresh_status') END AS engine_refresh_status
      , CASE WHEN platform = 'windows' AND json_valid(metadata)
        THEN json_extract(metadata, '$.engine_refresh_at') END AS engine_refresh_at
      , CASE WHEN platform = 'windows' AND json_valid(metadata) THEN
          CASE WHEN json_type(metadata, '$.engine_refresh_error') = 'text'
            AND json_extract(metadata, '$.engine_refresh_status') IN ('FAILED','RESTART_FAILED')
          THEN CASE
            WHEN json_extract(metadata, '$.engine_refresh_status') = 'RESTART_FAILED'
              AND json_extract(metadata, '$.engine_refresh_error') IN ('ENGINE_RESTART_UNCONFIRMED','MOTEUR_NON_DEMARRE')
              THEN 'restart_unconfirmed'
            -- The native VIA downloader emits these exact machine codes, not
            -- exception type prefixes. Classify them without exposing the code,
            -- its numeric status, or any raw exception text.
            WHEN json_extract(metadata, '$.engine_refresh_status') = 'FAILED'
              AND json_extract(metadata, '$.engine_refresh_error') = 'ENGINE_DOWNLOAD_HTTP_404'
              THEN 'distribution_unavailable'
            WHEN json_extract(metadata, '$.engine_refresh_status') = 'FAILED'
              AND (json_extract(metadata, '$.engine_refresh_error') = 'ENGINE_DOWNLOAD_TRANSPORT_FAILED'
                OR json_extract(metadata, '$.engine_refresh_error') GLOB 'ENGINE_DOWNLOAD_HTTP_[1-5][0-9][0-9]')
              THEN 'network_or_http'
            ELSE CASE
              CASE json_extract(metadata, '$.engine_refresh_status')
                WHEN 'FAILED' THEN substr(json_extract(metadata, '$.engine_refresh_error'),1,
                  instr(json_extract(metadata, '$.engine_refresh_error'), ': ') - 1)
                WHEN 'RESTART_FAILED' THEN json_extract(metadata, '$.engine_refresh_error')
              END
              WHEN 'WebException' THEN 'network_or_http'
              WHEN 'HttpRequestException' THEN 'network_or_http'
              WHEN 'SocketException' THEN 'network_or_http'
              WHEN 'UnauthorizedAccessException' THEN 'access_denied'
              WHEN 'IOException' THEN 'storage_or_io'
              WHEN 'FileNotFoundException' THEN 'path_unavailable'
              WHEN 'DirectoryNotFoundException' THEN 'path_unavailable'
              WHEN 'CryptographicException' THEN 'cryptographic_failure'
              WHEN 'SecurityException' THEN 'security_denied'
              WHEN 'TimeoutException' THEN 'timeout'
              WHEN 'Win32Exception' THEN 'native_operation'
              WHEN 'InvalidOperationException' THEN 'operation_failure'
              ELSE 'unclassified'
            END
          END END
        END AS engine_refresh_error_category
      , CASE WHEN platform = 'windows' AND json_valid(metadata)
        THEN CASE json_type(metadata, '$.remote_access_enabled') WHEN 'true' THEN 1 WHEN 'false' THEN 0 END END AS remote_access_flag
      , CASE WHEN platform = 'windows' AND json_valid(allowed_apps)
        THEN CASE WHEN json_type(allowed_apps) = 'array'
          THEN EXISTS (SELECT 1 FROM json_each(computer_devices.allowed_apps)
            WHERE type = 'text' AND value = 'powershell') END END AS powershell_opt_in_flag
      FROM computer_devices ORDER BY archived_at IS NOT NULL, last_seen_at DESC, id ASC LIMIT ${DEVICE_LIMIT + 1}`
  ).all();
  if (!Array.isArray(result?.results)) throw new Error("COMPANION_STATUS_UNAVAILABLE");
  const devices = result.results.slice(0, DEVICE_LIMIT).map(row => {
    const lastSeen = Number(row?.last_seen_at);
    const validTime = Number.isFinite(lastSeen) && lastSeen > 0 && lastSeen <= now;
    const engineSeen = row?.engine_seen;
    const version = row?.engine_version;
    const observationSeen = row?.observation_engine_seen;
    const observationAge = Number.isSafeInteger(observationSeen) && observationSeen > 0 && observationSeen <= now
      ? now - observationSeen : null;
    const freshEngine = Number.isSafeInteger(engineSeen) && engineSeen > 0 &&
      engineSeen <= now && now - engineSeen < 35_000;
    const online = validTime && now - lastSeen < 35_000;
    const supervisorSeen = row?.supervisor_seen;
    const freshSupervisor = Number.isSafeInteger(supervisorSeen) && supervisorSeen > 0 &&
      supervisorSeen <= now && now - supervisorSeen < 35_000;
    const windowsPresence = !online ? "offline" : freshEngine ? "engine_online" :
      freshSupervisor ? "supervisor_only" : "engine_unconfirmed";
    const queueFresh = online && freshEngine &&
      Number.isSafeInteger(row?.command_queue_seen) && row.command_queue_seen > 0 &&
      row.command_queue_seen <= now &&
      now - row.command_queue_seen <= COMPANION_OBSERVATION_HEARTBEAT_MAX_AGE_MS &&
      isCompanionQueueState(row.command_queue_state);
    // Presence and execution readiness are separate. No state here is a grant
    // or proof that a command has actually been claimed or executed.
    const executionReadiness = row?.archived_at ? "archived"
      : Number(row?.halted) === 1 ? "halted"
      : !online ? "offline"
      : !freshEngine || observationAge === null || observationAge > COMPANION_OBSERVATION_HEARTBEAT_MAX_AGE_MS ? "unconfirmed"
      : row.remote_access_flag === 0 ? "local_access_disabled"
      : row.remote_access_flag !== 1 ? "unconfirmed"
      : isCompanionReceiptDeliveryState(row?.receipt_delivery) &&
        ["retry_pending","quarantined","journal_unavailable"].includes(row.receipt_delivery) ? "receipt_recovery_required"
      : !queueFresh ? "queue_unconfirmed"
      : isCompanionObservationBlockedQueueState(row.command_queue_state) ? "queue_recovery_required"
      : row.command_queue_state === "halted" ? "halted"
      : row.command_queue_state === "executing" ? "busy"
      : ["idle","completed"].includes(row.command_queue_state) ? "queue_reported_ready"
      : "queue_unconfirmed";
    // This is a read-only diagnostic, not authorization. The owner API still
    // enforces the exact-device Broker grant and rechecks local consent at execution.
    const localPowerShellReadiness = Number.isSafeInteger(row?.archived_at) && row.archived_at > 0
      ? "archived"
      : Number(row?.halted) === 1 ? "halted"
      : !online ? "offline"
      : !freshEngine || observationAge === null || observationAge > COMPANION_OBSERVATION_HEARTBEAT_MAX_AGE_MS ? "engine_unconfirmed"
      : row.remote_access_flag === 0 ? "remote_access_disabled"
      : row.powershell_opt_in_flag === 0 ? "local_opt_in_missing"
      : row.remote_access_flag === 1 && row.powershell_opt_in_flag === 1 ? "local_prerequisites_met"
      : "consent_unconfirmed";
    return {
      name: String(row?.name || "").slice(0, 120),
      ...(typeof row?.id === "string" && row.id ? { computer_id: row.id } : {}),
      ...(typeof row?.platform === "string" && row.platform ? { platform: row.platform.slice(0, 32) } : {}),
      halted: Number(row?.halted) === 1,
      ...(Number.isSafeInteger(row?.archived_at) && row.archived_at > 0 && row.archived_at <= now
        ? { archived: true, archived_at: row.archived_at } : {}),
      online,
      ...(row?.platform === "windows" ? { windows_presence: windowsPresence,
        observation_heartbeat_age_ms: observationAge,
        observation_heartbeat_fresh: observationAge !== null && observationAge <= COMPANION_OBSERVATION_HEARTBEAT_MAX_AGE_MS,
        powershell_local_readiness: localPowerShellReadiness,
        execution_readiness: executionReadiness } : {}),
      last_seen_at: validTime ? lastSeen : 0,
      ...(row?.platform === "windows" && queueFresh
        ? { command_queue_state: row.command_queue_state, command_queue_observed_at: row.command_queue_seen } : {}),
      ...(online && freshEngine && isCompanionReceiptDeliveryState(row?.receipt_delivery)
        ? { receipt_delivery: row.receipt_delivery,
          ...(row.receipt_delivery === "retry_pending" &&
            ["ack_mismatch", "http_rejected", "transport_or_local_failure"].includes(row.receipt_failure)
            ? { receipt_failure: row.receipt_failure,
                ...(row.receipt_failure === "http_rejected" && Number.isInteger(row.receipt_http_status) && row.receipt_http_status >= 400 && row.receipt_http_status <= 599
                  ? { receipt_http_status: row.receipt_http_status } : {}) } : {}) } : {}),
      ...(online && freshEngine && Number(row?.halted) !== 1 && ["active", "legacy", "inactive"].includes(row?.local_control_grant)
        ? { local_control_grant: row.local_control_grant } : {}),
      ...(online && freshEngine && ["connected", "http_fallback"].includes(row?.wake_state)
        ? { wake_state: row.wake_state,
          ...(["socket_closed", "connect_timeout", "transport_failure", "wake_dns_failure", "wake_tls_failure", "wake_http_rejected", "wake_network_failure", "wake_protocol_error", "wake_receive_failure", "wake_connect_failure"].includes(row.wake_failure)
            ? { wake_failure: row.wake_failure } : {}) } : {}),
      ...(row?.platform === "windows" && online && freshSupervisor &&
        typeof row?.supervisor_version === "string" && /^\d{1,5}(?:\.\d{1,5}){2,3}$/.test(row.supervisor_version)
        ? { desktop_version: row.supervisor_version, desktop_heartbeat_at: supervisorSeen } : {}),
      // Only bounded supervisor states, never raw exception text or local paths.
      // An old attempt can explain a failure, but is not proof of a new engine.
      ...(row?.platform === "windows" && online && freshSupervisor &&
        !row.archived_at &&
        ["NOT_RUN","NOT_CONFIGURED","CHECKING","INVALID_REMOTE_PAYLOAD","INVALID_REMOTE_CONTRACT",
          "ENGINE_VERSION_REJECTED","CURRENT","SIGNATURE_REJECTED","SYNTAX_REJECTED","FAILED","RESTART_FAILED","UPDATED"].includes(row.engine_refresh_status)
        ? { engine_refresh_status: row.engine_refresh_status,
          ...(Number.isSafeInteger(row.engine_refresh_at) && row.engine_refresh_at > 0 &&
            row.engine_refresh_at <= supervisorSeen && row.engine_refresh_at <= now
            ? { engine_refresh_at: row.engine_refresh_at,
              // Classification is produced by D1 without selecting exception
              // text. Even an unexpected database result cannot leak a value.
              ...(['FAILED','RESTART_FAILED'].includes(row.engine_refresh_status) &&
                ['network_or_http','access_denied','storage_or_io','path_unavailable',
                  'cryptographic_failure','security_denied','timeout','native_operation',
                  'operation_failure','restart_unconfirmed','distribution_unavailable','unclassified'].includes(row.engine_refresh_error_category)
                ? { engine_refresh_error_category: row.engine_refresh_error_category } : {}) } : {}) } : {}),
      ...(freshEngine && typeof version === "string" && /^\d{1,5}(?:\.\d{1,5}){2,3}$/.test(version)
        ? { engine_version: version, engine_heartbeat_at: engineSeen } : {})
    };
  });
  return { devices, truncated: result.results.length > DEVICE_LIMIT };
}
