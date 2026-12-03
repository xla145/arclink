fn main() {
    println!("cargo:rerun-if-changed=native/voice.m");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        cc::Build::new()
            .file("native/voice.m")
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .compile("arclink_voice");
        for framework in ["AVFoundation", "Foundation", "Speech"] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
    }
    tauri_build::build()
}
