//! A convolutional network of U shape: `levels` pairs of 3 x 3 convolutions with halving in between, and as many back up,
//! where each pair also sees the planes of the same size from the way down. A 1 x 1 convolution makes the output planes.
//! Planes are stored pixel by pixel, all channels together, with a frame of zeros one pixel wide around them.
use core::arch::wasm32::*;

struct Planes {
    w: usize,
    h: usize,
    c: usize,
    v: Vec<f32>,
}

impl Planes {
    fn new(w: usize, h: usize, c: usize) -> Self {
        Planes { w, h, c, v: vec![0.0; (w + 2) * (h + 2) * c] }
    }
    fn at(&self, x: usize, y: usize) -> usize {
        ((y + 1) * (self.w + 2) + x + 1) * self.c
    }
}

/// Weights are stored in blocks of 8 output channels: 8 offsets, then for each of the 9 neighbours and each input channel 8 weights.
unsafe fn convolve(a: &Planes, weights: &mut *const f32, c: usize) -> Planes {
    let mut out = Planes::new(a.w, a.h, c);
    let (row, zero) = ((a.w + 2) * a.c, f32x4_splat(0.0));
    for y in 0..a.h {
        let from = a.v.as_ptr().add(a.at(0, y) - a.c - row);
        for b in 0..c / 8 {
            let block = weights.add(b * 8 * (1 + 9 * a.c));
            let (o0, o1) = (v128_load(block as *const v128), v128_load(block.add(4) as *const v128));
            let mut to = out.v.as_mut_ptr().add(out.at(0, y) + 8 * b);
            let mut x = 0;
            while x < a.w {
                // Three pixels at a time; the last ones alone.
                let n = if a.w - x >= 3 { 3 } else { 1 };
                let mut s = [o0, o1, o0, o1, o0, o1];
                let mut k = block.add(8);
                for line in 0..3 {
                    let p = from.add(line * row + x * a.c);
                    if n == 3 {
                        let [mut s0, mut s1, mut s2, mut s3, mut s4, mut s5] = s;
                        for i in 0..3 * a.c {
                            let (k0, k1) = (v128_load(k as *const v128), v128_load(k.add(4) as *const v128));
                            let v = v128_load32_splat(p.add(i) as *const u32);
                            s0 = f32x4_add(s0, f32x4_mul(v, k0));
                            s1 = f32x4_add(s1, f32x4_mul(v, k1));
                            let v = v128_load32_splat(p.add(i + a.c) as *const u32);
                            s2 = f32x4_add(s2, f32x4_mul(v, k0));
                            s3 = f32x4_add(s3, f32x4_mul(v, k1));
                            let v = v128_load32_splat(p.add(i + 2 * a.c) as *const u32);
                            s4 = f32x4_add(s4, f32x4_mul(v, k0));
                            s5 = f32x4_add(s5, f32x4_mul(v, k1));
                            k = k.add(8);
                        }
                        s = [s0, s1, s2, s3, s4, s5];
                    } else {
                        for i in 0..3 * a.c {
                            let v = v128_load32_splat(p.add(i) as *const u32);
                            s[0] = f32x4_add(s[0], f32x4_mul(v, v128_load(k as *const v128)));
                            s[1] = f32x4_add(s[1], f32x4_mul(v, v128_load(k.add(4) as *const v128)));
                            k = k.add(8);
                        }
                    }
                }
                for i in 0..n {
                    v128_store(to as *mut v128, f32x4_max(s[2 * i], zero));
                    v128_store(to.add(4) as *mut v128, f32x4_max(s[2 * i + 1], zero));
                    to = to.add(c);
                }
                x += n;
            }
        }
    }
    *weights = weights.add(c * (1 + 9 * a.c));
    out
}

/// The largest value of every 2 x 2 pixels.
fn halve(a: &Planes) -> Planes {
    let mut out = Planes::new(a.w / 2, a.h / 2, a.c);
    for y in 0..out.h {
        for x in 0..out.w {
            let (o, i, j) = (out.at(x, y), a.at(2 * x, 2 * y), a.at(2 * x, 2 * y + 1));
            for c in 0..a.c {
                out.v[o + c] = a.v[i + c].max(a.v[i + a.c + c]).max(a.v[j + c]).max(a.v[j + a.c + c]);
            }
        }
    }
    out
}

/// `a` at twice the size, followed by the channels of b.
fn join(a: &Planes, b: &Planes) -> Planes {
    let mut out = Planes::new(b.w, b.h, a.c + b.c);
    for y in 0..b.h {
        for x in 0..b.w {
            let (o, i, j) = (out.at(x, y), a.at(x / 2, y / 2), b.at(x, y));
            out.v[o..o + a.c].copy_from_slice(&a.v[i..i + a.c]);
            out.v[o + a.c..o + a.c + b.c].copy_from_slice(&b.v[j..j + b.c]);
        }
    }
    out
}

/// `widths` holds the channels of every level, all multiples of 8; w and h are multiples of 2^(levels - 1).
/// Writes `planes` planes of w x h values, one plane after the other.
#[no_mangle]
pub unsafe extern "C" fn network(img: *const f32, w: usize, h: usize, widths: *const u32, levels: usize, mut weights: *const f32, planes: usize, out: *mut f32) {
    let width = |i: usize| *widths.add(i) as usize;
    let mut a = Planes::new(w, h, 1);
    for y in 0..h {
        let i = a.at(0, y);
        core::ptr::copy_nonoverlapping(img.add(y * w), a.v.as_mut_ptr().add(i), w);
    }
    let mut kept: Vec<Planes> = Vec::new();
    for i in 0..levels {
        if i > 0 {
            let half = halve(&a);
            kept.push(a);
            a = half;
        }
        a = convolve(&a, &mut weights, width(i));
        a = convolve(&a, &mut weights, width(i));
    }
    for i in (0..levels - 1).rev() {
        a = join(&a, &kept.pop().unwrap());
        a = convolve(&a, &mut weights, width(i));
        a = convolve(&a, &mut weights, width(i));
    }
    for p in 0..planes {
        let k = weights.add(p * (1 + a.c));
        for y in 0..h {
            for x in 0..w {
                let i = a.at(x, y);
                let mut s = *k;
                for c in 0..a.c {
                    s += a.v[i + c] * *k.add(1 + c);
                }
                *out.add((p * h + y) * w + x) = s;
            }
        }
    }
}
