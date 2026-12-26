//! Separable blur: a short kernel, or three box passes that approximate a Gaussian in constant time per pixel.
use std::slice::{from_raw_parts, from_raw_parts_mut};

const LANES: usize = 8; // lines that are blurred together
type Group = [f64; LANES];

/// Weights of a kernel, or the radii of the box passes if there are no weights.
#[derive(Clone, Copy)]
pub struct Shape<'a> {
    pub radii: [usize; 3],
    pub weights: &'a [f32],
}

impl Shape<'_> {
    pub unsafe fn new<'a>(r0: usize, r1: usize, r2: usize, weights: *const f32, count: usize) -> Shape<'a> {
        Shape { radii: [r0, r1, r2], weights: if count == 0 { &[] } else { from_raw_parts(weights, count) } }
    }
}

fn box_pass(src: &[Group], dst: &mut [Group], r: usize) {
    let (n, inv) = (src.len(), 1.0 / (2 * r + 1) as f64);
    let mut sum = [0f64; LANES];
    for x in &src[..=r.min(n - 1)] {
        for c in 0..LANES {
            sum[c] += x[c];
        }
    }
    for i in 0..n {
        for c in 0..LANES {
            dst[i][c] = sum[c] * inv;
        }
        if i + r + 1 < n {
            for c in 0..LANES {
                sum[c] += src[i + r + 1][c];
            }
        }
        if i >= r {
            for c in 0..LANES {
                sum[c] -= src[i - r][c];
            }
        }
    }
}

/// Samples outside the line count as zero; `normalise` corrects for them.
fn convolve(src: &[Group], dst: &mut [Group], weights: &[f32]) {
    let (n, r) = (src.len(), (weights.len() - 1) / 2);
    for i in 0..n {
        let mut sum = [0f64; LANES];
        for j in i.saturating_sub(r)..=(n - 1).min(i + r) {
            let k = weights[j + r - i] as f64;
            for c in 0..LANES {
                sum[c] += src[j][c] * k;
            }
        }
        dst[i] = sum;
    }
}

/// Blur `count` lines of n samples in place. Samples of a line are `step` apart, neighbouring lines `next`.
unsafe fn blur_lines(img: *mut f32, n: usize, step: usize, count: usize, next: usize, shape: Shape) {
    let (mut a, mut b) = (vec![[0f64; LANES]; n], vec![[0f64; LANES]; n]);
    for first in (0..count).step_by(LANES) {
        let used = LANES.min(count - first);
        for (i, group) in a.iter_mut().enumerate() {
            for (c, x) in group.iter_mut().enumerate().take(used) {
                *x = *img.add(i * step + (first + c) * next) as f64;
            }
        }
        if shape.weights.is_empty() {
            for r in shape.radii {
                box_pass(&a, &mut b, r);
                std::mem::swap(&mut a, &mut b);
            }
        } else {
            convolve(&a, &mut b, shape.weights);
            std::mem::swap(&mut a, &mut b);
        }
        for (i, group) in a.iter().enumerate() {
            for (c, x) in group.iter().enumerate().take(used) {
                *img.add(i * step + (first + c) * next) = *x as f32;
            }
        }
    }
}

pub unsafe fn rows(img: *mut f32, w: usize, h: usize, shape: Shape) {
    blur_lines(img, w, 1, h, w, shape);
}

pub unsafe fn columns(img: *mut f32, w: usize, h: usize, shape: Shape) {
    blur_lines(img, h, w, w, 1, shape);
}

#[no_mangle]
pub unsafe extern "C" fn blur(img: *mut f32, w: usize, h: usize, vertical: usize, r0: usize, r1: usize, r2: usize, weights: *const f32, count: usize) {
    let shape = Shape::new(r0, r1, r2, weights, count);
    if vertical == 0 {
        rows(img, w, h, shape)
    } else {
        columns(img, w, h, shape)
    }
}

/// Divide by the blurred mask, which makes up for pixels that are masked out or beyond the border.
#[no_mangle]
pub unsafe extern "C" fn normalise(img: *mut f32, norm: *const f32, n: usize) {
    for (x, &q) in from_raw_parts_mut(img, n).iter_mut().zip(from_raw_parts(norm, n)) {
        *x = if q as f64 > 1e-4 { (*x as f64 / q as f64) as f32 } else { 0.0 };
    }
}
