use crate::AnswerLine;
use slint::{ModelRc, VecModel};

#[derive(Debug, Default, PartialEq)]
struct Line {
    text: String,
    marker: String,
    depth: usize,
    title: bool,
    gap: bool,
}

enum TableLine {
    Row(String),
    Divider,
}

pub fn model(text: &str) -> ModelRc<AnswerLine> {
    let rows: Vec<AnswerLine> = lines(text)
        .into_iter()
        .map(|line| AnswerLine { text: line.text.into(), marker: line.marker.into(), depth: line.depth as i32, title: line.title, gap: line.gap })
        .collect();
    ModelRc::new(VecModel::from(rows))
}

pub fn plain(text: &str) -> String {
    lines(text)
        .iter()
        .map(|line| {
            let gap = if line.gap { "\n" } else { "" };
            let indent = "   ".repeat(line.depth);
            let marker = if line.marker.is_empty() { String::new() } else { format!("{} ", line.marker) };
            format!("{gap}{indent}{marker}{}", line.text)
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn heading(line: &str) -> Option<&str> {
    let level = line.len() - line.trim_start_matches('#').len();
    let rest = &line[level..];
    ((1..=6).contains(&level) && (rest.is_empty() || rest.starts_with(' '))).then(|| rest.trim().trim_end_matches('#').trim())
}

fn is_rule(line: &str) -> bool {
    let marks: Vec<char> = line.chars().filter(|c| !c.is_whitespace()).collect();
    marks.len() >= 3 && ['-', '*', '_', '='].iter().any(|mark| marks.iter().all(|c| c == mark))
}

fn list_item(line: &str) -> Option<(String, &str)> {
    if let Some(rest) = ["- ", "* ", "+ "].iter().find_map(|bullet| line.strip_prefix(bullet)) {
        return Some(("•".to_string(), rest));
    }
    let digits = line.chars().take_while(char::is_ascii_digit).count();
    if digits == 0 {
        return None;
    }
    let rest = &line[digits..];
    rest.strip_prefix(". ").or_else(|| rest.strip_prefix(") ")).map(|rest| (format!("{}.", &line[..digits]), rest))
}

fn table_line(line: &str) -> Option<TableLine> {
    if line.len() < 2 || !line.starts_with('|') || !line.ends_with('|') {
        return None;
    }
    let cells: Vec<&str> = line.trim_matches('|').split('|').map(str::trim).collect();
    if cells.iter().all(|cell| !cell.is_empty() && cell.chars().all(|c| matches!(c, '-' | ':'))) {
        return Some(TableLine::Divider);
    }
    Some(TableLine::Row(cells.into_iter().filter(|cell| !cell.is_empty()).collect::<Vec<_>>().join(" · ")))
}

fn without_quote(line: &str) -> &str {
    let mut rest = line;
    while let Some(inner) = rest.trim_start().strip_prefix('>') {
        rest = inner.strip_prefix(' ').unwrap_or(inner);
    }
    rest
}

fn without_marks(text: &str) -> String {
    let text = text.replace("**", "").replace("__", "").replace('`', "");
    let stars = text.matches('*').count();
    let text = if stars >= 2 && stars % 2 == 0 { text.replace('*', "") } else { text };
    text.trim().to_string()
}

fn lines(text: &str) -> Vec<Line> {
    let mut lines: Vec<Line> = Vec::new();
    let mut fenced = false;
    let mut gap = false;
    let mut indents: Vec<usize> = Vec::new();
    for raw in text.lines() {
        let trimmed = raw.trim();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            fenced = !fenced;
            continue;
        }
        if trimmed.is_empty() || (!fenced && is_rule(trimmed)) {
            gap = !lines.is_empty();
            continue;
        }
        if fenced {
            lines.push(Line { text: raw.trim_end().to_string(), gap: std::mem::take(&mut gap), ..Default::default() });
            continue;
        }
        let content = without_quote(raw);
        let indent = content.len() - content.trim_start().len();
        let content = content.trim();
        let line = if let Some(title) = heading(content) {
            indents.clear();
            if title.is_empty() {
                continue;
            }
            Line { text: without_marks(title), title: true, gap: !lines.is_empty(), ..Default::default() }
        } else if let Some(table) = table_line(content) {
            indents.clear();
            match table {
                TableLine::Row(row) => Line { text: without_marks(&row), ..Default::default() },
                TableLine::Divider => {
                    if let Some(header) = lines.last_mut() {
                        header.title = true;
                    }
                    continue;
                }
            }
        } else if let Some((marker, rest)) = list_item(content) {
            while indents.last().is_some_and(|last| *last > indent) {
                indents.pop();
            }
            if indents.last() != Some(&indent) {
                indents.push(indent);
            }
            Line { text: without_marks(rest), marker, depth: indents.len() - 1, ..Default::default() }
        } else {
            let depth = if indent > 0 { indents.len() } else { 0 };
            if indent == 0 {
                indents.clear();
            }
            Line { text: without_marks(content), depth, ..Default::default() }
        };
        let gap = std::mem::take(&mut gap) || line.gap;
        lines.push(Line { gap, ..line });
    }
    lines
}

#[cfg(test)]
mod tests {
    use super::*;

    const TYPICAL_ANSWER: &str = "## Migração dos clientes\n\nA decisão foi **adiar** para o primeiro trimestre, pelas escolas *menores*.\n\n### Próximos passos\n1. Mandar o cronograma\n\n2. Revisar o `contrato` com a Lia\n   - conferir o prazo\n3. Marcar com o suporte\n\n---\n\n> Sem migração no meio do semestre\n\n| Quem | O quê |\n|---|:---:|\n| Lia | Contrato |\n\n```\nlinha de código\n```";

    fn line(text: &str, marker: &str, depth: usize, title: bool, gap: bool) -> Line {
        Line { text: text.to_string(), marker: marker.to_string(), depth, title, gap }
    }

    #[test]
    fn a_typical_answer_becomes_lines_without_markdown_marks() {
        assert_eq!(
            lines(TYPICAL_ANSWER),
            vec![
                line("Migração dos clientes", "", 0, true, false),
                line("A decisão foi adiar para o primeiro trimestre, pelas escolas menores.", "", 0, false, true),
                line("Próximos passos", "", 0, true, true),
                line("Mandar o cronograma", "1.", 0, false, false),
                line("Revisar o contrato com a Lia", "2.", 0, false, true),
                line("conferir o prazo", "•", 1, false, false),
                line("Marcar com o suporte", "3.", 0, false, false),
                line("Sem migração no meio do semestre", "", 0, false, true),
                line("Quem · O quê", "", 0, true, true),
                line("Lia · Contrato", "", 0, false, false),
                line("linha de código", "", 0, false, true),
            ]
        );
    }

    #[test]
    fn copying_gives_the_same_text_people_see() {
        assert_eq!(plain("## Passos\n1. Mandar\n   - **já**\n\nFim"), "Passos\n1. Mandar\n   • já\n\nFim");
    }

    #[test]
    fn a_half_streamed_answer_shows_what_already_arrived() {
        assert_eq!(lines("## Res"), vec![line("Res", "", 0, true, false)]);
        assert_eq!(lines("O time decidiu **man"), vec![line("O time decidiu man", "", 0, false, false)]);
        assert_eq!(lines("1. Mandar\n2."), vec![line("Mandar", "1.", 0, false, false), line("2.", "", 0, false, false)]);
    }

    #[test]
    fn hashtags_lone_stars_and_plain_lines_stay_as_written() {
        assert_eq!(lines("#produto ficou com a Lia")[0].text, "#produto ficou com a Lia");
        assert_eq!(lines("nota 5* no app")[0].text, "nota 5* no app");
        assert_eq!(plain("Linha um\nLinha dois"), "Linha um\nLinha dois");
    }
}
