//! Glob-lite path matching shared by config overrides and meta artifact routing.

pub fn normalized(value: &str) -> String {
    value
        .strip_prefix("./")
        .unwrap_or(value)
        .trim_end_matches('/')
        .to_owned()
}

pub fn path_matches(rel: &str, pattern: &str) -> bool {
    let rel = normalized(rel);
    let pattern = normalized(pattern);
    if rel.is_empty() || pattern.is_empty() {
        return false;
    }
    if !pattern.contains('*') {
        return rel == pattern
            || rel
                .strip_prefix(&pattern)
                .is_some_and(|tail| tail.starts_with('/'));
    }
    let p: Vec<u16> = pattern.encode_utf16().collect();
    let text: Vec<u16> = rel.encode_utf16().collect();
    let mut prev = vec![false; text.len() + 1];
    prev[0] = true;
    let mut i = 0;
    while i < p.len() {
        let mut next = vec![false; text.len() + 1];
        if p[i] == b'*' as u16 {
            let recursive = p.get(i + 1) == Some(&(b'*' as u16));
            if recursive {
                i += 1;
            }
            next[0] = prev[0];
            for j in 1..=text.len() {
                let matches = if recursive {
                    !matches!(text[j - 1], 10 | 13 | 0x2028 | 0x2029)
                } else {
                    text[j - 1] != b'/' as u16
                };
                next[j] = prev[j] || (matches && next[j - 1]);
            }
        } else {
            for j in 1..=text.len() {
                next[j] = prev[j - 1] && p[i] == text[j - 1];
            }
        }
        prev = next;
        i += 1;
    }
    prev[text.len()]
}
