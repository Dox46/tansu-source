// macOS only: ONNX Runtime's CoreML code calls `__isPlatformVersionAtLeast`
// (from `@available` checks), which lives in clang's runtime library. rustc
// links without it, so the link fails; point the linker at the library that
// ships with the installed clang.
fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") {
        return;
    }
    let Ok(out) = std::process::Command::new("clang").arg("--print-resource-dir").output() else { return };
    let dir = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if dir.is_empty() {
        return;
    }
    println!("cargo:rustc-link-search=native={dir}/lib/darwin");
    println!("cargo:rustc-link-lib=static=clang_rt.osx");
}
