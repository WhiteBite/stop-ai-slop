//! Length-only hex line protocol used by the Node differential corpus.
#[cfg(feature = "node-deflate")]
use std::io::{self, BufRead, Write};

#[cfg(feature = "node-deflate")]
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let stdin = io::stdin();
    let mut stdout = io::BufWriter::new(io::stdout().lock());
    for line in stdin.lock().lines() {
        let line = line?;
        if line.len() % 2 != 0 {
            return Err("odd hex input".into());
        }
        let mut bytes = Vec::with_capacity(line.len() / 2);
        for pair in line.as_bytes().as_chunks::<2>().0 {
            let hex = std::str::from_utf8(pair)?;
            bytes.push(u8::from_str_radix(hex, 16)?);
        }
        let len = slop_prose::node_deflate::compressed_length(&bytes)?;
        writeln!(stdout, "{len}")?;
    }
    Ok(())
}

#[cfg(not(feature = "node-deflate"))]
fn main() {
    eprintln!("enable the node-deflate feature");
    std::process::exit(2);
}
