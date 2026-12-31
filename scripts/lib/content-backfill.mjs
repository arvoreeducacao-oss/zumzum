import { readFile, rename, writeFile } from "node:fs/promises";
import { cipherForWrappedKey, createContentKey, isSealedBytes, isSealedJson, isSealedText, notesVisibleFields, SEALED_PREFIX } from "./content-crypto.mjs";

export const MEETING_CONTENT = [
  { table: "meetings", keys: ["id"], scope: "id = $1", text: { title: "seal" } },
  { table: "transcript_lines", keys: ["id"], scope: "meeting_id = $1", text: { speaker: "label", text: "seal" } },
  { table: "meeting_speakers", keys: ["meeting_id", "speaker"], scope: "meeting_id = $1", text: { speaker: "label", original_label: "label" } },
  { table: "notes", keys: ["meeting_id"], scope: "meeting_id = $1", text: { my_notes: "seal" }, json: ["generated"] },
  { table: "note_versions", keys: ["id"], scope: "meeting_id = $1", text: { my_notes: "seal" }, json: ["generated"] },
  { table: "ask_messages", keys: ["id"], scope: "meeting_id = $1", text: { question: "seal", answer: "seal" } },
  { table: "meeting_screenshots", keys: ["id"], scope: "meeting_id = $1", text: { app_name: "seal", window_title: "seal" }, bytes: ["image"] },
];

export const USER_CONTENT = [
  { table: "speaker_turns", keys: ["id"], scope: "owner_id = $1", text: { speaker: "seal" } },
  { table: "meeting_preparations", keys: ["user_id", "event_id"], scope: "user_id = $1", text: { title: "seal", my_notes: "seal" } },
  { table: "dictations", keys: ["id"], scope: "user_id = $1", text: { raw: "seal", text: "seal" } },
  { table: "ask_messages", keys: ["id"], scope: "user_id = $1 AND meeting_id IS NULL", text: { question: "seal", answer: "seal" } },
];

const MEETING_FILES = [
  "SELECT file_path FROM held_call_audio WHERE meeting_id = $1",
  "SELECT file_path FROM audio_chunks WHERE meeting_id = $1 AND state = 'pending' AND file_path IS NOT NULL",
];

const PREFIX_LITERAL = `'${SEALED_PREFIX}'`;

function unsealedText(column) {
  return `(${column} IS NOT NULL AND ${column} <> '' AND NOT starts_with(${column}, ${PREFIX_LITERAL}))`;
}

function unsealedJson(column) {
  return `(${column} IS NOT NULL AND jsonb_typeof(${column}) <> 'null' AND NOT starts_with(COALESCE(${column} ->> 'sealed', ''), ${PREFIX_LITERAL}))`;
}

function unsealedBytes(column) {
  return `(${column} IS NOT NULL AND substring(${column} from 1 for ${SEALED_PREFIX.length}) <> convert_to(${PREFIX_LITERAL}, 'UTF8'))`;
}

function pendingCondition(spec) {
  return [
    ...Object.keys(spec.text ?? {}).map(unsealedText),
    ...(spec.json ?? []).map(unsealedJson),
    ...(spec.bytes ?? []).map(unsealedBytes),
  ].join(" OR ");
}

function needsText(value) {
  return typeof value === "string" && value !== "" && !isSealedText(value);
}

function needsJson(value) {
  return value !== null && value !== undefined && !isSealedJson(value);
}

function needsBytes(value) {
  return value !== null && value !== undefined && !isSealedBytes(value);
}

export async function countUnsealed(client) {
  const counts = {};
  const seen = new Set();
  for (const spec of [...MEETING_CONTENT, ...USER_CONTENT]) {
    const condition = pendingCondition(spec);
    const key = `${spec.table}:${condition}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const result = await client.query(`SELECT count(*)::int AS total FROM ${spec.table} WHERE ${condition}`);
    counts[spec.table] = (counts[spec.table] ?? 0) + result.rows[0].total;
  }
  const keys = await client.query("SELECT count(*) FILTER (WHERE content_key IS NULL)::int AS without_key, count(*)::int AS total FROM meetings");
  counts.meetings_without_key = keys.rows[0].without_key;
  counts.meetings_total = keys.rows[0].total;
  return counts;
}

async function sealRows(client, spec, scopeValue, cipher, counts) {
  const textColumns = Object.keys(spec.text ?? {});
  const jsonColumns = spec.json ?? [];
  const byteColumns = spec.bytes ?? [];
  const columns = [...new Set([...spec.keys, ...textColumns, ...jsonColumns, ...byteColumns])];
  const rows = await client.query(`SELECT ${columns.join(", ")} FROM ${spec.table} WHERE ${spec.scope} AND (${pendingCondition(spec)}) FOR UPDATE`, [scopeValue]);
  for (const row of rows.rows) {
    const values = [];
    const sets = [];
    for (const column of textColumns) {
      if (!needsText(row[column])) continue;
      values.push(spec.text[column] === "label" ? cipher.label(row[column]) : cipher.seal(row[column]));
      sets.push(`${column} = $${values.length}`);
    }
    for (const column of jsonColumns) {
      if (!needsJson(row[column])) continue;
      values.push(JSON.stringify(cipher.sealJson(row[column], notesVisibleFields(row[column]))));
      sets.push(`${column} = $${values.length}::jsonb`);
    }
    for (const column of byteColumns) {
      if (!needsBytes(row[column])) continue;
      values.push(Buffer.from(cipher.sealBytes(row[column])));
      sets.push(`${column} = $${values.length}`);
    }
    if (sets.length === 0) continue;
    const where = spec.keys.map((key) => {
      values.push(row[key]);
      return `${key} = $${values.length}`;
    });
    await client.query(`UPDATE ${spec.table} SET ${sets.join(", ")} WHERE ${where.join(" AND ")}`, values);
    counts[spec.table] = (counts[spec.table] ?? 0) + 1;
  }
}

async function sealFile(filePath, cipher) {
  const stored = await readFile(filePath).catch(() => null);
  if (!stored || isSealedBytes(stored)) return false;
  const sealing = `${filePath}.sealing`;
  await writeFile(sealing, cipher.sealBytes(stored));
  await rename(sealing, filePath);
  return true;
}

async function meetingKey(client, meetingId, row, env) {
  if (row.content_key) return cipherForWrappedKey(row.content_key, { meetingId }, env);
  const fresh = await createContentKey({ meetingId }, env);
  await client.query("UPDATE meetings SET content_key = $2 WHERE id = $1", [meetingId, fresh.wrapped]);
  return fresh.cipher;
}

export async function sealMeeting(pool, meetingId, options = {}) {
  const env = options.env ?? process.env;
  const counts = {};
  const client = await pool.connect();
  let cipher = null;
  let files = [];
  try {
    await client.query("BEGIN");
    const locked = await client.query("SELECT id, content_key FROM meetings WHERE id = $1 FOR UPDATE", [meetingId]);
    const row = locked.rows[0];
    if (!row) {
      await client.query("ROLLBACK");
      return counts;
    }
    cipher = await meetingKey(client, meetingId, row, env);
    if (!row.content_key) counts.meeting_keys = 1;
    const versionsBefore = await client.query("SELECT COALESCE(max(id), 0) AS last FROM note_versions WHERE meeting_id = $1", [meetingId]);
    for (const spec of MEETING_CONTENT) {
      if (spec.table === "note_versions") {
        await client.query("DELETE FROM note_versions WHERE meeting_id = $1 AND id > $2 AND replaced_at = now()", [meetingId, versionsBefore.rows[0].last]);
      }
      await sealRows(client, spec, meetingId, cipher, counts);
    }
    for (const query of MEETING_FILES) files.push(...(await client.query(query, [meetingId])).rows.map((file) => file.file_path));
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  for (const filePath of files) {
    if (await sealFile(filePath, cipher)) counts.audio_files = (counts.audio_files ?? 0) + 1;
  }
  return counts;
}

async function hasUnsealedUserContent(client, userId) {
  for (const spec of USER_CONTENT) {
    const found = await client.query(`SELECT 1 FROM ${spec.table} WHERE ${spec.scope} AND (${pendingCondition(spec)}) LIMIT 1`, [userId]);
    if (found.rows.length > 0) return true;
  }
  return false;
}

export async function sealUser(pool, userId, options = {}) {
  const env = options.env ?? process.env;
  const counts = {};
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const locked = await client.query("SELECT id, content_key FROM users WHERE id = $1 FOR UPDATE", [userId]);
    const row = locked.rows[0];
    if (!row || !(await hasUnsealedUserContent(client, userId))) {
      await client.query("ROLLBACK");
      return counts;
    }
    let cipher;
    if (row.content_key) {
      cipher = await cipherForWrappedKey(row.content_key, { userId }, env);
    } else {
      const fresh = await createContentKey({ userId }, env);
      await client.query("UPDATE users SET content_key = $2 WHERE id = $1", [userId, fresh.wrapped]);
      cipher = fresh.cipher;
      counts.user_keys = 1;
    }
    for (const spec of USER_CONTENT) await sealRows(client, spec, userId, cipher, counts);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  return counts;
}

function addCounts(total, more) {
  for (const [name, value] of Object.entries(more)) total[name] = (total[name] ?? 0) + value;
}

export async function sealAllContent(pool, options = {}) {
  const total = {};
  const batch = options.batch ?? 100;
  const log = options.log ?? (() => {});
  let after = "";
  let done = 0;
  for (;;) {
    const page = options.meetingId
      ? { rows: after ? [] : [{ id: options.meetingId }] }
      : await pool.query("SELECT id FROM meetings WHERE id > $1 ORDER BY id LIMIT $2", [after, batch]);
    if (page.rows.length === 0) break;
    for (const { id } of page.rows) addCounts(total, await sealMeeting(pool, id, options));
    after = page.rows[page.rows.length - 1].id;
    done += page.rows.length;
    log(`meetings checked: ${done}`);
  }
  if (!options.meetingId) {
    const users = await pool.query("SELECT id FROM users ORDER BY id");
    for (const { id } of users.rows) addCounts(total, await sealUser(pool, id, options));
    log(`users checked: ${users.rows.length}`);
  }
  return total;
}
