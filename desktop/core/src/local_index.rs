use crate::api::{MeetingSummary, Search, SearchGroup, SearchHit};
use crate::sealed::OpenedMeeting;
use anyhow::{Context as _, Result};
use aveia_e2e::{ContentCipher, Context, SymmetricKey};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

pub const FILE_NAME: &str = "search-index.sealed";
const SEAL_SCOPE: &str = "zumzum-local-index";
const SEAL_FIELD: &str = "v1";
const SNIPPET_TRIM_AFTER: usize = 50;
const SNIPPET_LEAD: usize = 30;
const SNIPPET_LENGTH: usize = 180;
const MAX_QUERY_CHARS: usize = 200;
const MAX_HITS: usize = 200;
const COMMON_WORDS: [&str; 24] = ["sobre", "qual", "quais", "quem", "quando", "onde", "como", "reunião", "reuniões", "reuniao", "reunioes", "para", "pela", "pelo", "isso", "esse", "essa", "tudo", "foram", "falou", "disse", "teve", "pessoa", "pessoas"];
const MATCH_ORDER: [(&str, &str); 3] = [("title", "No título"), ("notes", "Nas notas"), ("transcript", "Nas transcrições")];

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Line {
    pub speaker: String,
    pub text: String,
    pub start_ms: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct IndexedMeeting {
    pub version: String,
    pub started_at: String,
    pub title: String,
    pub notes: Vec<String>,
    pub lines: Vec<Line>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalHit {
    pub meeting_id: String,
    pub matched_in: &'static str,
    pub snippet: String,
    pub speaker: String,
}

#[derive(Default, Serialize, Deserialize)]
struct Stored {
    meetings: BTreeMap<String, IndexedMeeting>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BlockLine {
    speaker: i64,
    text: String,
    #[serde(default)]
    start_ms: u64,
}

#[derive(Deserialize)]
struct TaskText {
    #[serde(default)]
    text: String,
    #[serde(default)]
    owner: Option<String>,
}

pub fn indexed_from_opened(version: &str, started_at: &str, fields: &BTreeMap<String, String>, blocks: &[(u16, String)]) -> IndexedMeeting {
    let field = |name: &str| fields.get(name).map(String::as_str).unwrap_or_default();
    let mut notes = Vec::new();
    for name in ["summary", "ownerNotes"] {
        if !field(name).trim().is_empty() {
            notes.push(field(name).to_string());
        }
    }
    if let Ok(tasks) = serde_json::from_str::<Vec<TaskText>>(field("tasks")) {
        for task in tasks.into_iter().filter(|task| !task.text.trim().is_empty()) {
            let owner = task.owner.unwrap_or_default();
            notes.push(if owner.trim().is_empty() { task.text } else { format!("{owner}: {}", task.text) });
        }
    }
    let speakers: HashMap<String, String> = serde_json::from_str(field("speakers")).unwrap_or_default();
    let mut ordered: Vec<&(u16, String)> = blocks.iter().collect();
    ordered.sort_by_key(|(minute, _)| *minute);
    let mut lines = Vec::new();
    for (_, plain) in ordered {
        let Ok(parsed) = serde_json::from_str::<Vec<BlockLine>>(plain) else { continue };
        for line in parsed.into_iter().filter(|line| !line.text.trim().is_empty()) {
            let speaker = speakers.get(&line.speaker.to_string()).cloned().unwrap_or_else(|| format!("Pessoa {}", line.speaker + 1));
            lines.push(Line { speaker, text: line.text, start_ms: line.start_ms });
        }
    }
    IndexedMeeting { version: version.to_string(), started_at: started_at.to_string(), title: field("title").to_string(), notes, lines }
}

fn summary_text(summary: &str) -> String {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(summary) else { return summary.to_string() };
    let mut pieces = Vec::new();
    collect_strings(&value, &mut pieces);
    pieces.join("\n")
}

fn collect_strings(value: &serde_json::Value, pieces: &mut Vec<String>) {
    match value {
        serde_json::Value::String(text) if !text.trim().is_empty() => pieces.push(text.clone()),
        serde_json::Value::Array(items) => items.iter().for_each(|item| collect_strings(item, pieces)),
        serde_json::Value::Object(entries) => entries.iter().filter(|(name, _)| !matches!(name.as_str(), "model" | "templateId" | "id" | "kind" | "tone")).for_each(|(_, item)| collect_strings(item, pieces)),
        _ => {}
    }
}

pub fn indexed_from_meeting(version: &str, started_at: &str, opened: &OpenedMeeting) -> IndexedMeeting {
    let mut notes = Vec::new();
    if let Some(summary) = opened.summary.as_deref().map(summary_text).filter(|text| !text.trim().is_empty()) {
        notes.push(summary);
    }
    if let Some(own) = opened.owner_notes.as_deref().filter(|text| !text.trim().is_empty()) {
        notes.push(own.to_string());
    }
    for task in opened.tasks.iter().filter(|task| !task.text.trim().is_empty()) {
        let owner = task.owner.as_deref().unwrap_or_default().trim();
        notes.push(if owner.is_empty() { task.text.clone() } else { format!("{owner}: {}", task.text) });
    }
    let lines = opened
        .lines
        .iter()
        .flatten()
        .filter(|line| !line.text.trim().is_empty())
        .map(|line| Line { speaker: opened.speaker_name(line.speaker), text: line.text.clone(), start_ms: u64::try_from(line.start_ms).unwrap_or_default() })
        .collect();
    IndexedMeeting { version: version.to_string(), started_at: started_at.to_string(), title: opened.title.clone().unwrap_or_default().trim().to_string(), notes, lines }
}

fn plain_text(text: &str) -> String {
    let stripped: Vec<String> = text
        .lines()
        .map(|line| {
            let trimmed = line.trim_start();
            let without_marker = strip_marker(trimmed);
            without_marker.chars().filter(|c| !matches!(c, '*' | '_' | '`')).collect()
        })
        .collect();
    stripped.join(" ").split_whitespace().collect::<Vec<_>>().join(" ")
}

fn strip_marker(line: &str) -> &str {
    for marker in ["- ", "* ", "+ ", "> "] {
        if let Some(rest) = line.strip_prefix(marker) {
            return rest;
        }
    }
    let hashes = line.chars().take_while(|c| *c == '#').count();
    if (1..=6).contains(&hashes) {
        if let Some(rest) = line[hashes..].strip_prefix(' ') {
            return rest;
        }
    }
    let digits = line.chars().take_while(char::is_ascii_digit).count();
    if digits > 0 {
        let rest = &line[digits..];
        for marker in [". ", ") "] {
            if let Some(after) = rest.strip_prefix(marker) {
                return after;
            }
        }
    }
    line
}

fn fold(c: char) -> char {
    c.to_lowercase().next().unwrap_or(c)
}

fn lower(text: &str) -> String {
    text.chars().map(fold).collect()
}

fn char_index(text: &str, needle: &str) -> Option<usize> {
    let haystack: Vec<char> = text.chars().map(fold).collect();
    let wanted: Vec<char> = needle.chars().map(fold).collect();
    if wanted.is_empty() || wanted.len() > haystack.len() {
        return None;
    }
    (0..=haystack.len() - wanted.len()).find(|start| haystack[*start..*start + wanted.len()] == wanted[..])
}

pub fn excerpt_around(text: &str, query: &str) -> String {
    let plain: Vec<char> = plain_text(text).chars().collect();
    let joined: String = plain.iter().collect();
    let Some(index) = char_index(&joined, query) else {
        return shorten(&plain);
    };
    if index <= SNIPPET_TRIM_AFTER {
        return shorten(&plain);
    }
    let rough = index - SNIPPET_LEAD;
    let start = plain[rough..].iter().position(|c| *c == ' ').map(|offset| rough + offset).filter(|space| *space < index).map_or(rough, |space| space + 1);
    let end = (start + SNIPPET_LENGTH).min(plain.len());
    let body: String = plain[start..end].iter().collect();
    format!("…{}{}", body.trim_end(), if start + SNIPPET_LENGTH < plain.len() { "…" } else { "" })
}

fn shorten(plain: &[char]) -> String {
    if plain.len() > SNIPPET_LENGTH {
        format!("{}…", plain[..SNIPPET_LENGTH].iter().collect::<String>().trim_end())
    } else {
        plain.iter().collect()
    }
}

fn contains(text: &str, query: &str) -> bool {
    lower(text).contains(&lower(query))
}

fn classify(id: &str, meeting: &IndexedMeeting, query: &str) -> Option<LocalHit> {
    let hit = |matched_in, snippet, speaker| Some(LocalHit { meeting_id: id.to_string(), matched_in, snippet, speaker });
    if contains(&meeting.title, query) {
        return hit("title", String::new(), String::new());
    }
    if let Some(note) = meeting.notes.iter().find(|note| contains(note, query)) {
        return hit("notes", excerpt_around(note, query), String::new());
    }
    let line = meeting.lines.iter().find(|line| contains(&line.text, query))?;
    hit("transcript", excerpt_around(&line.text, query), line.speaker.clone())
}

fn terms(question: &str) -> Vec<String> {
    let mut found: Vec<String> = lower(question).split(|c: char| !c.is_alphanumeric()).filter(|word| word.chars().count() >= 4 && !COMMON_WORDS.contains(word)).map(str::to_string).collect();
    found.sort();
    found.dedup();
    found
}

fn score(meeting: &IndexedMeeting, terms: &[String]) -> usize {
    let title = lower(&meeting.title);
    let notes = lower(&meeting.notes.join(" "));
    terms.iter().map(|term| usize::from(title.contains(term.as_str())) * 3 + usize::from(notes.contains(term.as_str())) * 2 + meeting.lines.iter().filter(|line| lower(&line.text).contains(term.as_str())).count().min(5)).sum()
}

fn meeting_text(meeting: &IndexedMeeting, terms: &[String], max_lines: usize) -> String {
    let mut text = format!("## {} ({})\n", if meeting.title.trim().is_empty() { "Sem título" } else { meeting.title.trim() }, meeting.started_at);
    for note in &meeting.notes {
        text.push_str(note.trim());
        text.push('\n');
    }
    let chosen: Vec<&Line> = if terms.is_empty() {
        meeting.lines.iter().take(max_lines).collect()
    } else {
        meeting.lines.iter().filter(|line| terms.iter().any(|term| lower(&line.text).contains(term.as_str()))).take(max_lines).collect()
    };
    if !chosen.is_empty() {
        text.push_str("Trechos da transcrição:\n");
        for line in chosen {
            text.push_str(&format!("{}: {}\n", line.speaker, line.text.trim()));
        }
    }
    text
}

pub struct LocalIndex {
    path: PathBuf,
    cipher: ContentCipher,
    stored: Stored,
}

impl LocalIndex {
    pub fn open_in(folder: &Path, key: &SymmetricKey) -> Result<Self> {
        let path = folder.join(FILE_NAME);
        let cipher = ContentCipher::new(key);
        let stored = match std::fs::read(&path) {
            Ok(sealed) => cipher
                .open_bytes(Context::new(SEAL_SCOPE, SEAL_FIELD), &sealed)
                .ok()
                .and_then(|plain| serde_json::from_slice(&plain).ok())
                .unwrap_or_default(),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Stored::default(),
            Err(error) => return Err(error).context("could not read the local search index"),
        };
        Ok(Self { path, cipher, stored })
    }

    pub fn open(key: &SymmetricKey) -> Result<Self> {
        Self::open_in(&crate::settings::data_dir()?, key)
    }

    pub fn save(&self) -> Result<()> {
        let plain = serde_json::to_vec(&self.stored)?;
        let sealed = self.cipher.seal_bytes(Context::new(SEAL_SCOPE, SEAL_FIELD), &plain).map_err(|error| anyhow::anyhow!("could not seal the local search index: {error}"))?;
        let temporary = self.path.with_extension("tmp");
        write_private(&temporary, &sealed)?;
        std::fs::rename(&temporary, &self.path)?;
        Ok(())
    }

    pub fn version_of(&self, id: &str) -> Option<&str> {
        self.stored.meetings.get(id).map(|meeting| meeting.version.as_str())
    }

    pub fn len(&self) -> usize {
        self.stored.meetings.len()
    }

    pub fn is_empty(&self) -> bool {
        self.stored.meetings.is_empty()
    }

    pub fn put(&mut self, id: &str, meeting: IndexedMeeting) {
        self.stored.meetings.insert(id.to_lowercase(), meeting);
    }

    pub fn remove(&mut self, id: &str) {
        self.stored.meetings.remove(&id.to_lowercase());
    }

    pub fn retain(&mut self, keep: impl Fn(&str) -> bool) {
        self.stored.meetings.retain(|id, _| keep(id));
    }

    pub fn search(&self, raw_query: &str) -> Vec<LocalHit> {
        let query: String = raw_query.trim().chars().take(MAX_QUERY_CHARS).collect();
        if query.is_empty() {
            return Vec::new();
        }
        let mut ordered: Vec<(&String, &IndexedMeeting)> = self.stored.meetings.iter().collect();
        ordered.sort_by(|a, b| b.1.started_at.cmp(&a.1.started_at));
        ordered.into_iter().filter_map(|(id, meeting)| classify(id, meeting, &query)).take(MAX_HITS).collect()
    }

    pub fn ask_context(&self, question: &str, max_meetings: usize, max_chars: usize) -> String {
        let wanted = terms(question);
        let mut ranked: Vec<(usize, &IndexedMeeting)> = self.stored.meetings.values().map(|meeting| (score(meeting, &wanted), meeting)).collect();
        ranked.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.started_at.cmp(&a.1.started_at)));
        let mut context = String::new();
        for (_, meeting) in ranked.into_iter().take(max_meetings) {
            let piece = meeting_text(meeting, &wanted, 8);
            if context.len() + piece.len() > max_chars {
                break;
            }
            context.push_str(&piece);
            context.push('\n');
        }
        context
    }

    pub fn has_match(&self, question: &str) -> bool {
        let wanted = terms(question);
        !wanted.is_empty() && self.stored.meetings.values().any(|meeting| score(meeting, &wanted) > 0)
    }

    pub fn summary_of(&self, id: &str) -> Option<MeetingSummary> {
        let meeting = self.stored.meetings.get(&id.to_lowercase())?;
        let title = if meeting.title.is_empty() { "Reunião".to_string() } else { meeting.title.clone() };
        Some(MeetingSummary { id: id.to_lowercase(), title, started_at: meeting.started_at.clone(), sealed: true, ..MeetingSummary::default() })
    }

    pub fn wipe(self) -> Result<()> {
        match std::fs::remove_file(&self.path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error).context("could not delete the local search index"),
        }
    }

    pub fn meeting_context(&self, id: &str, max_chars: usize) -> Option<String> {
        let meeting = self.stored.meetings.get(&id.to_lowercase())?;
        let text = meeting_text(meeting, &[], usize::MAX);
        Some(text.chars().take(max_chars).collect())
    }
}

#[cfg(unix)]
fn write_private(path: &Path, bytes: &[u8]) -> Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let mut file = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(path)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    Ok(())
}

#[cfg(not(unix))]
fn write_private(path: &Path, bytes: &[u8]) -> Result<()> {
    std::fs::write(path, bytes)?;
    Ok(())
}

pub fn merge(server: Search, local: Vec<LocalHit>, summary_of: impl Fn(&str) -> Option<MeetingSummary>, per_group: usize) -> Search {
    let mut grouped: BTreeMap<&str, Vec<SearchHit>> = BTreeMap::new();
    for group in server.groups {
        let key = MATCH_ORDER.iter().find(|(name, _)| *name == group.matched_in).map_or("title", |(name, _)| name);
        grouped.entry(key).or_default().extend(group.results);
    }
    let mut added = 0;
    for hit in local {
        let Some(meeting) = summary_of(&hit.meeting_id) else { continue };
        let results = grouped.entry(hit.matched_in).or_default();
        if results.iter().any(|existing| existing.meeting.id.eq_ignore_ascii_case(&hit.meeting_id)) {
            continue;
        }
        results.push(SearchHit { meeting, snippet: hit.snippet, speaker: hit.speaker });
        added += 1;
    }
    let groups: Vec<SearchGroup> = MATCH_ORDER
        .iter()
        .filter_map(|(name, label)| {
            let mut results = grouped.remove(name)?;
            results.sort_by(|a, b| b.meeting.started_at.cmp(&a.meeting.started_at));
            results.truncate(per_group.max(1));
            (!results.is_empty()).then(|| SearchGroup { matched_in: (*name).to_string(), label: (*label).to_string(), results })
        })
        .collect();
    Search { query: server.query, total: server.total + added, limited: server.limited, groups }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key() -> SymmetricKey {
        SymmetricKey::from_bytes([7; 32])
    }

    fn folder(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("zumzum-index-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn opened() -> IndexedMeeting {
        let mut fields = BTreeMap::new();
        fields.insert("title".to_string(), "Planejamento do trimestre".to_string());
        fields.insert("summary".to_string(), "## Decisões\n- Lançar o **orçamento** em março".to_string());
        fields.insert("tasks".to_string(), r#"[{"id":"a","text":"Revisar contrato","owner":"Ana","kind":"action","mine":false}]"#.to_string());
        fields.insert("speakers".to_string(), r#"{"0":"Ana","1":"Bruno"}"#.to_string());
        let blocks = vec![
            (1u16, r#"[{"speaker":1,"text":"Vamos falar da girafa azul","startMs":61000,"endMs":64000}]"#.to_string()),
            (0u16, r#"[{"speaker":0,"text":"Bom dia a todos","startMs":1000,"endMs":3000},{"speaker":2,"text":"Oi","startMs":4000,"endMs":5000}]"#.to_string()),
        ];
        indexed_from_opened("v1", "2026-12-15T10:00:00Z", &fields, &blocks)
    }

    #[test]
    fn opened_fields_and_blocks_become_searchable_text() {
        let meeting = opened();
        assert_eq!(meeting.title, "Planejamento do trimestre");
        assert_eq!(meeting.notes[1], "Ana: Revisar contrato");
        assert_eq!(meeting.lines[0], Line { speaker: "Ana".into(), text: "Bom dia a todos".into(), start_ms: 1000 });
        assert_eq!(meeting.lines[1].speaker, "Pessoa 3");
        assert_eq!(meeting.lines[2].speaker, "Bruno");
    }

    #[test]
    fn search_classifies_like_the_server() {
        let dir = folder("search");
        let mut index = LocalIndex::open_in(&dir, &key()).unwrap();
        index.put("M1", opened());
        assert_eq!(index.search("trimestre")[0].matched_in, "title");
        let notes = &index.search("ORÇAMENTO")[0];
        assert_eq!((notes.matched_in, notes.snippet.as_str()), ("notes", "Decisões Lançar o orçamento em março"));
        let transcript = &index.search("girafa")[0];
        assert_eq!((transcript.matched_in, transcript.speaker.as_str(), transcript.meeting_id.as_str()), ("transcript", "Bruno", "m1"));
        assert!(index.search("inexistente").is_empty());
        assert!(index.search("   ").is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_file_on_disk_is_sealed_and_reopens_only_with_the_same_key() {
        let dir = folder("sealed");
        let mut index = LocalIndex::open_in(&dir, &key()).unwrap();
        index.put("m1", opened());
        index.save().unwrap();
        let raw = std::fs::read(dir.join(FILE_NAME)).unwrap();
        assert!(raw.starts_with(b"e2e:v1:"));
        assert!(!String::from_utf8_lossy(&raw).contains("girafa"));
        assert_eq!(LocalIndex::open_in(&dir, &key()).unwrap().version_of("m1"), Some("v1"));
        assert!(LocalIndex::open_in(&dir, &SymmetricKey::from_bytes([8; 32])).unwrap().is_empty());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(dir.join(FILE_NAME)).unwrap().permissions().mode() & 0o777, 0o600);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn long_text_gets_an_excerpt_around_the_match() {
        let text = format!("{} palavra-chave no meio {}", "a ".repeat(60), "b ".repeat(120));
        let excerpt = excerpt_around(&text, "palavra-chave");
        assert!(excerpt.starts_with('…') && excerpt.ends_with('…'));
        assert!(excerpt.contains("palavra-chave"));
        let expanding = format!("{} alvo {}", "İ".repeat(80), "c ".repeat(100));
        assert!(excerpt_around(&expanding, "alvo").contains("alvo"));
    }

    #[test]
    fn tasks_without_owner_still_count() {
        let mut fields = BTreeMap::new();
        fields.insert("tasks".to_string(), r#"[{"text":"Enviar ata","owner":null},{"text":"Ligar","owner":"Ana"}]"#.to_string());
        assert_eq!(indexed_from_opened("v", "", &fields, &[]).notes, vec!["Enviar ata".to_string(), "Ana: Ligar".to_string()]);
    }

    #[test]
    fn ask_context_prefers_meetings_about_the_question() {
        let dir = folder("ask");
        let mut index = LocalIndex::open_in(&dir, &key()).unwrap();
        index.put("m1", opened());
        let mut other = opened();
        other.title = "Outra reunião".into();
        other.notes = vec!["Nada a ver".into()];
        other.lines = vec![Line { speaker: "Caio".into(), text: "Assunto diferente".into(), start_ms: 0 }];
        other.started_at = "2026-12-16T10:00:00Z".into();
        index.put("m2", other);
        let context = index.ask_context("o que decidimos sobre a girafa?", 1, 10_000);
        assert!(context.contains("Planejamento do trimestre"));
        assert!(context.contains("Bruno: Vamos falar da girafa azul"));
        assert!(!context.contains("Outra reunião"));
        assert!(index.meeting_context("M2", 10_000).unwrap().contains("Caio: Assunto diferente"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn meeting_context_holds_only_that_meeting() {
        let dir = folder("one-meeting");
        let mut index = LocalIndex::open_in(&dir, &key()).unwrap();
        index.put("m1", opened());
        let mut other = opened();
        other.title = "Outra reunião".into();
        other.notes = vec!["Nada a ver".into()];
        other.lines = vec![Line { speaker: "Caio".into(), text: "Assunto diferente".into(), start_ms: 0 }];
        index.put("m2", other);
        let context = index.meeting_context("M1", 10_000).unwrap();
        assert!(context.contains("Bruno: Vamos falar da girafa azul"));
        assert!(!context.contains("Outra reunião"));
        assert!(!context.contains("Assunto diferente"));
        assert!(index.meeting_context("m3", 10_000).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn merge_adds_local_hits_to_the_server_groups() {
        let server = Search {
            query: "x".into(),
            total: 1,
            limited: false,
            groups: vec![SearchGroup {
                matched_in: "notes".into(),
                label: "Nas notas".into(),
                results: vec![SearchHit { meeting: MeetingSummary { id: "s1".into(), started_at: "2026-12-14".into(), ..Default::default() }, snippet: "s".into(), speaker: String::new() }],
            }],
        };
        let local = vec![
            LocalHit { meeting_id: "m1".into(), matched_in: "transcript", snippet: "girafa".into(), speaker: "Bruno".into() },
            LocalHit { meeting_id: "m2".into(), matched_in: "notes", snippet: "n".into(), speaker: String::new() },
            LocalHit { meeting_id: "gone".into(), matched_in: "notes", snippet: "n".into(), speaker: String::new() },
        ];
        let merged = merge(server, local, |id| (id != "gone").then(|| MeetingSummary { id: id.to_string(), started_at: "2026-12-15".into(), ..Default::default() }), 10);
        assert_eq!(merged.total, 3);
        assert_eq!(merged.groups.iter().map(|group| group.matched_in.as_str()).collect::<Vec<_>>(), vec!["notes", "transcript"]);
        assert_eq!(merged.groups[0].results.iter().map(|hit| hit.meeting.id.as_str()).collect::<Vec<_>>(), vec!["m2", "s1"]);
        assert_eq!(merged.groups[1].results[0].speaker, "Bruno");
    }

    #[test]
    fn generated_summaries_index_their_text_without_keys() {
        let text = summary_text(r#"{"model":"anthropic/x","sections":[{"title":"Decisões","items":["Orçamento em março"]}]}"#);
        assert!(text.contains("Orçamento em março"));
        assert!(text.contains("Decisões"));
        assert!(!text.contains("anthropic"));
        assert_eq!(summary_text("## Só texto"), "## Só texto");
    }

    #[test]
    fn questions_match_only_on_meaningful_words() {
        let dir = folder("match");
        let mut index = LocalIndex::open_in(&dir, &key()).unwrap();
        index.put("ABC", opened());
        assert!(index.has_match("o que falaram da girafa?"));
        assert!(!index.has_match("quem falou sobre a reunião?"));
        let summary = index.summary_of("abc").unwrap();
        assert_eq!(summary.title, "Planejamento do trimestre");
        assert!(summary.sealed);
        index.save().unwrap();
        index.wipe().unwrap();
        assert!(!dir.join(FILE_NAME).exists());
        let _ = std::fs::remove_dir_all(dir);
    }
}