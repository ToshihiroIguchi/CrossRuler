//! Which pieces of a layer belong together.
use std::slice::{from_raw_parts, from_raw_parts_mut};

#[derive(Clone, Copy)]
struct Sample {
    line: i32,
    start: f64,
    end: f64,
}

impl Sample {
    fn mid(&self) -> f64 {
        (self.start + self.end) / 2.0
    }
}

struct Track {
    phase: i32,
    samples: Vec<Sample>,
    /// Number of samples up to and including each line. Fragmented labels give thousands of tracks that are compared
    /// in pairs, so samples are looked up by line.
    up_to: Vec<u16>,
}

fn index(samples: &[Sample], lines: usize) -> Vec<u16> {
    let mut up_to = vec![0u16; lines];
    for s in samples {
        up_to[s.line as usize] += 1;
    }
    for i in 1..lines {
        up_to[i] += up_to[i - 1];
    }
    up_to
}

fn median(mut x: Vec<f64>) -> f64 {
    x.sort_by(f64::total_cmp);
    let m = x.len() / 2;
    if x.len() % 2 == 1 { x[m] } else { (x[m - 1] + x[m]) / 2.0 }
}

/// Sample closest to a line.
fn near(t: &Track, line: i32) -> &Sample {
    let k = t.up_to[line as usize] as usize;
    if k == 0 {
        return &t.samples[0];
    }
    let p = &t.samples[k - 1];
    match t.samples.get(k) {
        Some(q) if line - p.line > q.line - line => q,
        _ => p,
    }
}

/// Shift of the stack between two lines, from the closest layer that was followed without wide gaps from one to the other.
fn shift(tracks: &[Track], from: &Sample, to: &Sample) -> Option<f64> {
    let (a, b) = (from.line.min(to.line), from.line.max(to.line));
    let mut best: Option<(f64, f64)> = None;
    for t in tracks {
        if t.samples[0].line > a || t.samples[t.samples.len() - 1].line < b {
            continue;
        }
        let before = if a > 0 { t.up_to[a as usize - 1] } else { 0 };
        if ((t.up_to[b as usize] - before) as f64) < 0.8 * (b - a + 1) as f64 {
            continue;
        }
        let p = near(t, from.line).mid();
        let d = (p - from.mid()).abs();
        if best.map_or(true, |(least, _)| d < least) {
            best = Some((d, near(t, to.line).mid() - p));
        }
    }
    best.map(|(_, by)| by)
}

/// Start and end near sample i. The median of a few samples is not thrown off by one rough spot.
fn end(samples: &[Sample], i: usize) -> (f64, f64) {
    let part = &samples[i.saturating_sub(4)..(i + 5).min(samples.len())];
    (median(part.iter().map(|s| s.start).collect()), median(part.iter().map(|s| s.end).collect()))
}

/// Gap between two tracks in lines, if they share no line and have the same depth where they face each other.
fn facing(tracks: &[Track], a: usize, b: usize, max_gap: i32) -> Option<i32> {
    let (p, q) = (&tracks[a].samples, &tracks[b].samples);
    // Closest pair p[i], q[j]; the first one in p, then in q, if several are equally close.
    let (mut d, mut i, mut j) = (i32::MAX, 0, 0);
    for (k, s) in q.iter().enumerate() {
        let after = tracks[a].up_to[s.line as usize] as usize;
        if after > 0 && p[after - 1].line == s.line {
            return None;
        }
        for m in after.saturating_sub(1)..=after.min(p.len() - 1) {
            let e = (p[m].line - s.line).abs();
            if e < d || (e == d && m < i) {
                (d, i, j) = (e, m, k);
            }
        }
    }
    let (mut x, y) = (end(p, i), end(q, j));
    if d > max_gap {
        let by = shift(tracks, &p[i], &q[j])?;
        x = (x.0 + by, x.1 + by);
    }
    let overlap = x.1.min(y.1) - x.0.max(y.0);
    (overlap > 0.5 * (x.1 - x.0).min(y.1 - y.0)).then_some(d)
}

/// Join pieces of layers; js/core/measure.js states the rules. meta: phase and number of samples of each track;
/// samples: line, start and end of each sample. host[t] is the track that takes in track t, or -1.
#[no_mangle]
pub unsafe extern "C" fn join_tracks(meta: *const i32, samples: *const f64, count: usize, lines: usize, max_gap: i32, host: *mut i32) {
    let meta = from_raw_parts(meta, 2 * count);
    let host = from_raw_parts_mut(host, count);
    let total: usize = meta.chunks_exact(2).map(|m| m[1] as usize).sum();
    let mut rest = from_raw_parts(samples, 3 * total);
    let mut tracks = Vec::with_capacity(count);
    for m in meta.chunks_exact(2) {
        let (own, after) = rest.split_at(3 * m[1] as usize);
        rest = after;
        let samples: Vec<Sample> = own.chunks_exact(3).map(|s| Sample { line: s[0] as i32, start: s[1], end: s[2] }).collect();
        tracks.push(Track { phase: m[0], up_to: index(&samples, lines), samples });
    }
    let mut order: Vec<usize> = (0..count).collect();
    order.sort_by_key(|&t| std::cmp::Reverse(tracks[t].samples.len()));
    let mut done: Vec<usize> = Vec::new();
    for t in order {
        let mut best: Option<(i32, usize)> = None;
        for &d in &done {
            if tracks[d].phase != tracks[t].phase {
                continue;
            }
            if let Some(gap) = facing(&tracks, d, t, max_gap) {
                if best.map_or(true, |(least, _)| gap < least) {
                    best = Some((gap, d));
                }
            }
        }
        if let Some((_, d)) = best {
            let more = tracks[t].samples.clone();
            let into = &mut tracks[d];
            into.samples.extend(more);
            into.samples.sort_by_key(|s| s.line);
            into.up_to = index(&into.samples, lines);
            host[t] = d as i32;
        } else {
            host[t] = -1;
            done.push(t);
        }
    }
}
