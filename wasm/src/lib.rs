//! Heavy loops of the measurement, called from js/core/kernels.js. Images are row-major f32 planes.
//! Sums run in f64 and in a fixed order, so that results do not depend on how a loop is vectorised.
//! Pointers come from `alloc` and hold as many elements as the sizes passed along with them say.
#![allow(clippy::missing_safety_doc, clippy::too_many_arguments)]

mod blur;
mod field;
mod network;
mod tracks;

/// Memory for the caller, aligned to 16 bytes.
#[no_mangle]
pub extern "C" fn alloc(bytes: usize) -> *mut u128 {
    let mut block = Vec::<u128>::with_capacity(bytes / 16 + 1);
    let p = block.as_mut_ptr();
    std::mem::forget(block);
    p
}

#[no_mangle]
pub unsafe extern "C" fn release(p: *mut u128, bytes: usize) {
    drop(Vec::from_raw_parts(p, 0, bytes / 16 + 1));
}

/// Average of a plane over the columns u - half to u + half, skipping masked-out pixels. ok marks rows with enough of them.
#[no_mangle]
pub unsafe extern "C" fn profile(plane: *const f32, mask: *const u8, w: usize, h: usize, u: usize, half: usize, out: *mut f64, ok: *mut u8) {
    let (a, b) = (u.saturating_sub(half), (w - 1).min(u + half));
    for v in 0..h {
        let (mut sum, mut n) = (0f64, 0usize);
        for i in v * w + a..=v * w + b {
            if *mask.add(i) != 0 {
                n += 1;
                sum += *plane.add(i) as f64;
            }
        }
        let enough = 2 * n > b - a + 1;
        *ok.add(v) = enough as u8;
        *out.add(v) = if enough { sum / n as f64 } else { sum };
    }
}
