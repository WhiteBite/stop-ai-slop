//! Line multiset delta used by edit hooks.

use std::collections::HashMap;

#[derive(Debug, PartialEq, Eq)]
pub struct AddedLines {
    pub lines: Vec<String>,
    pub line_numbers: Vec<usize>,
}

/// Newline normalization and duplicate handling match Node's `multisetDiffLines`.
pub fn multiset_diff_lines(old: &str, new: &str) -> AddedLines {
    let old = old.replace("\r\n", "\n");
    let new = new.replace("\r\n", "\n");
    let mut counts = HashMap::new();
    for line in old.split('\n') {
        *counts.entry(line).or_insert(0_usize) += 1;
    }
    let mut result = AddedLines {
        lines: Vec::new(),
        line_numbers: Vec::new(),
    };
    for (index, line) in new.split('\n').enumerate() {
        match counts.get_mut(line) {
            Some(count) if *count > 0 => *count -= 1,
            _ => {
                result.lines.push(line.to_owned());
                result.line_numbers.push(index + 1);
            }
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn duplicate_occurrences_and_line_numbers() {
        let actual = multiset_diff_lines("a\r\nb\r\na\r\n", "a\nb\na\na\nnew\n");
        assert_eq!(actual.lines, ["a", "new"]);
        assert_eq!(actual.line_numbers, [4, 5]);
    }

    #[test]
    fn reordering_is_not_an_addition_and_empty_line_is_counted() {
        assert!(multiset_diff_lines("a\nb", "b\na").lines.is_empty());
        let actual = multiset_diff_lines("a", "a\n");
        assert_eq!(actual.lines, [""]);
        assert_eq!(actual.line_numbers, [2]);
        assert!(multiset_diff_lines("", "").lines.is_empty());
    }
}
