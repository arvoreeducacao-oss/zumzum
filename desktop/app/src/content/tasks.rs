use super::{client, shared, spawn, text, with_pages, Pages};
use crate::{MainWindow, TaskRow, TasksState};
use aveia_core::library::{SealedTaskMeeting, Task, TaskGroup, Tasks};
use aveia_core::sealed::OpenedTasks;
use std::collections::HashSet;
use slint::{ComponentHandle, ModelRc, VecModel};
use std::cell::RefCell;

#[derive(Default)]
pub struct TasksPage {
    groups: RefCell<Vec<TaskGroup>>,
    generation: RefCell<u64>,
}

pub fn rows(groups: &[TaskGroup], done: bool) -> Vec<TaskRow> {
    let now = chrono::Local::now();
    let mut rows = Vec::new();
    for group in groups {
        let mut first = true;
        for task in group.tasks.iter().filter(|task| task.done == done) {
            rows.push(TaskRow {
                id: shared(&task.id),
                meeting_id: shared(&group.meeting_id),
                text: text::styled(&task.text),
                plain: shared(text::plain_inline(&task.text)),
                owner: shared(task.owner.as_deref().unwrap_or_default()),
                kind: shared(&task.kind),
                mine: false,
                done: task.done,
                busy: false,
                error: Default::default(),
                header: shared(if first { group.meeting_title.as_str() } else { "" }),
                header_meta: shared(if first { text::day_label(&group.started_at, now) } else { String::new() }),
                group_hint: Default::default(),
            });
            first = false;
        }
    }
    rows
}

fn counts(groups: &[TaskGroup]) -> (i32, i32) {
    let total = groups.iter().map(|group| group.tasks.len()).sum::<usize>() as i32;
    let finished = groups.iter().flat_map(|group| group.tasks.iter()).filter(|task| task.done).count() as i32;
    (total, finished)
}

fn render(pages: &Pages, window: &MainWindow) {
    let state = window.global::<TasksState>();
    let groups = pages.tasks.groups.borrow();
    let (total, finished) = counts(&groups);
    state.set_total(total);
    state.set_finished(finished);
    state.set_rows(ModelRc::new(VecModel::from(rows(&groups, state.get_filter() == 1))));
}

pub fn changed(pages: &Pages, window: &MainWindow, meeting: &str, task: &str, done: bool) {
    let mut touched = false;
    for group in pages.tasks.groups.borrow_mut().iter_mut().filter(|group| group.meeting_id == meeting) {
        for found in group.tasks.iter_mut().filter(|found| found.id == task) {
            touched |= found.done != done;
            found.done = done;
        }
    }
    if touched {
        render(pages, window);
    }
}

pub fn wire(window: &MainWindow) {
    let state = window.global::<TasksState>();
    state.on_toggle(|task| super::note::toggle_task(task, |window| window.global::<TasksState>().get_rows(), |window, model| window.global::<TasksState>().set_rows(model)));
    state.on_filter_changed(|_| {
        if let Some((pages, window)) = super::current() {
            render(&pages, &window);
        }
    });
    state.on_refresh(|| {
        if let Some((pages, window)) = super::current() {
            show(&pages, &window);
        }
    });
}

pub fn sealed_groups(sealed: &[SealedTaskMeeting], opened: &[OpenedTasks], viewer: &str) -> Vec<TaskGroup> {
    sealed
        .iter()
        .filter_map(|meeting| {
            let found = opened.iter().find(|found| found.meeting_id == meeting.meeting_id)?;
            let done: HashSet<&str> = meeting.done_task_ids.iter().map(String::as_str).collect();
            let tasks: Vec<Task> = found.tasks.iter().filter(|task| super::sealed_note::task_is_mine(task, viewer, meeting.owned)).map(|task| Task { done: done.contains(task.id.as_str()), ..task.clone() }).collect();
            if tasks.is_empty() {
                return None;
            }
            let title = found.title.as_deref().map(str::trim).filter(|title| !title.is_empty()).map(str::to_string).unwrap_or_else(|| super::sealed_note::untitled(&meeting.started_at));
            Some(TaskGroup { meeting_id: meeting.meeting_id.clone(), meeting_title: title, started_at: meeting.started_at.clone(), tasks })
        })
        .collect()
}

pub fn merged(mut groups: Vec<TaskGroup>, sealed: Vec<TaskGroup>) -> Vec<TaskGroup> {
    groups.extend(sealed);
    groups.sort_by(|left, right| right.started_at.cmp(&left.started_at).then_with(|| right.meeting_id.cmp(&left.meeting_id)));
    groups
}

async fn load(viewer: &str) -> Result<Vec<TaskGroup>, String> {
    let client = client().await?;
    let Tasks { groups, sealed } = client.tasks().await.map_err(|error| error.to_string())?;
    if sealed.is_empty() {
        return Ok(groups);
    }
    let identity = aveia_core::keys::current_identity().unwrap_or_else(|error| {
        log::warn!("could not read the device key for sealed tasks: {error}");
        None
    });
    let ids: Vec<String> = sealed.iter().map(|meeting| meeting.meeting_id.clone()).collect();
    let opened = aveia_core::sealed::sealed_tasks(&client, identity.as_ref(), &ids).await.unwrap_or_else(|error| {
        log::warn!("could not open the sealed tasks: {error}");
        Vec::new()
    });
    Ok(merged(groups, sealed_groups(&sealed, &opened, viewer)))
}

pub fn show(pages: &Pages, window: &MainWindow) {
    let generation = {
        let mut current = pages.tasks.generation.borrow_mut();
        *current += 1;
        *current
    };
    let state = window.global::<TasksState>();
    state.set_loading(true);
    state.set_message(Default::default());
    let core = pages.host.core.clone();
    let viewer = pages.host.runtime.block_on(async move { core.account().await.name });
    spawn(async move {
        let outcome = load(&viewer).await;
        with_pages(move |pages, window| {
            if *pages.tasks.generation.borrow() != generation {
                return;
            }
            let state = window.global::<TasksState>();
            state.set_loading(false);
            match outcome {
                Ok(groups) => {
                    pages.tasks.groups.replace(groups);
                    render(pages, window);
                }
                Err(error) => state.set_message(shared(format!("Não consegui ler as tarefas: {error}"))),
            }
        });
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn open_and_done_tasks_split_with_the_meeting_as_header() {
        let groups: Vec<TaskGroup> = serde_json::from_str(r#"[{"meetingId":"m1","meetingTitle":"Daily","startedAt":"2026-10-22T12:00:00Z","tasks":[{"id":"a","text":"x","kind":"explicit","done":false},{"id":"b","text":"y","kind":"inferred","done":false},{"id":"c","text":"z","kind":"explicit","done":true}]}]"#).unwrap();
        let open = rows(&groups, false);
        assert_eq!(open.len(), 2);
        assert_eq!(open[0].header, "Daily");
        assert_eq!(open[1].header, "");
        assert_eq!(rows(&groups, true)[0].header, "Daily");
        assert_eq!(counts(&groups), (3, 1));
    }

    #[test]
    fn sealed_tasks_keep_only_mine_with_my_done_marks_and_sort_with_the_rest() {
        let sealed = vec![
            SealedTaskMeeting { meeting_id: "s1".to_string(), started_at: "2026-12-15T13:00:00Z".to_string(), owned: true, done_task_ids: vec!["00000000000000a1".to_string()] },
            SealedTaskMeeting { meeting_id: "s2".to_string(), started_at: "2026-12-14T13:00:00Z".to_string(), owned: false, done_task_ids: Vec::new() },
            SealedTaskMeeting { meeting_id: "s3".to_string(), started_at: "2026-12-13T13:00:00Z".to_string(), owned: true, done_task_ids: Vec::new() },
        ];
        let task = |id: &str, owner: &str, mine: bool| Task { id: id.to_string(), text: "Mandar a proposta".to_string(), owner: Some(owner.to_string()), kind: "explicit".to_string(), mine, done: false };
        let opened = vec![
            OpenedTasks { meeting_id: "s1".to_string(), title: Some("Planejamento".to_string()), tasks: vec![task("00000000000000a1", "Lia", true), task("00000000000000b2", "Caio", false)] },
            OpenedTasks { meeting_id: "s2".to_string(), title: None, tasks: vec![task("00000000000000c3", "Rui", true), task("00000000000000d4", "Lia Moreira", false)] },
            OpenedTasks { meeting_id: "s3".to_string(), title: Some("Só do Caio".to_string()), tasks: vec![task("00000000000000e5", "Caio", false)] },
        ];
        let groups = sealed_groups(&sealed, &opened, "Lia Moreira");
        assert_eq!(groups.len(), 2);
        assert_eq!((groups[0].meeting_title.as_str(), groups[0].tasks.len(), groups[0].tasks[0].done), ("Planejamento", 1, true));
        assert_eq!(groups[1].tasks.iter().map(|task| task.id.as_str()).collect::<Vec<_>>(), ["00000000000000d4"]);
        assert!(groups[1].meeting_title.starts_with("Reunião"));
        let plain: Vec<TaskGroup> = serde_json::from_str(r#"[{"meetingId":"p1","meetingTitle":"Daily","startedAt":"2026-12-14T20:00:00Z","tasks":[{"id":"a","text":"x","kind":"explicit","done":false}]}]"#).unwrap();
        let all = merged(plain, groups);
        assert_eq!(all.iter().map(|group| group.meeting_id.as_str()).collect::<Vec<_>>(), ["s1", "p1", "s2"]);
    }
}
