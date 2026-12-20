//! Browser render audit over the Chrome DevTools Protocol.
use crate::color::{contrast_ratio, parse_color};
use serde_json::{json, Value};
use slop_core::{Finding, Severity};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    hash::{BuildHasher, Hasher},
    io::{self, Read, Write},
    net::{TcpStream, ToSocketAddrs},
    time::{Duration, Instant},
};

const MAX_CDP_BYTES: usize = 2 * 1024 * 1024;
const MAX_HTTP_HEAD_BYTES: usize = 64 * 1024;
const WS_GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const DEFAULT_WIDTHS: [u32; 2] = [375, 1280];
const MAX_EVENT_ENTRIES: usize = 20;
const MAX_EVENT_TEXT: usize = 1024;
const MAX_REQUESTS: usize = 200;

#[derive(Debug, Clone)]
pub struct RenderHeading {
    pub text: String,
    pub line_count: f64,
    pub last_line_words: f64,
}

#[derive(Debug, Clone)]
pub struct RenderTarget {
    pub tag: String,
    pub selector: Option<String>,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone)]
pub struct RenderContrast {
    pub color: String,
    pub background_color: String,
    pub selector: Option<String>,
    pub font_size: f64,
    pub font_weight: f64,
}

#[derive(Debug, Clone)]
pub struct RenderMedia {
    pub tag: String,
    pub src: Option<String>,
}

#[derive(Debug, Clone)]
pub struct RenderIconOnly {
    pub tag: String,
    pub selector: Option<String>,
}

#[derive(Debug, Clone)]
pub struct RenderConsoleError {
    pub text: String,
    pub source: String,
}

#[derive(Debug, Clone)]
pub struct RenderFailedRequest {
    pub url: String,
    pub error_text: String,
}

#[derive(Debug, Clone)]
pub struct RenderDuplicateId {
    pub id: String,
    pub count: u32,
}

#[derive(Debug, Clone)]
pub struct RenderAriaIssue {
    pub selector: String,
    pub issue: String,
}

#[derive(Debug, Clone)]
pub struct RenderDocumentMeta {
    pub title: String,
    pub lang: String,
    pub main_count: u32,
    pub landmark_count: u32,
    pub has_skip_link: bool,
}

#[derive(Debug, Clone)]
pub struct RenderNamedControl {
    pub tag: String,
    pub selector: Option<String>,
    pub control_type: String,
}

#[derive(Debug, Clone)]
pub struct RenderMotionOffender {
    pub selector: Option<String>,
    pub kind: String,
    pub duration: f64,
}

#[derive(Debug, Clone)]
pub struct RenderMediaEmulation {
    pub color_scheme: String,
    pub reduced_motion: bool,
}

#[derive(Debug, Clone)]
pub struct RenderSnapshot {
    pub width: u32,
    pub height: u32,
    pub client_width: f64,
    pub scroll_width: f64,
    pub headings: Vec<RenderHeading>,
    pub small_targets: Vec<RenderTarget>,
    pub contrast_samples: Vec<RenderContrast>,
    pub broken_media: Vec<RenderMedia>,
    pub icon_only: Vec<RenderIconOnly>,
    pub heading_levels: Vec<u8>,
    pub console_errors: Vec<RenderConsoleError>,
    pub failed_requests: Vec<RenderFailedRequest>,
    pub duplicate_ids: Vec<RenderDuplicateId>,
    pub invalid_aria: Vec<RenderAriaIssue>,
    pub document_meta: RenderDocumentMeta,
    pub aria_hidden_focus: Vec<RenderIconOnly>,
    pub unnamed_inputs: Vec<RenderNamedControl>,
    pub motion_offenders: Vec<RenderMotionOffender>,
    pub media: RenderMediaEmulation,
}

pub struct RenderOptions<'a> {
    pub endpoint: &'a str,
    pub widths: &'a [u32],
    pub timeout_ms: u64,
    pub english: bool,
}

impl Default for RenderOptions<'static> {
    fn default() -> Self {
        Self {
            endpoint: "http://127.0.0.1:9222",
            widths: &DEFAULT_WIDTHS,
            timeout_ms: 15000,
            english: false,
        }
    }
}

pub fn validate_render_url(url: &str) -> Result<(), String> {
    let lower = url.to_ascii_lowercase();
    let rest = lower
        .strip_prefix("http://")
        .or_else(|| lower.strip_prefix("https://"));
    if rest.is_none_or(|rest| rest.is_empty()) || url.chars().any(char::is_whitespace) {
        return Err(format!(
            "slop-gate: --render requires an http:// or https:// URL (got \"{url}\")"
        ));
    }
    Ok(())
}

fn compact_number(value: f64) -> String {
    if value.fract() == 0.0 {
        format!("{value:.0}")
    } else {
        let mut text = format!("{value:.6}");
        while text.contains('.') && text.ends_with('0') {
            text.pop();
        }
        if text.ends_with('.') {
            text.pop();
        }
        text
    }
}

fn js_slice(text: &str, max: usize) -> String {
    String::from_utf16_lossy(&text.encode_utf16().take(max).collect::<Vec<_>>())
}

fn push_render_finding(
    findings: &mut Vec<Finding>,
    seen: &mut HashSet<String>,
    key: String,
    finding: Finding,
) {
    if seen.insert(key) {
        findings.push(finding);
    }
}

fn mode_suffix(snapshot: &RenderSnapshot) -> &'static str {
    if snapshot.media.reduced_motion {
        " reduced-motion"
    } else if snapshot.media.color_scheme == "dark" {
        " dark"
    } else {
        ""
    }
}

fn valid_lang(value: &str) -> bool {
    let mut parts = value.split('-');
    let Some(primary) = parts.next() else {
        return false;
    };
    if !(2..=3).contains(&primary.len()) || !primary.bytes().all(|byte| byte.is_ascii_alphabetic())
    {
        return false;
    }
    parts.all(|part| {
        (2..=8).contains(&part.len()) && part.bytes().all(|byte| byte.is_ascii_alphanumeric())
    })
}

pub fn evaluate_render_audit(url: &str, snapshots: &[RenderSnapshot]) -> Vec<Finding> {
    let mut findings = Vec::new();
    let mut seen = HashSet::new();
    let mut structure_checked = false;
    for snap in snapshots {
        let vp = format!("{}x{}{}", snap.width, snap.height, mode_suffix(snap));
        macro_rules! add {
            ($key:expr, $rule:expr, $severity:expr, $lines:expr, $reason:expr) => {
                push_render_finding(
                    &mut findings,
                    &mut seen,
                    $key,
                    Finding::new(url, $rule, $severity, 1, $lines).with_reason($reason),
                )
            };
        }
        if snap.scroll_width > snap.client_width + 1.0 {
            add!(
                format!("overflow|{}", snap.width),
                "ui/render-craft",
                Severity::Warning,
                vec![format!("{}x{} overflow", snap.width, snap.height)],
                format!(
                    "horizontal overflow at {vp}: scrollWidth {}px > clientWidth {}px",
                    compact_number(snap.scroll_width),
                    compact_number(snap.client_width)
                )
            );
        }
        for heading in &snap.headings {
            let words = heading.text.split_whitespace().count();
            if words >= 4 && heading.line_count >= 2.0 && heading.last_line_words == 1.0 {
                add!(
                    format!("widow|{}|{}", snap.width, heading.text),
                    "ui/render-craft",
                    Severity::Warning,
                    vec![heading.text.clone()],
                    format!(
                        "Gate F26 widow word on heading at {vp}: \"{}\"",
                        js_slice(&heading.text, 50)
                    )
                );
            }
        }
        for target in &snap.small_targets {
            if (target.width < 44.0 || target.height < 44.0)
                && target.width > 0.0
                && target.height > 0.0
            {
                let label = target
                    .selector
                    .clone()
                    .unwrap_or_else(|| target.tag.clone());
                add!(
                    format!("target|{}|{}", snap.width, label),
                    "ui/a11y-basics",
                    Severity::Error,
                    vec![label],
                    format!(
                        "rendered touch target {}x{}px < 44px at {vp}",
                        target.width.round(),
                        target.height.round()
                    )
                );
            }
        }
        let vars = HashMap::new();
        for pair in &snap.contrast_samples {
            let fg = parse_color(&pair.color, &vars);
            let bg = parse_color(&pair.background_color, &vars);
            let ratio = contrast_ratio(fg, bg);
            let threshold = if pair.font_size >= 24.0
                || (pair.font_size >= 18.66 && pair.font_weight >= 700.0)
            {
                3.0
            } else {
                4.5
            };
            if ratio.is_some_and(|ratio| ratio < threshold) {
                let label = pair.selector.clone().unwrap_or_else(|| "text".into());
                add!(
                    format!(
                        "contrast|{}|{}|{}|{}",
                        snap.width, label, pair.color, pair.background_color
                    ),
                    "ui/wcag-contrast",
                    Severity::Error,
                    vec![label],
                    format!(
                        "computed WCAG contrast {:.2}:1 < {}:1 at {vp}",
                        ratio.unwrap_or_default(),
                        threshold
                    )
                );
            }
        }
        for media in &snap.broken_media {
            let source = media
                .src
                .as_ref()
                .map(|src| format!(" ({})", js_slice(src, 80)))
                .unwrap_or_default();
            add!(
                format!(
                    "media|{}|{}|{}",
                    snap.width,
                    media.tag,
                    media.src.clone().unwrap_or_default()
                ),
                "ui/broken-media",
                Severity::Error,
                vec![media.tag.clone()],
                format!("rendered {} failed to load{source} at {vp}", media.tag)
            );
        }
        for control in &snap.icon_only {
            let label = control
                .selector
                .clone()
                .unwrap_or_else(|| control.tag.clone());
            add!(
                format!("icon|{}|{}", snap.width, label),
                "ui/icon-only-no-name",
                Severity::Error,
                vec![label],
                format!("icon-only {} has no accessible name at {vp}", control.tag)
            );
        }
        let mut skips = 0;
        for index in 1..snap.heading_levels.len() {
            if skips >= 5 {
                break;
            }
            let previous = snap.heading_levels[index - 1];
            let current = snap.heading_levels[index];
            if current > previous + 1 {
                skips += 1;
                add!(
                    format!("heading|{}|{}|{}", snap.width, previous, current),
                    "ui/heading-order",
                    Severity::Warning,
                    vec![format!("h{previous} -> h{current}")],
                    format!("heading level skip h{previous} -> h{current} at {vp}")
                );
            }
        }
        for entry in &snap.console_errors {
            let text = entry.text.trim();
            if text.is_empty() {
                continue;
            }
            add!(
                format!("console|{text}"),
                "ui/console-errors",
                Severity::Error,
                vec![text.to_owned()],
                format!(
                    "browser console/page error ({}): {}",
                    entry.source,
                    js_slice(text, 160)
                )
            );
        }
        for request in &snap.failed_requests {
            if request.url.is_empty() {
                continue;
            }
            add!(
                format!("request|{}|{}", request.url, request.error_text),
                "ui/failed-requests",
                Severity::Error,
                vec![js_slice(&request.url, 256)],
                format!(
                    "network request failed ({}): {}",
                    js_slice(&request.error_text, 120),
                    js_slice(&request.url, 160)
                )
            );
        }
        for duplicate in &snap.duplicate_ids {
            if duplicate.id.is_empty() {
                continue;
            }
            add!(
                format!("duplicate-id|{}", duplicate.id),
                "ui/duplicate-ids",
                Severity::Error,
                vec![format!("#{}", duplicate.id)],
                format!(
                    "duplicate rendered id \"#{}\" used {} times",
                    duplicate.id, duplicate.count
                )
            );
        }
        for issue in &snap.invalid_aria {
            add!(
                format!("aria|{}|{}", issue.selector, issue.issue),
                "ui/invalid-aria",
                Severity::Error,
                vec![issue.selector.clone()],
                format!("invalid ARIA on {}: {}", issue.selector, issue.issue)
            );
        }
        if !structure_checked {
            structure_checked = true;
            let meta = &snap.document_meta;
            if meta.title.trim().is_empty() {
                add!(
                    "structure|title".to_owned(),
                    "ui/page-structure",
                    Severity::Error,
                    vec!["<title>".into()],
                    "document structure: missing or empty <title>".to_owned()
                );
            }
            let lang = meta.lang.trim();
            if lang.is_empty() {
                add!(
                    "structure|lang-missing".to_owned(),
                    "ui/page-structure",
                    Severity::Error,
                    vec!["<html>".into()],
                    "document structure: missing html lang".to_owned()
                );
            } else if !valid_lang(lang) {
                add!(
                    "structure|lang-invalid".to_owned(),
                    "ui/page-structure",
                    Severity::Error,
                    vec![lang.to_owned()],
                    format!(
                        "document structure: invalid html lang \"{}\"",
                        js_slice(lang, 64)
                    )
                );
            }
            if meta.main_count == 0 {
                add!(
                    "structure|main-missing".to_owned(),
                    "ui/page-structure",
                    Severity::Error,
                    vec!["<main>".into()],
                    "document structure: missing main landmark".to_owned()
                );
            } else if meta.main_count > 1 {
                add!(
                    "structure|main-multiple".to_owned(),
                    "ui/page-structure",
                    Severity::Error,
                    vec!["<main>".into()],
                    format!("document structure: {} main landmarks", meta.main_count)
                );
            }
            if meta.landmark_count < 2 {
                add!(
                    "structure|landmarks".to_owned(),
                    "ui/page-structure",
                    Severity::Warning,
                    vec!["landmarks".into()],
                    "document structure: page has fewer than two landmarks".to_owned()
                );
            }
            if !meta.has_skip_link {
                add!(
                    "structure|skip-link".to_owned(),
                    "ui/page-structure",
                    Severity::Warning,
                    vec!["skip link".into()],
                    "document structure: missing skip link to main content".to_owned()
                );
            }
        }
        for control in &snap.aria_hidden_focus {
            let label = control
                .selector
                .clone()
                .unwrap_or_else(|| control.tag.clone());
            add!(
                format!("aria-hidden-focus|{label}"),
                "ui/aria-hidden-focus",
                Severity::Error,
                vec![label.clone()],
                format!("focusable element inside an aria-hidden subtree: {label}")
            );
        }
        for input in &snap.unnamed_inputs {
            let label = input.selector.clone().unwrap_or_else(|| input.tag.clone());
            let typed = if input.control_type.is_empty() {
                input.tag.clone()
            } else {
                format!("{}[type={}]", input.tag, input.control_type)
            };
            add!(
                format!("unnamed-input|{label}"),
                "ui/input-no-name-render",
                Severity::Error,
                vec![label],
                format!("visible {typed} has no accessible name")
            );
        }
        if snap.media.reduced_motion {
            for offender in &snap.motion_offenders {
                let label = offender
                    .selector
                    .clone()
                    .unwrap_or_else(|| "element".into());
                add!(
                    format!("motion|{}|{}", label, offender.kind),
                    "ui/reduced-motion-render",
                    Severity::Warning,
                    vec![label.clone()],
                    format!(
                        "motion remains enabled under prefers-reduced-motion: {} {}s on {}",
                        offender.kind,
                        compact_number(offender.duration),
                        label
                    )
                );
            }
        }
    }
    findings
}

#[derive(Debug, Clone)]
struct Endpoint {
    scheme: String,
    host: String,
    port: u16,
    path: String,
}

fn parse_endpoint(raw: &str, schemes: &[&str]) -> Result<Endpoint, String> {
    if raw.is_empty() || raw.len() > 2048 || raw.chars().any(char::is_control) {
        return Err("invalid CDP endpoint".into());
    }
    let split = raw.find("://").ok_or("invalid CDP endpoint")?;
    let scheme = raw[..split].to_ascii_lowercase();
    if !schemes.contains(&scheme.as_str()) {
        return Err("invalid CDP endpoint".into());
    }
    let rest = &raw[split + 3..];
    let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    if authority.is_empty() || authority.contains('@') {
        return Err("invalid CDP endpoint".into());
    }
    let (host, port_text) = if let Some(close) = authority
        .strip_prefix('[')
        .and_then(|_| authority.find(']'))
    {
        let host = &authority[1..close];
        let tail = &authority[close + 1..];
        if tail.is_empty() {
            (host, None)
        } else if let Some(port) = tail.strip_prefix(':') {
            (host, Some(port))
        } else {
            return Err("invalid CDP endpoint".into());
        }
    } else {
        if authority.matches(':').count() > 1 {
            return Err("invalid CDP endpoint".into());
        }
        match authority.rsplit_once(':') {
            Some((host, port)) if !host.is_empty() => (host, Some(port)),
            _ => (authority, None),
        }
    };
    if host.is_empty() || host.chars().any(char::is_whitespace) {
        return Err("invalid CDP endpoint".into());
    }
    let default_port = if scheme == "https" || scheme == "wss" {
        443
    } else {
        80
    };
    let port = match port_text {
        Some(text) if !text.is_empty() && text.len() <= 5 => {
            text.parse::<u16>().map_err(|_| "invalid CDP endpoint")?
        }
        Some(_) => return Err("invalid CDP endpoint".into()),
        None => default_port,
    };
    if port == 0 {
        return Err("invalid CDP endpoint".into());
    }
    let tail = &rest[authority_end..];
    let path = if tail.is_empty() {
        "/".to_owned()
    } else if tail.starts_with('/') {
        tail.split('#').next().unwrap_or("/").to_owned()
    } else if tail.starts_with('?') {
        format!("/{}", tail.split('#').next().unwrap_or(tail))
    } else {
        return Err("invalid CDP endpoint".into());
    };
    Ok(Endpoint {
        scheme,
        host: host.to_owned(),
        port,
        path,
    })
}

fn host_authority(host: &str, port: u16) -> String {
    if host.contains(':') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    }
}

fn connect_host(host: &str, port: u16, timeout: Duration) -> io::Result<TcpStream> {
    let addresses = (host, port).to_socket_addrs()?;
    let mut last = None;
    for address in addresses {
        match TcpStream::connect_timeout(&address, timeout) {
            Ok(stream) => return Ok(stream),
            Err(error) => last = Some(error),
        }
    }
    Err(last.unwrap_or_else(|| io::Error::new(io::ErrorKind::NotFound, "no address")))
}

#[derive(Debug)]
enum FetchError {
    Unreachable,
    NotBrowser,
    TooLarge,
}

fn header_end(data: &[u8]) -> Option<usize> {
    data.windows(4).position(|part| part == b"\r\n\r\n")
}

fn decode_chunked(body: &[u8]) -> Result<Option<Vec<u8>>, ()> {
    let mut pos = 0;
    let mut decoded = Vec::new();
    loop {
        let Some(line_end) = body[pos..]
            .windows(2)
            .position(|part| part == b"\r\n")
            .map(|index| pos + index)
        else {
            return Ok(None);
        };
        let line = std::str::from_utf8(&body[pos..line_end]).map_err(|_| ())?;
        let size_text = line.split(';').next().unwrap_or("");
        let size = usize::from_str_radix(size_text.trim(), 16).map_err(|_| ())?;
        pos = line_end + 2;
        if size == 0 {
            if body.len() < pos + 2 {
                return Ok(None);
            }
            if &body[pos..pos + 2] == b"\r\n" {
                return Ok(Some(decoded));
            }
            return if body[pos..].windows(4).any(|part| part == b"\r\n\r\n") {
                Ok(Some(decoded))
            } else {
                Ok(None)
            };
        }
        if body.len() < pos + size + 2 {
            return Ok(None);
        }
        decoded.extend_from_slice(&body[pos..pos + size]);
        pos += size;
        if &body[pos..pos + 2] != b"\r\n" {
            return Err(());
        }
        pos += 2;
    }
}

fn try_http_body(data: &[u8]) -> Result<Option<Vec<u8>>, FetchError> {
    let Some(end) = header_end(data) else {
        return Ok(None);
    };
    let head = std::str::from_utf8(&data[..end]).map_err(|_| FetchError::NotBrowser)?;
    let mut lines = head.split("\r\n");
    let status = lines.next().unwrap_or("");
    let code = status
        .split_whitespace()
        .nth(1)
        .and_then(|part| part.parse::<u16>().ok())
        .ok_or(FetchError::NotBrowser)?;
    if !(200..300).contains(&code) {
        return Err(FetchError::NotBrowser);
    }
    let mut length = None;
    let mut chunked = false;
    for line in lines {
        let Some((name, value)) = line.split_once(':') else {
            continue;
        };
        if name.eq_ignore_ascii_case("content-length") {
            length = value.trim().parse::<usize>().ok();
        }
        if name.eq_ignore_ascii_case("transfer-encoding")
            && value.to_ascii_lowercase().contains("chunked")
        {
            chunked = true;
        }
    }
    let body = &data[end + 4..];
    if chunked {
        return decode_chunked(body).map_err(|_| FetchError::NotBrowser);
    }
    if let Some(length) = length {
        if body.len() >= length {
            return Ok(Some(body[..length].to_vec()));
        }
        return Ok(None);
    }
    Ok(None)
}

fn fetch_bounded_json(endpoint: &Endpoint) -> Result<Value, FetchError> {
    let timeout = Duration::from_secs(5);
    let mut stream = connect_host(&endpoint.host, endpoint.port, timeout)
        .map_err(|_| FetchError::Unreachable)?;
    stream
        .set_read_timeout(Some(timeout))
        .and_then(|_| stream.set_write_timeout(Some(timeout)))
        .map_err(|_| FetchError::Unreachable)?;
    let request = format!(
        "GET {} HTTP/1.1\r\nHost: {}\r\nAccept: application/json\r\nConnection: close\r\n\r\n",
        endpoint.path,
        host_authority(&endpoint.host, endpoint.port)
    );
    stream
        .write_all(request.as_bytes())
        .map_err(|_| FetchError::Unreachable)?;
    let mut data = Vec::new();
    let mut buffer = [0u8; 8192];
    let deadline = Instant::now() + timeout;
    loop {
        if data.len() > MAX_CDP_BYTES + MAX_HTTP_HEAD_BYTES {
            return Err(FetchError::TooLarge);
        }
        if let Some(body) = try_http_body(&data)? {
            if body.len() > MAX_CDP_BYTES {
                return Err(FetchError::TooLarge);
            }
            return serde_json::from_slice(&body).map_err(|_| FetchError::NotBrowser);
        }
        let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
            return Err(FetchError::Unreachable);
        };
        stream
            .set_read_timeout(Some(remaining))
            .map_err(|_| FetchError::Unreachable)?;
        let read = stream
            .read(&mut buffer)
            .map_err(|_| FetchError::Unreachable)?;
        if read == 0 {
            let Some(end) = header_end(&data) else {
                return Err(FetchError::NotBrowser);
            };
            let body = &data[end + 4..];
            if body.len() > MAX_CDP_BYTES {
                return Err(FetchError::TooLarge);
            }
            return serde_json::from_slice(body).map_err(|_| FetchError::NotBrowser);
        }
        data.extend_from_slice(&buffer[..read]);
    }
}

fn sha1(data: &[u8]) -> [u8; 20] {
    let mut h = [
        0x67452301u32,
        0xefcdab89,
        0x98badcfe,
        0x10325476,
        0xc3d2e1f0,
    ];
    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut padded = data.to_vec();
    padded.push(0x80);
    while padded.len() % 64 != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());
    for chunk in padded.chunks_exact(64) {
        let mut words = [0u32; 80];
        for index in 0..16 {
            words[index] = u32::from_be_bytes([
                chunk[index * 4],
                chunk[index * 4 + 1],
                chunk[index * 4 + 2],
                chunk[index * 4 + 3],
            ]);
        }
        for index in 16..80 {
            words[index] =
                (words[index - 3] ^ words[index - 8] ^ words[index - 14] ^ words[index - 16])
                    .rotate_left(1);
        }
        let [mut a, mut b, mut c, mut d, mut e] = h;
        for (index, word) in words.iter().enumerate() {
            let (f, k) = match index {
                0..=19 => ((b & c) | ((!b) & d), 0x5a827999u32),
                20..=39 => (b ^ c ^ d, 0x6ed9eba1),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8f1bbcdc),
                _ => (b ^ c ^ d, 0xca62c1d6),
            };
            let next = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(*word);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = next;
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
    }
    let mut out = [0u8; 20];
    for (index, value) in h.iter().enumerate() {
        out[index * 4..index * 4 + 4].copy_from_slice(&value.to_be_bytes());
    }
    out
}

fn base64(data: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in data.chunks(3) {
        let first = chunk[0] as u32;
        let second = chunk.get(1).copied().unwrap_or(0) as u32;
        let third = chunk.get(2).copied().unwrap_or(0) as u32;
        let value = (first << 16) | (second << 8) | third;
        out.push(ALPHABET[(value >> 18) as usize & 63] as char);
        out.push(ALPHABET[(value >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 {
            ALPHABET[(value >> 6) as usize & 63] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            ALPHABET[value as usize & 63] as char
        } else {
            '='
        });
    }
    out
}

fn random_u64() -> u64 {
    let state = std::collections::hash_map::RandomState::new();
    let mut hasher = state.build_hasher();
    hasher.write_u64(std::process::id() as u64);
    hasher.write_u128(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos(),
    );
    hasher.finish()
}

#[derive(Debug)]
enum WsError {
    Timeout,
    Failed(String),
}

impl WsError {
    fn io(error: io::Error) -> Self {
        if matches!(
            error.kind(),
            io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock
        ) {
            Self::Timeout
        } else {
            Self::Failed(error.to_string())
        }
    }
}

struct WebSocket {
    stream: TcpStream,
    mask_state: u64,
}

struct Frame {
    fin: bool,
    opcode: u8,
    payload: Vec<u8>,
}

impl WebSocket {
    fn connect(endpoint: &Endpoint) -> Result<Self, String> {
        let timeout = Duration::from_secs(5);
        let mut stream = connect_host(&endpoint.host, endpoint.port, timeout)
            .map_err(|error| format!("websocket connect failed: {error}"))?;
        stream
            .set_read_timeout(Some(timeout))
            .and_then(|_| stream.set_write_timeout(Some(timeout)))
            .map_err(|error| error.to_string())?;
        let mut nonce = [0u8; 16];
        let mut state = random_u64();
        for byte in &mut nonce {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            *byte = state as u8;
        }
        let key = base64(&nonce);
        let request = format!(
            "GET {} HTTP/1.1\r\nHost: {}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {}\r\nSec-WebSocket-Version: 13\r\n\r\n",
            endpoint.path,
            host_authority(&endpoint.host, endpoint.port),
            key
        );
        stream
            .write_all(request.as_bytes())
            .map_err(|error| error.to_string())?;
        let mut head = Vec::new();
        let mut byte = [0u8; 1];
        let deadline = Instant::now() + timeout;
        while header_end(&head).is_none() {
            if head.len() >= MAX_HTTP_HEAD_BYTES {
                return Err("websocket handshake too large".into());
            }
            let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
                return Err("websocket handshake timeout".into());
            };
            stream
                .set_read_timeout(Some(remaining))
                .map_err(|error| error.to_string())?;
            let read = stream.read(&mut byte).map_err(|error| error.to_string())?;
            if read == 0 {
                return Err("websocket handshake closed".into());
            }
            head.push(byte[0]);
        }
        let end = header_end(&head).ok_or("invalid websocket handshake")?;
        let text = std::str::from_utf8(&head[..end]).map_err(|_| "invalid websocket handshake")?;
        let mut lines = text.split("\r\n");
        let status = lines.next().unwrap_or("");
        if status.split_whitespace().nth(1) != Some("101") {
            return Err("websocket upgrade refused".into());
        }
        let accept = lines
            .filter_map(|line| line.split_once(':'))
            .find(|(name, _)| name.eq_ignore_ascii_case("sec-websocket-accept"))
            .map(|(_, value)| value.trim().to_owned())
            .ok_or("invalid websocket handshake")?;
        let expected = base64(&sha1(format!("{key}{WS_GUID}").as_bytes()));
        if accept != expected {
            return Err("invalid websocket handshake".into());
        }
        Ok(Self {
            stream,
            mask_state: state,
        })
    }

    fn next_mask(&mut self) -> [u8; 4] {
        self.mask_state ^= self.mask_state << 13;
        self.mask_state ^= self.mask_state >> 7;
        self.mask_state ^= self.mask_state << 17;
        (self.mask_state as u32).to_be_bytes()
    }

    fn write_frame(&mut self, opcode: u8, payload: &[u8]) -> Result<(), WsError> {
        let mut frame = Vec::with_capacity(payload.len() + 14);
        frame.push(0x80 | opcode);
        let mask = self.next_mask();
        if payload.len() < 126 {
            frame.push(0x80 | payload.len() as u8);
        } else if payload.len() <= 65535 {
            frame.push(0x80 | 126);
            frame.extend_from_slice(&(payload.len() as u16).to_be_bytes());
        } else {
            frame.push(0x80 | 127);
            frame.extend_from_slice(&(payload.len() as u64).to_be_bytes());
        }
        frame.extend_from_slice(&mask);
        for (index, byte) in payload.iter().enumerate() {
            frame.push(byte ^ mask[index % 4]);
        }
        self.stream.write_all(&frame).map_err(WsError::io)
    }

    fn write_text(&mut self, text: &str) -> Result<(), WsError> {
        self.write_frame(1, text.as_bytes())
    }

    fn close(&mut self) {
        let _ = self.write_frame(8, &[]);
    }

    fn remaining(deadline: Instant) -> Result<Duration, WsError> {
        deadline
            .checked_duration_since(Instant::now())
            .filter(|remaining| !remaining.is_zero())
            .ok_or(WsError::Timeout)
    }

    fn read_exact_deadline(&mut self, buffer: &mut [u8], deadline: Instant) -> Result<(), WsError> {
        let remaining = Self::remaining(deadline)?;
        self.stream
            .set_read_timeout(Some(remaining))
            .map_err(WsError::io)?;
        self.stream.read_exact(buffer).map_err(WsError::io)
    }

    fn read_frame(&mut self, deadline: Instant) -> Result<Frame, WsError> {
        let mut head = [0u8; 2];
        self.read_exact_deadline(&mut head, deadline)?;
        let fin = head[0] & 0x80 != 0;
        if head[0] & 0x70 != 0 {
            return Err(WsError::Failed("invalid websocket frame".into()));
        }
        let opcode = head[0] & 0x0f;
        let masked = head[1] & 0x80 != 0;
        let mut length = (head[1] & 0x7f) as u64;
        if length == 126 {
            let mut bytes = [0u8; 2];
            self.read_exact_deadline(&mut bytes, deadline)?;
            length = u16::from_be_bytes(bytes) as u64;
        } else if length == 127 {
            let mut bytes = [0u8; 8];
            self.read_exact_deadline(&mut bytes, deadline)?;
            length = u64::from_be_bytes(bytes);
            if length & (1u64 << 63) != 0 {
                return Err(WsError::Failed("invalid websocket frame length".into()));
            }
        }
        if length > MAX_CDP_BYTES as u64 {
            return Err(WsError::Failed("invalid or oversized CDP message".into()));
        }
        if opcode >= 8 && (!fin || length > 125) {
            return Err(WsError::Failed("invalid websocket control frame".into()));
        }
        if masked {
            return Err(WsError::Failed("invalid masked server frame".into()));
        }
        let mut payload = vec![0u8; length as usize];
        self.read_exact_deadline(&mut payload, deadline)?;
        Ok(Frame {
            fin,
            opcode,
            payload,
        })
    }

    fn read_text_message(&mut self, deadline: Instant) -> Result<String, WsError> {
        let mut data = Vec::new();
        let mut fragmented = false;
        loop {
            let frame = self.read_frame(deadline)?;
            match frame.opcode {
                0 if fragmented => {
                    data.extend_from_slice(&frame.payload);
                    if data.len() > MAX_CDP_BYTES {
                        return Err(WsError::Failed("invalid or oversized CDP message".into()));
                    }
                    if frame.fin {
                        return String::from_utf8(data)
                            .map_err(|_| WsError::Failed("invalid CDP message".into()));
                    }
                }
                1 if !fragmented => {
                    data.extend_from_slice(&frame.payload);
                    if frame.fin {
                        return String::from_utf8(data)
                            .map_err(|_| WsError::Failed("invalid CDP message".into()));
                    }
                    fragmented = true;
                }
                8 => return Err(WsError::Failed("CDP connection closed".into())),
                9 => {
                    self.write_frame(10, &frame.payload)?;
                }
                10 => {}
                _ => return Err(WsError::Failed("invalid CDP message".into())),
            }
        }
    }
}

#[derive(Default)]
struct EventState {
    console_errors: Vec<RenderConsoleError>,
    console_keys: HashSet<String>,
    failed_requests: Vec<RenderFailedRequest>,
    request_keys: HashSet<String>,
    request_urls: HashMap<String, String>,
    request_urls_order: VecDeque<String>,
}

fn clean_event_text(value: &str, max_length: usize) -> String {
    js_slice(
        &value.split_whitespace().collect::<Vec<_>>().join(" "),
        max_length,
    )
}

fn remember_console_error(state: &mut EventState, source: &str, text: &str) {
    let clean_text = clean_event_text(text, MAX_EVENT_TEXT);
    let clean_source = {
        let source = clean_event_text(source, 32);
        if source.is_empty() {
            "console".to_owned()
        } else {
            source
        }
    };
    if clean_text.is_empty() {
        return;
    }
    let key = format!("{clean_source}\0{clean_text}");
    if state.console_keys.contains(&key) || state.console_errors.len() >= MAX_EVENT_ENTRIES {
        return;
    }
    state.console_keys.insert(key);
    state.console_errors.push(RenderConsoleError {
        text: clean_text,
        source: clean_source,
    });
}

fn remember_failed_request(state: &mut EventState, url: &str, error_text: &str) {
    let clean_url = clean_event_text(url, 2048);
    let clean_error = {
        let error = clean_event_text(error_text, 256);
        if error.is_empty() {
            "failed".to_owned()
        } else {
            error
        }
    };
    if clean_url.is_empty() {
        return;
    }
    let key = format!("{clean_url}\0{clean_error}");
    if state.request_keys.contains(&key) || state.failed_requests.len() >= MAX_EVENT_ENTRIES {
        return;
    }
    state.request_keys.insert(key);
    state.failed_requests.push(RenderFailedRequest {
        url: clean_url,
        error_text: clean_error,
    });
}

fn runtime_value_text(value: Option<&Value>) -> String {
    let Some(value) = value else {
        return String::new();
    };
    if let Some(text) = value.get("value").and_then(Value::as_str) {
        return text.to_owned();
    }
    if let Some(text) = value.get("description").and_then(Value::as_str) {
        return text.to_owned();
    }
    match value.get("value") {
        Some(Value::Number(number)) => number.to_string(),
        Some(Value::Bool(boolean)) => boolean.to_string(),
        _ => String::new(),
    }
}

fn record_runtime_event(state: &mut EventState, params: &Value) {
    let event_type = params.get("type").and_then(Value::as_str).unwrap_or("");
    if event_type != "error" && event_type != "assert" {
        return;
    }
    let parts = params
        .get("args")
        .and_then(Value::as_array)
        .map(|args| {
            args.iter()
                .take(4)
                .map(|value| runtime_value_text(Some(value)))
                .filter(|text| !text.is_empty())
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let text = if parts.is_empty() {
        "console error".to_owned()
    } else {
        parts.join(" ")
    };
    remember_console_error(state, "console", &text);
}

fn record_exception_event(state: &mut EventState, params: &Value) {
    let Some(details) = params.get("exceptionDetails") else {
        return;
    };
    let description = details
        .get("exception")
        .and_then(|exception| exception.get("description"))
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty());
    let fallback = details
        .get("text")
        .and_then(Value::as_str)
        .unwrap_or("page exception");
    remember_console_error(state, "exception", description.unwrap_or(fallback));
}

fn record_log_event(state: &mut EventState, params: &Value) {
    let Some(entry) = params.get("entry") else {
        return;
    };
    if entry.get("level").and_then(Value::as_str) != Some("error")
        || entry.get("source").and_then(Value::as_str) == Some("network")
    {
        return;
    }
    let source = entry.get("source").and_then(Value::as_str).unwrap_or("log");
    let text = entry.get("text").and_then(Value::as_str).unwrap_or("");
    remember_console_error(state, source, text);
}

fn record_network_event(state: &mut EventState, method: &str, params: &Value) {
    let request_id = params
        .get("requestId")
        .and_then(Value::as_str)
        .filter(|id| id.len() <= 256)
        .unwrap_or("");
    if method == "Network.requestWillBeSent" && !request_id.is_empty() {
        if let Some(url) = params
            .get("request")
            .and_then(|request| request.get("url"))
            .and_then(Value::as_str)
            .filter(|url| utf16_len(url) <= 2048)
        {
            if !state.request_urls.contains_key(request_id) {
                if state.request_urls.len() >= MAX_REQUESTS {
                    if let Some(old) = state.request_urls_order.pop_front() {
                        state.request_urls.remove(&old);
                    }
                }
                state
                    .request_urls
                    .insert(request_id.to_owned(), url.to_owned());
                state.request_urls_order.push_back(request_id.to_owned());
            }
        }
        return;
    }
    if method == "Network.responseReceived" {
        let response = params.get("response").cloned().unwrap_or(Value::Null);
        let status = response.get("status").and_then(Value::as_i64).unwrap_or(0);
        let url = response.get("url").and_then(Value::as_str).unwrap_or("");
        if (400..=599).contains(&status) {
            remember_failed_request(state, url, &format!("HTTP {status}"));
        }
        return;
    }
    if method == "Network.loadingFailed"
        && !request_id.is_empty()
        && params.get("canceled").and_then(Value::as_bool) != Some(true)
    {
        let error = params
            .get("errorText")
            .and_then(Value::as_str)
            .unwrap_or("failed");
        let url = state
            .request_urls
            .get(request_id)
            .cloned()
            .unwrap_or_default();
        remember_failed_request(state, &url, error);
    }
}

fn record_audit_event(state: &mut EventState, message: &Value, session_id: Option<&str>) {
    if message.get("sessionId").and_then(Value::as_str) != session_id {
        return;
    }
    let Some(method) = message.get("method").and_then(Value::as_str) else {
        return;
    };
    let Some(params) = message.get("params") else {
        return;
    };
    if method == "Runtime.consoleAPICalled" {
        record_runtime_event(state, params);
    } else if method == "Runtime.exceptionThrown" {
        record_exception_event(state, params);
    } else if method == "Log.entryAdded" {
        record_log_event(state, params);
    } else if method.starts_with("Network.") {
        record_network_event(state, method, params);
    }
}

struct CdpConnection {
    ws: WebSocket,
    seq: u64,
    session_id: Option<String>,
    loaded: HashSet<(String, String)>,
    loaded_order: VecDeque<(String, String)>,
    events: Option<EventState>,
}

impl CdpConnection {
    fn new(ws: WebSocket) -> Self {
        Self {
            ws,
            seq: 0,
            session_id: None,
            loaded: HashSet::new(),
            loaded_order: VecDeque::new(),
            events: None,
        }
    }

    fn record_event(&mut self, message: &Value) {
        let in_session =
            message.get("sessionId").and_then(Value::as_str) == self.session_id.as_deref();
        if in_session
            && message.get("method").and_then(Value::as_str) == Some("Page.lifecycleEvent")
        {
            if let Some(params) = message.get("params") {
                if params.get("name").and_then(Value::as_str) == Some("load") {
                    let frame_id = params.get("frameId").and_then(Value::as_str).unwrap_or("");
                    let loader_id = params.get("loaderId").and_then(Value::as_str).unwrap_or("");
                    if !frame_id.is_empty()
                        && frame_id.len() <= 256
                        && !loader_id.is_empty()
                        && loader_id.len() <= 256
                    {
                        let key = (frame_id.to_owned(), loader_id.to_owned());
                        if self.loaded.insert(key.clone()) {
                            self.loaded_order.push_back(key);
                            if self.loaded_order.len() > 128 {
                                if let Some(old) = self.loaded_order.pop_front() {
                                    self.loaded.remove(&old);
                                }
                            }
                        }
                    }
                }
            }
        }
        if let Some(state) = self.events.as_mut() {
            record_audit_event(state, message, self.session_id.as_deref());
        }
    }

    fn begin_events(&mut self) {
        self.events = Some(EventState::default());
    }

    fn finish_events(&mut self) -> EventState {
        self.events.take().unwrap_or_default()
    }

    fn read_message(&mut self, deadline: Instant) -> Result<Value, WsError> {
        let text = self.ws.read_text_message(deadline)?;
        if text.len() > MAX_CDP_BYTES {
            return Err(WsError::Failed("invalid or oversized CDP message".into()));
        }
        let message = serde_json::from_str::<Value>(&text)
            .map_err(|_| WsError::Failed("invalid CDP message".into()))?;
        self.record_event(&message);
        Ok(message)
    }

    fn command(
        &mut self,
        method: &str,
        params: Value,
        session: Option<&str>,
        timeout: Duration,
    ) -> Result<Value, String> {
        self.seq += 1;
        let id = self.seq;
        let mut frame = json!({ "id": id, "method": method, "params": params });
        if let Some(session) = session {
            frame["sessionId"] = Value::String(session.to_owned());
        }
        let text = serde_json::to_string(&frame).map_err(|error| error.to_string())?;
        self.ws
            .write_text(&text)
            .map_err(|_| format!("CDP send failed: {method}"))?;
        let deadline = Instant::now() + timeout;
        loop {
            let message = match self.read_message(deadline) {
                Ok(message) => message,
                Err(WsError::Timeout) => return Err(format!("CDP timeout on {method}")),
                Err(WsError::Failed(error)) => return Err(error),
            };
            if message.get("id").and_then(Value::as_u64) != Some(id) {
                continue;
            }
            if message.get("error").is_some() {
                return Err("CDP command failed".into());
            }
            return Ok(message.get("result").cloned().unwrap_or(Value::Null));
        }
    }

    fn wait_for_load(
        &mut self,
        frame_id: &str,
        loader_id: &str,
        timeout: Duration,
    ) -> Result<(), String> {
        let key = (frame_id.to_owned(), loader_id.to_owned());
        if self.loaded.contains(&key) {
            return Ok(());
        }
        let deadline = Instant::now() + timeout;
        loop {
            match self.read_message(deadline) {
                Ok(_) if self.loaded.contains(&key) => return Ok(()),
                Ok(_) => {}
                Err(WsError::Timeout) => return Err("CDP navigation load timeout".into()),
                Err(WsError::Failed(error)) => return Err(error),
            }
        }
    }
}

fn render_cdp_unreachable(endpoint: &str, english: bool) -> String {
    if english {
        format!("slop-gate: CDP endpoint unreachable: {endpoint} — launch the browser with --remote-debugging-port and pass its http(s) endpoint (http://host:port) or the browser-level ws URL from the \"DevTools listening on\" line")
    } else {
        format!("slop-gate: CDP endpoint недоступен: {endpoint} — запустите браузер с --remote-debugging-port и передайте его http(s) endpoint (http://host:port) или browser-level ws URL из строки \"DevTools listening on\"")
    }
}

fn render_cdp_not_browser(endpoint: &str, english: bool) -> String {
    if english {
        format!("slop-gate: CDP endpoint {endpoint} does not look like a Chrome DevTools endpoint (no browser websocket in /json/version)")
    } else {
        format!("slop-gate: CDP endpoint {endpoint} не похож на Chrome DevTools endpoint (нет browser websocket в /json/version)")
    }
}

fn render_cdp_page_target(english: bool) -> String {
    if english {
        "slop-gate: --cdp accepts an http(s) endpoint (http://host:port) or a browser-level ws URL, not a single-page ws URL — use the ws URL from the \"DevTools listening on\" line or the http endpoint".into()
    } else {
        "slop-gate: --cdp принимает http(s) endpoint (http://host:port) или browser-level ws URL, но не ws URL отдельной страницы — используйте ws из строки \"DevTools listening on\" или http endpoint".into()
    }
}

fn render_cdp_target_failed(detail: &str, english: bool) -> String {
    if english {
        format!("slop-gate: the browser refused to create a dedicated CDP audit target ({detail}) — the audit uses a throwaway tab and never navigates existing ones")
    } else {
        format!("slop-gate: браузер отклонил создание выделенной CDP-цели аудита ({detail}) — аудит работает в одноразовой вкладке и никогда не навигирует существующие")
    }
}

fn plaintext_only() -> String {
    "native CDP supports plaintext localhost http/ws endpoints; TLS transport is outside the CDP surface".into()
}

fn resolve_browser_ws_endpoint(endpoint: &str, english: bool) -> Result<Endpoint, String> {
    let lower = endpoint.to_ascii_lowercase();
    if lower.starts_with("ws://") || lower.starts_with("wss://") {
        let parsed = parse_endpoint(endpoint, &["ws", "wss"])?;
        if parsed.scheme == "wss" {
            return Err(plaintext_only());
        }
        if parsed.path.contains("/devtools/page/") {
            return Err(render_cdp_page_target(english));
        }
        return Ok(parsed);
    }
    let http = parse_endpoint(endpoint, &["http", "https"])?;
    if http.scheme == "https" {
        return Err(plaintext_only());
    }
    let base_path = http.path.trim_end_matches('/');
    let base_path = if base_path == "/" || base_path.is_empty() {
        ""
    } else {
        base_path
    };
    let version_endpoint = Endpoint {
        path: format!("{base_path}/json/version"),
        ..http.clone()
    };
    let version = fetch_bounded_json(&version_endpoint).map_err(|error| match error {
        FetchError::Unreachable => render_cdp_unreachable(endpoint, english),
        FetchError::NotBrowser => render_cdp_not_browser(endpoint, english),
        FetchError::TooLarge => "CDP version response exceeds 2 MiB".into(),
    })?;
    let ws_url = version
        .get("webSocketDebuggerUrl")
        .and_then(Value::as_str)
        .filter(|url| !url.is_empty())
        .ok_or_else(|| render_cdp_not_browser(endpoint, english))?;
    let parsed = parse_endpoint(ws_url, &["ws", "wss"])?;
    if parsed.scheme == "wss" {
        return Err(plaintext_only());
    }
    if parsed.path.contains("/devtools/page/") {
        return Err(render_cdp_page_target(english));
    }
    Ok(parsed)
}

fn metric(value: &Value) -> Option<f64> {
    value
        .as_f64()
        .filter(|number| number.is_finite() && *number >= 0.0 && *number <= 10000000.0)
}

fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

fn valid_selector(value: Option<&Value>) -> bool {
    value.is_none_or(|value| value.as_str().is_some_and(|text| utf16_len(text) <= 256))
}

fn bounded_str<'a>(value: Option<&'a Value>, max: usize) -> Option<&'a str> {
    value
        .and_then(Value::as_str)
        .filter(|text| utf16_len(text) <= max)
}

fn required_array(
    object: &serde_json::Map<String, Value>,
    name: &str,
    max_len: usize,
) -> Result<Vec<Value>, String> {
    object
        .get(name)
        .and_then(Value::as_array)
        .filter(|items| items.len() <= max_len)
        .cloned()
        .ok_or("invalid CDP snapshot".into())
}

fn validate_snapshot(value: &Value, width: u32) -> Result<RenderSnapshot, String> {
    let object = value.as_object().ok_or("invalid CDP snapshot")?;
    let client_width = metric(value.get("clientWidth").unwrap_or(&Value::Null))
        .filter(|width| *width != 0.0)
        .ok_or("invalid CDP snapshot")?;
    let emulated_width =
        metric(value.get("emulatedWidth").unwrap_or(&Value::Null)).ok_or("invalid CDP snapshot")?;
    // visualViewport excludes the classic scrollbar (~15px); mobile overlay scrollbars do not shrink it.
    if emulated_width - width as f64 > 2.0 || width as f64 - emulated_width > 20.0 {
        return Err("invalid CDP snapshot".into());
    }
    let scroll_width =
        metric(value.get("scrollWidth").unwrap_or(&Value::Null)).ok_or("invalid CDP snapshot")?;
    let headings = required_array(object, "headings", 20)?;
    let small_targets = required_array(object, "smallTargets", 50)?;
    let contrast_samples = required_array(object, "contrastSamples", 50)?;
    let broken_media = required_array(object, "brokenMedia", 50)?;
    let icon_only = required_array(object, "iconOnly", 50)?;
    let heading_levels = required_array(object, "headingLevels", 50)?;
    let console_errors = required_array(object, "consoleErrors", 20)?;
    let failed_requests = required_array(object, "failedRequests", 20)?;
    let duplicate_ids = required_array(object, "duplicateIds", 20)?;
    let invalid_aria = required_array(object, "invalidAria", 50)?;
    let aria_hidden_focus = required_array(object, "ariaHiddenFocus", 20)?;
    let unnamed_inputs = required_array(object, "unnamedInputs", 20)?;
    let motion_offenders = required_array(object, "motionOffenders", 20)?;
    let document_meta = object
        .get("documentMeta")
        .and_then(Value::as_object)
        .ok_or("invalid CDP snapshot")?;
    let media = object
        .get("media")
        .and_then(Value::as_object)
        .ok_or("invalid CDP snapshot")?;

    let mut out_headings = Vec::new();
    for item in headings {
        let object = item.as_object().ok_or("invalid CDP snapshot entries")?;
        let text = bounded_str(object.get("text"), 2048).ok_or("invalid CDP snapshot entries")?;
        out_headings.push(RenderHeading {
            text: text.to_owned(),
            line_count: metric(object.get("lineCount").unwrap_or(&Value::Null))
                .ok_or("invalid CDP snapshot entries")?,
            last_line_words: metric(object.get("lastLineWords").unwrap_or(&Value::Null))
                .ok_or("invalid CDP snapshot entries")?,
        });
    }
    let mut out_targets = Vec::new();
    for item in small_targets {
        let object = item.as_object().ok_or("invalid CDP snapshot entries")?;
        let tag = bounded_str(object.get("tag"), 100).ok_or("invalid CDP snapshot entries")?;
        if !valid_selector(object.get("selector")) {
            return Err("invalid CDP snapshot entries".into());
        }
        out_targets.push(RenderTarget {
            tag: tag.to_owned(),
            selector: object
                .get("selector")
                .and_then(Value::as_str)
                .map(str::to_owned),
            width: metric(object.get("width").unwrap_or(&Value::Null))
                .ok_or("invalid CDP snapshot entries")?,
            height: metric(object.get("height").unwrap_or(&Value::Null))
                .ok_or("invalid CDP snapshot entries")?,
        });
    }
    let mut out_contrast = Vec::new();
    for item in contrast_samples {
        let object = item.as_object().ok_or("invalid CDP snapshot entries")?;
        let color = bounded_str(object.get("color"), 256).ok_or("invalid CDP snapshot entries")?;
        let background_color = bounded_str(object.get("backgroundColor"), 256)
            .ok_or("invalid CDP snapshot entries")?;
        if !valid_selector(object.get("selector")) {
            return Err("invalid CDP snapshot entries".into());
        }
        out_contrast.push(RenderContrast {
            color: color.to_owned(),
            background_color: background_color.to_owned(),
            selector: object
                .get("selector")
                .and_then(Value::as_str)
                .map(str::to_owned),
            font_size: metric(object.get("fontSize").unwrap_or(&Value::Null))
                .ok_or("invalid CDP snapshot entries")?,
            font_weight: metric(object.get("fontWeight").unwrap_or(&Value::Null))
                .ok_or("invalid CDP snapshot entries")?,
        });
    }
    let mut out_media = Vec::new();
    for item in broken_media {
        let object = item.as_object().ok_or("invalid CDP snapshot entries")?;
        let tag = bounded_str(object.get("tag"), 20).ok_or("invalid CDP snapshot entries")?;
        if object
            .get("src")
            .is_some_and(|src| src.as_str().is_none_or(|src| utf16_len(src) > 256))
        {
            return Err("invalid CDP snapshot entries".into());
        }
        out_media.push(RenderMedia {
            tag: tag.to_owned(),
            src: object.get("src").and_then(Value::as_str).map(str::to_owned),
        });
    }
    let mut out_icon = Vec::new();
    for item in icon_only {
        let object = item.as_object().ok_or("invalid CDP snapshot entries")?;
        let tag = bounded_str(object.get("tag"), 100).ok_or("invalid CDP snapshot entries")?;
        if !valid_selector(object.get("selector")) {
            return Err("invalid CDP snapshot entries".into());
        }
        out_icon.push(RenderIconOnly {
            tag: tag.to_owned(),
            selector: object
                .get("selector")
                .and_then(Value::as_str)
                .map(str::to_owned),
        });
    }
    let mut out_levels = Vec::new();
    for item in heading_levels {
        let level = item
            .as_f64()
            .filter(|level| level.fract() == 0.0 && (1.0..=6.0).contains(level))
            .ok_or("invalid CDP snapshot entries")?;
        out_levels.push(level as u8);
    }
    let mut out_console = Vec::new();
    for item in console_errors {
        let object = item.as_object().ok_or("invalid CDP snapshot entries")?;
        out_console.push(RenderConsoleError {
            text: bounded_str(object.get("text"), 1024)
                .ok_or("invalid CDP snapshot entries")?
                .to_owned(),
            source: bounded_str(object.get("source"), 32)
                .ok_or("invalid CDP snapshot entries")?
                .to_owned(),
        });
    }
    let mut out_requests = Vec::new();
    for item in failed_requests {
        let object = item.as_object().ok_or("invalid CDP snapshot entries")?;
        out_requests.push(RenderFailedRequest {
            url: bounded_str(object.get("url"), 2048)
                .ok_or("invalid CDP snapshot entries")?
                .to_owned(),
            error_text: bounded_str(object.get("errorText"), 256)
                .ok_or("invalid CDP snapshot entries")?
                .to_owned(),
        });
    }
    let mut out_duplicates = Vec::new();
    for item in duplicate_ids {
        let object = item.as_object().ok_or("invalid CDP snapshot entries")?;
        let count = object
            .get("count")
            .and_then(Value::as_u64)
            .filter(|count| (2..=10000).contains(count))
            .ok_or("invalid CDP snapshot entries")?;
        out_duplicates.push(RenderDuplicateId {
            id: bounded_str(object.get("id"), 256)
                .ok_or("invalid CDP snapshot entries")?
                .to_owned(),
            count: count as u32,
        });
    }
    let mut out_aria = Vec::new();
    for item in invalid_aria {
        let object = item.as_object().ok_or("invalid CDP snapshot entries")?;
        out_aria.push(RenderAriaIssue {
            selector: bounded_str(object.get("selector"), 256)
                .ok_or("invalid CDP snapshot entries")?
                .to_owned(),
            issue: bounded_str(object.get("issue"), 256)
                .ok_or("invalid CDP snapshot entries")?
                .to_owned(),
        });
    }
    let mut out_hidden_focus = Vec::new();
    for item in aria_hidden_focus {
        let object = item.as_object().ok_or("invalid CDP snapshot entries")?;
        let tag = bounded_str(object.get("tag"), 100).ok_or("invalid CDP snapshot entries")?;
        if !valid_selector(object.get("selector")) {
            return Err("invalid CDP snapshot entries".into());
        }
        out_hidden_focus.push(RenderIconOnly {
            tag: tag.to_owned(),
            selector: object
                .get("selector")
                .and_then(Value::as_str)
                .map(str::to_owned),
        });
    }
    let mut out_inputs = Vec::new();
    for item in unnamed_inputs {
        let object = item.as_object().ok_or("invalid CDP snapshot entries")?;
        let tag = bounded_str(object.get("tag"), 100).ok_or("invalid CDP snapshot entries")?;
        if !valid_selector(object.get("selector")) {
            return Err("invalid CDP snapshot entries".into());
        }
        out_inputs.push(RenderNamedControl {
            tag: tag.to_owned(),
            selector: object
                .get("selector")
                .and_then(Value::as_str)
                .map(str::to_owned),
            control_type: bounded_str(object.get("type"), 50)
                .ok_or("invalid CDP snapshot entries")?
                .to_owned(),
        });
    }
    let mut out_motion = Vec::new();
    for item in motion_offenders {
        let object = item.as_object().ok_or("invalid CDP snapshot entries")?;
        if !valid_selector(object.get("selector")) {
            return Err("invalid CDP snapshot entries".into());
        }
        out_motion.push(RenderMotionOffender {
            selector: object
                .get("selector")
                .and_then(Value::as_str)
                .map(str::to_owned),
            kind: bounded_str(object.get("kind"), 20)
                .ok_or("invalid CDP snapshot entries")?
                .to_owned(),
            duration: metric(object.get("duration").unwrap_or(&Value::Null))
                .ok_or("invalid CDP snapshot entries")?,
        });
    }
    let meta = RenderDocumentMeta {
        title: bounded_str(document_meta.get("title"), 256)
            .ok_or("invalid CDP snapshot entries")?
            .to_owned(),
        lang: bounded_str(document_meta.get("lang"), 64)
            .ok_or("invalid CDP snapshot entries")?
            .to_owned(),
        main_count: document_meta
            .get("mainCount")
            .and_then(Value::as_u64)
            .filter(|count| *count <= 100)
            .ok_or("invalid CDP snapshot entries")? as u32,
        landmark_count: document_meta
            .get("landmarkCount")
            .and_then(Value::as_u64)
            .filter(|count| *count <= 100)
            .ok_or("invalid CDP snapshot entries")? as u32,
        has_skip_link: document_meta
            .get("hasSkipLink")
            .and_then(Value::as_bool)
            .ok_or("invalid CDP snapshot entries")?,
    };
    let color_scheme =
        bounded_str(media.get("colorScheme"), 20).ok_or("invalid CDP snapshot entries")?;
    if color_scheme != "light" && color_scheme != "dark" {
        return Err("invalid CDP snapshot entries".into());
    }
    let media_emulation = RenderMediaEmulation {
        color_scheme: color_scheme.to_owned(),
        reduced_motion: media
            .get("reducedMotion")
            .and_then(Value::as_bool)
            .ok_or("invalid CDP snapshot entries")?,
    };
    Ok(RenderSnapshot {
        width,
        height: 900,
        client_width,
        scroll_width,
        headings: out_headings,
        small_targets: out_targets,
        contrast_samples: out_contrast,
        broken_media: out_media,
        icon_only: out_icon,
        heading_levels: out_levels,
        console_errors: out_console,
        failed_requests: out_requests,
        duplicate_ids: out_duplicates,
        invalid_aria: out_aria,
        document_meta: meta,
        aria_hidden_focus: out_hidden_focus,
        unnamed_inputs: out_inputs,
        motion_offenders: out_motion,
        media: media_emulation,
    })
}

const SCROLL_EXPR: &str = r##"(async () => {
      const root = document.documentElement;
      const viewport = Math.max(1, window.innerHeight || 900);
      let lastY = -1, stable = 0, steps = 0, maxScroll = 0;
      for (let i = 0; i < 8; i++) {
        maxScroll = Math.max(0, (root.scrollHeight || 0) - viewport);
        window.scrollTo(0, Math.min(maxScroll, (i + 1) * viewport));
        steps++;
        await new Promise((resolve) => setTimeout(resolve, 120));
        const currentY = window.scrollY || 0;
        if (Math.abs(currentY - lastY) < 1) {
          stable++;
          if (stable >= 2) break;
        } else stable = 0;
        lastY = currentY;
        maxScroll = Math.max(0, (document.documentElement.scrollHeight || 0) - viewport);
        if (currentY >= maxScroll - 1 && i >= 1) break;
      }
      window.scrollTo(0, 0);
      await new Promise((resolve) => setTimeout(resolve, 80));
      return { steps, maxScroll: Math.max(0, (document.documentElement.scrollHeight || 0) - viewport) };
    })()"##;

const PROBE_EXPR: &str = r##"(() => {
      const boundedNodes = (nodes, limit) => Array.prototype.slice.call(nodes, 0, limit);
      const visible = (el) => {
        const rect = el.getBoundingClientRect(), style = getComputedStyle(el);
        return rect.width > 0 && rect.height > 0 && style.visibility === "visible" && style.display !== "none";
      };
      const simpleSelector = (el) => {
        const id = el.getAttribute("id");
        const cls = typeof el.className === "string" && el.className.trim() ? "." + el.className.trim().split(/\s+/)[0] : "";
        return ((id ? "#" + id : "") + cls || el.tagName.toLowerCase()).slice(0, 256);
      };
      const textOf = (el) => (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
      const headings = boundedNodes(document.querySelectorAll("h1,h2,h3"), 20).map((el) => {
        const text = (el.innerText || "").trim().slice(0, 2048);
        const result = { text, lineCount: 1, lastLineWords: 0 };
        if (el.childNodes.length !== 1 || el.firstChild.nodeType !== 3 || el.firstChild.length > 2048 || getComputedStyle(el).writingMode !== "horizontal-tb") return result;
        const node = el.firstChild, words = [...node.data.matchAll(/\S+/g)];
        if (words.length === 0 || words.length > 200) return result;
        const range = document.createRange(), lines = [];
        for (const word of words) {
          range.setStart(node, word.index); range.setEnd(node, word.index + word[0].length);
          const rects = range.getClientRects();
          if (rects.length !== 1 || rects[0].width === 0 || rects[0].height === 0) return result;
          const top = rects[0].top, last = lines[lines.length - 1];
          if (!last || Math.abs(last.top - top) > 1) lines.push({ top, words: 1 });
          else last.words++;
        }
        result.lineCount = lines.length; result.lastLineWords = lines[lines.length - 1].words;
        return result;
      });
      const contrastSamples = [];
      for (const el of boundedNodes(document.querySelectorAll("p,h1,h2,h3,h4,h5,h6,span,a,button,label,li,td,th"), 50)) {
        let hasText = false;
        for (let i = 0; i < Math.min(el.childNodes.length, 256); i++) {
          const node = el.childNodes[i]; if (node.nodeType === 3 && /\S/.test(node.data)) { hasText = true; break; }
        }
        if (!hasText) continue;
        const rect = el.getBoundingClientRect(), own = getComputedStyle(el);
        if (rect.width <= 0 || rect.height <= 0 || own.visibility !== "visible" || own.textShadow !== "none") continue;
        let background = null, safe = true, ancestor = el, depth = 0;
        while (ancestor && depth++ < 32) {
          const style = getComputedStyle(ancestor);
          if (style.opacity !== "1" || style.backgroundImage !== "none" || style.filter !== "none" || style.mixBlendMode !== "normal") { safe = false; break; }
          if (!background && style.backgroundColor !== "rgba(0, 0, 0, 0)" && style.backgroundColor !== "transparent") {
            if (!style.backgroundColor.startsWith("rgb(")) { safe = false; break; }
            background = style.backgroundColor;
          }
          ancestor = ancestor.parentElement;
        }
        if (ancestor || !safe || !background || !own.color.startsWith("rgb(")) continue;
        const fontSize = parseFloat(own.fontSize), fontWeight = parseFloat(own.fontWeight);
        if (!Number.isFinite(fontSize) || !Number.isFinite(fontWeight)) continue;
        contrastSamples.push({ color: own.color, backgroundColor: background, fontSize, fontWeight, selector: el.tagName.toLowerCase() });
      }
      const smallTargets = boundedNodes(document.querySelectorAll("button,a,[role=button]"), 50).map((el) => {
        const r = el.getBoundingClientRect();
        return { tag: el.tagName.toLowerCase(), width: r.width, height: r.height };
      }).filter((x) => x.width > 0 && x.height > 0 && (x.width < 44 || x.height < 44));
      const brokenMedia = [];
      for (const el of boundedNodes(document.querySelectorAll("img,video,audio"), 50)) {
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        const cs = getComputedStyle(el);
        if (cs.visibility === "hidden" || cs.display === "none") continue;
        if (el.getAttribute("aria-hidden") === "true" || el.getAttribute("role") === "presentation") continue;
        if (el.tagName === "IMG") {
          const src = el.currentSrc || el.getAttribute("src") || "";
          if (!el.complete || el.naturalWidth !== 0 || !src || src.startsWith("data:")) continue;
          brokenMedia.push({ tag: "img", src: src.slice(0, 256) });
        } else if (el.error) {
          brokenMedia.push({ tag: el.tagName.toLowerCase() });
        }
      }
      const iconOnly = [];
      for (const el of boundedNodes(document.querySelectorAll("button,a[href],[role=button]"), 50)) {
        if (!visible(el) || el.getAttribute("aria-hidden") === "true") continue;
        if ((el.innerText || "").trim()) continue;
        if (el.getAttribute("aria-label") || el.getAttribute("aria-labelledby") || el.getAttribute("title")) continue;
        if (el.querySelector("img[alt]:not([alt='']),svg[aria-label],svg title")) continue;
        iconOnly.push({ tag: el.tagName.toLowerCase(), selector: simpleSelector(el) });
      }
      const headingLevels = boundedNodes(document.querySelectorAll("h1,h2,h3,h4,h5,h6"), 50).map((el) => Number(el.tagName.charAt(1)));
      const idCounts = new Map();
      for (const el of boundedNodes(document.querySelectorAll("[id]"), 1000)) {
        const id = el.getAttribute("id") || "";
        if (!id || id.length > 256) continue;
        idCounts.set(id, (idCounts.get(id) || 0) + 1);
      }
      const duplicateIds = [];
      for (const [id, count] of idCounts) {
        if (count > 1 && duplicateIds.length < 20) duplicateIds.push({ id, count: Math.min(count, 10000) });
      }
      const validRoles = new Set(("alert alertdialog application article banner blockquote button caption cell checkbox code columnheader combobox comment complementary contentinfo definition deletion dialog directory document emphasis feed figure form generic grid gridcell group heading img insertion link list listbox listitem log main mark marquee math menu menubar menuitem menuitemcheckbox menuitemradio meter navigation none note option paragraph presentation progressbar radio radiogroup region row rowgroup rowheader scrollbar search searchbox separator slider spinbutton status strong subscript superscript suggestion switch tab table tablist tabpanel term textbox time timer toolbar tooltip tree treegrid treeitem").split(" "));
      const validAria = new Set(("aria-activedescendant aria-atomic aria-autocomplete aria-braillelabel aria-brailleroledescription aria-busy aria-checked aria-colcount aria-colindex aria-colindextext aria-colspan aria-controls aria-current aria-describedby aria-description aria-details aria-disabled aria-dropeffect aria-errormessage aria-expanded aria-flowto aria-grabbed aria-haspopup aria-hidden aria-invalid aria-keyshortcuts aria-label aria-labelledby aria-level aria-live aria-modal aria-multiline aria-multiselectable aria-orientation aria-owns aria-placeholder aria-posinset aria-pressed aria-readonly aria-relevant aria-required aria-roledescription aria-rowcount aria-rowindex aria-rowindextext aria-rowspan aria-selected aria-setsize aria-sort aria-valuemax aria-valuemin aria-valuenow aria-valuetext").split(" "));
      const booleanAttrs = new Set("aria-atomic aria-busy aria-disabled aria-expanded aria-grabbed aria-hidden aria-modal aria-multiline aria-multiselectable aria-readonly aria-required aria-selected".split(" "));
      const triStateAttrs = new Set(["aria-checked", "aria-pressed"]);
      const idRefAttrs = ["aria-activedescendant", "aria-controls", "aria-describedby", "aria-details", "aria-errormessage", "aria-flowto", "aria-labelledby", "aria-owns"];
      const invalidAria = [];
      const pushAria = (el, issue) => {
        if (invalidAria.length < 50) invalidAria.push({ selector: simpleSelector(el), issue: issue.slice(0, 256) });
      };
      for (const el of boundedNodes(document.querySelectorAll("body *"), 500)) {
        const role = (el.getAttribute("role") || "").trim();
        if (role) {
          for (const token of role.split(/\s+/).slice(0, 8)) {
            if (token && !validRoles.has(token.toLowerCase())) pushAria(el, "unknown role \"" + token.slice(0, 100) + "\"");
          }
        }
        for (const attr of Array.prototype.slice.call(el.attributes, 0, 100)) {
          const name = attr.name.toLowerCase();
          if (!name.startsWith("aria-")) continue;
          const value = attr.value.slice(0, 100);
          if (!validAria.has(name)) {
            pushAria(el, "unknown aria attribute \"" + name + "\"");
            continue;
          }
          if (booleanAttrs.has(name) && value !== "true" && value !== "false") pushAria(el, "invalid " + name + " value \"" + value + "\"");
          if (triStateAttrs.has(name) && !["true", "false", "mixed"].includes(value)) pushAria(el, "invalid " + name + " value \"" + value + "\"");
          if (name === "aria-autocomplete" && !["none", "inline", "list", "both"].includes(value)) pushAria(el, "invalid aria-autocomplete value \"" + value + "\"");
          if (name === "aria-current" && !["true", "false", "page", "step", "location", "date", "time"].includes(value)) pushAria(el, "invalid aria-current value \"" + value + "\"");
          if (name === "aria-haspopup" && !["true", "false", "menu", "listbox", "tree", "grid", "dialog"].includes(value)) pushAria(el, "invalid aria-haspopup value \"" + value + "\"");
          if (name === "aria-invalid" && !["true", "false", "grammar", "spelling"].includes(value)) pushAria(el, "invalid aria-invalid value \"" + value + "\"");
          if (name === "aria-live" && !["off", "polite", "assertive"].includes(value)) pushAria(el, "invalid aria-live value \"" + value + "\"");
          if (name === "aria-orientation" && !["horizontal", "vertical", "undefined"].includes(value)) pushAria(el, "invalid aria-orientation value \"" + value + "\"");
          if (name === "aria-sort" && !["ascending", "descending", "none", "other"].includes(value)) pushAria(el, "invalid aria-sort value \"" + value + "\"");
          if (idRefAttrs.includes(name)) {
            const tokens = attr.value.trim().split(/\s+/).filter(Boolean).slice(0, 16);
            if (tokens.length === 0) pushAria(el, "empty " + name + " reference");
            for (const token of tokens) {
              if (!document.getElementById(token)) pushAria(el, "dangling " + name + " reference \"" + token.slice(0, 100) + "\"");
            }
          }
        }
      }
      const mainCount = Math.min(document.querySelectorAll("main,[role=main]").length, 100);
      const landmarkSelector = "main,nav,aside,header,footer,[role=main],[role=navigation],[role=complementary],[role=banner],[role=contentinfo],[role=search],[role=form],[role=region]";
      const landmarkCount = Math.min(boundedNodes(document.querySelectorAll(landmarkSelector), 100).length, 100);
      let hasSkipLink = false;
      for (const link of boundedNodes(document.querySelectorAll("a[href^='#']"), 30)) {
        const href = link.getAttribute("href") || "";
        if (href.length < 2 || href.length > 256) continue;
        const target = document.getElementById(href.slice(1));
        if (!target) continue;
        const following = (link.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
        const label = textOf(link).toLowerCase();
        if (following && (target.matches("main,[role=main]") || label.includes("skip"))) { hasSkipLink = true; break; }
      }
      const documentMeta = {
        title: (document.title || "").trim().slice(0, 256),
        lang: (document.documentElement.getAttribute("lang") || "").trim().slice(0, 64),
        mainCount,
        landmarkCount,
        hasSkipLink,
      };
      const focusableSelector = "a[href],button,input,select,textarea,summary,audio[controls],video[controls],[tabindex],[contenteditable]";
      const ariaHiddenFocus = [];
      const focusSeen = new Set();
      for (const root of boundedNodes(document.querySelectorAll("[aria-hidden='true']"), 100)) {
        const candidates = [];
        if (root.matches(focusableSelector)) candidates.push(root);
        candidates.push(...boundedNodes(root.querySelectorAll(focusableSelector), 100));
        for (const el of candidates) {
          if (ariaHiddenFocus.length >= 20 || focusSeen.has(el) || !visible(el)) continue;
          const type = (el.getAttribute("type") || "").toLowerCase();
          if (el.disabled || type === "hidden") continue;
          focusSeen.add(el);
          ariaHiddenFocus.push({ tag: el.tagName.toLowerCase(), selector: simpleSelector(el) });
        }
      }
      const labels = boundedNodes(document.querySelectorAll("label"), 200);
      const unnamedInputs = [];
      for (const el of boundedNodes(document.querySelectorAll("input,select,textarea"), 100)) {
        if (!visible(el) || el.disabled) continue;
        const type = (el.getAttribute("type") || "text").toLowerCase();
        if (["hidden", "submit", "button", "reset", "image"].includes(type)) continue;
        let name = (el.getAttribute("aria-label") || "").trim();
        if (!name && el.getAttribute("aria-labelledby")) {
          const parts = [];
          for (const id of (el.getAttribute("aria-labelledby") || "").trim().split(/\s+/).filter(Boolean).slice(0, 4)) {
            const ref = document.getElementById(id);
            if (ref) parts.push(textOf(ref));
          }
          name = parts.join(" ").trim();
        }
        if (!name) name = (el.getAttribute("title") || "").trim();
        if (!name && el.id) {
          for (const label of labels) {
            if (label.htmlFor === el.id) { name = textOf(label); break; }
          }
        }
        if (!name) {
          const wrapping = el.closest("label");
          if (wrapping) name = textOf(wrapping);
        }
        if (!name) unnamedInputs.push({ tag: el.tagName.toLowerCase(), type: type.slice(0, 50), selector: simpleSelector(el) });
        if (unnamedInputs.length >= 20) break;
      }
      const seconds = (value) => {
        let out = 0;
        for (const part of String(value || "").split(",").slice(0, 10)) {
          const item = part.trim();
          if (!item) continue;
          const number = parseFloat(item);
          if (!Number.isFinite(number)) continue;
          const scale = item.endsWith("ms") ? 0.001 : item.endsWith("s") ? 1 : 0;
          if (scale) out = Math.max(out, number * scale);
        }
        return out;
      };
      const motionOffenders = [];
      for (const el of boundedNodes(document.querySelectorAll("body *"), 200)) {
        if (motionOffenders.length >= 20 || !visible(el)) continue;
        const style = getComputedStyle(el);
        const animationDuration = seconds(style.animationDuration);
        if (style.animationName !== "none" && animationDuration > 0.01) {
          motionOffenders.push({ selector: simpleSelector(el), kind: "animation", duration: Math.round(animationDuration * 1000) / 1000 });
          continue;
        }
        const transitionDuration = seconds(style.transitionDuration);
        const transitionProperty = style.transitionProperty.toLowerCase();
        if (transitionDuration > 0.15 && /(?:^|,|\s)(?:all|transform|width|height|top|left|right|bottom|margin|padding)(?:\s|,|$)/.test(transitionProperty)) {
          motionOffenders.push({ selector: simpleSelector(el), kind: "transition", duration: Math.round(transitionDuration * 1000) / 1000 });
        }
      }
      const media = {
        colorScheme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
        reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
      };
      const emulatedWidth = window.visualViewport ? window.visualViewport.width * window.visualViewport.scale : window.innerWidth;
      return { emulatedWidth, clientWidth: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth, headings, smallTargets, contrastSamples, brokenMedia, iconOnly, headingLevels, duplicateIds, invalidAria, documentMeta, ariaHiddenFocus, unnamedInputs, motionOffenders, media };
    })()"##;

#[derive(Clone, Copy)]
struct EmulationPass {
    color_scheme: &'static str,
    reduced_motion: bool,
}

fn emulation_params(pass: EmulationPass) -> Value {
    let reduced_motion = if pass.reduced_motion {
        "reduce"
    } else {
        "no-preference"
    };
    json!({
        "features": [
            { "name": "prefers-color-scheme", "value": pass.color_scheme },
            { "name": "prefers-reduced-motion", "value": reduced_motion }
        ]
    })
}

fn valid_scroll_result(value: &Value) -> bool {
    let Some(object) = value.as_object() else {
        return false;
    };
    let steps_valid = object
        .get("steps")
        .and_then(Value::as_u64)
        .is_some_and(|steps| steps <= 8);
    let scroll_valid = object
        .get("maxScroll")
        .and_then(Value::as_f64)
        .is_some_and(|scroll| scroll.is_finite() && scroll >= 0.0 && scroll <= 10000000.0);
    steps_valid && scroll_valid
}

fn console_events_json(events: &[RenderConsoleError]) -> Value {
    Value::Array(
        events
            .iter()
            .map(|event| json!({ "text": event.text.as_str(), "source": event.source.as_str() }))
            .collect(),
    )
}

fn request_events_json(events: &[RenderFailedRequest]) -> Value {
    Value::Array(
        events
            .iter()
            .map(|event| json!({ "url": event.url.as_str(), "errorText": event.error_text.as_str() }))
            .collect(),
    )
}

fn remaining_timeout(deadline: Instant, timeout: Duration) -> Duration {
    std::cmp::max(
        deadline
            .saturating_duration_since(Instant::now())
            .min(timeout),
        Duration::from_millis(1),
    )
}

pub fn run_cdp_render_audit(
    url: &str,
    options: &RenderOptions<'_>,
) -> Result<Vec<Finding>, String> {
    validate_render_url(url)?;
    if options.widths.is_empty()
        || options.widths.len() > 8
        || options
            .widths
            .iter()
            .any(|width| *width < 1 || *width > 8192)
        || options.timeout_ms < 1
        || options.timeout_ms > 120000
    {
        return Err("invalid CDP audit limits".into());
    }
    let ws_endpoint = resolve_browser_ws_endpoint(options.endpoint, options.english)?;
    let ws = WebSocket::connect(&ws_endpoint)
        .map_err(|_| render_cdp_unreachable(options.endpoint, options.english))?;
    let mut connection = CdpConnection::new(ws);
    let timeout = Duration::from_millis(options.timeout_ms);
    let budget_ms = options
        .timeout_ms
        .saturating_mul((5 * options.widths.len() + 7) as u64)
        .min(120000);
    let audit_deadline = Instant::now() + Duration::from_millis(budget_ms);
    let mut target_id = None;
    let result = (|| {
        {
            let created = connection
                .command(
                    "Target.createTarget",
                    json!({ "url": "about:blank" }),
                    None,
                    remaining_timeout(audit_deadline, timeout),
                )
                .map_err(|error| render_cdp_target_failed(&error, options.english))?;
            let created_target = created
                .get("targetId")
                .and_then(Value::as_str)
                .filter(|target| !target.is_empty() && target.len() <= 256)
                .ok_or_else(|| render_cdp_target_failed("bad targetId", options.english))?
                .to_owned();
            target_id = Some(created_target.clone());
            let attached = connection
                .command(
                    "Target.attachToTarget",
                    json!({ "targetId": created_target, "flatten": true }),
                    None,
                    remaining_timeout(audit_deadline, timeout),
                )
                .map_err(|error| render_cdp_target_failed(&error, options.english))?;
            let session = attached
                .get("sessionId")
                .and_then(Value::as_str)
                .filter(|session| !session.is_empty() && session.len() <= 256)
                .ok_or_else(|| render_cdp_target_failed("bad sessionId", options.english))?
                .to_owned();
            connection.session_id = Some(session);
        }
        let session = connection.session_id.clone().unwrap_or_default();
        connection.command(
            "Page.enable",
            json!({}),
            Some(&session),
            remaining_timeout(audit_deadline, timeout),
        )?;
        connection.command(
            "Page.setLifecycleEventsEnabled",
            json!({ "enabled": true }),
            Some(&session),
            remaining_timeout(audit_deadline, timeout),
        )?;
        connection.command(
            "Runtime.enable",
            json!({}),
            Some(&session),
            remaining_timeout(audit_deadline, timeout),
        )?;
        connection.command(
            "Log.enable",
            json!({}),
            Some(&session),
            remaining_timeout(audit_deadline, timeout),
        )?;
        connection.command(
            "Network.enable",
            json!({}),
            Some(&session),
            remaining_timeout(audit_deadline, timeout),
        )?;
        let passes = [
            EmulationPass {
                color_scheme: "light",
                reduced_motion: false,
            },
            EmulationPass {
                color_scheme: "dark",
                reduced_motion: false,
            },
            EmulationPass {
                color_scheme: "light",
                reduced_motion: true,
            },
        ];
        let mut snapshots = Vec::new();
        for width in options.widths {
            connection.command(
                "Emulation.setDeviceMetricsOverride",
                json!({ "width": width, "height": 900, "deviceScaleFactor": 1, "mobile": *width <= 480 }),
                Some(&session),
                remaining_timeout(audit_deadline, timeout),
            )?;
            connection.command(
                "Emulation.setEmulatedMedia",
                emulation_params(passes[0]),
                Some(&session),
                remaining_timeout(audit_deadline, timeout),
            )?;
            connection.loaded.clear();
            connection.loaded_order.clear();
            connection.begin_events();
            let navigation = connection.command(
                "Page.navigate",
                json!({ "url": url }),
                Some(&session),
                remaining_timeout(audit_deadline, timeout),
            )?;
            if navigation.get("errorText").is_some() {
                return Err("CDP navigation failed".into());
            }
            let frame_id = navigation
                .get("frameId")
                .and_then(Value::as_str)
                .filter(|frame| !frame.is_empty() && frame.len() <= 256)
                .ok_or("CDP navigation failed")?;
            let loader_id = navigation
                .get("loaderId")
                .and_then(Value::as_str)
                .filter(|loader| !loader.is_empty() && loader.len() <= 256)
                .ok_or("CDP navigation failed")?;
            connection.wait_for_load(
                frame_id,
                loader_id,
                remaining_timeout(audit_deadline, timeout),
            )?;
            let mut raw_snapshots = Vec::new();
            for (pass_index, pass) in passes.iter().copied().enumerate() {
                if pass_index > 0 {
                    connection.command(
                        "Emulation.setEmulatedMedia",
                        emulation_params(pass),
                        Some(&session),
                        remaining_timeout(audit_deadline, timeout),
                    )?;
                }
                if pass_index == 0 {
                    let scrolled = connection.command(
                        "Runtime.evaluate",
                        json!({ "expression": SCROLL_EXPR, "returnByValue": true, "awaitPromise": true }),
                        Some(&session),
                        remaining_timeout(audit_deadline, timeout),
                    )?;
                    let scroll_value = scrolled
                        .get("result")
                        .and_then(|result| result.as_object())
                        .and_then(|result| result.get("value"))
                        .ok_or("CDP scroll failed")?;
                    if scrolled.get("exceptionDetails").is_some()
                        || !valid_scroll_result(scroll_value)
                    {
                        return Err("CDP scroll failed".into());
                    }
                }
                let evaluated = connection.command(
                    "Runtime.evaluate",
                    json!({ "expression": PROBE_EXPR, "returnByValue": true }),
                    Some(&session),
                    remaining_timeout(audit_deadline, timeout),
                )?;
                if evaluated.get("exceptionDetails").is_some() {
                    return Err("CDP evaluation failed".into());
                }
                let snapshot_value = evaluated
                    .get("result")
                    .and_then(|result| result.as_object())
                    .and_then(|result| result.get("value"))
                    .cloned()
                    .ok_or("CDP evaluation failed")?;
                if !snapshot_value.is_object() {
                    return Err("CDP evaluation failed".into());
                }
                raw_snapshots.push((snapshot_value, pass, pass_index));
            }
            let events = connection.finish_events();
            for (mut raw, pass, pass_index) in raw_snapshots {
                let object = raw.as_object_mut().ok_or("CDP evaluation failed")?;
                if pass_index == 0 {
                    object.insert(
                        "consoleErrors".into(),
                        console_events_json(&events.console_errors),
                    );
                    object.insert(
                        "failedRequests".into(),
                        request_events_json(&events.failed_requests),
                    );
                } else {
                    object.insert("consoleErrors".into(), json!([]));
                    object.insert("failedRequests".into(), json!([]));
                }
                let snapshot = validate_snapshot(&raw, *width)?;
                if snapshot.media.color_scheme != pass.color_scheme
                    || snapshot.media.reduced_motion != pass.reduced_motion
                {
                    return Err("CDP emulation failed".into());
                }
                snapshots.push(snapshot);
            }
        }
        Ok(evaluate_render_audit(url, &snapshots))
    })();
    if let Some(target) = target_id {
        let _ = connection.command(
            "Target.closeTarget",
            json!({ "targetId": target }),
            None,
            Duration::from_millis(2000),
        );
    }
    connection.ws.close();
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha1_matches_rfc_vectors() {
        assert_eq!(
            sha1(b"abc")
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect::<String>(),
            "a9993e364706816aba3e25717850c26c9cd0d89d"
        );
        assert_eq!(
            base64(&sha1(
                b"dGhlIHNhbXBsZSBub25jZQ==258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
            )),
            "s3pPLMBiTxaQ9kYGzzhZRbK+xOo="
        );
    }

    #[test]
    fn request_urls_evict_oldest_when_full() {
        let mut state = EventState::default();
        for index in 0..=MAX_REQUESTS {
            record_network_event(
                &mut state,
                "Network.requestWillBeSent",
                &json!({
                    "requestId": format!("r{index}"),
                    "request": { "url": format!("https://example.invalid/{index}") }
                }),
            );
        }
        assert_eq!(state.request_urls.len(), MAX_REQUESTS);
        assert!(!state.request_urls.contains_key("r0"));
        assert!(state.request_urls.contains_key(&format!("r{MAX_REQUESTS}")));
        record_network_event(
            &mut state,
            "Network.loadingFailed",
            &json!({ "requestId": "r0", "errorText": "net::ERR_FAILED" }),
        );
        assert!(state.failed_requests.is_empty());
        record_network_event(
            &mut state,
            "Network.loadingFailed",
            &json!({ "requestId": format!("r{MAX_REQUESTS}"), "errorText": "net::ERR_FAILED" }),
        );
        assert_eq!(state.failed_requests.len(), 1);
        assert_eq!(
            state.failed_requests[0].url,
            format!("https://example.invalid/{MAX_REQUESTS}")
        );
    }

    fn minimal_render_snapshot(inner_width: f64) -> Value {
        json!({
            "emulatedWidth": inner_width,
            "clientWidth": 375,
            "scrollWidth": 375,
            "headings": [],
            "smallTargets": [],
            "contrastSamples": [],
            "brokenMedia": [],
            "iconOnly": [],
            "headingLevels": [],
            "consoleErrors": [],
            "failedRequests": [],
            "duplicateIds": [],
            "invalidAria": [],
            "ariaHiddenFocus": [],
            "unnamedInputs": [],
            "motionOffenders": [],
            "documentMeta": { "title": "x", "lang": "en", "mainCount": 1, "landmarkCount": 1, "hasSkipLink": true },
            "media": { "colorScheme": "light", "reducedMotion": false }
        })
    }

    #[test]
    fn snapshot_width_must_match_emulation_within_scrollbar_tolerance() {
        assert!(validate_snapshot(&minimal_render_snapshot(375.0), 375).is_ok());
        assert!(validate_snapshot(&minimal_render_snapshot(373.5), 375).is_ok());
        assert!(validate_snapshot(&minimal_render_snapshot(360.0), 375).is_ok());
        assert!(validate_snapshot(&minimal_render_snapshot(354.0), 375).is_err());
        assert!(validate_snapshot(&minimal_render_snapshot(377.5), 375).is_err());
    }

    #[test]
    fn endpoint_taxonomy() {
        let browser = parse_endpoint("ws://127.0.0.1:9222/devtools/browser/abc", &["ws"]).unwrap();
        assert_eq!(browser.port, 9222);
        assert_eq!(browser.path, "/devtools/browser/abc");
        assert!(parse_endpoint("ws://127.0.0.1/devtools/page/abc", &["ws"]).is_ok());
        assert!(parse_endpoint("http://user:pass@127.0.0.1", &["http"]).is_err());
        assert!(parse_endpoint("http://[::1]:9222", &["http"]).is_ok());
        assert_eq!(host_authority("::1", 9222), "[::1]:9222");
        assert!(resolve_browser_ws_endpoint("wss://127.0.0.1/devtools/browser/x", true).is_err());
        assert!(resolve_browser_ws_endpoint("https://127.0.0.1", true).is_err());
    }

    #[test]
    fn render_audit_renders_all_rule_types() {
        let snapshot = RenderSnapshot {
            width: 375,
            height: 900,
            client_width: 375.0,
            scroll_width: 500.0,
            headings: vec![RenderHeading {
                text: "alpha beta gamma delta".into(),
                line_count: 2.0,
                last_line_words: 1.0,
            }],
            small_targets: vec![RenderTarget {
                tag: "button".into(),
                selector: None,
                width: 20.0,
                height: 20.0,
            }],
            contrast_samples: vec![RenderContrast {
                color: "rgb(170, 170, 170)".into(),
                background_color: "rgb(255, 255, 255)".into(),
                selector: Some("p".into()),
                font_size: 16.0,
                font_weight: 400.0,
            }],
            broken_media: vec![RenderMedia {
                tag: "img".into(),
                src: Some("missing.png".into()),
            }],
            icon_only: vec![RenderIconOnly {
                tag: "button".into(),
                selector: Some("#x".into()),
            }],
            heading_levels: vec![1, 3],
            console_errors: vec![RenderConsoleError {
                text: "boom".into(),
                source: "console".into(),
            }],
            failed_requests: vec![RenderFailedRequest {
                url: "https://x.test/missing.js".into(),
                error_text: "HTTP 404".into(),
            }],
            duplicate_ids: vec![RenderDuplicateId {
                id: "dup".into(),
                count: 2,
            }],
            invalid_aria: vec![RenderAriaIssue {
                selector: "#x".into(),
                issue: "unknown role \"buton\"".into(),
            }],
            document_meta: RenderDocumentMeta {
                title: "".into(),
                lang: "".into(),
                main_count: 0,
                landmark_count: 0,
                has_skip_link: false,
            },
            aria_hidden_focus: vec![RenderIconOnly {
                tag: "button".into(),
                selector: Some("#hidden-button".into()),
            }],
            unnamed_inputs: vec![RenderNamedControl {
                tag: "input".into(),
                selector: Some("#email".into()),
                control_type: "text".into(),
            }],
            motion_offenders: vec![RenderMotionOffender {
                selector: Some("#spin".into()),
                kind: "animation".into(),
                duration: 1.0,
            }],
            media: RenderMediaEmulation {
                color_scheme: "light".into(),
                reduced_motion: true,
            },
        };
        let findings = evaluate_render_audit("http://localhost/", &[snapshot]);
        assert!(findings
            .iter()
            .any(|finding| finding.rule == "ui/render-craft"));
        assert!(findings
            .iter()
            .any(|finding| finding.rule == "ui/a11y-basics"));
        assert!(findings
            .iter()
            .any(|finding| finding.rule == "ui/wcag-contrast"));
        assert!(findings
            .iter()
            .any(|finding| finding.rule == "ui/broken-media"));
        assert!(findings
            .iter()
            .any(|finding| finding.rule == "ui/icon-only-no-name"));
        assert!(findings
            .iter()
            .any(|finding| finding.rule == "ui/heading-order"));
        for rule in [
            "ui/console-errors",
            "ui/failed-requests",
            "ui/duplicate-ids",
            "ui/invalid-aria",
            "ui/page-structure",
            "ui/aria-hidden-focus",
            "ui/input-no-name-render",
            "ui/reduced-motion-render",
        ] {
            assert!(
                findings.iter().any(|finding| finding.rule == rule),
                "{rule}"
            );
        }
    }

    #[test]
    fn snapshot_validation_rejects_bad_entries() {
        let valid = json!({
            "emulatedWidth": 375,
            "clientWidth": 375,
            "scrollWidth": 375,
            "headings": [],
            "smallTargets": [],
            "contrastSamples": [],
            "brokenMedia": [],
            "iconOnly": [],
            "headingLevels": [],
            "consoleErrors": [],
            "failedRequests": [],
            "duplicateIds": [],
            "invalidAria": [],
            "documentMeta": {"title":"Title","lang":"en","mainCount":1,"landmarkCount":2,"hasSkipLink":true},
            "ariaHiddenFocus": [],
            "unnamedInputs": [],
            "motionOffenders": [],
            "media": {"colorScheme":"light","reducedMotion":false}
        });
        assert!(validate_snapshot(&valid, 375).is_ok());
        let mut bad = valid.clone();
        bad["headingLevels"] = json!([7]);
        assert!(validate_snapshot(&bad, 375).is_err());
        bad = valid.clone();
        bad["clientWidth"] = json!(0);
        assert!(validate_snapshot(&bad, 375).is_err());
    }
}
