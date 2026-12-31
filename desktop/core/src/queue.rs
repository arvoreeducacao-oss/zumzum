use crate::api::Line;
use crate::audio::ChunkKind;
use anyhow::Result;
use rusqlite::{params, Connection};
use std::sync::Mutex;

pub struct Queue {
    connection: Mutex<Connection>,
}

impl Queue {
    pub fn open() -> Result<Self> {
        Self::open_at(&crate::settings::data_dir()?.join("queue.sqlite"))
    }

    pub fn open_at(path: &std::path::Path) -> Result<Self> {
        let connection = Connection::open(path)?;
        connection.execute_batch(
            "PRAGMA journal_mode = WAL;
             CREATE TABLE IF NOT EXISTS lines (
               id INTEGER PRIMARY KEY,
               session TEXT NOT NULL,
               key TEXT NOT NULL UNIQUE,
               speaker TEXT NOT NULL,
               text TEXT NOT NULL,
               seen_at INTEGER NOT NULL,
               sent INTEGER NOT NULL DEFAULT 0
             );
             CREATE INDEX IF NOT EXISTS lines_session_sent ON lines (session, sent, id);
             CREATE TABLE IF NOT EXISTS audio_sessions (
               session TEXT PRIMARY KEY,
               title TEXT NOT NULL DEFAULT '',
               meeting_id TEXT,
               created_at INTEGER NOT NULL
             );
             CREATE TABLE IF NOT EXISTS audio_chunks (
               id INTEGER PRIMARY KEY,
               session TEXT NOT NULL,
               kind TEXT NOT NULL,
               at INTEGER NOT NULL,
               ms INTEGER NOT NULL,
               path TEXT NOT NULL,
               UNIQUE (session, kind, at)
             );
             CREATE TABLE IF NOT EXISTS screenshots (
               id INTEGER PRIMARY KEY,
               session TEXT NOT NULL,
               at INTEGER NOT NULL,
               path TEXT NOT NULL,
               app TEXT,
               window TEXT,
               UNIQUE (session, at)
             );",
        )?;
        let has_attempts: bool = connection.query_row("SELECT COUNT(*) FROM pragma_table_info('audio_chunks') WHERE name = 'attempts'", [], |row| row.get::<_, i64>(0)).map(|count| count > 0)?;
        if !has_attempts {
            connection.execute_batch(
                "ALTER TABLE audio_chunks ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
                 ALTER TABLE audio_chunks ADD COLUMN next_at INTEGER NOT NULL DEFAULT 0;",
            )?;
        }
        let has_sealed_tries: bool = connection.query_row("SELECT COUNT(*) FROM pragma_table_info('audio_sessions') WHERE name = 'sealed_tries'", [], |row| row.get::<_, i64>(0)).map(|count| count > 0)?;
        if !has_sealed_tries {
            connection.execute_batch("ALTER TABLE audio_sessions ADD COLUMN sealed_tries INTEGER NOT NULL DEFAULT 0;")?;
        }
        Ok(Self { connection: Mutex::new(connection) })
    }

    pub fn insert(&self, session: &str, line: &Line) -> Result<()> {
        let connection = self.connection.lock().expect("fila");
        connection.execute(
            "INSERT INTO lines (session, key, speaker, text, seen_at, sent) VALUES (?1, ?2, ?3, ?4, ?5, 0)
             ON CONFLICT(key) DO UPDATE SET text = excluded.text, speaker = excluded.speaker, sent = 0",
            params![session, line.key, line.speaker, line.text, line.seen_at],
        )?;
        Ok(())
    }

    pub fn unsent(&self, session: &str, limit: usize) -> Result<Vec<Line>> {
        let connection = self.connection.lock().expect("fila");
        let mut statement = connection.prepare("SELECT key, speaker, text, seen_at FROM lines WHERE session = ?1 AND sent = 0 ORDER BY id LIMIT ?2")?;
        let rows = statement.query_map(params![session, limit as i64], |row| {
            Ok(Line { key: row.get(0)?, speaker: row.get(1)?, text: row.get(2)?, seen_at: row.get(3)? })
        })?;
        Ok(rows.filter_map(|row| row.ok()).collect())
    }

    pub fn mark_sent(&self, lines: &[Line]) -> Result<()> {
        let mut connection = self.connection.lock().expect("fila");
        let transaction = connection.transaction()?;
        for line in lines {
            transaction.execute("UPDATE lines SET sent = 1 WHERE key = ?1 AND text = ?2", params![line.key, line.text])?;
        }
        transaction.commit()?;
        Ok(())
    }

    pub fn forget_unsent_with_prefix(&self, session: &str, key_prefix: &str) -> Result<()> {
        let connection = self.connection.lock().expect("fila");
        connection.execute("DELETE FROM lines WHERE session = ?1 AND sent = 0 AND substr(key, 1, ?2) = ?3", params![session, key_prefix.len() as i64, key_prefix])?;
        Ok(())
    }

    pub fn pending(&self, session: &str) -> Result<usize> {
        let connection = self.connection.lock().expect("fila");
        let count: i64 = connection.query_row("SELECT COUNT(*) FROM lines WHERE session = ?1 AND sent = 0", params![session], |row| row.get(0))?;
        Ok(count as usize)
    }

    pub fn sessions_with_unsent(&self) -> Result<Vec<String>> {
        let connection = self.connection.lock().expect("fila");
        let mut statement = connection.prepare("SELECT session FROM lines WHERE sent = 0 GROUP BY session ORDER BY MIN(id)")?;
        let rows = statement.query_map([], |row| row.get::<_, String>(0))?;
        Ok(rows.filter_map(|row| row.ok()).collect())
    }

    pub fn forget_sent_before(&self, seen_at: i64) -> Result<()> {
        let connection = self.connection.lock().expect("fila");
        connection.execute("DELETE FROM lines WHERE sent = 1 AND seen_at < ?1", params![seen_at])?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct AudioChunk {
    pub id: i64,
    pub session: String,
    pub kind: ChunkKind,
    pub at: i64,
    pub ms: i64,
    pub path: std::path::PathBuf,
}

impl Queue {
    pub fn open_audio_session(&self, session: &str, title: &str) -> Result<()> {
        let connection = self.connection.lock().expect("fila");
        connection.execute(
            "INSERT INTO audio_sessions (session, title, created_at) VALUES (?1, ?2, ?3) ON CONFLICT(session) DO NOTHING",
            params![session, title, crate::api::now_millis()],
        )?;
        Ok(())
    }

    pub fn set_meeting_id(&self, session: &str, meeting_id: &str) -> Result<()> {
        let connection = self.connection.lock().expect("fila");
        connection.execute("UPDATE audio_sessions SET meeting_id = ?2 WHERE session = ?1", params![session, meeting_id])?;
        Ok(())
    }

    pub fn audio_session(&self, session: &str) -> Result<Option<(String, Option<String>)>> {
        let connection = self.connection.lock().expect("fila");
        let mut statement = connection.prepare("SELECT title, meeting_id FROM audio_sessions WHERE session = ?1")?;
        let mut rows = statement.query_map(params![session], |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?)))?;
        Ok(rows.next().transpose()?)
    }

    pub fn tried_sealed(&self, session: &str) -> Result<bool> {
        let connection = self.connection.lock().expect("fila");
        let tries: i64 = connection.query_row("SELECT COALESCE(MAX(sealed_tries), 0) FROM audio_sessions WHERE session = ?1", params![session], |row| row.get(0))?;
        Ok(tries > 0)
    }

    pub fn try_sealed_later(&self, session: &str, now: i64) -> Result<()> {
        self.connection.lock().expect("fila").execute("UPDATE audio_sessions SET sealed_tries = sealed_tries + 1 WHERE session = ?1", params![session])?;
        self.try_session_later(session, now)
    }

    pub fn audio_sessions(&self) -> Result<Vec<String>> {
        let connection = self.connection.lock().expect("fila");
        let mut statement = connection.prepare("SELECT session FROM audio_sessions ORDER BY created_at, session")?;
        let rows = statement.query_map([], |row| row.get::<_, String>(0))?;
        Ok(rows.filter_map(|row| row.ok()).collect())
    }

    pub fn close_audio_session(&self, session: &str) -> Result<()> {
        let mut connection = self.connection.lock().expect("fila");
        let transaction = connection.transaction()?;
        transaction.execute("DELETE FROM audio_chunks WHERE session = ?1", params![session])?;
        transaction.execute("DELETE FROM audio_sessions WHERE session = ?1", params![session])?;
        transaction.commit()?;
        Ok(())
    }

    pub fn push_chunk(&self, session: &str, kind: ChunkKind, at: i64, ms: i64, path: &std::path::Path) -> Result<()> {
        let connection = self.connection.lock().expect("fila");
        connection.execute(
            "INSERT INTO audio_chunks (session, kind, at, ms, path) VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(session, kind, at) DO UPDATE SET ms = excluded.ms, path = excluded.path",
            params![session, kind.key(), at, ms, path.to_string_lossy()],
        )?;
        Ok(())
    }

    pub fn next_chunks(&self, session: &str, limit: usize) -> Result<Vec<AudioChunk>> {
        let connection = self.connection.lock().expect("fila");
        let mut statement = connection.prepare("SELECT id, session, kind, at, ms, path FROM audio_chunks WHERE session = ?1 AND next_at <= ?3 ORDER BY id LIMIT ?2")?;
        let rows = statement.query_map(params![session, limit as i64, crate::api::now_millis()], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?, row.get::<_, i64>(3)?, row.get::<_, i64>(4)?, row.get::<_, String>(5)?))
        })?;
        Ok(rows
            .filter_map(|row| row.ok())
            .filter_map(|(id, session, kind, at, ms, path)| Some(AudioChunk { id, session, kind: ChunkKind::from_key(&kind)?, at, ms, path: path.into() }))
            .collect())
    }

    pub fn session_chunks(&self, session: &str) -> Result<Vec<AudioChunk>> {
        let connection = self.connection.lock().expect("fila");
        let mut statement = connection.prepare("SELECT id, session, kind, at, ms, path FROM audio_chunks WHERE session = ?1 ORDER BY at, id")?;
        let rows = statement.query_map(params![session], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?, row.get::<_, i64>(3)?, row.get::<_, i64>(4)?, row.get::<_, String>(5)?))
        })?;
        Ok(rows
            .filter_map(|row| row.ok())
            .filter_map(|(id, session, kind, at, ms, path)| Some(AudioChunk { id, session, kind: ChunkKind::from_key(&kind)?, at, ms, path: path.into() }))
            .collect())
    }

    pub fn forget_chunk(&self, chunk: &AudioChunk) -> Result<()> {
        let connection = self.connection.lock().expect("fila");
        connection.execute("DELETE FROM audio_chunks WHERE id = ?1", params![chunk.id])?;
        drop(connection);
        let _ = std::fs::remove_file(&chunk.path);
        Ok(())
    }

    pub fn forget_missing_chunk(&self, chunk: &AudioChunk) -> Result<()> {
        let connection = self.connection.lock().expect("fila");
        connection.execute("DELETE FROM audio_chunks WHERE id = ?1", params![chunk.id])?;
        Ok(())
    }

    pub fn try_chunk_later(&self, chunk: &AudioChunk, now: i64) -> Result<()> {
        let connection = self.connection.lock().expect("fila");
        let attempts: i64 = connection.query_row("SELECT attempts FROM audio_chunks WHERE id = ?1", params![chunk.id], |row| row.get(0))?;
        let next_at = now + crate::held_capture::wait_after(attempts as u32 + 1) * 1_000;
        connection.execute("UPDATE audio_chunks SET attempts = attempts + 1, next_at = ?2 WHERE id = ?1", params![chunk.id, next_at])?;
        Ok(())
    }

    pub fn try_session_later(&self, session: &str, now: i64) -> Result<()> {
        let connection = self.connection.lock().expect("fila");
        let attempts: i64 = connection.query_row("SELECT COALESCE(MAX(attempts), 0) FROM audio_chunks WHERE session = ?1", params![session], |row| row.get(0))?;
        let next_at = now + crate::held_capture::wait_after(attempts as u32 + 1) * 1_000;
        connection.execute("UPDATE audio_chunks SET attempts = attempts + 1, next_at = ?2 WHERE session = ?1", params![session, next_at])?;
        Ok(())
    }

    pub fn fresh_chunks(&self, session: &str) -> Result<usize> {
        let connection = self.connection.lock().expect("fila");
        let count: i64 = connection.query_row("SELECT COUNT(*) FROM audio_chunks WHERE session = ?1 AND attempts = 0", params![session], |row| row.get(0))?;
        Ok(count as usize)
    }

    pub fn kept_chunks(&self, session: &str) -> Result<usize> {
        let connection = self.connection.lock().expect("fila");
        let count: i64 = connection.query_row("SELECT COUNT(*) FROM audio_chunks WHERE session = ?1 AND attempts > 0", params![session], |row| row.get(0))?;
        Ok(count as usize)
    }

    pub fn due_chunks(&self, session: &str, now: i64) -> Result<usize> {
        let connection = self.connection.lock().expect("fila");
        let count: i64 = connection.query_row("SELECT COUNT(*) FROM audio_chunks WHERE session = ?1 AND next_at <= ?2", params![session, now], |row| row.get(0))?;
        Ok(count as usize)
    }

    pub fn pending_chunks(&self, session: &str) -> Result<usize> {
        let connection = self.connection.lock().expect("fila");
        let count: i64 = connection.query_row("SELECT COUNT(*) FROM audio_chunks WHERE session = ?1", params![session], |row| row.get(0))?;
        Ok(count as usize)
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Screenshot {
    pub id: i64,
    pub at: i64,
    pub path: std::path::PathBuf,
    pub context: crate::screenshot::Context,
}

impl Queue {
    pub fn push_screenshot(&self, session: &str, at: i64, path: &std::path::Path, context: &crate::screenshot::Context) -> Result<()> {
        let connection = self.connection.lock().expect("fila");
        connection.execute(
            "INSERT INTO screenshots (session, at, path, app, window) VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(session, at) DO UPDATE SET path = excluded.path, app = excluded.app, window = excluded.window",
            params![session, at, path.to_string_lossy(), context.app, context.window],
        )?;
        Ok(())
    }

    pub fn next_screenshots(&self, session: &str, limit: usize) -> Result<Vec<Screenshot>> {
        let connection = self.connection.lock().expect("fila");
        let mut statement = connection.prepare("SELECT id, at, path, app, window FROM screenshots WHERE session = ?1 ORDER BY at, id LIMIT ?2")?;
        let rows = statement.query_map(params![session, limit as i64], |row| {
            Ok(Screenshot {
                id: row.get(0)?,
                at: row.get(1)?,
                path: row.get::<_, String>(2)?.into(),
                context: crate::screenshot::Context { app: row.get(3)?, window: row.get(4)? },
            })
        })?;
        Ok(rows.filter_map(|row| row.ok()).collect())
    }

    pub fn forget_screenshot(&self, screenshot: &Screenshot) -> Result<()> {
        let connection = self.connection.lock().expect("fila");
        connection.execute("DELETE FROM screenshots WHERE id = ?1", params![screenshot.id])?;
        drop(connection);
        let _ = std::fs::remove_file(&screenshot.path);
        Ok(())
    }

    pub fn pending_screenshots(&self, session: &str) -> Result<usize> {
        let connection = self.connection.lock().expect("fila");
        let count: i64 = connection.query_row("SELECT COUNT(*) FROM screenshots WHERE session = ?1", params![session], |row| row.get(0))?;
        Ok(count as usize)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(key: &str, text: &str) -> Line {
        Line { key: key.to_string(), speaker: "Você".to_string(), text: text.to_string(), seen_at: 1 }
    }

    #[test]
    fn a_screenshot_waits_in_the_queue_until_it_is_forgotten() {
        let folder = tempfile::tempdir().unwrap();
        let queue = Queue::open_at(&folder.path().join("fila.sqlite")).unwrap();
        let image = folder.path().join("print.jpg");
        std::fs::write(&image, b"jpeg").unwrap();
        let figma = crate::screenshot::Context { app: Some("Figma".into()), window: Some("Painel".into()) };
        queue.push_screenshot("sessao", 2_000, &image, &crate::screenshot::Context::default()).unwrap();
        queue.push_screenshot("sessao", 1_000, &image, &crate::screenshot::Context::default()).unwrap();
        queue.push_screenshot("sessao", 1_000, &image, &figma).unwrap();
        let waiting = queue.next_screenshots("sessao", 10).unwrap();
        assert_eq!(waiting.iter().map(|shot| shot.at).collect::<Vec<_>>(), vec![1_000, 2_000]);
        assert_eq!(waiting[0].context, figma);
        assert_eq!(queue.pending_screenshots("outra").unwrap(), 0);
        queue.forget_screenshot(&waiting[0]).unwrap();
        assert_eq!(queue.pending_screenshots("sessao").unwrap(), 1);
        assert!(!image.exists());
    }

    #[test]
    fn unsent_lines_survive_reopening_the_file() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("queue.sqlite");
        {
            let queue = Queue::open_at(&path).unwrap();
            queue.insert("s1", &line("a-mic-00001", "oi")).unwrap();
            queue.insert("s1", &line("a-mic-00002", "tudo bem")).unwrap();
            queue.mark_sent(&[line("a-mic-00001", "oi")]).unwrap();
            queue.insert("s2", &line("b-mic-00001", "outra")).unwrap();
        }
        let queue = Queue::open_at(&path).unwrap();
        assert_eq!(queue.pending("s1").unwrap(), 1);
        assert_eq!(queue.unsent("s1", 10).unwrap()[0].text, "tudo bem");
        assert_eq!(queue.sessions_with_unsent().unwrap(), vec!["s1".to_string(), "s2".to_string()]);
    }

    #[test]
    fn an_edited_line_goes_back_to_unsent() {
        let folder = tempfile::tempdir().unwrap();
        let queue = Queue::open_at(&folder.path().join("q.sqlite")).unwrap();
        queue.insert("s", &line("k", "primeira")).unwrap();
        queue.mark_sent(&[line("k", "primeira")]).unwrap();
        queue.insert("s", &line("k", "corrigida")).unwrap();
        assert_eq!(queue.pending("s").unwrap(), 1);
    }

    #[test]
    fn audio_chunks_come_back_in_order_after_reopening_the_file() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("queue.sqlite");
        {
            let queue = Queue::open_at(&path).unwrap();
            queue.open_audio_session("s1", "Daily").unwrap();
            queue.push_chunk("s1", ChunkKind::Mic, 2_000, 1_500, &folder.path().join("a.wav")).unwrap();
            queue.push_chunk("s1", ChunkKind::Tab, 1_000, 1_500, &folder.path().join("b.wav")).unwrap();
            queue.push_chunk("s1", ChunkKind::Mic, 2_000, 1_600, &folder.path().join("a.wav")).unwrap();
            queue.set_meeting_id("s1", "m1").unwrap();
        }
        let queue = Queue::open_at(&path).unwrap();
        assert_eq!(queue.audio_sessions().unwrap(), vec!["s1".to_string()]);
        assert_eq!(queue.audio_session("s1").unwrap(), Some(("Daily".to_string(), Some("m1".to_string()))));
        let chunks = queue.next_chunks("s1", 10).unwrap();
        assert_eq!(chunks.iter().map(|chunk| (chunk.kind, chunk.at, chunk.ms)).collect::<Vec<_>>(), vec![(ChunkKind::Mic, 2_000, 1_600), (ChunkKind::Tab, 1_000, 1_500)]);
        queue.forget_chunk(&chunks[0]).unwrap();
        assert_eq!(queue.pending_chunks("s1").unwrap(), 1);
        queue.close_audio_session("s1").unwrap();
        assert!(queue.audio_sessions().unwrap().is_empty());
        assert_eq!(queue.pending_chunks("s1").unwrap(), 0);
    }

    #[test]
    fn a_queue_file_of_the_0_2_0_app_keeps_its_unsent_lines() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("queue.sqlite");
        {
            let connection = Connection::open(&path).unwrap();
            connection
                .execute_batch(
                    "CREATE TABLE lines (id INTEGER PRIMARY KEY, session TEXT NOT NULL, key TEXT NOT NULL UNIQUE, speaker TEXT NOT NULL, text TEXT NOT NULL, seen_at INTEGER NOT NULL, sent INTEGER NOT NULL DEFAULT 0);
                     INSERT INTO lines (session, key, speaker, text, seen_at, sent) VALUES ('antiga', 'antiga00-mic-00001', 'Você', 'fala de antes', 1, 0);",
                )
                .unwrap();
        }
        let queue = Queue::open_at(&path).unwrap();
        assert_eq!(queue.sessions_with_unsent().unwrap(), vec!["antiga".to_string()]);
        assert_eq!(queue.unsent("antiga", 10).unwrap()[0].text, "fala de antes");
        assert!(queue.audio_sessions().unwrap().is_empty());
    }

    #[test]
    fn a_chunk_queue_from_before_the_retries_keeps_its_chunks() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("queue.sqlite");
        {
            let connection = Connection::open(&path).unwrap();
            connection
                .execute_batch(
                    "CREATE TABLE audio_chunks (id INTEGER PRIMARY KEY, session TEXT NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL, ms INTEGER NOT NULL, path TEXT NOT NULL, UNIQUE (session, kind, at));
                     INSERT INTO audio_chunks (session, kind, at, ms, path) VALUES ('antiga', 'mic', 1, 1500, '/tmp/a.wav');",
                )
                .unwrap();
        }
        let queue = Queue::open_at(&path).unwrap();
        assert_eq!(queue.next_chunks("antiga", 10).unwrap().len(), 1);
        assert_eq!(queue.fresh_chunks("antiga").unwrap(), 1);
    }

    #[test]
    fn a_chunk_tried_later_waits_and_keeps_its_file() {
        let folder = tempfile::tempdir().unwrap();
        let queue = Queue::open_at(&folder.path().join("queue.sqlite")).unwrap();
        let file = folder.path().join("a.wav");
        std::fs::write(&file, b"RIFF").unwrap();
        queue.push_chunk("s1", ChunkKind::Mic, 1_000, 1_500, &file).unwrap();
        let chunk = queue.next_chunks("s1", 10).unwrap().remove(0);
        let now = crate::api::now_millis();
        queue.try_chunk_later(&chunk, now).unwrap();
        assert!(queue.next_chunks("s1", 10).unwrap().is_empty());
        assert_eq!(queue.due_chunks("s1", now).unwrap(), 0);
        assert_eq!(queue.due_chunks("s1", now + 61_000).unwrap(), 1);
        assert_eq!(queue.kept_chunks("s1").unwrap(), 1);
        assert_eq!(queue.fresh_chunks("s1").unwrap(), 0);
        assert_eq!(queue.pending_chunks("s1").unwrap(), 1);
        assert!(file.exists());
        queue.try_session_later("s1", now).unwrap();
        assert_eq!(queue.due_chunks("s1", now + 61_000).unwrap(), 0);
        assert_eq!(queue.due_chunks("s1", now + 121_000).unwrap(), 1);
    }
}
