//! Static wiring snapshots. Patterns are generated from the JavaScript implementation.
use crate::patterns;
use regress::Regex;
use serde_json::{json, Map, Value};
use slop_core::{
    baseline::{js_trim, js_whitespace},
    cmp_js_strings, Finding, Severity,
};
use std::{
    collections::{HashMap, HashSet},
    sync::OnceLock,
};

macro_rules! pattern {
    ($name:ident, $data:ident) => {
        fn $name() -> &'static Regex {
            static RE: OnceLock<Regex> = OnceLock::new();
            RE.get_or_init(|| {
                Regex::with_flags(patterns::$data.0, patterns::$data.1)
                    .expect("invalid snapshot regex")
            })
        }
    };
}
pattern!(href, HREF_RE);
pattern!(field, FORM_FIELD_RE);
pattern!(attr, ATTR_NAME_RE);
pattern!(handler, HANDLER_RE);
pattern!(heading, HEADING_RE);
pattern!(button, BUTTON_RE);

fn visit(re: &Regex, text: &str, mut callback: impl FnMut(Vec<String>)) {
    let units: Vec<_> = text.encode_utf16().collect();
    for hit in re.find_from_ucs2(&units, 0) {
        callback(
            hit.captures
                .into_iter()
                .map(|r| {
                    r.map(|r| String::from_utf16_lossy(&units[r]))
                        .unwrap_or_default()
                })
                .collect(),
        );
    }
}
fn sorted(items: HashSet<String>) -> Vec<String> {
    let mut values: Vec<_> = items.into_iter().collect();
    values.sort_by(|a, b| cmp_js_strings(a, b));
    values
}
fn normalize(s: &str) -> String {
    s.split(js_whitespace)
        .filter(|x| !x.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}
pub fn extract(rel: &str, text: &str) -> Value {
    let mut links = HashSet::new();
    let mut fields = HashSet::new();
    let mut headings = HashSet::new();
    let mut buttons = HashSet::new();
    let mut handlers: HashMap<String, usize> = HashMap::new();
    visit(href(), text, |m| {
        let v = js_trim(&m[0]);
        if !v.is_empty() && v != "#" {
            links.insert(v.to_owned());
        }
    });
    visit(field(), text, |m| {
        let mut first = true;
        visit(attr(), &m[0], |a| {
            if first {
                fields.insert(js_trim(&a[0]).to_owned());
                first = false;
            }
        });
    });
    visit(handler(), text, |m| {
        *handlers.entry(m[0].to_ascii_lowercase()).or_default() += 1;
    });
    visit(heading(), text, |m| {
        let text = normalize(&m[1]);
        if !text.is_empty() {
            headings.insert(format!("h{}:{text}", m[0]));
        }
    });
    visit(button(), text, |m| {
        let text = normalize(&m[0]);
        if !text.is_empty() {
            buttons.insert(text);
        }
    });
    let keys = sorted(handlers.keys().cloned().collect());
    let handlers: Map<_, _> = keys
        .into_iter()
        .map(|k| {
            let v = json!(handlers[&k]);
            (k, v)
        })
        .collect();
    json!({"rel": rel, "links": sorted(links), "fields": sorted(fields), "handlers": handlers, "headings": sorted(headings), "buttons": sorted(buttons)})
}

// Reject malformed and unsupported snapshots instead of silently losing wiring.
fn files(snapshot: &Value) -> Result<&Map<String, Value>, String> {
    let object = snapshot.as_object().ok_or("snapshot must be an object")?;
    if object.get("version") != Some(&json!(1)) {
        return Err("unsupported snapshot version".into());
    }
    let files = object
        .get("files")
        .and_then(Value::as_object)
        .ok_or("snapshot files must be an object")?;
    for (rel, value) in files {
        let file = value.as_object().ok_or("snapshot file must be an object")?;
        if file.get("rel").and_then(Value::as_str) != Some(rel) {
            return Err("snapshot rel mismatch".into());
        }
        for key in ["links", "fields", "headings", "buttons"] {
            let list = file
                .get(key)
                .and_then(Value::as_array)
                .ok_or("snapshot list missing or invalid")?;
            if list.iter().any(|v| !v.is_string()) {
                return Err("snapshot list contains non-string".into());
            }
        }
        let handlers = file
            .get("handlers")
            .and_then(Value::as_object)
            .ok_or("snapshot handlers invalid")?;
        if handlers
            .values()
            .any(|n| n.as_u64().is_none_or(|n| n > u32::MAX.into()))
        {
            return Err("snapshot handler count invalid".into());
        }
    }
    Ok(files)
}
fn finding(rel: &str, text: &str, reason: String) -> Finding {
    Finding::new(rel, "ui/wiring-lost", Severity::Error, 1, vec![text.into()]).with_reason(reason)
}
pub fn compare(before: &Value, after: &Value) -> Result<Vec<Finding>, String> {
    let before = files(before)?;
    let after = files(after)?;
    let mut present: HashMap<&str, HashSet<&str>> = HashMap::new();
    for key in ["links", "fields", "headings", "buttons"] {
        let mut set = HashSet::new();
        for file in after.values() {
            for value in file[key].as_array().unwrap() {
                set.insert(value.as_str().unwrap());
            }
        }
        present.insert(key, set);
    }
    let mut out = Vec::new();
    for (rel, file) in before {
        for (key, label) in [
            ("links", "link"),
            ("fields", "form field"),
            ("headings", "heading"),
            ("buttons", "button"),
        ] {
            for value in file[key].as_array().unwrap() {
                let item = value.as_str().unwrap();
                if !present[key].contains(item) {
                    out.push(finding(
                        rel,
                        item,
                        format!("{label} removed during redesign: {item}"),
                    ));
                }
            }
        }
        for (event, count) in file["handlers"].as_object().unwrap() {
            let n = count.as_u64().unwrap();
            let current = after
                .get(rel)
                .and_then(|f| f["handlers"].get(event))
                .and_then(Value::as_u64)
                .unwrap_or(0);
            if current < n {
                out.push(finding(
                    rel,
                    event,
                    format!("event handler \"{event}\" count dropped from {n} to {current}"),
                ));
            }
        }
    }
    Ok(out)
}
