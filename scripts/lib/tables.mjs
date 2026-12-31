export const TABLES_IN_RESTORE_ORDER = [
  "users",
  "folders",
  "folder_members",
  "glossary_terms",
  "device_tokens",
  "templates",
  "meetings",
  "transcript_lines",
  "audio_chunks",
  "notes",
  "note_versions",
  "ask_messages",
  "task_marks",
];

export const SERIAL_TABLES = ["transcript_lines", "audio_chunks", "note_versions", "ask_messages"];

export async function countRows(client, table) {
  const result = await client.query(`SELECT count(*)::int AS total FROM ${table}`);
  return result.rows[0].total;
}

export function parseArguments(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (!argument.startsWith("--")) continue;
    const name = argument.slice(2);
    const next = argv[index + 1];
    if (next === undefined || next.startsWith("--")) {
      options[name] = true;
    } else {
      options[name] = next;
      index += 1;
    }
  }
  return options;
}
