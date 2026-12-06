//! File-and-line references used by the comment detector.

fn word(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

fn prefix_byte(byte: u8) -> bool {
    word(byte) || matches!(byte, b'.' | b'-')
}

fn code_extension(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "ts" | "tsx"
            | "js"
            | "jsx"
            | "mjs"
            | "cjs"
            | "mts"
            | "cts"
            | "py"
            | "pyi"
            | "rb"
            | "go"
            | "rs"
            | "java"
            | "kt"
            | "kts"
            | "cs"
            | "c"
            | "h"
            | "cc"
            | "cpp"
            | "hpp"
            | "hh"
            | "swift"
            | "dart"
            | "scala"
            | "php"
            | "sh"
            | "bash"
            | "ps1"
            | "sql"
            | "yaml"
            | "yml"
            | "toml"
            | "json"
            | "md"
            | "mdx"
            | "html"
            | "css"
            | "scss"
            | "less"
            | "vue"
            | "svelte"
            | "astro"
            | "lua"
            | "ex"
            | "exs"
            | "erl"
            | "hrl"
            | "clj"
            | "cljs"
            | "fs"
            | "fsx"
            | "pl"
            | "pm"
            | "r"
            | "jl"
            | "nim"
            | "zig"
            | "gradle"
            | "proto"
            | "tf"
            | "nix"
            | "v"
            | "sv"
            | "qml"
            | "coffee"
            | "tex"
            | "vim"
            | "bat"
            | "mk"
            | "cmake"
            | "bzl"
            | "sol"
            | "res"
    )
}

/// Matches the first file:line expression and applies Node's extension check.
pub fn is_cross_file_ref(text: &str) -> bool {
    let bytes = text.as_bytes();
    for start in 0..bytes.len() {
        if !prefix_byte(bytes[start])
            || start > 0 && (word(bytes[start - 1]) || b"@:./\\-".contains(&bytes[start - 1]))
        {
            continue;
        }
        let mut prefixes = vec![start];
        let mut pos = start;
        while pos < bytes.len() {
            let begin = pos;
            while pos < bytes.len() && prefix_byte(bytes[pos]) {
                pos += 1;
            }
            if pos == begin || !bytes.get(pos).is_some_and(|c| *c == b'/' || *c == b'\\') {
                break;
            }
            pos += 1;
            prefixes.push(pos);
        }
        for &name_start in prefixes.iter().rev() {
            let mut end = name_start;
            while bytes.get(end).is_some_and(|c| word(*c) || *c == b'-') {
                end += 1;
            }
            if end == name_start || bytes.get(end) != Some(&b'.') {
                continue;
            }
            let ext_start = end + 1;
            let mut ext_end = ext_start;
            while ext_end < bytes.len()
                && ext_end - ext_start < 5
                && bytes[ext_end].is_ascii_alphabetic()
            {
                ext_end += 1;
            }
            if ext_end == ext_start
                || bytes.get(ext_end) != Some(&b':')
                || !bytes.get(ext_end + 1).is_some_and(u8::is_ascii_digit)
            {
                continue;
            }
            return name_start != start || code_extension(&text[ext_start..ext_end]);
        }
    }
    false
}
