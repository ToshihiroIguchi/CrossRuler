//! Two phases and their labels, estimated in turn. js/core/field.js chooses the starting points.
use crate::blur::{columns, normalise, rows, Shape};
use std::slice::{from_raw_parts, from_raw_parts_mut};

const BINS: usize = 64;
const LIMIT: f64 = 4.0; // strongest evidence one pixel can give (log ratio), so that no spot decides alone
const SWEEPS: usize = 15;

#[link(wasm_import_module = "env")]
extern "C" {
    fn log(x: f64) -> f64;
}

/// Limit a message. Outside the region messages fade towards zero; denormal numbers would slow the loop down many times.
#[inline(always)]
fn clip(x: f32, c: f32) -> f32 {
    let y = if x > c { c } else { x };
    let y = if y < -c { -c } else { y };
    if y.abs() < 1e-9 { 0.0 } else { y }
}

/// Most probable labels on a grid whose rows run along the layers: evidence per node plus a price for every change of
/// label, `across` between rows and `along` between columns. Sequential tree-reweighted message passing; for two
/// labels its bound is tight, so the result does not depend on a starting guess. msg holds the messages from the left,
/// right, top and bottom, one plane each. belief is positive for label 1.
#[no_mangle]
pub unsafe extern "C" fn solve_field(evidence: *const f32, msg: *mut f32, belief: *mut f32, w: usize, h: usize, across: f64, along: f64, sweeps: usize) {
    let (n, across, along) = (w * h, across as f32, along as f32);
    let evidence = from_raw_parts(evidence, n);
    let belief = from_raw_parts_mut(belief, n);
    let (left, rest) = from_raw_parts_mut(msg, 4 * n).split_at_mut(n);
    let (right, rest) = rest.split_at_mut(n);
    let (top, bottom) = rest.split_at_mut(n);
    let (mut sum, mut half) = (vec![0f32; w], vec![0f32; w]);
    // Only the messages along a row depend on each other; everything else is vectorised.
    for _ in 0..sweeps {
        for v in 0..h {
            let o = v * w..v * w + w;
            let (e, l, r, b) = (&evidence[o.clone()], &mut left[o.clone()], &right[o.clone()], &bottom[o.clone()]);
            let t = &top[o.clone()];
            for u in 0..w {
                sum[u] = e[u] + r[u] + t[u] + b[u];
            }
            for u in 0..w {
                half[u] = 0.5 * (sum[u] + l[u]);
                if u + 1 < w {
                    l[u + 1] = clip(half[u] - r[u], along);
                }
            }
            if v + 1 < h {
                let below = &mut top[o.end..o.end + w];
                for u in 0..w {
                    below[u] = clip(half[u] - b[u], across);
                }
            }
        }
        for v in (0..h).rev() {
            let o = v * w..v * w + w;
            let (e, l, r, t) = (&evidence[o.clone()], &left[o.clone()], &mut right[o.clone()], &top[o.clone()]);
            let (b, q) = (&bottom[o.clone()], &mut belief[o.clone()]);
            for u in 0..w {
                sum[u] = e[u] + l[u] + t[u] + b[u];
            }
            for u in (0..w).rev() {
                q[u] = sum[u] + r[u];
                if u > 0 {
                    r[u - 1] = clip(0.5 * q[u] - l[u], along);
                }
            }
            if v > 0 {
                let above = &mut bottom[o.start - w..o.start];
                for u in 0..w {
                    above[u] = clip(0.5 * q[u] - t[u], across);
                }
            }
        }
    }
}

/// Mean of x in both phases.
fn phase_means(x: &[f32], label: &[u8], mask: &[u8]) -> [f64; 2] {
    let (mut sum, mut num) = ([0f64; 2], [0f64; 2]);
    for i in 0..x.len() {
        if mask[i] != 0 {
            let q = (label[i] & 1) as usize;
            sum[q] += x[i] as f64;
            num[q] += 1.0;
        }
    }
    [sum[0] / num[0], sum[1] / num[1]]
}

/// Distance over which pixels carry the same information (grains, pores and blur make neighbours alike).
/// d is working space.
fn correlation_length(x: &[f32], label: &[u8], mask: &[u8], d: &mut [f32], w: usize, h: usize) -> f64 {
    let n = w * h;
    let mean = phase_means(x, label, mask);
    let (mut var, mut count) = (0f64, 0f64);
    for i in 0..n {
        d[i] = 0.0;
        if mask[i] != 0 {
            d[i] = (x[i] as f64 - mean[(label[i] & 1) as usize]) as f32;
            var += d[i] as f64 * d[i] as f64;
            count += 1.0;
        }
    }
    // Residuals that are small beside the contrast of the phases do not matter, however correlated they are.
    let contrast = 0.25 * (mean[1] - mean[0]);
    let var = var / count + contrast * contrast + 1e-9;
    let skip = 2 * (n / 120000) + 3; // a sample of pixel pairs is enough; odd, so it does not lock to a grid
    let length = |step: usize, limit: usize| {
        let mut len = 1f64;
        for lag in 1..limit {
            let (mut sum, mut pairs) = (0f64, 0f64);
            for i in (0..n.saturating_sub(lag * step)).step_by(skip) {
                let j = i + lag * step;
                if step == 1 && i % w + lag >= w {
                    continue;
                }
                if mask[i] != 0 && mask[j] != 0 {
                    sum += d[i] as f64 * d[j] as f64;
                    pairs += 1.0;
                }
            }
            let rho = sum / pairs.max(1.0) / var;
            if rho < 0.1 {
                break;
            }
            len += 2.0 * rho;
        }
        len
    };
    // Misplaced interfaces leave residuals that are long in one direction only; the shorter length is free of them.
    length(1, 40.min(w >> 2)).min(length(w, 40.min(h >> 2)))
}

/// Grey values in equal steps: a faint difference stays faint however little noise the image has.
fn make_bins(img: &[f32], mask: &[u8], bin: &mut [u8]) {
    let n = img.len();
    let mut some: Vec<f32> = (0..n).step_by((n >> 16).max(1)).filter(|&i| mask[i] != 0).map(|i| img[i]).collect();
    if some.is_empty() {
        return;
    }
    some.sort_unstable_by(f32::total_cmp);
    let at = |share: f64| some[(some.len() as f64 * share) as usize] as f64;
    let (lo, hi) = (at(0.005), at(0.995));
    let f = BINS as f64 / (hi - lo + 1e-6);
    for (b, &x) in bin.iter_mut().zip(img) {
        *b = ((x as f64 - lo) * f).min(BINS as f64 - 1.0).max(0.0) as u8;
    }
}

/// Grey-value distribution of both phases.
fn count_bins(bin: &[u8], label: &[u8], mask: &[u8]) -> ([[f64; BINS]; 2], [f64; 2]) {
    let (mut count, mut num) = ([[0f64; BINS]; 2], [0f64; 2]);
    for i in 0..bin.len() {
        if mask[i] != 0 {
            let q = (label[i] & 1) as usize;
            count[q][bin[i] as usize & (BINS - 1)] += 1.0;
            num[q] += 1.0;
        }
    }
    (count, num)
}

/// Log ratio of the two smoothed distributions, per grey value.
unsafe fn evidence_table(count: &[[f64; BINS]; 2], num: &[f64; 2]) -> [f32; BINS] {
    let mut p = [[0f64; BINS]; 2];
    for q in 0..2 {
        for j in 0..BINS as i32 {
            let (mut sum, mut weights) = (0f64, 0f64);
            for d in -2..=2i32 {
                if j + d >= 0 && j + d < BINS as i32 {
                    let g = (3 - d.abs()) as f64;
                    sum += g * count[q][(j + d) as usize];
                    weights += g;
                }
            }
            p[q][j as usize] = (sum / weights + 1e-3 * num[q]) / num[q];
        }
    }
    let mut table = [0f32; BINS];
    for (j, t) in table.iter_mut().enumerate() {
        *t = log(p[1][j] / p[0][j]).min(LIMIT).max(-LIMIT) as f32;
    }
    table
}

/// Estimate distributions, shading and labels in turn, starting from `label`, which is replaced by the result.
/// raw: grey values; norm: the mask blurred like the shading; k: columns per grid node, gw: grid width; msg and belief:
/// see solve_field. out: gain of two distributions over one, price of the interfaces, margin, correlation length,
/// gain per pixel. Returns 0 if one phase vanishes.
#[no_mangle]
pub unsafe extern "C" fn run_field(
    raw: *const f32, mask: *const u8, norm: *const f32, label: *mut u8, msg: *mut f32, belief: *mut f32,
    w: usize, h: usize, k: usize, gw: usize, shading: usize, rounds: usize, across: f64, along: f64, cost: f64,
    r0: usize, r1: usize, r2: usize, weights: *const f32, count: usize, out: *mut f64,
) -> i32 {
    let (n, nodes) = (w * h, gw * h);
    let (raw, mask, label) = (from_raw_parts(raw, n), from_raw_parts(mask, n), from_raw_parts_mut(label, n));
    let shape = Shape::new(r0, r1, r2, weights, count);
    let (mut img, mut bin, mut llr, mut tmp) = (raw.to_vec(), vec![0u8; n], vec![0f32; n], vec![0f32; n]);
    let mut evidence = vec![0f32; nodes];
    // Shading is what remains after the mean of each phase is taken out, so bright layers do not darken their surroundings.
    let unshade = |img: &mut [f32], label: &[u8], tmp: &mut [f32]| {
        if shading == 0 {
            return;
        }
        let mean = phase_means(img, label, mask);
        for i in 0..n {
            tmp[i] = if mask[i] != 0 { (raw[i] as f64 - mean[(label[i] & 1) as usize]) as f32 } else { 0.0 };
        }
        rows(tmp.as_mut_ptr(), w, h, shape);
        columns(tmp.as_mut_ptr(), w, h, shape);
        normalise(tmp.as_mut_ptr(), norm, n);
        for i in 0..n {
            img[i] = raw[i] - tmp[i];
        }
    };
    let both = |label: &[u8]| label.contains(&0) && label.contains(&1);

    unshade(&mut img, label, &mut tmp);
    make_bins(&img, mask, &mut bin);
    let mut len = 1f64;
    for round in 0..rounds {
        let (count, num) = count_bins(&bin, label, mask);
        if num[0] + num[1] == 0.0 || num[0].min(num[1]) < 0.005 * (num[0] + num[1]) {
            return 0;
        }
        let table = evidence_table(&count, &num);
        for i in 0..n {
            llr[i] = if mask[i] != 0 { table[bin[i] as usize & (BINS - 1)] } else { 0.0 };
        }
        len = correlation_length(&llr, label, mask, &mut tmp, w, h);
        for (nodes, row) in evidence.chunks_exact_mut(gw).zip(llr.chunks_exact(w)) {
            for (e, part) in nodes.iter_mut().zip(row.chunks(k)) {
                *e = part.iter().fold(0f32, |s, x| s + x);
            }
        }
        // Evidence counts once per len² pixels and an interface once per len of its length, hence the factor len.
        let c = len * cost;
        solve_field(evidence.as_ptr(), msg, belief, gw, h, across * k as f64 * c, along * c, SWEEPS);
        let mut moved = 0usize;
        for (nodes, row) in from_raw_parts(belief, nodes).chunks_exact(gw).zip(label.chunks_exact_mut(w)) {
            for (b, part) in nodes.iter().zip(row.chunks_mut(k)) {
                let l = (*b > 0.0) as u8;
                for x in part {
                    moved += (*x != l) as usize;
                    *x = l;
                }
            }
        }
        if (moved as f64) < 1e-3 * n as f64 || round == rounds - 1 {
            break;
        }
        if !both(label) {
            return 0;
        }
        unshade(&mut img, label, &mut tmp);
        make_bins(&img, mask, &mut bin);
    }
    if !both(label) {
        return 0;
    }

    // How much better two distributions explain the region than one, minus the price of the interfaces.
    let (count, num) = count_bins(&bin, label, mask);
    let total = num[0] + num[1];
    let mut gain = 0f64;
    for j in 0..BINS {
        for q in 0..2 {
            if count[q][j] != 0.0 {
                gain += count[q][j] * log((count[q][j] / num[q]) / ((count[0][j] + count[1][j]) / total));
            }
        }
    }
    let belief = from_raw_parts(belief, nodes);
    let mut price = 0f64;
    for v in 0..h {
        for u in 0..gw {
            let i = v * gw + u;
            let state = belief[i] > 0.0;
            if u + 1 < gw && state != (belief[i + 1] > 0.0) {
                price += along * len * cost;
            }
            if v + 1 < h && state != (belief[i + gw] > 0.0) {
                price += across * k as f64 * len * cost;
            }
        }
    }
    from_raw_parts_mut(out, 5).copy_from_slice(&[gain, price, 1.0 - price / gain, len, gain / total]);
    1
}
