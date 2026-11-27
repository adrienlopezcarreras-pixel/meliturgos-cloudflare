/**
 * Server-side D1 status reader for the MCP read-only tool.
 * This module does NOT authenticate requests. Only pass it to handleCompanionMcp
 * after a separately verified OAuth owner identity has been established.
 * Never accept a computer_id or database selector from the MCP caller.
 */
export async function readCompanionStatusFromD1(env, now = Date.now()) {
  if (!env?.DB?.prepare) throw new Error("COMPANION_DB_UNAVAILABLE");
  const result = await env.DB.prepare(
    `SELECT name, halted, last_seen_at,
      CASE WHEN platform = 'windows' AND json_valid(metadata)
        THEN json_extract(metadata, '$.engine_version') END AS engine_version,
      CASE WHEN platform = 'windows' AND json_valid(metadata)
        THEN json_extract(metadata, '$.engine_direct_heartbeat_at') END AS engine_seen
      FROM computer_devices ORDER BY last_seen_at DESC LIMIT 20`
  ).all();
  if (!Array.isArray(result?.results)) throw new Error("COMPANION_STATUS_UNAVAILABLE");
  const devices = result.results.map(row => {
    const lastSeen = Number(row?.last_seen_at);
    const validTime = Number.isFinite(lastSeen) && lastSeen > 0 && lastSeen <= now;
    const engineSeen = row?.engine_seen;
    const version = row?.engine_version;
    const freshEngine = Number.isSafeInteger(engineSeen) && engineSeen > 0 &&
      engineSeen <= now && now - engineSeen < 35_000;
    return {
      name: String(row?.name || "").slice(0, 120),
      halted: Number(row?.halted) === 1,
      online: validTime && now - lastSeen < 35_000,
      last_seen_at: validTime ? lastSeen : 0,
      ...(freshEngine && typeof version === "string" && /^\d{1,5}(?:\.\d{1,5}){2,3}$/.test(version)
        ? { engine_version: version, engine_heartbeat_at: engineSeen } : {})
    };
  });
  return { devices };
}
