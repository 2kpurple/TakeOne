use hound::{SampleFormat, WavReader, WavSpec, WavWriter};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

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
    pub speaker: Option<String>,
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
        let mut master_samples: Vec<f32> = Vec::new();
        let mut timings = Vec::with_capacity(inputs.len());
        let mut processed_segments: Vec<(String, Option<String>, usize, Vec<f32>)> = Vec::new();

        for (idx, item) in inputs.iter().enumerate() {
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

            let start_frame = master_samples.len();
            let start_ms = ((start_frame as f64 / target_sr as f64) * 1000.0).round() as i32;
            let duration_ms = ((samples.len() as f64 / target_sr as f64) * 1000.0).round() as i32;

            timings.push(MasterSegmentTiming {
                segment_id: item.segment_id.clone(),
                start_ms,
                duration_ms,
                head_trim_ms,
            });
            processed_segments.push((
                item.segment_id.clone(),
                item.speaker.clone(),
                start_frame,
                samples.clone(),
            ));

            master_samples.extend_from_slice(&samples);
            if idx + 1 < inputs.len() && item.pause_after_ms > 0 {
                let pause_frames = ((target_sr as u64 * item.pause_after_ms as u64) / 1000) as usize;
                master_samples.extend(std::iter::repeat_n(0.0f32, pause_frames));
            }
        }

        // Loudness normalization toward target LUFS + gentle peak ceiling (-1 dBFS)
        let mut master_gain = 1.0f32;
        if mastering.enabled && !master_samples.is_empty() {
            let stats = Self::analyze_samples(&master_samples, target_sr);
            if stats.approx_lufs > -60.0 {
                let gain_db = (mastering.target_lufs - stats.approx_lufs).clamp(-12.0, 18.0);
                master_gain = 10.0f64.powf(gain_db / 20.0) as f32;
                let max_after = stats.peak as f32 * master_gain;
                let ceiling = 0.891f32; // -1 dBFS
                if max_after > ceiling && max_after > 0.0 {
                    master_gain *= ceiling / max_after;
                }
                for s in &mut master_samples {
                    *s = (*s * master_gain).clamp(-ceiling, ceiling);
                }
            }
        }

        let master_wav_path = export_dir.join("master.wav");
        Self::write_mono_pcm16(&master_samples, target_sr, &master_wav_path)?;

        let mut stem_paths = Vec::new();
        let total_frames = master_samples.len();
        match stem_mode {
            StemExportMode::None => {}
            StemExportMode::PerSegment => {
                let stems_dir = export_dir.join("stems");
                fs::create_dir_all(&stems_dir)?;
                for (seg_id, _, start_frame, seg_samples) in &processed_segments {
                    let mut track = vec![0.0f32; total_frames];
                    for (i, &s) in seg_samples.iter().enumerate() {
                        if start_frame + i < total_frames {
                            track[start_frame + i] = (s * master_gain).clamp(-0.891, 0.891);
                        }
                    }
                    let path = stems_dir.join(format!("{}.wav", seg_id));
                    Self::write_mono_pcm16(&track, target_sr, &path)?;
                    stem_paths.push(path);
                }
            }
            StemExportMode::PerSpeaker => {
                let stems_dir = export_dir.join("stems");
                fs::create_dir_all(&stems_dir)?;
                let mut by_speaker: BTreeMap<String, Vec<f32>> = BTreeMap::new();
                for (_, speaker, start_frame, seg_samples) in &processed_segments {
                    let key = speaker.clone().unwrap_or_else(|| "default".to_string());
                    let track = by_speaker
                        .entry(key)
                        .or_insert_with(|| vec![0.0f32; total_frames]);
                    for (i, &s) in seg_samples.iter().enumerate() {
                        if start_frame + i < total_frames {
                            track[start_frame + i] = (s * master_gain).clamp(-0.891, 0.891);
                        }
                    }
                }
                for (speaker, track) in by_speaker {
                    let safe = crate::domain::slug_id(&speaker, "speaker");
                    let path = stems_dir.join(format!("speaker-{}.wav", safe));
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
                speaker: Some("主持人".into()),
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
}
