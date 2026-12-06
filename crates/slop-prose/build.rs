#[cfg(feature = "node-deflate")]
fn main() {
    let source = "vendor/node-zlib";
    println!("cargo:rerun-if-changed={source}");
    println!("cargo:rerun-if-changed=src/node_deflate.c");
    let mut build = cc::Build::new();
    build.include(source).define("Z_PREFIX", None);
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        build.define("CPU_NO_SIMD", None);
    }
    // Z_PREFIX misses Chromium helpers; namespace all exported symbols to avoid collisions.
    for symbol in [
        "z_deflate",
        "z_deflateBound",
        "z_deflateCopy",
        "z_deflateEnd",
        "z_deflateGetDictionary",
        "z_deflateInit2_",
        "z_deflateInit_",
        "z_deflateParams",
        "z_deflatePending",
        "z_deflatePrime",
        "z_deflateReset",
        "z_deflateResetKeep",
        "z_deflateSetDictionary",
        "z_deflateSetHeader",
        "z_deflateTune",
        "z_deflate_copyright",
        "z__dist_code",
        "z__length_code",
        "z__tr_align",
        "z__tr_flush_bits",
        "z__tr_flush_block",
        "z__tr_init",
        "z__tr_stored_block",
        "z__tr_tally",
        "z_adler32",
        "z_adler32_combine",
        "z_adler32_combine64",
        "z_adler32_z",
        "z_crc32",
        "z_crc32_combine",
        "z_crc32_combine64",
        "z_crc32_combine_gen",
        "z_crc32_combine_gen64",
        "z_crc32_combine_op",
        "z_crc32_z",
        "z_get_crc_table",
        "copy_with_crc",
        "crc_finalize",
        "crc_reset",
        "z_errmsg",
        "z_zError",
        "z_zcalloc",
        "z_zcfree",
        "z_zlibCompileFlags",
        "z_zlibVersion",
        "arm_cpu_enable_crc32",
        "arm_cpu_enable_pmull",
        "riscv_cpu_enable_rvv",
        "riscv_cpu_enable_vclmul",
        "x86_cpu_enable_avx512",
        "x86_cpu_enable_simd",
        "x86_cpu_enable_sse2",
        "x86_cpu_enable_ssse3",
    ] {
        build.define(symbol, Some(format!("slop_node_{symbol}").as_str()));
    }
    for file in [
        "deflate.c",
        "trees.c",
        "adler32.c",
        "crc32.c",
        "zutil.c",
        "cpu_features.c",
    ] {
        build.file(format!("{source}/{file}"));
    }
    build
        .file("src/node_deflate.c")
        .warnings(false)
        .compile("slop_node_deflate");
}

#[cfg(not(feature = "node-deflate"))]
fn main() {}
