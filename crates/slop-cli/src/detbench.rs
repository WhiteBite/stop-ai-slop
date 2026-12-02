//! Run the shared detection corpus against the native engine.
use crate::root_dir;
use serde_json::Value;
use slop_core::{
    cmp_js_strings,
    marker_scan::{detect_selected, MarkerOptions},
    profiles::profile_for,
};
use std::{collections::HashMap, env, fs, path::PathBuf};

fn execute() -> Result<u8, String> {
    let root = root_dir().map_err(|e| e.to_string())?;
    let path = env::var_os("STOP_AI_SLOP_DETBENCH")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| root.join("detbench-corpus.json"));
    let bytes = fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))?;
    let corpus: Value =
        serde_json::from_slice(&bytes).map_err(|e| format!("invalid corpus: {e}"))?;
    let entries = corpus
        .as_array()
        .ok_or("detbench corpus must be an array")?;
    if entries.is_empty() {
        return Err("detbench corpus must not be empty".into());
    }
    let mut stats: HashMap<&str, (usize, usize)> = HashMap::new();
    let mut misses = Vec::new();
    for (i, entry) in entries.iter().enumerate() {
        let file = entry
            .get("file")
            .and_then(Value::as_str)
            .ok_or_else(|| format!("entry {i} has no string file"))?;
        let rule = entry
            .get("rule")
            .and_then(Value::as_str)
            .ok_or_else(|| format!("entry {i} has no string rule"))?;
        let lines = entry
            .get("lines")
            .and_then(Value::as_array)
            .ok_or_else(|| format!("entry {i} has no lines array"))?;
        let lines: Vec<&str> = lines
            .iter()
            .map(|line| {
                line.as_str()
                    .ok_or_else(|| format!("entry {i} has a non-string line"))
            })
            .collect::<Result<_, _>>()?;
        let hit = profile_for(file).is_some_and(|profile| {
            detect_selected(file, &lines, profile, &MarkerOptions::default())
                .iter()
                .any(|finding| finding.rule == rule)
        });
        let stat = stats.entry(rule).or_default();
        stat.1 += 1;
        if hit {
            stat.0 += 1;
        } else {
            misses.push((rule, file));
        }
    }
    for (rule, file) in &misses {
        eprintln!("detbench miss: {rule} ({file})");
    }
    let mut rules: Vec<_> = stats.into_iter().collect();
    rules.sort_by(|a, b| cmp_js_strings(a.0, b.0));
    for (rule, (hit, total)) in rules {
        println!("{rule}: {hit}/{total}");
    }
    println!(
        "slop-gate: detbench: {}/{} cases passed",
        entries.len() - misses.len(),
        entries.len()
    );
    Ok(u8::from(!misses.is_empty()))
}

pub fn run() -> u8 {
    match execute() {
        Ok(code) => code,
        Err(error) => {
            eprintln!("slop-gate: detbench: {error}");
            2
        }
    }
}
