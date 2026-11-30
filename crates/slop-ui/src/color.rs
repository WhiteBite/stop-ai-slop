//! CSS color parsing and WCAG contrast calculations.
use crate::color_data as data;
use regress::Regex;
use slop_core::baseline::js_trim;
use std::{collections::HashMap, sync::OnceLock};

macro_rules! pattern {
    ($name:ident, $data:ident) => {
        fn $name() -> &'static Regex {
            static RE: OnceLock<Regex> = OnceLock::new();
            RE.get_or_init(|| {
                Regex::with_flags(data::$data.0, data::$data.1).expect("invalid generated regex")
            })
        }
    };
}
pattern!(important, CSS_IMPORTANT_RE);
pattern!(css_var, CSS_VAR_RE);
pattern!(hex_color, CSS_HEX_RE);
pattern!(rgb_color, CSS_RGB_RE);
pattern!(hsl_color, CSS_HSL_RE);

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Color {
    pub r: f64,
    pub g: f64,
    pub b: f64,
    pub a: f64,
}

fn captures(re: &Regex, text: &str) -> Option<Vec<Option<String>>> {
    let units: Vec<_> = text.encode_utf16().collect();
    let m = re.find_from_ucs2(&units, 0).next()?;
    Some(
        m.captures
            .into_iter()
            .map(|range| range.map(|r| String::from_utf16_lossy(&units[r])))
            .collect(),
    )
}
fn strip_important(text: &str) -> String {
    let units: Vec<_> = text.encode_utf16().collect();
    if let Some(m) = important().find_from_ucs2(&units, 0).next() {
        String::from_utf16_lossy(&units[..m.range.start])
    } else {
        text.to_owned()
    }
}
fn number(s: &str) -> f64 {
    s.parse().unwrap_or(f64::NAN)
}
fn clamp(n: f64, max: f64) -> f64 {
    if n.is_nan() {
        n
    } else {
        n.clamp(0.0, max)
    }
}
fn alpha(s: Option<&String>) -> Option<f64> {
    let a = match s {
        None => 1.0,
        Some(s) if s.ends_with('%') => number(&s[..s.len() - 1]) / 100.0,
        Some(s) => number(s),
    };
    (!a.is_nan()).then(|| clamp(a, 1.0))
}
fn hsl_to_rgb(h: f64, s: f64, l: f64) -> (f64, f64, f64) {
    let s = clamp(s, 100.0) / 100.0;
    let l = clamp(l, 100.0) / 100.0;
    let c = (1.0 - (2.0 * l - 1.0).abs()) * s;
    let hp = h.rem_euclid(360.0) / 60.0;
    let x = c * (1.0 - (hp % 2.0 - 1.0).abs());
    let (r, g, b) = if hp < 1.0 {
        (c, x, 0.0)
    } else if hp < 2.0 {
        (x, c, 0.0)
    } else if hp < 3.0 {
        (0.0, c, x)
    } else if hp < 4.0 {
        (0.0, x, c)
    } else if hp < 5.0 {
        (x, 0.0, c)
    } else {
        (c, 0.0, x)
    };
    let m = l - c / 2.0;
    (
        ((r + m) * 255.0).round(),
        ((g + m) * 255.0).round(),
        ((b + m) * 255.0).round(),
    )
}

/// CSS variables are resolved recursively. Cycles are rejected to avoid unbounded recursion.
pub fn parse_color(raw: &str, vars: &HashMap<String, String>) -> Option<Color> {
    parse_inner(raw, vars, &mut Vec::new())
}
fn parse_inner(raw: &str, vars: &HashMap<String, String>, seen: &mut Vec<String>) -> Option<Color> {
    let stripped = strip_important(js_trim(raw));
    let text = js_trim(&stripped);
    if let Some(groups) = captures(css_var(), text) {
        let key = groups[0].as_ref()?;
        if let Some(value) = vars.get(key).filter(|v| !v.is_empty()) {
            if seen.contains(key) || seen.len() >= 256 {
                return None;
            }
            seen.push(key.clone());
            let result = parse_inner(value, vars, seen);
            seen.pop();
            return result;
        }
        return groups[1]
            .as_ref()
            .and_then(|fallback| parse_inner(fallback, vars, seen));
    }
    let lower = text.to_lowercase();
    if let Some((_, rgba)) = data::NAMED_COLORS.iter().find(|(name, _)| *name == lower) {
        return Some(Color {
            r: rgba[0],
            g: rgba[1],
            b: rgba[2],
            a: rgba[3],
        });
    }
    if let Some(groups) = captures(hex_color(), &lower) {
        let h = groups[0].as_ref()?.as_bytes();
        let component = |i: usize| -> f64 {
            let (a, b) = if h.len() <= 4 {
                (h[i], h[i])
            } else {
                (h[i * 2], h[i * 2 + 1])
            };
            u8::from_str_radix(std::str::from_utf8(&[a, b]).unwrap(), 16).unwrap() as f64
        };
        return Some(Color {
            r: component(0),
            g: component(1),
            b: component(2),
            a: if h.len() == 4 || h.len() == 8 {
                component(3) / 255.0
            } else {
                1.0
            },
        });
    }
    if let Some(groups) = captures(rgb_color(), &lower) {
        return Some(Color {
            r: clamp(number(groups[0].as_deref()?), 255.0),
            g: clamp(number(groups[1].as_deref()?), 255.0),
            b: clamp(number(groups[2].as_deref()?), 255.0),
            a: alpha(groups[3].as_ref())?,
        });
    }
    if let Some(groups) = captures(hsl_color(), &lower) {
        let (r, g, b) = hsl_to_rgb(
            number(groups[0].as_deref()?),
            number(groups[1].as_deref()?),
            number(groups[2].as_deref()?),
        );
        return Some(Color {
            r,
            g,
            b,
            a: alpha(groups[3].as_ref())?,
        });
    }
    None
}

pub fn relative_luminance(color: Color) -> f64 {
    fn linear(channel: f64) -> f64 {
        let c = channel / 255.0;
        if c <= 0.04045 {
            c / 12.92
        } else {
            ((c + 0.055) / 1.055).powf(2.4)
        }
    }
    0.2126 * linear(color.r) + 0.7152 * linear(color.g) + 0.0722 * linear(color.b)
}
pub fn composite_over(fg: Color, bg: Color) -> Color {
    if fg.a >= 1.0 {
        return Color { a: 1.0, ..fg };
    }
    Color {
        r: fg.r * fg.a + bg.r * (1.0 - fg.a),
        g: fg.g * fg.a + bg.g * (1.0 - fg.a),
        b: fg.b * fg.a + bg.b * (1.0 - fg.a),
        a: 1.0,
    }
}
pub fn contrast_ratio(fg: Option<Color>, bg: Option<Color>) -> Option<f64> {
    let (fg, bg) = (fg?, bg?);
    if fg.a == 0.0 || bg.a == 0.0 {
        return None;
    }
    let l1 = relative_luminance(composite_over(fg, bg));
    let l2 = relative_luminance(bg);
    if l1.is_nan() || l2.is_nan() {
        return Some(f64::NAN);
    }
    Some((l1.max(l2) + 0.05) / (l1.min(l2) + 0.05))
}
