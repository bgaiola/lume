fn main() {
    // Linux has a window of its own. There this package only runs its tests.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("linux") {
        println!("cargo:rustc-check-cfg=cfg(dev)");
    } else {
        tauri_build::build();
    }
}
