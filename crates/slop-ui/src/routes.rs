//! File-router and declared-route indexing for internal href checks.
use crate::patterns;
use regress::Regex;
use slop_core::baseline::js_trim;
use std::{collections::BTreeSet, sync::OnceLock};

macro_rules! pattern {
    ($name:ident, $data:ident) => {
        fn $name() -> &'static Regex {
            static RE: OnceLock<Regex> = OnceLock::new();
            RE.get_or_init(|| {
                Regex::with_flags(patterns::$data.0, patterns::$data.1)
                    .expect("invalid generated regex")
            })
        }
    };
}
macro_rules! local {
    ($name:ident, $source:literal $(, $flags:literal)?) => {
        fn $name() -> &'static Regex {
            static RE: OnceLock<Regex> = OnceLock::new();
            RE.get_or_init(|| Regex::with_flags($source, concat!($( $flags )?)).expect("invalid route regex"))
        }
    };
}
pattern!(internal_href, INTERNAL_HREF_RE);
pattern!(route_decl, ROUTE_DECL_RE);
pattern!(route_source_ext, ROUTE_SOURCE_EXT_RE);
pattern!(route_decl_ext, ROUTE_DECLARATION_EXT_RE);
local!(
    next_app,
    r"(?:^|/)app/(?:(.*)/)?page\.(?:jsx?|tsx?|mdx?)$",
    "i"
);
local!(next_page, r"(?:^|/)pages/(.*)\.(?:jsx?|tsx?|mdx?)$", "i");
local!(
    svelte_route,
    r"(?:^|/)routes/(?:(.*)/)?\+page\.svelte$",
    "i"
);
local!(astro_route, r"(?:^|/)src/pages/(.*)\.astro$", "i");
local!(nuxt_route, r"(?:^|/)pages/(.*)\.vue$", "i");
local!(remix_route, r"(?:^|/)app/routes/(.*)\.(?:jsx?|tsx?)$", "i");
local!(html_route, r"^(.*)\.html?$", "i");
local!(
    static_asset,
    r"\.(?:apng|avif|css|csv|gif|ico|jpe?g|js|json|map|mp3|mp4|ogg|pdf|png|svg|txt|webm|webp|woff2?|xml|zip)(?:$|[?#])",
    "i"
);
local!(route_group, r"^\(.*\)$");
local!(catch_all, r"^\[\.\.\.[^\]]+\]$");
local!(optional_catch_all, r"^\[\[\.\.\.[^\]]+\]\]$");
local!(dynamic_segment, r"^\[[^\]]+\]$");

#[derive(Debug)]
pub struct HrefHit {
    pub href: String,
    pub index: usize,
}

fn captures_all(re: &Regex, text: &str) -> Vec<(usize, Vec<Option<String>>)> {
    let units: Vec<_> = text.encode_utf16().collect();
    re.find_from_ucs2(&units, 0)
        .map(|m| {
            (
                m.range.start,
                m.captures
                    .into_iter()
                    .map(|r| r.map(|r| String::from_utf16_lossy(&units[r])))
                    .collect(),
            )
        })
        .collect()
}

fn test(re: &Regex, text: &str) -> bool {
    re.find_from_ucs2(&text.encode_utf16().collect::<Vec<_>>(), 0)
        .next()
        .is_some()
}

pub fn is_route_source_file(rel: &str) -> bool {
    test(route_source_ext(), &rel.replace('\\', "/"))
}

pub fn is_route_declaration_file(rel: &str) -> bool {
    test(route_decl_ext(), &rel.replace('\\', "/"))
}

pub fn extract_internal_hrefs(text: &str) -> Vec<HrefHit> {
    captures_all(internal_href(), text)
        .into_iter()
        .filter_map(|(index, groups)| {
            let raw = groups.iter().flatten().next()?.clone();
            (raw.starts_with('/') && !raw.starts_with("//")).then_some(HrefHit { href: raw, index })
        })
        .collect()
}

pub fn extract_declared_routes(text: &str) -> Vec<String> {
    captures_all(route_decl(), text)
        .into_iter()
        .filter_map(|(_, groups)| groups.into_iter().flatten().next())
        .filter(|raw| raw.starts_with('/'))
        .collect()
}

pub fn normalize_route_path(value: &str) -> String {
    let cut = value.find(['?', '#']).unwrap_or(value.len());
    let mut path = js_trim(&value[..cut]).to_owned();
    if path.is_empty() {
        return "/".into();
    }
    if !path.starts_with('/') {
        path.insert(0, '/');
    }
    let mut collapsed = String::with_capacity(path.len());
    let mut slash = false;
    for ch in path.chars() {
        if ch == '/' {
            if !slash {
                collapsed.push(ch);
            }
            slash = true;
        } else {
            collapsed.push(ch);
            slash = false;
        }
    }
    while collapsed.len() > 1 && collapsed.ends_with('/') {
        collapsed.pop();
    }
    collapsed
}

fn normalize_route_segments(value: &str) -> Vec<String> {
    let normalized = normalize_route_path(value);
    let parts: Vec<&str> = normalized
        .split('/')
        .filter(|part| !part.is_empty())
        .filter(|part| !test(route_group(), part))
        .collect();
    parts
        .iter()
        .enumerate()
        .map(|(index, part)| {
            let part = *part;
            if test(optional_catch_all(), part) {
                "**?".into()
            } else if test(catch_all(), part) {
                "**".into()
            } else if (part == "*" || part == "$") && index + 1 == parts.len() {
                "**?".into()
            } else if test(dynamic_segment(), part)
                || part.starts_with(':')
                || part.starts_with('$')
            {
                "*".into()
            } else {
                part.to_owned()
            }
        })
        .collect()
}

fn add_route(routes: &mut BTreeSet<String>, value: &str) {
    routes.insert(normalize_route_segments(value).join("/"));
}

fn add_index_route(routes: &mut BTreeSet<String>, value: &str) {
    let value = value.strip_suffix("/index").unwrap_or(value);
    let value = if value == "index" { "" } else { value };
    add_route(routes, value);
}

fn first_capture(re: &Regex, text: &str) -> Option<Vec<Option<String>>> {
    captures_all(re, text)
        .into_iter()
        .next()
        .map(|(_, groups)| groups)
}

fn add_file_route(routes: &mut BTreeSet<String>, rel: &str) -> Option<&'static str> {
    let clean = rel.replace('\\', "/");
    if let Some(groups) = first_capture(next_app(), &clean) {
        add_route(routes, groups[0].as_deref().unwrap_or(""));
        return Some("framework");
    }
    if let Some(groups) = first_capture(next_page(), &clean) {
        let page = groups[0].as_deref().unwrap_or("");
        if !test(
            &Regex::with_flags(r"(?:^|/)(?:_app|_document|_error)$", "").expect("regex"),
            page,
        ) && !page.starts_with("api/")
        {
            add_index_route(routes, page);
            return Some("framework");
        }
    }
    if let Some(groups) = first_capture(svelte_route(), &clean) {
        add_route(routes, groups[0].as_deref().unwrap_or(""));
        return Some("framework");
    }
    if let Some(groups) = first_capture(astro_route(), &clean) {
        add_index_route(routes, groups[0].as_deref().unwrap_or(""));
        return Some("framework");
    }
    if let Some(groups) = first_capture(nuxt_route(), &clean) {
        add_index_route(routes, groups[0].as_deref().unwrap_or(""));
        return Some("framework");
    }
    if let Some(groups) = first_capture(remix_route(), &clean) {
        let mut flat = groups[0].as_deref().unwrap_or("").replace('.', "/");
        for suffix in ["/index", "/_index"] {
            if let Some(stripped) = flat.strip_suffix(suffix) {
                flat = stripped.to_owned();
                break;
            }
        }
        if flat == "index" || flat == "_index" {
            flat.clear();
        }
        add_route(routes, &flat);
        return Some("framework");
    }
    if let Some(groups) = first_capture(html_route(), &clean) {
        let mut no_ext = groups[0].as_deref().unwrap_or("").to_owned();
        for prefix in ["public/", "dist/", "build/", "out/"] {
            if let Some(stripped) = no_ext.strip_prefix(prefix) {
                no_ext = stripped.to_owned();
                break;
            }
        }
        add_index_route(routes, &no_ext);
        add_route(routes, &format!("{no_ext}.html"));
        return Some("static-html");
    }
    None
}

fn match_route(pattern: &[String], path: &[String]) -> bool {
    if pattern.is_empty() {
        return path.is_empty();
    }
    if pattern[0] == "**?" {
        return true;
    }
    if pattern[0] == "**" {
        return !path.is_empty();
    }
    if path.is_empty() || (pattern[0] != "*" && pattern[0] != path[0]) {
        return false;
    }
    match_route(&pattern[1..], &path[1..])
}

#[derive(Clone, Default)]
pub struct RouteIndex {
    routes: BTreeSet<String>,
}

impl RouteIndex {
    pub fn add_file(&mut self, rel: &str) -> Option<&'static str> {
        add_file_route(&mut self.routes, rel)
    }
    pub fn add_declared(&mut self, path: &str) {
        add_route(&mut self.routes, path);
    }
    pub fn size(&self) -> usize {
        self.routes.len()
    }
    pub fn has(&self, path: &str) -> bool {
        let target = normalize_route_segments(path);
        self.routes.iter().any(|pattern| {
            let parts: Vec<String> = if pattern.is_empty() {
                Vec::new()
            } else {
                pattern.split('/').map(str::to_owned).collect()
            };
            match_route(&parts, &target)
        })
    }
}

#[derive(Default)]
pub struct RouteScan {
    pub index: RouteIndex,
    pub reliable: bool,
    pub framework_files: usize,
    pub static_html_files: usize,
    pub static_entry_files: usize,
    pub declared_routes: usize,
}

pub fn build_ui_route_index<'a>(
    files: impl IntoIterator<Item = (&'a str, Option<&'a str>)>,
) -> RouteScan {
    let mut out = RouteScan::default();
    for (rel, text) in files {
        let rel = rel.replace('\\', "/");
        match out.index.add_file(&rel) {
            Some("framework") => out.framework_files += 1,
            Some("static-html") => {
                out.static_html_files += 1;
                let lower = rel.to_lowercase();
                if lower.ends_with("/index.html")
                    || lower.ends_with("/index.htm")
                    || lower == "index.html"
                    || lower == "index.htm"
                    || lower.starts_with("public/")
                    || lower.starts_with("dist/")
                    || lower.starts_with("build/")
                    || lower.starts_with("out/")
                {
                    out.static_entry_files += 1;
                }
            }
            _ => {}
        }
        if !is_route_declaration_file(&rel) {
            continue;
        }
        let Some(text) = text else {
            continue;
        };
        for route in extract_declared_routes(text) {
            out.declared_routes += 1;
            out.index.add_declared(&route);
        }
    }
    out.reliable = out.framework_files > 0
        || out.declared_routes > 0
        || out.static_entry_files > 0
        || out.static_html_files >= 2;
    out
}

pub fn routable_href(href: &str) -> Option<String> {
    let path = normalize_route_path(href);
    if path.starts_with("/api/") || test(static_asset(), &path) {
        None
    } else {
        Some(path)
    }
}

#[cfg(test)]
mod tests {
    use super::{extract_internal_hrefs, RouteIndex};

    #[test]
    fn internal_href_extraction_supports_component_targets() {
        let hits = extract_internal_hrefs("<Link to={`/x`}>x</Link><Link to=\"/y\">y</Link>");
        assert_eq!(hits.len(), 2);
        assert_eq!(hits[0].href, "/x");
        assert_eq!(hits[1].href, "/y");
    }

    #[test]
    fn catch_all_and_optional_catch_all_match_js_semantics() {
        let mut required = RouteIndex::default();
        required.add_file("app/blog/[...slug]/page.tsx");
        assert!(!required.has("/blog"));
        assert!(required.has("/blog/x"));

        let mut optional = RouteIndex::default();
        optional.add_file("app/blog/[[...slug]]/page.tsx");
        assert!(optional.has("/blog"));
        assert!(optional.has("/blog/x"));
    }

    #[test]
    fn router_splats_are_deep_and_dynamic_segments_are_not() {
        let mut splat = RouteIndex::default();
        splat.add_declared("/files/*");
        assert!(splat.has("/files"));
        assert!(splat.has("/files/a"));
        assert!(splat.has("/files/a/b"));
        assert!(!splat.has("/other"));

        let mut dynamic = RouteIndex::default();
        dynamic.add_declared("/files/:id");
        assert!(dynamic.has("/files/a"));
        assert!(!dynamic.has("/files/a/b"));

        let mut remix_dynamic = RouteIndex::default();
        remix_dynamic.add_file("app/routes/files.$id.tsx");
        assert!(remix_dynamic.has("/files/a"));
        assert!(!remix_dynamic.has("/files/a/b"));

        let mut remix_splat = RouteIndex::default();
        remix_splat.add_file("app/routes/files.$.tsx");
        assert!(remix_splat.has("/files/a/b"));
    }

    #[test]
    fn next_internal_pages_do_not_become_routes() {
        let mut index = RouteIndex::default();
        assert_eq!(index.add_file("pages/_app.tsx"), None);
        assert_eq!(index.size(), 0);
    }
}
