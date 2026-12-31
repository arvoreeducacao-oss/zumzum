use super::text::styled;
use crate::{MainWindow, NotesEdit, NotesFormat};
use slint::ComponentHandle;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum ListKind {
    Bullet,
    Numbered,
}

#[derive(Debug, PartialEq)]
pub struct Edit {
    pub text: String,
    pub anchor: usize,
    pub cursor: usize,
}

struct Marker {
    kind: ListKind,
    indent: usize,
    len: usize,
    number: u32,
}

impl Marker {
    fn content_offset(&self) -> usize {
        self.indent + self.len
    }
}

fn marker(line: &str) -> Option<Marker> {
    let indent = line.len() - line.trim_start_matches(' ').len();
    let rest = &line[indent..];
    if rest.starts_with("- ") || rest.starts_with("* ") {
        return Some(Marker { kind: ListKind::Bullet, indent, len: 2, number: 0 });
    }
    let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
    if (1..=3).contains(&digits) && rest[digits..].starts_with(". ") {
        let number = rest[..digits].parse().ok()?;
        return Some(Marker { kind: ListKind::Numbered, indent, len: digits + 2, number });
    }
    None
}

fn boundary(text: &str, offset: usize) -> usize {
    let mut offset = offset.min(text.len());
    while !text.is_char_boundary(offset) {
        offset -= 1;
    }
    offset
}

fn ordered(text: &str, anchor: usize, cursor: usize) -> (usize, usize) {
    let (anchor, cursor) = (boundary(text, anchor), boundary(text, cursor));
    (anchor.min(cursor), anchor.max(cursor))
}

fn line_start(text: &str, offset: usize) -> usize {
    text[..offset].rfind('\n').map_or(0, |index| index + 1)
}

fn line_end(text: &str, offset: usize) -> usize {
    text[offset..].find('\n').map_or(text.len(), |index| offset + index)
}

fn lines_between(text: &str, start: usize, end: usize) -> Vec<(usize, usize)> {
    let mut lines = Vec::new();
    let mut from = line_start(text, start);
    loop {
        let to = line_end(text, from);
        lines.push((from, to));
        if to >= end || to >= text.len() {
            return lines;
        }
        from = to + 1;
    }
}

fn trimmed(text: &str, start: usize, end: usize) -> (usize, usize) {
    let piece = &text[start..end];
    let start = start + (piece.len() - piece.trim_start().len());
    let end = end - (piece.len() - piece.trim_end().len());
    (start, end.max(start))
}

fn bold_segments(text: &str, start: usize, end: usize) -> Vec<(usize, usize)> {
    lines_between(text, start, end)
        .into_iter()
        .map(|(from, to)| {
            let content = from + marker(&text[from..to]).map_or(0, |found| found.content_offset());
            let (from, to) = (start.max(content).min(to), end.min(to));
            if from >= to { (from, from) } else { trimmed(text, from, to) }
        })
        .filter(|(from, to)| from < to)
        .collect()
}

fn wrapped_in_marks(text: &str, (start, end): (usize, usize)) -> bool {
    text[..start].ends_with("**") && text[end..].starts_with("**")
}

fn holds_marks(text: &str, (start, end): (usize, usize)) -> bool {
    let piece = &text[start..end];
    piece.len() >= 4 && piece.starts_with("**") && piece.ends_with("**")
}

pub fn toggle_bold(text: &str, anchor: usize, cursor: usize) -> Edit {
    let (start, end) = ordered(text, anchor, cursor);
    let segments = bold_segments(text, start, end);
    if segments.is_empty() {
        let from = line_start(text, end);
        let content = from + marker(&text[from..line_end(text, end)]).map_or(0, |found| found.content_offset());
        let at = end.max(content);
        return Edit { text: format!("{}****{}", &text[..at], &text[at..]), anchor: at + 2, cursor: at + 2 };
    }
    let unwrap_outside = segments.iter().all(|&segment| wrapped_in_marks(text, segment));
    let unwrap_inside = !unwrap_outside && segments.iter().all(|&segment| holds_marks(text, segment));
    let mut out = String::with_capacity(text.len() + segments.len() * 4);
    let mut copied = 0;
    let mut first = 0;
    let mut last = 0;
    for (index, &(from, to)) in segments.iter().enumerate() {
        let (cut_from, cut_to, inner) = if unwrap_outside {
            (from - 2, to + 2, text[from..to].to_string())
        } else if unwrap_inside {
            (from, to, text[from + 2..to - 2].to_string())
        } else {
            (from, to, format!("**{}**", &text[from..to]))
        };
        out.push_str(&text[copied..cut_from]);
        let placed = out.len();
        out.push_str(&inner);
        let (inner_from, inner_to) = if unwrap_outside || unwrap_inside { (placed, out.len()) } else { (placed + 2, out.len() - 2) };
        if index == 0 {
            first = inner_from;
        }
        last = inner_to;
        copied = cut_to;
    }
    out.push_str(&text[copied..]);
    Edit { text: out, anchor: first, cursor: last }
}

fn previous_number(text: &str, block_start: usize) -> u32 {
    if block_start == 0 {
        return 0;
    }
    let previous = &text[line_start(text, block_start - 1)..block_start - 1];
    marker(previous).filter(|found| found.kind == ListKind::Numbered).map_or(0, |found| found.number)
}

pub fn toggle_list(text: &str, anchor: usize, cursor: usize, kind: ListKind) -> Edit {
    let (start, end) = ordered(text, anchor, cursor);
    let block_start = line_start(text, start);
    let block_end = line_end(text, end);
    let lines: Vec<&str> = text[block_start..block_end].split('\n').collect();
    let filled: Vec<&&str> = lines.iter().filter(|line| !line.trim().is_empty()).collect();
    let removing = !filled.is_empty() && filled.iter().all(|line| marker(line).is_some_and(|found| found.kind == kind));
    let single = lines.len() == 1;
    let mut number = previous_number(text, block_start);
    let block = lines
        .iter()
        .map(|line| {
            let found = marker(line);
            let indent = found.as_ref().map_or(line.len() - line.trim_start_matches(' ').len(), |found| found.indent);
            let content = &line[found.as_ref().map_or(indent, Marker::content_offset)..];
            if removing {
                return format!("{}{content}", " ".repeat(indent));
            }
            if line.trim().is_empty() && !single {
                return line.to_string();
            }
            let prefix = match kind {
                ListKind::Bullet => "- ".to_string(),
                ListKind::Numbered => {
                    number += 1;
                    format!("{number}. ")
                }
            };
            format!("{}{prefix}{content}", " ".repeat(indent))
        })
        .collect::<Vec<_>>()
        .join("\n");
    let out = format!("{}{block}{}", &text[..block_start], &text[block_end..]);
    if start == end {
        let at = (block_start + block.len()).saturating_sub(block_end - end).max(block_start);
        return Edit { text: out, anchor: at, cursor: at };
    }
    Edit { text: out, anchor: block_start, cursor: block_start + block.len() }
}

pub fn continue_list(text: &str, anchor: usize, cursor: usize) -> Option<Edit> {
    let (start, end) = ordered(text, anchor, cursor);
    if start != end {
        return None;
    }
    let from = line_start(text, end);
    let to = line_end(text, end);
    let found = marker(&text[from..to])?;
    let content = from + found.content_offset();
    if end < content {
        return None;
    }
    if text[content..to].trim().is_empty() {
        return Some(Edit { text: format!("{}{}", &text[..from], &text[to..]), anchor: from, cursor: from });
    }
    let next = match found.kind {
        ListKind::Bullet => text[from + found.indent..content].to_string(),
        ListKind::Numbered => format!("{}. ", found.number + 1),
    };
    let insert = format!("\n{}{next}", " ".repeat(found.indent));
    let at = end + insert.len();
    Some(Edit { text: format!("{}{insert}{}", &text[..end], &text[end..]), anchor: at, cursor: at })
}

fn heading_as_bold(line: &str) -> Option<String> {
    let trimmed = line.trim_start();
    let hashes = trimmed.bytes().take_while(|&byte| byte == b'#').count();
    if !(1..=6).contains(&hashes) || !trimmed[hashes..].starts_with(' ') {
        return None;
    }
    let title = trimmed[hashes..].trim();
    (!title.is_empty()).then(|| format!("**{title}**"))
}

fn plain_line(line: &str) -> String {
    let trimmed = line.trim_start();
    if let Some(heading) = heading_as_bold(trimmed) {
        return heading;
    }
    let rule = trimmed.len() >= 3 && trimmed.chars().all(|character| matches!(character, '-' | '=' | '_' | '*' | ' '));
    if rule || trimmed.starts_with('>') || trimmed.starts_with("```") || trimmed.starts_with("~~~") {
        return format!("\\{trimmed}");
    }
    trimmed.to_string()
}

const EMPTY_LINE: &str = "\u{a0}";

pub fn notes_markdown(text: &str) -> String {
    let mut lines: Vec<String> = Vec::new();
    let mut previous_was_list: Option<bool> = None;
    let mut gap_pending = false;
    for line in text.lines() {
        if line.trim().is_empty() {
            gap_pending = previous_was_list.is_some() || gap_pending;
            previous_was_list = None;
            continue;
        }
        let is_list = marker(line).is_some();
        if gap_pending {
            lines.extend([String::new(), EMPTY_LINE.to_string(), String::new()]);
            gap_pending = false;
        } else if previous_was_list.is_some_and(|was_list| was_list != is_list) {
            lines.push(String::new());
        }
        lines.push(if is_list { line.trim_end().to_string() } else { plain_line(line) });
        previous_was_list = Some(is_list);
    }
    lines.join("\n")
}

fn to_view(edit: Edit) -> NotesEdit {
    NotesEdit { text: edit.text.into(), anchor: edit.anchor as i32, cursor: edit.cursor as i32, handled: true }
}

fn offset(text: &str, value: i32) -> usize {
    usize::try_from(value).unwrap_or(text.len())
}

fn kind_of(name: &str) -> ListKind {
    if name == "numbered" {
        ListKind::Numbered
    } else {
        ListKind::Bullet
    }
}

pub fn wire(window: &MainWindow) {
    let format = window.global::<NotesFormat>();
    format.on_render(|text| styled(&notes_markdown(&text)));
    format.on_bold(|text, anchor, cursor| to_view(toggle_bold(&text, offset(&text, anchor), offset(&text, cursor))));
    format.on_list(|text, anchor, cursor, kind| to_view(toggle_list(&text, offset(&text, anchor), offset(&text, cursor), kind_of(&kind))));
    format.on_enter(|text, anchor, cursor| {
        continue_list(&text, offset(&text, anchor), offset(&text, cursor)).map_or_else(|| NotesEdit { text, anchor, cursor, handled: false }, to_view)
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn edit(text: &str, anchor: usize, cursor: usize) -> Edit {
        Edit { text: text.to_string(), anchor, cursor }
    }

    #[test]
    fn bold_wraps_the_selection_without_the_spaces_around_it() {
        assert_eq!(toggle_bold("pra virar pras lideranças", 15, 26), edit("pra virar pras **lideranças**", 17, 28));
        assert_eq!(toggle_bold("a b ", 2, 4), edit("a **b** ", 4, 5));
    }

    #[test]
    fn bold_without_a_selection_leaves_the_cursor_between_the_marks() {
        assert_eq!(toggle_bold("ab", 1, 1), edit("a****b", 3, 3));
    }

    #[test]
    fn bold_twice_takes_the_marks_back() {
        let once = toggle_bold("a word", 2, 6);
        assert_eq!(toggle_bold(&once.text, once.anchor, once.cursor), edit("a word", 2, 6));
        assert_eq!(toggle_bold("a **word**", 2, 10), edit("a word", 2, 6));
    }

    #[test]
    fn bold_over_list_items_marks_each_item_and_keeps_the_markers() {
        let text = "- one\n- two";
        assert_eq!(toggle_bold(text, 0, text.len()).text, "- **one**\n- **two**");
    }

    #[test]
    fn list_buttons_add_and_remove_markers_on_every_selected_line() {
        let text = "one\n\ntwo";
        assert_eq!(toggle_list(text, 0, text.len(), ListKind::Bullet).text, "- one\n\n- two");
        assert_eq!(toggle_list("- one\n- two", 0, 11, ListKind::Bullet).text, "one\ntwo");
        assert_eq!(toggle_list("- one\n- two", 0, 11, ListKind::Numbered).text, "1. one\n2. two");
    }

    #[test]
    fn a_list_button_on_an_empty_line_starts_the_list_with_the_cursor_after_the_marker() {
        assert_eq!(toggle_list("title\n", 6, 6, ListKind::Bullet), edit("title\n- ", 8, 8));
        assert_eq!(toggle_list("1. one\n", 7, 7, ListKind::Numbered), edit("1. one\n2. ", 10, 10));
    }

    #[test]
    fn enter_continues_the_list_and_ends_it_on_an_empty_item() {
        assert_eq!(continue_list("- one", 5, 5), Some(edit("- one\n- ", 8, 8)));
        assert_eq!(continue_list("  9. nine", 9, 9), Some(edit("  9. nine\n  10. ", 16, 16)));
        assert_eq!(continue_list("- one\n- ", 8, 8), Some(edit("- one\n", 6, 6)));
        assert_eq!(continue_list("plain", 5, 5), None);
        assert_eq!(continue_list("- one", 1, 1), None);
        assert_eq!(continue_list("- one", 2, 5), None);
    }

    #[test]
    fn offsets_inside_a_character_do_not_panic() {
        let text = "ação";
        assert_eq!(toggle_bold(text, 0, 2).text, "**a**ção");
        assert!(continue_list(text, 2, 2).is_none());
        assert_eq!(toggle_bold("- one", 0, 1), edit("- ****one", 4, 4));
    }

    #[test]
    fn the_formatted_note_keeps_each_line_and_separates_lists_from_text() {
        assert_eq!(notes_markdown("Pra virar\n- one\n- two\nnext"), "Pra virar\n\n- one\n- two\n\nnext");
        assert_eq!(notes_markdown("\n\n- one\n\n\nnext\n\n"), "- one\n\n\u{a0}\n\nnext");
        assert_eq!(notes_markdown("## Decisions\n> quote\n---\n```"), "**Decisions**\n\\> quote\n\\---\n\\```");
    }

    #[test]
    fn the_formatted_note_renders_without_falling_back_to_plain_text() {
        let note = "# Debrief\nPra virar pras **lideranças**\n- Garantir fluência\n1. Deixar um projeto\n\n> citação\n---";
        assert!(slint::StyledText::from_markdown(&notes_markdown(note)).is_ok());
    }
}
