use super::{after, client, copy_text, shared, spawn, text, with_pages, Pages};
use crate::{DictationRow, DictationsState, MainWindow};
use aveia_core::library::{DictationEntry, DictationStats};
use slint::{ComponentHandle, Model, ModelRc, VecModel};
use std::cell::RefCell;
use std::time::Duration;

const COPIED_FOR: Duration = Duration::from_millis(1500);

#[derive(Default)]
pub struct DictationsPage {
    generation: RefCell<u64>,
}

pub fn rows(entries: &[DictationEntry]) -> Vec<DictationRow> {
    let now = chrono::Local::now();
    let day = |entry: &DictationEntry| text::day_label(&entry.created_at, now);
    let days = text::headers(entries, day, day);
    entries
        .iter()
        .zip(days)
        .map(|(entry, day)| DictationRow { id: shared(&entry.id), day: shared(day), time: shared(crate::home::clock_time(&entry.created_at)), text: shared(entry.text.trim()), app: shared(&entry.app), copied: false })
        .collect()
}

pub fn summary(stats: &DictationStats) -> String {
    if stats.dictations == 0 {
        return String::new();
    }
    let words = if stats.words == 1 { "1 palavra".to_string() } else { format!("{} palavras", stats.words) };
    let dictations = if stats.dictations == 1 { "1 ditado".to_string() } else { format!("{} ditados", stats.dictations) };
    format!("{words} em {dictations} nos últimos 7 dias.")
}

fn mark_copied(window: &MainWindow, id: &str, copied: bool) {
    let model = window.global::<DictationsState>().get_rows();
    for index in 0..model.row_count() {
        if let Some(mut row) = model.row_data(index) {
            if row.id == id && row.copied != copied {
                row.copied = copied;
                model.set_row_data(index, row);
            }
        }
    }
}

pub fn wire(window: &MainWindow) {
    let state = window.global::<DictationsState>();
    state.on_copy(|row| {
        if !copy_text(&row.text) {
            return;
        }
        let Some((_, window)) = super::current() else { return };
        mark_copied(&window, &row.id, true);
        let id = row.id.to_string();
        after(COPIED_FOR, move || {
            if let Some((_, window)) = super::current() {
                mark_copied(&window, &id, false);
            }
        });
    });
    state.on_refresh(|| {
        if let Some((pages, window)) = super::current() {
            show(&pages, &window);
        }
    });
}

pub fn show(pages: &Pages, window: &MainWindow) {
    let generation = {
        let mut current = pages.dictations.generation.borrow_mut();
        *current += 1;
        *current
    };
    let state = window.global::<DictationsState>();
    state.set_loading(true);
    state.set_message(Default::default());
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => client.dictation_history().await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| {
            if *pages.dictations.generation.borrow() != generation {
                return;
            }
            let state = window.global::<DictationsState>();
            state.set_loading(false);
            match outcome {
                Ok(history) => {
                    state.set_summary(shared(summary(&history.stats)));
                    state.set_rows(ModelRc::new(VecModel::from(rows(&history.dictations))));
                }
                Err(error) => state.set_message(shared(format!("Não consegui ler os ditados: {error}"))),
            }
        });
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_day_shows_once_and_the_summary_counts_right() {
        let entries: Vec<DictationEntry> = serde_json::from_str(r#"[{"id":"a","app":"Slack","text":" oi ","createdAt":"2026-10-22T15:00:00Z"},{"id":"b","app":"","text":"tchau","createdAt":"2026-10-22T14:00:00Z"},{"id":"c","app":"","text":"antes","createdAt":"2026-10-20T14:00:00Z"}]"#).unwrap();
        let found = rows(&entries);
        assert_eq!(found[0].text, "oi");
        assert_ne!(found[0].day, "");
        assert_eq!(found[1].day, "");
        assert_ne!(found[2].day, "");
        assert_eq!(summary(&DictationStats { words: 1, dictations: 1 }), "1 palavra em 1 ditado nos últimos 7 dias.");
        assert_eq!(summary(&DictationStats { words: 40, dictations: 3 }), "40 palavras em 3 ditados nos últimos 7 dias.");
        assert_eq!(summary(&DictationStats::default()), "");
    }
}
