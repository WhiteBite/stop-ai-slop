//! Experimental Node-derived raw-DEFLATE provider, enabled only by an opt-in feature.
unsafe extern "C" {
    fn slop_node_deflate_length(input: *const u8, size: usize, length: *mut usize) -> i32;
}

/// Return the raw-DEFLATE length, or an error on allocation/size/encoder failure.
pub fn compressed_length(input: &[u8]) -> Result<usize, String> {
    let mut length = 0;
    // The wrapper reads input, writes length, and frees its allocations before returning.
    let status = unsafe { slop_node_deflate_length(input.as_ptr(), input.len(), &mut length) };
    if status == 0 {
        Ok(length)
    } else {
        Err("Node-derived raw DEFLATE failed".to_owned())
    }
}
