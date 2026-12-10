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

pub fn evaluate_render_audit(url: &str, snapshots: &[RenderSnapshot]) -> Vec<Finding> {
    let mut findings = Vec::new();
    for snap in snapshots {
        let vp = format!("{}x{}", snap.width, snap.height);
        if snap.scroll_width > snap.client_width + 1.0 {
            findings.push(
                Finding::new(
                    url,
                    "ui/render-craft",
                    Severity::Warning,
                    1,
                    vec![format!("{vp} overflow")],
                )
                .with_reason(format!(
                    "horizontal overflow at {vp}: scrollWidth {}px > clientWidth {}px",
                    compact_number(snap.scroll_width),
                    compact_number(snap.client_width)
                )),
            );
        }
        for heading in &snap.headings {
            let words = heading.text.split_whitespace().count();
            if words >= 4 && heading.line_count >= 2.0 && heading.last_line_words == 1.0 {
                findings.push(
                    Finding::new(
                        url,
                        "ui/render-craft",
                        Severity::Warning,
                        1,
                        vec![heading.text.clone()],
                    )
                    .with_reason(format!(
                        "Gate F26 widow word on heading at {vp}: \"{}\"",
                        heading.text.chars().take(50).collect::<String>()
                    )),
                );
            }
        }
        for target in &snap.small_targets {
            if (target.width < 44.0 || target.height < 44.0)
                && target.width > 0.0
                && target.height > 0.0
            {
                findings.push(
                    Finding::new(
                        url,
                        "ui/a11y-basics",
                        Severity::Error,
                        1,
                        vec![target
                            .selector
                            .clone()
                            .unwrap_or_else(|| target.tag.clone())],
                    )
                    .with_reason(format!(
                        "rendered touch target {}x{}px < 44px at {vp}",
                        target.width.round(),
                        target.height.round()
                    )),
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
                findings.push(
                    Finding::new(
                        url,
                        "ui/wcag-contrast",
                        Severity::Error,
                        1,
                        vec![pair.selector.clone().unwrap_or_else(|| "text".into())],
                    )
                    .with_reason(format!(
                        "computed WCAG contrast {:.2}:1 < {}:1 at {vp}",
                        ratio.unwrap_or_default(),
                        threshold
                    )),
                );
            }
        }
        for media in &snap.broken_media {
            findings.push(
                Finding::new(
                    url,
                    "ui/broken-media",
                    Severity::Error,
                    1,
                    vec![media.tag.clone()],
                )
                .with_reason(format!(
                    "rendered {} failed to load{} at {vp}",
                    media.tag,
                    media
                        .src
                        .as_ref()
                        .map(|src| format!(" ({})", src.chars().take(80).collect::<String>()))
                        .unwrap_or_default()
                )),
            );
        }
        for control in &snap.icon_only {
            findings.push(
                Finding::new(
                    url,
                    "ui/icon-only-no-name",
                    Severity::Error,
                    1,
                    vec![control
                        .selector
                        .clone()
                        .unwrap_or_else(|| control.tag.clone())],
                )
                .with_reason(format!(
                    "icon-only {} has no accessible name at {vp}",
                    control.tag
                )),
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
                findings.push(
                    Finding::new(
                        url,
                        "ui/heading-order",
                        Severity::Warning,
                        1,
                        vec![format!("h{previous} -> h{current}")],
                    )
                    .with_reason(format!(
                        "heading level skip h{previous} -> h{current} at {vp}"
                    )),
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

struct CdpConnection {
    ws: WebSocket,
    seq: u64,
    session_id: Option<String>,
    loaded: HashSet<(String, String)>,
    loaded_order: VecDeque<(String, String)>,
}

impl CdpConnection {
    fn new(ws: WebSocket) -> Self {
        Self {
            ws,
            seq: 0,
            session_id: None,
            loaded: HashSet::new(),
            loaded_order: VecDeque::new(),
        }
    }

    fn record_event(&mut self, message: &Value) {
        if message.get("method").and_then(Value::as_str) != Some("Page.lifecycleEvent")
            || message.get("sessionId").and_then(Value::as_str) != self.session_id.as_deref()
        {
            return;
        }
        let Some(params) = message.get("params") else {
            return;
        };
        if params.get("name").and_then(Value::as_str) != Some("load") {
            return;
        }
        let frame_id = params.get("frameId").and_then(Value::as_str).unwrap_or("");
        let loader_id = params.get("loaderId").and_then(Value::as_str).unwrap_or("");
        if frame_id.is_empty()
            || frame_id.len() > 256
            || loader_id.is_empty()
            || loader_id.len() > 256
        {
            return;
        }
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

fn valid_selector(value: Option<&Value>) -> bool {
    value.is_none_or(|value| value.as_str().is_some_and(|text| text.len() <= 256))
}

fn validate_snapshot(value: &Value, width: u32) -> Result<RenderSnapshot, String> {
    let object = value.as_object().ok_or("invalid CDP snapshot")?;
    let client_width = metric(value.get("clientWidth").unwrap_or(&Value::Null))
        .filter(|width| *width != 0.0)
        .ok_or("invalid CDP snapshot")?;
    let scroll_width =
        metric(value.get("scrollWidth").unwrap_or(&Value::Null)).ok_or("invalid CDP snapshot")?;
    let entries = |name| {
        object
            .get(name)
            .and_then(Value::as_array)
            .filter(|items| items.len() <= 50)
            .cloned()
    };
    let headings = entries("headings")
        .filter(|items| items.len() <= 20)
        .ok_or("invalid CDP snapshot")?;
    let small_targets = entries("smallTargets").ok_or("invalid CDP snapshot")?;
    let contrast_samples = entries("contrastSamples").ok_or("invalid CDP snapshot")?;
    let broken_media = entries("brokenMedia").ok_or("invalid CDP snapshot")?;
    let icon_only = entries("iconOnly").ok_or("invalid CDP snapshot")?;
    let heading_levels = object
        .get("headingLevels")
        .and_then(Value::as_array)
        .filter(|items| items.len() <= 50)
        .cloned()
        .ok_or("invalid CDP snapshot")?;

    let mut out_headings = Vec::new();
    for item in headings {
        let object = item.as_object().ok_or("invalid CDP snapshot entries")?;
        let text = object
            .get("text")
            .and_then(Value::as_str)
            .filter(|text| text.len() <= 2048)
            .ok_or("invalid CDP snapshot entries")?;
        let line_count = metric(object.get("lineCount").unwrap_or(&Value::Null))
            .ok_or("invalid CDP snapshot entries")?;
        let last_line_words = metric(object.get("lastLineWords").unwrap_or(&Value::Null))
            .ok_or("invalid CDP snapshot entries")?;
        out_headings.push(RenderHeading {
            text: text.to_owned(),
            line_count,
            last_line_words,
        });
    }
    let mut out_targets = Vec::new();
    for item in small_targets {
        let object = item.as_object().ok_or("invalid CDP snapshot entries")?;
        let tag = object
            .get("tag")
            .and_then(Value::as_str)
            .filter(|tag| tag.len() <= 100)
            .ok_or("invalid CDP snapshot entries")?;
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
        let color = object
            .get("color")
            .and_then(Value::as_str)
            .filter(|color| color.len() <= 256)
            .ok_or("invalid CDP snapshot entries")?;
        let background_color = object
            .get("backgroundColor")
            .and_then(Value::as_str)
            .filter(|color| color.len() <= 256)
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
        let tag = object
            .get("tag")
            .and_then(Value::as_str)
            .filter(|tag| tag.len() <= 20)
            .ok_or("invalid CDP snapshot entries")?;
        let src_valid = object
            .get("src")
            .is_none_or(|src| src.as_str().is_some_and(|src| src.len() <= 256));
        if !src_valid {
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
        let tag = object
            .get("tag")
            .and_then(Value::as_str)
            .filter(|tag| tag.len() <= 100)
            .ok_or("invalid CDP snapshot entries")?;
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
    })
}

const PROBE_EXPR: &str = r##"(() => {
      const headings = Array.prototype.slice.call(document.querySelectorAll("h1,h2,h3"), 0, 20).map((el) => {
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
      for (const el of Array.prototype.slice.call(document.querySelectorAll("p,h1,h2,h3,h4,h5,h6,span,a,button,label,li,td,th"), 0, 50)) {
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
      const smallTargets = Array.prototype.slice.call(document.querySelectorAll("button,a,[role=button]"), 0, 50).map((el) => {
        const r = el.getBoundingClientRect();
        return { tag: el.tagName.toLowerCase(), width: r.width, height: r.height };
      }).filter((x) => x.width > 0 && x.height > 0 && (x.width < 44 || x.height < 44));
      const brokenMedia = [];
      for (const el of Array.prototype.slice.call(document.querySelectorAll("img,video,audio"), 0, 50)) {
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
      for (const el of Array.prototype.slice.call(document.querySelectorAll("button,a[href],[role=button]"), 0, 50)) {
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        const cs = getComputedStyle(el);
        if (cs.visibility !== "visible" || cs.display === "none" || el.getAttribute("aria-hidden") === "true") continue;
        if ((el.innerText || "").trim()) continue;
        if (el.getAttribute("aria-label") || el.getAttribute("aria-labelledby") || el.getAttribute("title")) continue;
        if (el.querySelector("img[alt]:not([alt='']),svg[aria-label],svg title")) continue;
        const cls = typeof el.className === "string" && el.className.trim() ? "." + el.className.trim().split(/\s+/)[0] : "";
        iconOnly.push({ tag: el.tagName.toLowerCase(), selector: ((el.id ? "#" + el.id : "") + cls || el.tagName.toLowerCase()).slice(0, 256) });
      }
      const headingLevels = Array.prototype.slice.call(document.querySelectorAll("h1,h2,h3,h4,h5,h6"), 0, 50).map((el) => Number(el.tagName.charAt(1)));
      return { clientWidth: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth, headings, smallTargets, contrastSamples, brokenMedia, iconOnly, headingLevels };
    })()"##;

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
    let mut target_id = None;
    let result = (|| {
        {
            let created = connection
                .command(
                    "Target.createTarget",
                    json!({ "url": "about:blank" }),
                    None,
                    timeout,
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
                    timeout,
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
        connection.command("Page.enable", json!({}), Some(&session), timeout)?;
        connection.command(
            "Page.setLifecycleEventsEnabled",
            json!({ "enabled": true }),
            Some(&session),
            timeout,
        )?;
        let mut snapshots = Vec::new();
        for width in options.widths {
            connection.command(
                "Emulation.setDeviceMetricsOverride",
                json!({ "width": width, "height": 900, "deviceScaleFactor": 1, "mobile": *width <= 480 }),
                Some(&session),
                timeout,
            )?;
            connection.loaded.clear();
            connection.loaded_order.clear();
            let navigation = connection.command(
                "Page.navigate",
                json!({ "url": url }),
                Some(&session),
                timeout,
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
            connection.wait_for_load(frame_id, loader_id, timeout)?;
            let evaluated = connection.command(
                "Runtime.evaluate",
                json!({ "expression": PROBE_EXPR, "returnByValue": true }),
                Some(&session),
                timeout,
            )?;
            if evaluated.get("exceptionDetails").is_some() {
                return Err("CDP evaluation failed".into());
            }
            let snapshot_value = evaluated
                .get("result")
                .and_then(|result| result.as_object())
                .and_then(|result| result.get("value"))
                .ok_or("CDP evaluation failed")?;
            snapshots.push(validate_snapshot(snapshot_value, *width)?);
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
    }

    #[test]
    fn snapshot_validation_rejects_bad_entries() {
        let valid = json!({
            "clientWidth": 375,
            "scrollWidth": 375,
            "headings": [],
            "smallTargets": [],
            "contrastSamples": [],
            "brokenMedia": [],
            "iconOnly": [],
            "headingLevels": []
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
