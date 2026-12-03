use hound::{SampleFormat, WavReader, WavSpec, WavWriter};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use crate::domain::{CoreError, CoreResult, MasteringConfig, StemExportMode};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WavAnalysis {
    pub sample_rate: u32,
    pub frame_count: usize,
    pub duration_ms: i32,
    pub peak: f64,
    pub approx_lufs: f64,
    pub head_silence_ms: i32,
    pub tail_silence_ms: i32,
}

#[derive(Debug, Clone)]
pub struct MasterSegmentInput {
    pub segment_id: String,
    pub speaker: String,
    pub wav_path: PathBuf,
    pub pause_after_ms: i32,
}

#[derive(Debug, Clone)]
pub struct MasterSegmentTiming {
    pub segment_id: String,
    pub start_ms: i32,
    pub duration_ms: i32,
    pub head_trim_ms: i32,
}

#[derive(Debug, Clone)]
pub struct MasterConcatResult {
    pub master_wav_path: PathBuf,
    pub stem_paths: Vec<PathBuf>,
    pub total_duration_ms: i32,
    pub timings: Vec<MasterSegmentTiming>,
}

pub struct AudioProcessor;

impl AudioProcessor {
    pub fn read_mono_f32(path: &Path) -> CoreResult<(Vec<f32>, u32)> {
        let mut reader = WavReader::open(path)
            .map_err(|e| CoreError::Audio(format!("无法读取 WAV {}: {}", path.display(), e)))?;
        let spec = reader.spec();
        let channels = spec.channels.max(1) as usize;

        let interleaved: Vec<f32> = match spec.sample_format {
            SampleFormat::Float => reader
                .samples::<f32>()
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| CoreError::Audio(e.to_string()))?,
            SampleFormat::Int => {
                let max_val = ((1i64 << (spec.bits_per_sample.saturating_sub(1))) - 1).max(1) as f32;
                reader
                    .samples::<i32>()
                    .map(|r| r.map(|s| (s as f32 / max_val).clamp(-1.0, 1.0)))
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(|e| CoreError::Audio(e.to_string()))?
            }
        };

        let mono = if channels == 1 {
            interleaved
        } else {
            interleaved
                .chunks(channels)
                .map(|frame| frame.iter().copied().sum::<f32>() / frame.len() as f32)
                .collect()
        };

        Ok((mono, spec.sample_rate))
    }

    pub fn write_mono_pcm16(samples: &[f32], sample_rate: u32, output_path: &Path) -> CoreResult<()> {
        if let Some(parent) = output_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let tmp_path = output_path.with_extension(format!("tmp-{}.wav", uuid::Uuid::new_v4().simple()));
        let spec = WavSpec {
            channels: 1,
            sample_rate,
            bits_per_sample: 16,
            sample_format: SampleFormat::Int,
        };
        {
            let mut writer = WavWriter::create(&tmp_path, spec)
                .map_err(|e| CoreError::Audio(format!("创建 WAV 失败: {}", e)))?;
            for &s in samples {
                let clamped = s.clamp(-1.0, 1.0);
                let i = (clamped * i16::MAX as f32).round() as i16;
                writer
                    .write_sample(i)
                    .map_err(|e| CoreError::Audio(e.to_string()))?;
            }
            writer
                .finalize()
                .map_err(|e| CoreError::Audio(e.to_string()))?;
        }
        fs::rename(&tmp_path, output_path)?;
        Ok(())
    }

    pub fn resample_linear(samples: &[f32], from_rate: u32, to_rate: u32) -> Vec<f32> {
        if from_rate == to_rate || samples.is_empty() {
            return samples.to_vec();
        }
        let ratio = to_rate as f64 / from_rate as f64;
        let out_len = ((samples.len() as f64 * ratio).round() as usize).max(1);
        let mut out = Vec::with_capacity(out_len);
        let last = samples.len() - 1;
        for i in 0..out_len {
            let src_pos = i as f64 / ratio;
            let idx = (src_pos.floor() as usize).min(last);
            let next = (idx + 1).min(last);
            let frac = (src_pos - idx as f64) as f32;
            out.push(samples[idx] * (1.0 - frac) + samples[next] * frac);
        }
        out
    }

    pub fn analyze_wav(path: &Path) -> CoreResult<WavAnalysis> {
        let (samples, sr) = Self::read_mono_f32(path)?;
        Ok(Self::analyze_samples(&samples, sr))
    }

    pub fn analyze_samples(samples: &[f32], sample_rate: u32) -> WavAnalysis {
        let frame_count = samples.len();
        let sr = sample_rate.max(1) as f64;
        let duration_ms = ((frame_count as f64 / sr) * 1000.0).round() as i32;

        let mut peak = 0.0f64;
        let mut sum_sq = 0.0f64;
        for &s in samples {
            let a = (s as f64).abs();
            if a > peak {
                peak = a;
            }
            sum_sq += a * a;
        }
        let rms = if frame_count > 0 {
            (sum_sq / frame_count as f64).sqrt()
        } else {
            0.0
        };
        let approx_lufs = if rms > 1e-7 {
            20.0 * rms.log10() - 0.691
        } else {
            -70.0
        };

        let silence_thresh = 0.008f32;
        let first_active = samples
            .iter()
            .position(|&s| s.abs() >= silence_thresh)
            .unwrap_or(frame_count);
        let last_active = samples
            .iter()
            .rposition(|&s| s.abs() >= silence_thresh)
            .map(|i| i + 1)
            .unwrap_or(first_active);

        let head_silence_ms = ((first_active as f64 / sr) * 1000.0).round() as i32;
        let tail_silence_ms = (((frame_count.saturating_sub(last_active)) as f64 / sr) * 1000.0).round() as i32;

        WavAnalysis {
            sample_rate,
            frame_count,
            duration_ms,
            peak,
            approx_lufs,
            head_silence_ms,
            tail_silence_ms,
        }
    }

    pub fn extract_waveform_peaks(path: &Path, buckets: usize) -> CoreResult<Vec<f32>> {
        let (samples, _) = Self::read_mono_f32(path)?;
        if samples.is_empty() || buckets == 0 {
            return Ok(vec![0.0; buckets]);
        }
        let chunk_size = (samples.len() as f64 / buckets as f64).max(1.0);
        let mut raw_peaks = Vec::with_capacity(buckets);
        let mut global_max = 0.0f32;
        for b in 0..buckets {
            let start = (b as f64 * chunk_size).floor() as usize;
            let end = (((b + 1) as f64 * chunk_size).ceil() as usize).min(samples.len());
            let mut local_max = 0.0f32;
            for &s in &samples[start.min(samples.len())..end] {
                let a = s.abs();
                if a > local_max {
                    local_max = a;
                }
            }
            if local_max > global_max {
                global_max = local_max;
            }
            raw_peaks.push(local_max);
        }
        if global_max > 1e-5 {
            for p in &mut raw_peaks {
                *p = (*p / global_max).clamp(0.0, 1.0);
            }
        }
        Ok(raw_peaks)
    }

    pub fn master_and_concatenate(
        inputs: &[MasterSegmentInput],
        export_dir: &Path,
        mastering: &MasteringConfig,
        stem_mode: StemExportMode,
    ) -> CoreResult<MasterConcatResult> {
        if inputs.is_empty() {
            return Err(CoreError::EmptyExportSegments);
        }

        fs::create_dir_all(export_dir)?;
        let target_sr = 24_000u32;
        let mut prepared: Vec<(String, String, Vec<f32>, i32, i32)> =
            Vec::with_capacity(inputs.len());

        for item in inputs {
            let (raw_samples, sr) = Self::read_mono_f32(&item.wav_path)?;
            let mut samples = Self::resample_linear(&raw_samples, sr, target_sr);

            let mut head_trim_ms = 0i32;
            if mastering.enabled && mastering.trim_silence && !samples.is_empty() {
                let thresh = 0.008f32;
                let keep_pad = (target_sr as usize * 35) / 1000;
                if let Some(first) = samples.iter().position(|&s| s.abs() >= thresh) {
                    let trim_start = first.saturating_sub(keep_pad);
                    let last = samples
                        .iter()
                        .rposition(|&s| s.abs() >= thresh)
                        .map(|i| (i + 1 + keep_pad).min(samples.len()))
                        .unwrap_or(samples.len());
                    if last > trim_start {
                        head_trim_ms = ((trim_start as f64 / target_sr as f64) * 1000.0).round() as i32;
                        samples = samples[trim_start..last].to_vec();
                    }
                }
            }

            if mastering.enabled && mastering.fade_ms > 0 && !samples.is_empty() {
                let fade_frames = ((target_sr as i64 * mastering.fade_ms as i64) / 1000) as usize;
                let fade_n = fade_frames.min(samples.len() / 2);
                for i in 0..fade_n {
                    let gain = 0.5 * (1.0 - (std::f32::consts::PI * i as f32 / fade_n as f32).cos());
                    samples[i] *= gain;
                    let tail_idx = samples.len() - 1 - i;
                    samples[tail_idx] *= gain;
                }
            }

            prepared.push((
                item.segment_id.clone(),
                item.speaker.clone(),
                samples,
                item.pause_after_ms,
                head_trim_ms,
            ));
        }

        if mastering.enabled {
            let mut speaker_energy: BTreeMap<String, (f64, usize)> = BTreeMap::new();
            for (_, speaker, samples, _, _) in &prepared {
                if samples.is_empty() {
                    continue;
                }
                let entry = speaker_energy.entry(speaker.clone()).or_insert((0.0, 0));
                for &s in samples {
                    let v = s as f64;
                    entry.0 += v * v;
                }
                entry.1 += samples.len();
            }

            let mut speaker_gains: BTreeMap<String, f32> = BTreeMap::new();
            for (speaker, (sum_sq, count)) in speaker_energy {
                let rms = if count > 0 {
                    (sum_sq / count as f64).sqrt()
                } else {
                    0.0
                };
                let gain = if rms > 1e-7 {
                    let approx_lufs = 20.0 * rms.log10() - 0.691;
                    if approx_lufs > -60.0 {
                        let gain_db = mastering.target_lufs - approx_lufs;
                        10.0f64.powf(gain_db / 20.0).clamp(0.25, 4.0) as f32
                    } else {
                        1.0
                    }
                } else {
                    1.0
                };
                speaker_gains.insert(speaker, gain);
            }

            for (_, speaker, samples, _, _) in &mut prepared {
                let gain = speaker_gains.get(speaker).copied().unwrap_or(1.0);
                if (gain - 1.0).abs() > 1e-5 {
                    for s in samples.iter_mut() {
                        *s *= gain;
                    }
                }
            }
        }

        let mut master_samples: Vec<f32> = Vec::new();
        let mut timings = Vec::with_capacity(prepared.len());
        let mut processed_segments: Vec<(String, String, usize, Vec<f32>)> =
            Vec::with_capacity(prepared.len());
        let segment_count = prepared.len();

        for (idx, (segment_id, speaker, samples, pause_after_ms, head_trim_ms)) in
            prepared.into_iter().enumerate()
        {
            let start_frame = master_samples.len();
            let start_ms = ((start_frame as f64 / target_sr as f64) * 1000.0).round() as i32;
            let duration_ms = ((samples.len() as f64 / target_sr as f64) * 1000.0).round() as i32;

            timings.push(MasterSegmentTiming {
                segment_id: segment_id.clone(),
                start_ms,
                duration_ms,
                head_trim_ms,
            });
            master_samples.extend_from_slice(&samples);
            processed_segments.push((segment_id, speaker, start_frame, samples));

            if idx + 1 < segment_count && pause_after_ms > 0 {
                let pause_frames = ((target_sr as u64 * pause_after_ms as u64) / 1000) as usize;
                master_samples.extend(std::iter::repeat_n(0.0f32, pause_frames));
            }
        }

        let ceiling = 0.891f32;
        let mut ceiling_gain = 1.0f32;
        if mastering.enabled && !master_samples.is_empty() {
            let global_peak = master_samples
                .iter()
                .fold(0.0f32, |acc, &s| acc.max(s.abs()));
            if global_peak > ceiling && global_peak > 0.0 {
                ceiling_gain = ceiling / global_peak;
            }
            for s in &mut master_samples {
                *s = (*s * ceiling_gain).clamp(-ceiling, ceiling);
            }
        }

        let master_wav_path = export_dir.join("master.wav");
        Self::write_mono_pcm16(&master_samples, target_sr, &master_wav_path)?;

        let mut stem_paths = Vec::new();
        let total_frames = master_samples.len();
        let clamp_stem = |sample: f32| {
            if mastering.enabled {
                (sample * ceiling_gain).clamp(-ceiling, ceiling)
            } else {
                sample.clamp(-1.0, 1.0)
            }
        };
        match stem_mode {
            StemExportMode::None => {}
            StemExportMode::PerSegment => {
                let stems_dir = export_dir.join("stems");
                Self::clear_wav_files(&stems_dir)?;
                fs::create_dir_all(&stems_dir)?;
                for (seg_id, _, start_frame, seg_samples) in &processed_segments {
                    let mut track = vec![0.0f32; total_frames];
                    for (i, &s) in seg_samples.iter().enumerate() {
                        if start_frame + i < total_frames {
                            track[start_frame + i] = clamp_stem(s);
                        }
                    }
                    let path = stems_dir.join(format!("{}.wav", seg_id));
                    Self::write_mono_pcm16(&track, target_sr, &path)?;
                    stem_paths.push(path);
                }
            }
            StemExportMode::PerSpeaker => {
                let stems_dir = export_dir.join("stems");
                Self::clear_wav_files(&stems_dir)?;
                fs::create_dir_all(&stems_dir)?;
                let mut by_speaker: BTreeMap<String, Vec<f32>> = BTreeMap::new();
                for (_, speaker, start_frame, seg_samples) in &processed_segments {
                    let track = by_speaker
                        .entry(speaker.clone())
                        .or_insert_with(|| vec![0.0f32; total_frames]);
                    for (i, &s) in seg_samples.iter().enumerate() {
                        if start_frame + i < total_frames {
                            track[start_frame + i] = clamp_stem(s);
                        }
                    }
                }
                let mut used_slugs = HashSet::new();
                for (speaker, track) in by_speaker {
                    let base = crate::domain::slug_id(&speaker, "speaker");
                    let mut candidate = base.clone();
                    let mut suffix = 2usize;
                    while !used_slugs.insert(candidate.clone()) {
                        candidate = format!("{}-{}", base, suffix);
                        suffix += 1;
                    }
                    let path = stems_dir.join(format!("speaker-{}.wav", candidate));
                    Self::write_mono_pcm16(&track, target_sr, &path)?;
                    stem_paths.push(path);
                }
            }
        }

        let total_duration_ms = ((total_frames as f64 / target_sr as f64) * 1000.0).round() as i32;
        Ok(MasterConcatResult {
            master_wav_path,
            stem_paths,
            total_duration_ms,
            timings,
        })
    }

    fn clear_wav_files(dir: &Path) -> CoreResult<()> {
        if !dir.exists() {
            return Ok(());
        }
        for entry in fs::read_dir(dir)?.flatten() {
            let path = entry.path();
            if path
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.eq_ignore_ascii_case("wav"))
                .unwrap_or(false)
            {
                let _ = fs::remove_file(path);
            }
        }
        Ok(())
    }

    /// Pitch-preserving time-stretch (`加速不变调` / `减速不变调`) to simulate speaking rate
    /// on TTS models like Qwen3-TTS that do not natively support a `speed` request parameter.
    /// Uses `ffmpeg`'s WSOLA `atempo` filter when available, and falls back to pure-Rust WSOLA.
    pub fn time_stretch_pitch_preserving(
        input_wav: &Path,
        output_wav: &Path,
        speed: f64,
    ) -> CoreResult<PathBuf> {
        let clamped = speed.clamp(0.5, 2.0);
        if (clamped - 1.0).abs() <= 0.01 {
            if input_wav != output_wav {
                if let Some(parent) = output_wav.parent() {
                    fs::create_dir_all(parent)?;
                }
                fs::copy(input_wav, output_wav)?;
            }
            return Ok(output_wav.to_path_buf());
        }

        if let Some(parent) = output_wav.parent() {
            fs::create_dir_all(parent)?;
        }

        let tmp_wav = output_wav.with_extension(format!("tmp-{}.wav", uuid::Uuid::new_v4().simple()));
        if Self::try_ffmpeg_atempo(input_wav, &tmp_wav, clamped) {
            fs::rename(&tmp_wav, output_wav)?;
            return Ok(output_wav.to_path_buf());
        }
        let _ = fs::remove_file(&tmp_wav);

        // Pure-Rust WSOLA fallback (works identically on macOS and Windows with zero external binaries)
        let (samples, sr) = Self::read_mono_f32(input_wav)?;
        let stretched = Self::wsola_time_stretch(&samples, sr, clamped);
        Self::write_mono_pcm16(&stretched, sr, output_wav)?;
        Ok(output_wav.to_path_buf())
    }

    fn try_ffmpeg_atempo(input_wav: &Path, output_wav: &Path, speed: f64) -> bool {
        let candidates = [
            "/opt/homebrew/bin/ffmpeg",
            "/usr/local/bin/ffmpeg",
            "ffmpeg",
        ];
        let filter = format!("atempo={:.4}", speed);
        for bin in candidates {
            let status = Command::new(bin)
                .args(["-y", "-i"])
                .arg(input_wav)
                .args(["-filter:a", &filter, "-ac", "1", "-ar", "24000", "-c:a", "pcm_s16le"])
                .arg(output_wav)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
            if let Ok(st) = status {
                if st.success() && output_wav.exists() {
                    return true;
                }
            }
        }
        false
    }

    /// Waveform Similarity Overlap-Add (WSOLA) pitch-preserving time-stretch.
    pub fn wsola_time_stretch(samples: &[f32], sample_rate: u32, speed: f64) -> Vec<f32> {
        let clamped = speed.clamp(0.5, 2.0);
        if samples.is_empty() || (clamped - 1.0).abs() <= 0.01 {
            return samples.to_vec();
        }
        let win_len = ((sample_rate as f64 * 0.032).round() as usize).max(128) & !1;
        let half = win_len / 2;
        if samples.len() <= win_len * 2 {
            return samples.to_vec();
        }
        let search = ((sample_rate as f64 * 0.012).round() as usize).max(32);

        // Hann window
        let window: Vec<f32> = (0..win_len)
            .map(|i| 0.5 * (1.0 - (2.0 * std::f32::consts::PI * i as f32 / win_len as f32).cos()))
            .collect();

        let out_len = ((samples.len() as f64 / clamped).round() as usize).max(win_len);
        let mut out = vec![0.0f32; out_len + win_len];
        let mut norm = vec![0.0f32; out_len + win_len];

        let mut in_pos: f64 = 0.0;
        let mut out_pos: usize = 0;
        let mut prev_nat_end: usize = half;

        while out_pos < out_len && (in_pos as usize) + win_len <= samples.len() {
            let nominal = in_pos.round() as usize;
            let best_offset = if out_pos == 0 {
                nominal
            } else {
                let lo = nominal.saturating_sub(search);
                let hi = (nominal + search).min(samples.len().saturating_sub(win_len));
                let ref_start = prev_nat_end.min(samples.len().saturating_sub(half));
                let mut best_pos = nominal.min(hi);
                let mut best_corr = f32::NEG_INFINITY;
                for cand in lo..=hi {
                    let mut dot = 0.0f32;
                    for j in (0..half).step_by(2) {
                        dot += samples[ref_start + j] * samples[cand + j];
                    }
                    if dot > best_corr {
                        best_corr = dot;
                        best_pos = cand;
                    }
                }
                best_pos
            };

            for j in 0..win_len {
                let w = window[j];
                out[out_pos + j] += samples[best_offset + j] * w;
                norm[out_pos + j] += w;
            }
            prev_nat_end = best_offset + half;
            out_pos += half;
            in_pos += half as f64 * clamped;
        }

        out.truncate(out_len);
        norm.truncate(out_len);
        for (y, n) in out.iter_mut().zip(norm.iter()) {
            if *n > 1e-4 {
                *y = (*y / *n).clamp(-1.0, 1.0);
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn wav_roundtrip_waveform_and_master_trimming() {
        let dir = tempdir().unwrap();
        let sr = 24_000u32;
        // 300ms silence + 500ms 440Hz tone + 300ms silence
        let mut samples = vec![0.0f32; (sr as usize * 3) / 10];
        for i in 0..(sr as usize / 2) {
            samples.push(0.25 * (2.0 * std::f32::consts::PI * 440.0 * i as f32 / sr as f32).sin());
        }
        samples.extend(std::iter::repeat_n(0.0f32, (sr as usize * 3) / 10));

        let wav_path = dir.path().join("seg1.wav");
        AudioProcessor::write_mono_pcm16(&samples, sr, &wav_path).unwrap();

        let stats = AudioProcessor::analyze_wav(&wav_path).unwrap();
        assert!(stats.duration_ms >= 1090 && stats.duration_ms <= 1110);
        assert!(stats.head_silence_ms >= 290);
        assert!(stats.tail_silence_ms >= 290);

        let peaks = AudioProcessor::extract_waveform_peaks(&wav_path, 32).unwrap();
        assert_eq!(peaks.len(), 32);
        assert!(peaks[16] > 0.8);
        assert!(peaks[0] < 0.05);

        let export_dir = dir.path().join("export");
        let res = AudioProcessor::master_and_concatenate(
            &[MasterSegmentInput {
                segment_id: "seg-001".into(),
                speaker: "主持人".into(),
                wav_path,
                pause_after_ms: 0,
            }],
            &export_dir,
            &MasteringConfig::default(),
            StemExportMode::PerSpeaker,
        )
        .unwrap();

        assert!(res.master_wav_path.exists());
        assert_eq!(res.stem_paths.len(), 1);
        assert!(res.timings[0].head_trim_ms >= 240);
        assert!(res.total_duration_ms < 700);
    }

    #[test]
    fn time_stretch_preserves_pitch_and_scales_duration() {
        let dir = tempdir().unwrap();
        let sr = 24_000u32;
        // 1.0s pure 300Hz sine tone
        let samples: Vec<f32> = (0..sr as usize)
            .map(|i| 0.4 * (2.0 * std::f32::consts::PI * 300.0 * i as f32 / sr as f32).sin())
            .collect();

        // Test pure-Rust WSOLA directly
        let wsola_fast = AudioProcessor::wsola_time_stretch(&samples, sr, 1.25);
        let dur_ratio = wsola_fast.len() as f64 / samples.len() as f64;
        assert!((dur_ratio - 0.8).abs() < 0.05);

        // Estimate fundamental frequency via zero-crossing rate on middle 400ms
        let mid = &wsola_fast[(wsola_fast.len() / 4)..(wsola_fast.len() * 3 / 4)];
        let crossings = mid
            .windows(2)
            .filter(|w| w[0] <= 0.0 && w[1] > 0.0)
            .count();
        let est_hz = crossings as f64 / (mid.len() as f64 / sr as f64);
        assert!((est_hz - 300.0).abs() < 15.0, "expected ~300Hz, got {:.1}Hz", est_hz);

        // Test file-level API (uses ffmpeg atempo if installed, else WSOLA)
        let in_wav = dir.path().join("in.wav");
        let out_wav = dir.path().join("out-125.wav");
        AudioProcessor::write_mono_pcm16(&samples, sr, &in_wav).unwrap();
        AudioProcessor::time_stretch_pitch_preserving(&in_wav, &out_wav, 1.25).unwrap();
        let stats = AudioProcessor::analyze_wav(&out_wav).unwrap();
        assert!(stats.duration_ms >= 750 && stats.duration_ms <= 850);
    }

    #[test]
    fn per_speaker_loudness_leveling_stale_stem_cleanup_and_slug_dedup() {
        let dir = tempdir().unwrap();
        let sr = 24_000u32;
        let frames = sr as usize / 2;

        let make_tone = |amp: f32, hz: f32| -> Vec<f32> {
            (0..frames)
                .map(|i| amp * (2.0 * std::f32::consts::PI * hz * i as f32 / sr as f32).sin())
                .collect()
        };

        let quiet_wav = dir.path().join("quiet.wav");
        let loud_wav = dir.path().join("loud.wav");
        AudioProcessor::write_mono_pcm16(&make_tone(0.08, 300.0), sr, &quiet_wav).unwrap();
        AudioProcessor::write_mono_pcm16(&make_tone(0.55, 440.0), sr, &loud_wav).unwrap();

        let export_dir = dir.path().join("export");
        let stems_dir = export_dir.join("stems");
        fs::create_dir_all(&stems_dir).unwrap();
        let stale_stem = stems_dir.join("speaker-stale.wav");
        AudioProcessor::write_mono_pcm16(&make_tone(0.1, 200.0), sr, &stale_stem).unwrap();
        assert!(stale_stem.exists());

        let res = AudioProcessor::master_and_concatenate(
            &[
                MasterSegmentInput {
                    segment_id: "seg-001".into(),
                    speaker: "A/B".into(),
                    wav_path: quiet_wav,
                    pause_after_ms: 100,
                },
                MasterSegmentInput {
                    segment_id: "seg-002".into(),
                    speaker: "A_B".into(),
                    wav_path: loud_wav,
                    pause_after_ms: 0,
                },
            ],
            &export_dir,
            &MasteringConfig::default(),
            StemExportMode::PerSpeaker,
        )
        .unwrap();

        assert!(!stale_stem.exists());
        assert_eq!(res.stem_paths.len(), 2);
        let mut names: Vec<String> = res
            .stem_paths
            .iter()
            .map(|p| p.file_name().unwrap().to_string_lossy().into_owned())
            .collect();
        names.sort();
        assert_eq!(names, vec!["speaker-a-b-2.wav", "speaker-a-b.wav"]);

        let (master_samples, _) = AudioProcessor::read_mono_f32(&res.master_wav_path).unwrap();
        let peak = master_samples
            .iter()
            .fold(0.0f32, |acc, &s| acc.max(s.abs()));
        assert!(peak <= 0.895, "peak exceeded -1 dBFS ceiling: {}", peak);

        let s0_start = (res.timings[0].start_ms as usize * sr as usize) / 1000;
        let s0_len = (res.timings[0].duration_ms as usize * sr as usize) / 1000;
        let s1_start = (res.timings[1].start_ms as usize * sr as usize) / 1000;
        let s1_len = (res.timings[1].duration_ms as usize * sr as usize) / 1000;
        let lufs0 = AudioProcessor::analyze_samples(
            &master_samples[s0_start..(s0_start + s0_len).min(master_samples.len())],
            sr,
        )
        .approx_lufs;
        let lufs1 = AudioProcessor::analyze_samples(
            &master_samples[s1_start..(s1_start + s1_len).min(master_samples.len())],
            sr,
        )
        .approx_lufs;
        assert!(
            (lufs0 - lufs1).abs() < 1.5,
            "expected per-speaker loudness leveled, got {:.2} vs {:.2} LUFS",
            lufs0,
            lufs1
        );
    }
}
