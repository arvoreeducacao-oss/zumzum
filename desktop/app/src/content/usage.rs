use super::{client, current, shared, spawn, with_pages, Pages};
use crate::{MainWindow, UsageColumnView, UsageRowView, UsageSettings as UsageState, UsageTileView};
use aveia_core::library::{UsageColumn, UsageMonthRow, UsageSummary, UsageTile};
use slint::{ComponentHandle, ModelRc, SharedString, VecModel};
use std::cell::RefCell;

#[derive(Default)]
pub struct UsagePage {
    loaded: RefCell<bool>,
    generation: RefCell<u64>,
}

pub fn tile_view(tile: &UsageTile) -> UsageTileView {
    UsageTileView {
        key: shared(&tile.key),
        label: shared(&tile.label),
        value: shared(&tile.value),
        detail: shared(tile.detail.as_deref().unwrap_or_default()),
        tip: shared(tile.tip.as_deref().unwrap_or_default()),
    }
}

pub fn tile_rows(tiles: &[UsageTile]) -> (Vec<UsageTileView>, Vec<UsageTileView>) {
    let (cost, usage): (Vec<&UsageTile>, Vec<&UsageTile>) = tiles.iter().partition(|tile| tile.group == "cost");
    (cost.into_iter().map(tile_view).collect(), usage.into_iter().map(tile_view).collect())
}

pub fn column_view(column: &UsageColumn) -> UsageColumnView {
    UsageColumnView { label: shared(&column.label), tip: shared(column.tip.as_deref().unwrap_or_default()) }
}

pub fn row_view(row: &UsageMonthRow) -> UsageRowView {
    UsageRowView {
        month: shared(&row.month),
        current: row.current,
        notes: shared(&row.notes),
        transcription: shared(&row.transcription),
        total: shared(&row.total),
        meetings: shared(&row.meetings),
        people: shared(&row.people),
    }
}

fn render(state: &UsageState, summary: &UsageSummary) {
    state.set_warning(shared(summary.warning.as_deref().unwrap_or_default()));
    let (cost_tiles, usage_tiles) = tile_rows(&summary.tiles);
    state.set_cost_tiles(ModelRc::new(VecModel::from(cost_tiles)));
    state.set_usage_tiles(ModelRc::new(VecModel::from(usage_tiles)));
    state.set_columns(ModelRc::new(VecModel::from(summary.columns.iter().map(column_view).collect::<Vec<_>>())));
    state.set_rows(ModelRc::new(VecModel::from(summary.rows.iter().map(row_view).collect::<Vec<_>>())));
    state.set_loaded(true);
}

pub fn set_allowed(pages: &Pages, window: &MainWindow, allowed: bool) {
    let state = window.global::<UsageState>();
    let arrived = allowed && !state.get_allowed();
    state.set_allowed(allowed);
    if arrived && window.get_settings_open() && window.get_settings_pane() == "uso" {
        load(pages, window);
    }
}

pub fn load(pages: &Pages, window: &MainWindow) {
    let state = window.global::<UsageState>();
    if !state.get_allowed() {
        return;
    }
    let generation = {
        let mut generation = pages.usage.generation.borrow_mut();
        *generation += 1;
        *generation
    };
    state.set_loading(true);
    spawn(async move {
        let outcome = match client().await {
            Ok(client) => client.usage().await.map_err(|error| error.to_string()),
            Err(error) => Err(error),
        };
        with_pages(move |pages, window| {
            if *pages.usage.generation.borrow() != generation {
                return;
            }
            let state = window.global::<UsageState>();
            state.set_loading(false);
            match outcome {
                Ok(summary) => {
                    state.set_load_error(SharedString::new());
                    render(&state, &summary);
                    pages.usage.loaded.replace(true);
                }
                Err(error) if !*pages.usage.loaded.borrow() => state.set_load_error(shared(error)),
                Err(error) => log::warn!("usage: {error}"),
            }
        });
    });
}

fn retry() {
    if let Some((pages, window)) = current() {
        load(&pages, &window);
    }
}

pub fn wire(window: &MainWindow) {
    window.global::<UsageState>().on_retry(retry);
}

#[cfg(test)]
mod tests {
    use super::*;

    const SITE_JSON: &str = r#"{
        "warning": null,
        "tiles": [
            {"key":"spend","group":"cost","label":"Gasto do mês","value":"US$ 8,94","detail":"dezembro, até hoje","tip":"Soma o AI Gateway e a ElevenLabs."},
            {"key":"own-key","group":"usage","label":"Chave própria","value":"6","detail":"de 34 ativas","tip":null}
        ],
        "columns": [{"key":"month","label":"Mês","tip":null},{"key":"people","label":"Pessoas","tip":"Quem gravou reunião, ditou ou fez pergunta no mês."}],
        "rows": [{"key":"2026-12","month":"Dezembro 2026","current":true,"notes":"US$ 1,84","transcription":"US$ 7,10","total":"US$ 8,94","meetings":"12","people":"9"}]
    }"#;

    #[test]
    fn the_app_shows_the_numbers_and_texts_the_site_already_formatted() {
        let summary: UsageSummary = serde_json::from_str(SITE_JSON).unwrap();
        let spend = tile_view(&summary.tiles[0]);
        assert_eq!((spend.label.as_str(), spend.value.as_str(), spend.detail.as_str()), ("Gasto do mês", "US$ 8,94", "dezembro, até hoje"));
        assert_eq!(tile_view(&summary.tiles[1]).tip.as_str(), "");
        assert_eq!(column_view(&summary.columns[1]).tip.as_str(), "Quem gravou reunião, ditou ou fez pergunta no mês.");
        let row = row_view(&summary.rows[0]);
        assert!(row.current);
        assert_eq!((row.month.as_str(), row.total.as_str(), row.people.as_str()), ("Dezembro 2026", "US$ 8,94", "9"));
    }

    #[test]
    fn money_tiles_get_their_own_row_and_tiles_without_a_group_stay_in_the_usage_row() {
        let summary: UsageSummary = serde_json::from_str(SITE_JSON).unwrap();
        let (cost, usage) = tile_rows(&summary.tiles);
        assert_eq!(cost.iter().map(|tile| tile.key.to_string()).collect::<Vec<_>>(), ["spend"]);
        assert_eq!(usage.iter().map(|tile| tile.key.to_string()).collect::<Vec<_>>(), ["own-key"]);
        let older_site = [UsageTile { key: "spend".into(), ..UsageTile::default() }];
        let (cost, usage) = tile_rows(&older_site);
        assert!(cost.is_empty());
        assert_eq!(usage.len(), 1);
    }
}
