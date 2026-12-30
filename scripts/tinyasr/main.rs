// Local protocol for Gooneuro. The recording never appears in argv or on disk.
#![forbid(unsafe_code)]
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use tinyasr::{Models, Transcription, lid};

fn select_pack(dir: &Path, language: &str) -> io::Result<Option<PathBuf>> {
    let code = language.split(['-', '_']).next().unwrap_or("");
    let mut matches = Vec::new();
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry.file_name();
        if let Some(pack) = name.to_str().and_then(|s| s.strip_suffix(".tzf"))
            && pack.split('-').any(|l| l.eq_ignore_ascii_case(code))
            && entry.file_type()?.is_file()
        {
            matches.push(entry.path());
        }
    }
    // English appears in multiple packs. Prefer the standard pack consistently.
    Ok(matches.into_iter().min())
}

fn transcribe() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let dir = PathBuf::from(args.next().ok_or("missing directory")?);
    let requested = args.next().ok_or("missing language")?;
    let threads = args
        .next()
        .ok_or("missing threads")?
        .parse::<usize>()?
        .clamp(1, 8);
    if requested.is_empty() || !requested.bytes().all(|c| c.is_ascii_alphabetic()) {
        return Err("invalid language".into());
    }
    let limit = 90 * tinyasr::SAMPLE_RATE as usize * 2;
    let mut data = Vec::new();
    io::stdin().take(limit as u64 + 1).read_to_end(&mut data)?;
    if data.is_empty() || data.len() > limit || data.len() % 2 != 0 {
        return Err("invalid pcm".into());
    }
    let pcm: Vec<_> = data
        .chunks_exact(2)
        .map(|pair| i16::from_le_bytes([pair[0], pair[1]]) as f32 / 32768.0)
        .collect();
    let vad = dir.join("silero_vad.onnx");
    let (language, confidence) = if requested == "auto" {
        let mut detector = lid::Model::from_file(dir.join("tinylid.bin"))?;
        detector.set_vad(&std::fs::read(&vad)?)?;
        detector.set_threads(threads);
        let Some(result) = detector.detect(&pcm, &[]) else {
            println!("no_speech");
            return Ok(());
        };
        result
    } else {
        (requested, 1.0)
    };
    let Some(pack) = select_pack(&dir, &language)? else {
        println!("unsupported\t{language}");
        return Ok(());
    };

    let mut models = Models::load_file(pack, vad)?;
    models.set_threads(threads);
    let mut transcription = Transcription::new(&models, &language, tinyasr::DEFAULT_BEAM)?;
    transcription.push(&pcm);
    transcription.finish();
    let mut out = io::BufWriter::new(io::stdout().lock());
    writeln!(out, "ok\t{language}\t{confidence}")?;
    for word in transcription.flatten() {
        let text = word.text.split_whitespace().collect::<Vec<_>>().join(" ");
        if !text.is_empty() {
            let from = (word.start * 1000.0).round() as u32;
            let to = (word.end * 1000.0).round() as u32;
            writeln!(out, "{from}\t{to}\t{}\t{text}", u8::from(word.join))?;
        }
    }
    out.flush()?;
    Ok(())
}

fn main() {
    if transcribe().is_err() {
        eprintln!("TinyASR transcription failed");
        std::process::exit(1);
    }
}
