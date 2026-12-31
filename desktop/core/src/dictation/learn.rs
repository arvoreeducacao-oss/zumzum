use std::collections::HashSet;

const COMMON_WORDS: &str = "que para com uma não mais como mas foi ele ela isso esse essa este esta aqui ali lá então também quando onde porque pois pelo pela pelos pelas sobre entre depois antes agora ainda muito pouco tudo nada cada mesmo outra outro outras outros nosso nossa seu sua seus suas meu minha dele dela eles elas vocês você está estão era são ser ter tem tinha vai vou fazer feito pode podem deve sim the and for not with you this but from they will one all would there their what out about who get which when make can like time just know take into your good some could them see other than then now look only come over think also back after use two how our work first well way even new want because any these give day most are was were been has had did does said made got came where why here very much many still too again off down never every own same another both each few more less last next while before through under between should might must being have that its yes okay";

fn tokenize(text: &str) -> Vec<String> {
    text.split_whitespace()
        .map(|word| word.trim_matches(|character: char| !character.is_alphanumeric() && character != '_').to_string())
        .filter(|word| !word.is_empty())
        .collect()
}

fn edit_distance(left: &str, right: &str) -> usize {
    let left: Vec<char> = left.chars().collect();
    let right: Vec<char> = right.chars().collect();
    let mut previous: Vec<usize> = (0..=right.len()).collect();
    for (row, a) in left.iter().enumerate() {
        let mut current = vec![row + 1; right.len() + 1];
        for (column, b) in right.iter().enumerate() {
            current[column + 1] = if a == b { previous[column] } else { 1 + previous[column].min(previous[column + 1]).min(current[column]) };
        }
        previous = current;
    }
    previous[right.len()]
}

fn edited_region(original: &str, field: &str) -> Vec<String> {
    let field_words = tokenize(field);
    let original_words = tokenize(original);
    if field.chars().count() as f64 <= original.chars().count() as f64 * 1.5 || field_words.len() <= original_words.len() {
        return field_words;
    }
    if field.contains(original) {
        return original_words;
    }
    let size = original_words.len();
    let (start, score) = (0..=field_words.len() - size)
        .map(|start| (start, (0..size).filter(|offset| field_words[start + offset].to_lowercase() == original_words[*offset].to_lowercase()).count()))
        .max_by_key(|(start, score)| (*score, usize::MAX - start))
        .unwrap_or((0, 0));
    if (score as f64) < size as f64 * 0.3 {
        return field_words;
    }
    field_words[start..start + size].to_vec()
}

fn substitutions(original: &[String], edited: &[String]) -> Vec<(String, String)> {
    let same = |a: &String, b: &String| a.to_lowercase() == b.to_lowercase();
    let (rows, columns) = (original.len(), edited.len());
    let mut table = vec![vec![0usize; columns + 1]; rows + 1];
    for row in 1..=rows {
        for column in 1..=columns {
            table[row][column] = if same(&original[row - 1], &edited[column - 1]) { table[row - 1][column - 1] + 1 } else { table[row - 1][column].max(table[row][column - 1]) };
        }
    }
    let mut aligned: Vec<(Option<&String>, Option<&String>)> = Vec::new();
    let (mut row, mut column) = (rows, columns);
    while row > 0 || column > 0 {
        if row > 0 && column > 0 && same(&original[row - 1], &edited[column - 1]) {
            aligned.push((Some(&original[row - 1]), Some(&edited[column - 1])));
            row -= 1;
            column -= 1;
        } else if column > 0 && (row == 0 || table[row][column - 1] >= table[row - 1][column]) {
            aligned.push((None, Some(&edited[column - 1])));
            column -= 1;
        } else {
            aligned.push((Some(&original[row - 1]), None));
            row -= 1;
        }
    }
    aligned.reverse();
    let mut found = Vec::new();
    for (index, pair) in aligned.iter().enumerate() {
        match pair {
            (Some(before), Some(after)) if before != after && after.chars().skip(1).any(char::is_uppercase) => found.push(((*before).clone(), (*after).clone())),
            (Some(before), None) => {
                if let Some((None, Some(after))) = aligned.get(index + 1) {
                    found.push(((*before).clone(), (*after).clone()));
                }
            }
            _ => {}
        }
    }
    found
}

pub fn corrections(original: &str, field: &str, dictionary: &[String]) -> Vec<String> {
    if original.trim().is_empty() || field.trim().is_empty() || original == field {
        return Vec::new();
    }
    let original_words = tokenize(original);
    let edited = edited_region(original, field);
    if original_words.is_empty() || edited.is_empty() || original_words == edited {
        return Vec::new();
    }
    let found = substitutions(&original_words, &edited);
    if found.len() as f64 > original_words.len() as f64 * 0.5 {
        return Vec::new();
    }
    let common: HashSet<&str> = COMMON_WORDS.split_whitespace().collect();
    let mut known: HashSet<String> = dictionary.iter().map(|word| word.to_lowercase()).collect();
    let mut learned = Vec::new();
    for (before, after) in found {
        let lower = after.to_lowercase();
        let case_only = before.to_lowercase() == lower;
        if known.contains(&lower) && !case_only || learned.iter().any(|word: &String| word.to_lowercase() == lower) {
            continue;
        }
        if after.chars().count() < 3 || common.contains(lower.as_str()) {
            continue;
        }
        let distance = edit_distance(&before.to_lowercase(), &lower);
        let longest = before.chars().count().max(after.chars().count());
        if !case_only && distance as f64 / longest as f64 > 0.65 {
            continue;
        }
        known.insert(lower);
        learned.push(after);
    }
    learned
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_fixed_name_is_learned() {
        assert_eq!(corrections("Falei com a Taina sobre o pedido", "Falei com a Thainá sobre o pedido", &[]), vec!["Thainá"]);
    }

    #[test]
    fn the_spelling_of_a_brand_is_learned_even_when_only_the_case_changes() {
        assert_eq!(corrections("Atualiza o hubspot hoje", "Atualiza o HubSpot hoje", &[]), vec!["HubSpot"]);
        assert_eq!(corrections("Abre o oms agora", "Abre o OMS agora", &[]), vec!["OMS"]);
    }

    #[test]
    fn a_rewrite_or_a_common_word_teaches_nothing() {
        assert!(corrections("Pode marcar amanhã cedo", "Vamos deixar para sexta à tarde", &[]).is_empty());
        assert!(corrections("Isso fica para depois", "Isso fica para amanhã", &[]).is_empty());
        assert!(corrections("Manda o link", "Manda o mais", &[]).is_empty());
    }

    #[test]
    fn a_word_already_in_the_dictionary_is_not_learned_twice() {
        assert!(corrections("Falei com a Taina", "Falei com a Thainá", &["thainá".to_string()]).is_empty());
    }

    #[test]
    fn the_pasted_text_is_found_inside_a_longer_field() {
        let field = "Bom dia, pessoal! Atualiza o HubSpot hoje. Valeu.";
        assert_eq!(corrections("Atualiza o hubspot hoje", field, &[]), vec!["HubSpot"]);
        assert!(corrections("Atualiza o hubspot hoje", "Bom dia, pessoal! Atualiza o hubspot hoje. Valeu.", &[]).is_empty());
    }
}
