import { D1Database } from '@cloudflare/workers-types';

export interface TelemetryPingInput {
  machineId?: string;
  version?: string;
  os?: string;
  licenseStatus?: string;
  aeVersion?: string;
}

async function ensureTelemetryTable(db: D1Database): Promise<void> {
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS plugin_telemetry (
        machine_id TEXT PRIMARY KEY,
        plugin_version TEXT,
        os TEXT,
        license_status TEXT,
        ae_version TEXT,
        first_seen_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        launch_count INTEGER NOT NULL DEFAULT 1
      )`
    )
    .run();
}

export async function recordTelemetryPing(
  db: D1Database,
  input: TelemetryPingInput
): Promise<{ success: boolean }> {
  const machineId = String(input.machineId || '').trim().slice(0, 128);
  if (!machineId) {
    return { success: false };
  }

  await ensureTelemetryTable(db);

  const now = new Date().toISOString();
  const pluginVersion = String(input.version || 'unknown').trim().slice(0, 32);
  const os = String(input.os || 'unknown').trim().toLowerCase().slice(0, 16);
  let licenseStatus = String(input.licenseStatus || 'trial').trim().toLowerCase().slice(0, 16);
  // Server-side truth check: only mark 'active' (Paid) if this machine_id has an active license_activations row
  try {
    const act = await db
      .prepare(`SELECT 1 AS ok FROM license_activations WHERE machine_id = ? AND is_active = 1 LIMIT 1`)
      .bind(machineId)
      .first<any>();
    if (act && act.ok) {
      licenseStatus = 'active';
    } else if (licenseStatus === 'active') {
      licenseStatus = 'trial';
    }
  } catch (e) {}
  const aeVersion = String(input.aeVersion || '').trim().slice(0, 32);

  await db
    .prepare(
      `INSERT INTO plugin_telemetry (
        machine_id, plugin_version, os, license_status, ae_version, first_seen_at, last_seen_at, launch_count
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 1)
      ON CONFLICT(machine_id) DO UPDATE SET
        plugin_version = excluded.plugin_version,
        os = excluded.os,
        license_status = excluded.license_status,
        ae_version = CASE WHEN excluded.ae_version != '' THEN excluded.ae_version ELSE plugin_telemetry.ae_version END,
        last_seen_at = excluded.last_seen_at,
        launch_count = plugin_telemetry.launch_count + 1`
    )
    .bind(machineId, pluginVersion, os, licenseStatus, aeVersion, now, now)
    .run();

  return { success: true };
}

export async function getTelemetrySummary(db: D1Database) {
  await ensureTelemetryTable(db);

  const nowMs = Date.now();
  const cutoff24h = new Date(nowMs - 24 * 60 * 60 * 1000).toISOString();
  const cutoff7d = new Date(nowMs - 7 * 24 * 60 * 60 * 1000).toISOString();
  const cutoff30d = new Date(nowMs - 30 * 24 * 60 * 60 * 1000).toISOString();

  const totals = await db
    .prepare(
      `SELECT
        COUNT(*) AS total_unique,
        COALESCE(SUM(CASE WHEN pt.last_seen_at >= ? THEN 1 ELSE 0 END), 0) AS active_24h,
        COALESCE(SUM(CASE WHEN pt.last_seen_at >= ? THEN 1 ELSE 0 END), 0) AS active_7d,
        COALESCE(SUM(CASE WHEN pt.last_seen_at >= ? THEN 1 ELSE 0 END), 0) AS active_30d,
        COALESCE(SUM(CASE WHEN EXISTS (
          SELECT 1 FROM license_activations la WHERE la.machine_id = pt.machine_id AND la.is_active = 1
        ) THEN 1 ELSE 0 END), 0) AS paid_users,
        COALESCE(SUM(CASE WHEN NOT EXISTS (
          SELECT 1 FROM license_activations la WHERE la.machine_id = pt.machine_id AND la.is_active = 1
        ) AND pt.license_status != 'expired' THEN 1 ELSE 0 END), 0) AS trial_users,
        COALESCE(SUM(CASE WHEN NOT EXISTS (
          SELECT 1 FROM license_activations la WHERE la.machine_id = pt.machine_id AND la.is_active = 1
        ) AND pt.license_status = 'expired' THEN 1 ELSE 0 END), 0) AS expired_users,
        COALESCE(SUM(CASE WHEN pt.os = 'mac' THEN 1 ELSE 0 END), 0) AS mac_users,
        COALESCE(SUM(CASE WHEN pt.os = 'win' THEN 1 ELSE 0 END), 0) AS win_users,
        COALESCE(SUM(pt.launch_count), 0) AS total_launches
      FROM plugin_telemetry pt`
    )
    .bind(cutoff24h, cutoff7d, cutoff30d)
    .first<any>();

  const versionsRes = await db
    .prepare(
      `SELECT plugin_version AS version, COUNT(*) AS count
       FROM plugin_telemetry
       GROUP BY plugin_version
       ORDER BY count DESC
       LIMIT 10`
    )
    .all<any>();

  // Combine with existing active paid licenses & hardware activations so pre-v3.9.1 paid users are reflected immediately
  let activePaidLicenses = 0;
  let extraActivationCount = 0;
  let extraMac = 0;
  let extraWin = 0;
  try {
    const licRow = await db
      .prepare(`SELECT COUNT(*) AS cnt FROM licenses WHERE is_active = 1`)
      .first<any>();
    activePaidLicenses = Number(licRow?.cnt || 0);

    const actRow = await db
      .prepare(
        `SELECT
          COUNT(DISTINCT la.machine_id) AS total_extra,
          COALESCE(SUM(CASE WHEN LOWER(COALESCE(la.os, '')) LIKE '%mac%' THEN 1 ELSE 0 END), 0) AS mac_cnt,
          COALESCE(SUM(CASE WHEN LOWER(COALESCE(la.os, '')) LIKE '%win%' THEN 1 ELSE 0 END), 0) AS win_cnt
         FROM license_activations la
         WHERE la.is_active = 1
           AND la.machine_id NOT IN (SELECT machine_id FROM plugin_telemetry)`
      )
      .first<any>();
    extraActivationCount = Number(actRow?.total_extra || 0);
    extraMac = Number(actRow?.mac_cnt || 0);
    extraWin = Number(actRow?.win_cnt || 0);
  } catch (e) {}

  const recentRes = await db
    .prepare(
      `SELECT pt.machine_id, pt.plugin_version, pt.os,
        CASE
          WHEN EXISTS (SELECT 1 FROM license_activations la WHERE la.machine_id = pt.machine_id AND la.is_active = 1) THEN 'active'
          WHEN pt.license_status = 'expired' THEN 'expired'
          ELSE 'trial'
        END AS license_status,
        pt.launch_count, pt.first_seen_at, pt.last_seen_at
       FROM plugin_telemetry pt
       ORDER BY pt.last_seen_at DESC
       LIMIT 20`
    )
    .all<any>();

  const telPaid = Number(totals?.paid_users || 0);
  const telTrial = Number(totals?.trial_users || 0);
  const telExpired = Number(totals?.expired_users || 0);
  const paidCombined = Math.max(telPaid, activePaidLicenses);
  const telUnique = Number(totals?.total_unique || 0);
  const totalUniqueCombined = Math.max(telUnique + extraActivationCount, paidCombined + telTrial + telExpired);

  return {
    totalUniqueUsers: totalUniqueCombined,
    dailyActiveUsers: Number(totals?.active_24h || 0),
    weeklyActiveUsers: Number(totals?.active_7d || 0),
    monthlyActiveUsers: Number(totals?.active_30d || 0),
    totalLaunches: Number(totals?.total_launches || 0),
    byStatus: {
      active: paidCombined,
      trial: telTrial,
      expired: telExpired,
    },
    byOs: {
      mac: Number(totals?.mac_users || 0) + extraMac,
      win: Number(totals?.win_users || 0) + extraWin,
    },
    byVersion: (versionsRes.results || []).map((r: any) => ({
      version: r.version || 'unknown',
      count: Number(r.count || 0),
    })),
    recentUsers: (recentRes.results || []).map((r: any) => ({
      machineId: r.machine_id ? `${String(r.machine_id).slice(0, 8)}...` : 'unknown',
      version: r.plugin_version || 'unknown',
      os: r.os || 'unknown',
      status: r.license_status || 'trial',
      launches: Number(r.launch_count || 1),
      firstSeenAt: r.first_seen_at,
      lastSeenAt: r.last_seen_at,
    })),
  };
}
