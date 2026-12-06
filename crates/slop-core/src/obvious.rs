//! Identifies narrations that repeat adjacent code tokens.

use crate::comment_regex::has_obvious_why;
use std::collections::HashSet;

fn is_word(c: char) -> bool {
    c.is_ascii_lowercase() || c.is_ascii_digit() || ('а'..='я').contains(&c) || c == 'ё'
}

fn is_letter(c: char) -> bool {
    c.is_ascii_lowercase() || ('а'..='я').contains(&c) || c == 'ё'
}

fn is_cjk(c: char) -> bool {
    matches!(c as u32, 0x2e80..=0x2eff | 0x3400..=0x4dbf | 0x4e00..=0x9fff |
        0xf900..=0xfaff | 0x3040..=0x30ff | 0xac00..=0xd7af)
}

fn is_stopword(word: &str) -> bool {
    const STOP: &str = "a an the this that these those is are was were be been being of to in on for with and or not no it its if then else from by as at we you they do does did has have had will would can could may might there their them he she his her him но и или не в на для с от до по как что же бы ли уже ещё при над под без через между его её их мы вы он она они оно этот эта это эти тот там тут";
    STOP.split(' ').any(|item| item == word)
}

pub fn is_obvious_comment(text: &str, code_line: &str) -> bool {
    if has_obvious_why(text) || text.chars().any(is_cjk) {
        return false;
    }
    let lower = text.to_lowercase();
    let words: Vec<_> = lower
        .split(|c| !is_word(c))
        .filter(|word| word.chars().any(is_letter) && !is_stopword(word))
        .collect();
    if words.is_empty() || words.len() > 6 {
        return false;
    }
    let mut split_code = String::new();
    let mut previous = None;
    for c in code_line.chars() {
        if previous.is_some_and(|p: char| p.is_ascii_lowercase() || p.is_ascii_digit())
            && c.is_ascii_uppercase()
        {
            split_code.push(' ');
        }
        split_code.push(c);
        previous = Some(c);
    }
    let lower_code = split_code.to_lowercase();
    let tokens: HashSet<_> = lower_code.split(|c| !is_word(c)).collect();
    let hits = words.iter().filter(|word| tokens.contains(**word)).count();
    hits >= if text.contains(',') { 2 } else { 1 }
}
