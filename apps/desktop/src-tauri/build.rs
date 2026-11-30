fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=src/input/mac_display.m");
        cc::Build::new()
            .file("src/input/mac_display.m")
            .flag("-fobjc-arc")
            .compile("lume_mac_display_input");
        println!("cargo:rustc-link-lib=framework=AppKit");
        println!("cargo:rustc-link-lib=framework=ApplicationServices");
        println!("cargo:rustc-link-lib=framework=Carbon");
    }
    tauri_build::build()
}
