//! SPIKE ONLY (skia-proof-20270101, zulcoding fork branch): render a
//! display-list scene JSON through tenun-skia-host `render_scene`
//! (skia-safe CPU raster, `surfaces::raster_n32_premul`) and write a PNG.
//!
//! The PNG encoder here is a minimal stored-DEFLATE writer (no new
//! dependency, spike-only); pixel data is exactly the RGBA8 premul
//! readback `render_scene` returns.
//!
//! Usage: scene-png --scene <scene.json> --width W --height H \
//!          --out <file.png> [--frames 120]
//! Prints one JSON line: cold first-render ms (includes first font
//! load in this process), warm p50/p95/mean over --frames renders,
//! png bytes, op count.

use std::fs;
use std::time::Instant;

use tenun_skia_host::render_scene;

fn arg_value(flag: &str) -> Option<String> {
    let argv: Vec<String> = std::env::args().collect();
    argv.iter()
        .position(|a| a == flag)
        .and_then(|i| argv.get(i + 1))
        .cloned()
}

fn percentile(sorted: &[f64], q: f64) -> f64 {
    let idx = ((q / 100.0) * sorted.len() as f64).ceil() as usize;
    sorted[(idx.max(1) - 1).min(sorted.len() - 1)]
}

// --- minimal PNG (RGBA8, filter 0, stored zlib blocks) ---
fn crc32(bytes: &[u8]) -> u32 {
    let mut crc: u32 = 0xFFFF_FFFF;
    for &b in bytes {
        crc ^= b as u32;
        for _ in 0..8 {
            crc = if crc & 1 != 0 {
                (crc >> 1) ^ 0xEDB8_8320
            } else {
                crc >> 1
            };
        }
    }
    !crc
}

fn adler32(bytes: &[u8]) -> u32 {
    let (mut a, mut b) = (1u32, 0u32);
    for &x in bytes {
        a = (a + x as u32) % 65521;
        b = (b + a) % 65521;
    }
    (b << 16) | a
}

fn chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(kind);
    out.extend_from_slice(data);
    let mut crc_input = kind.to_vec();
    crc_input.extend_from_slice(data);
    out.extend_from_slice(&crc32(&crc_input).to_be_bytes());
}

fn encode_png_rgba(pixels: &[u8], width: i32, height: i32) -> Vec<u8> {
    let (w, h) = (width as usize, height as usize);
    assert_eq!(pixels.len(), w * h * 4);
    // Raw scanlines, filter byte 0 per row.
    let mut raw = Vec::with_capacity((w * 4 + 1) * h);
    for y in 0..h {
        raw.push(0u8);
        raw.extend_from_slice(&pixels[y * w * 4..(y + 1) * w * 4]);
    }
    // zlib stream of stored blocks.
    let mut zlib = vec![0x78u8, 0x01];
    let mut offset = 0;
    loop {
        let block = &raw[offset..(offset + 65535).min(raw.len())];
        let last = offset + block.len() >= raw.len();
        zlib.push(if last { 1 } else { 0 });
        zlib.extend_from_slice(&(block.len() as u16).to_le_bytes());
        zlib.extend_from_slice(&(!(block.len() as u16)).to_le_bytes());
        zlib.extend_from_slice(block);
        offset += block.len();
        if last {
            break;
        }
    }
    zlib.extend_from_slice(&adler32(&raw).to_be_bytes());

    let mut png = vec![137u8, 80, 78, 71, 13, 10, 26, 10];
    let mut ihdr = Vec::new();
    ihdr.extend_from_slice(&(w as u32).to_be_bytes());
    ihdr.extend_from_slice(&(h as u32).to_be_bytes());
    ihdr.extend_from_slice(&[8, 6, 0, 0, 0]); // 8-bit RGBA
    chunk(&mut png, b"IHDR", &ihdr);
    chunk(&mut png, b"IDAT", &zlib);
    chunk(&mut png, b"IEND", &[]);
    png
}

fn main() {
    let scene_path = arg_value("--scene").expect("--scene required");
    let out_path = arg_value("--out").expect("--out required");
    let width: i32 = arg_value("--width")
        .map(|v| v.parse().expect("--width integer"))
        .unwrap_or(780);
    let height: i32 = arg_value("--height")
        .map(|v| v.parse().expect("--height integer"))
        .unwrap_or(1688);
    let frames: usize = arg_value("--frames")
        .map(|v| v.parse().expect("--frames integer"))
        .unwrap_or(120);

    let scene_json = fs::read_to_string(&scene_path)
        .unwrap_or_else(|e| panic!("read {scene_path}: {e}"));
    let parsed: serde_json::Value =
        serde_json::from_str(&scene_json).expect("scene is valid JSON");
    let op_count = parsed["ops"].as_array().map(|a| a.len()).unwrap_or(0);
    let mut op_kinds: Vec<String> = Vec::new();
    if let Some(ops) = parsed["ops"].as_array() {
        for op in ops {
            if let Some(kind) = op["op"].as_str() {
                if !op_kinds.iter().any(|k| k == kind) {
                    op_kinds.push(kind.to_string());
                }
            }
            if let Some(nested) = op["ops"].as_array() {
                for n in nested {
                    if let Some(kind) = n["op"].as_str() {
                        let label = format!("scroll-region/{kind}");
                        if !op_kinds.contains(&label) {
                            op_kinds.push(label);
                        }
                    }
                }
            }
        }
    }
    op_kinds.sort();

    // Cold: first render in this process (font manager + typeface load).
    let start = Instant::now();
    let pixels = render_scene(&scene_json, width, height)
        .unwrap_or_else(|e| panic!("cold render failed: {e}"));
    let cold_ms = start.elapsed().as_secs_f64() * 1000.0;

    // Warm renders, same scene/surface size.
    let mut samples: Vec<f64> = Vec::with_capacity(frames);
    for _ in 0..frames {
        let start = Instant::now();
        let p = render_scene(&scene_json, width, height)
            .unwrap_or_else(|e| panic!("warm render failed: {e}"));
        samples.push(start.elapsed().as_secs_f64() * 1000.0);
        assert_eq!(p.len(), pixels.len());
    }
    samples.sort_by(|a, b| a.partial_cmp(b).expect("no NaN"));
    let mean: f64 = samples.iter().sum::<f64>() / samples.len() as f64;

    // Non-background coverage probe (structural sanity, not a diff).
    let bg = &pixels[0..4];
    let mut non_bg = 0usize;
    for i in (0..pixels.len()).step_by(4) {
        if &pixels[i..i + 4] != bg {
            non_bg += 1;
        }
    }

    let png = encode_png_rgba(&pixels, width, height);
    fs::write(&out_path, &png).unwrap_or_else(|e| panic!("write {out_path}: {e}"));

    println!(
        "{}",
        serde_json::json!({
            "spike": "skia-proof-20270101",
            "backend": "skia-safe CPU raster (raster_n32_premul), no GPU",
            "scene": scene_path,
            "out": out_path,
            "width": width,
            "height": height,
            "designWidth": parsed["designWidth"],
            "contentHeight": parsed["contentHeight"],
            "background": parsed["background"],
            "op_count": op_count,
            "op_kinds": op_kinds,
            "cold_first_render_ms": (cold_ms * 1000.0).round() / 1000.0,
            "warm_frames": frames,
            "warm_p50_ms": (percentile(&samples, 50.0) * 1000.0).round() / 1000.0,
            "warm_p95_ms": (percentile(&samples, 95.0) * 1000.0).round() / 1000.0,
            "warm_mean_ms": (mean * 1000.0).round() / 1000.0,
            "warm_min_ms": (samples[0] * 1000.0).round() / 1000.0,
            "png_bytes": png.len(),
            "non_background_px": non_bg,
            "total_px": (width * height),
        })
    );
}
