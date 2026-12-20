use i_overlay::core::fill_rule::FillRule;
use i_overlay::core::overlay::ContourDirection;
use i_overlay::core::overlay_rule::OverlayRule;
use i_overlay::float::overlay::{FloatOverlay, OverlayOptions};
use napi::bindgen_prelude::Float64Array;
use napi_derive::napi;

const EPS_SQ: f64 = 1e-18;
const AREA_EPS: f64 = 1e-12;
const CONVEX_EPS: f64 = 1e-9;

#[napi(object)]
pub struct NfpShape {
    pub outer: Vec<f64>,
    pub holes: Vec<Vec<f64>>,
}

#[inline]
fn flat_to_points(flat: &[f64]) -> Vec<[f64; 2]> {
    let n = flat.len() / 2;
    let mut pts = Vec::with_capacity(n);
    for i in 0..n {
        let x = flat[i * 2];
        let y = flat[i * 2 + 1];
        if x.is_finite() && y.is_finite() {
            pts.push([x, y]);
        }
    }
    clean_ring(pts)
}

#[inline]
fn points_to_flat(pts: &[[f64; 2]], dx: f64, dy: f64) -> Vec<f64> {
    let mut out = Vec::with_capacity(pts.len() * 2);
    for p in pts {
        out.push(p[0] + dx);
        out.push(p[1] + dy);
    }
    out
}

#[inline]
fn clean_ring(mut pts: Vec<[f64; 2]>) -> Vec<[f64; 2]> {
    if pts.len() < 2 {
        return pts;
    }
    let mut cleaned: Vec<[f64; 2]> = Vec::with_capacity(pts.len());
    for p in pts.drain(..) {
        if let Some(last) = cleaned.last() {
            let dx = p[0] - last[0];
            let dy = p[1] - last[1];
            if dx * dx + dy * dy <= EPS_SQ {
                continue;
            }
        }
        cleaned.push(p);
    }
    while cleaned.len() >= 2 {
        let first = cleaned[0];
        let last = cleaned[cleaned.len() - 1];
        let dx = first[0] - last[0];
        let dy = first[1] - last[1];
        if dx * dx + dy * dy <= EPS_SQ {
            cleaned.pop();
        } else {
            break;
        }
    }
    cleaned
}

#[inline]
fn signed_area(pts: &[[f64; 2]]) -> f64 {
    let n = pts.len();
    if n < 3 {
        return 0.0;
    }
    let mut area = 0.0;
    let mut j = n - 1;
    for i in 0..n {
        area += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
        j = i;
    }
    0.5 * area
}

#[inline]
fn ensure_ccw(mut pts: Vec<[f64; 2]>) -> Vec<[f64; 2]> {
    if signed_area(&pts) < 0.0 {
        pts.reverse();
    }
    pts
}

#[inline]
fn ensure_cw(mut pts: Vec<[f64; 2]>) -> Vec<[f64; 2]> {
    if signed_area(&pts) > 0.0 {
        pts.reverse();
    }
    pts
}

#[inline]
fn cross(o: [f64; 2], a: [f64; 2], b: [f64; 2]) -> f64 {
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
}

#[inline]
fn cross_vec(a: [f64; 2], b: [f64; 2]) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}

fn is_strictly_convex_ccw(pts: &[[f64; 2]]) -> bool {
    let n = pts.len();
    if n < 3 {
        return false;
    }
    let area = signed_area(pts);
    if area <= AREA_EPS {
        return false;
    }
    let mut total_angle = 0.0;
    let mut min_x = pts[0][0];
    let mut max_x = pts[0][0];
    let mut min_y = pts[0][1];
    let mut max_y = pts[0][1];
    for p in pts {
        if p[0] < min_x { min_x = p[0]; }
        if p[0] > max_x { max_x = p[0]; }
        if p[1] < min_y { min_y = p[1]; }
        if p[1] > max_y { max_y = p[1]; }
    }
    let scale = (max_x - min_x).max(max_y - min_y).max(1.0);
    let tol = CONVEX_EPS * scale * scale;

    for i in 0..n {
        let p0 = pts[i];
        let p1 = pts[(i + 1) % n];
        let p2 = pts[(i + 2) % n];
        let e1 = [p1[0] - p0[0], p1[1] - p0[1]];
        let e2 = [p2[0] - p1[0], p2[1] - p1[1]];
        let c = cross_vec(e1, e2);
        if c < -tol {
            return false;
        }
        let d = e1[0] * e2[0] + e1[1] * e2[1];
        total_angle += c.atan2(d);
    }
    // Single revolution CCW polygon has turning angle == 2*PI (prevents self-intersecting stars).
    (total_angle - std::f64::consts::TAU).abs() < 1e-3
}

fn rotate_to_lowest(pts: &[[f64; 2]]) -> Vec<[f64; 2]> {
    let mut idx = 0;
    for i in 1..pts.len() {
        if pts[i][1] < pts[idx][1] || (pts[i][1] == pts[idx][1] && pts[i][0] < pts[idx][0]) {
            idx = i;
        }
    }
    let mut out = Vec::with_capacity(pts.len());
    for i in 0..pts.len() {
        out.push(pts[(idx + i) % pts.len()]);
    }
    out
}

fn minkowski_sum_convex(a_ccw: &[[f64; 2]], b_ccw: &[[f64; 2]]) -> Vec<[f64; 2]> {
    let a = rotate_to_lowest(a_ccw);
    let b = rotate_to_lowest(b_ccw);
    let na = a.len();
    let nb = b.len();

    let mut i = 0usize;
    let mut j = 0usize;
    let mut out = Vec::with_capacity(na + nb);

    while i < na || j < nb {
        let pa = a[i % na];
        let pb = b[j % nb];
        let pt = [pa[0] + pb[0], pa[1] + pb[1]];

        // Collapse collinear consecutive vertices on the fly
        while out.len() >= 2 {
            let l = out.len();
            let c = cross(out[l - 2], out[l - 1], pt);
            let e1x = out[l - 1][0] - out[l - 2][0];
            let e1y = out[l - 1][1] - out[l - 2][1];
            let e2x = pt[0] - out[l - 1][0];
            let e2y = pt[1] - out[l - 1][1];
            let len1 = (e1x * e1x + e1y * e1y).sqrt();
            let len2 = (e2x * e2x + e2y * e2y).sqrt();
            if c.abs() <= 1e-11 * len1 * len2.max(1.0) && (e1x * e2x + e1y * e2y) >= 0.0 {
                out.pop();
            } else {
                break;
            }
        }
        out.push(pt);

        if i == na {
            j += 1;
        } else if j == nb {
            i += 1;
        } else {
            let ea = [a[(i + 1) % na][0] - pa[0], a[(i + 1) % na][1] - pa[1]];
            let eb = [b[(j + 1) % nb][0] - pb[0], b[(j + 1) % nb][1] - pb[1]];
            let c = cross_vec(ea, eb);
            if c > 1e-12 {
                i += 1;
            } else if c < -1e-12 {
                j += 1;
            } else {
                i += 1;
                j += 1;
            }
        }
    }

    // Final collinearity cleanup around wrap vertex
    let mut cleaned = clean_ring(out);
    while cleaned.len() >= 3 {
        let l = cleaned.len();
        let prev = cleaned[l - 1];
        let curr = cleaned[0];
        let next = cleaned[1];
        let c = cross(prev, curr, next);
        let e1x = curr[0] - prev[0];
        let e1y = curr[1] - prev[1];
        let e2x = next[0] - curr[0];
        let e2y = next[1] - curr[1];
        let len1 = (e1x * e1x + e1y * e1y).sqrt();
        let len2 = (e2x * e2x + e2y * e2y).sqrt();
        if c.abs() <= 1e-11 * len1 * len2.max(1.0) && (e1x * e2x + e1y * e2y) >= 0.0 {
            cleaned.remove(0);
        } else {
            break;
        }
    }
    cleaned
}

fn default_overlay_options() -> OverlayOptions<f64, i32> {
    let mut opts = OverlayOptions::<f64, i32>::default();
    opts.output_direction = ContourDirection::CounterClockwise;
    opts.preserve_input_collinear = false;
    opts.preserve_output_collinear = false;
    opts.clean_result = true;
    opts
}

fn default_overlay_options_i64() -> OverlayOptions<f64, i64> {
    let mut opts = OverlayOptions::<f64, i64>::default();
    opts.output_direction = ContourDirection::CounterClockwise;
    opts.preserve_input_collinear = false;
    opts.preserve_output_collinear = false;
    opts.clean_result = true;
    opts
}

fn compute_span(contours: &[Vec<[f64; 2]>]) -> f64 {
    let mut min_x = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for c in contours {
        for p in c {
            if p[0] < min_x { min_x = p[0]; }
            if p[0] > max_x { max_x = p[0]; }
            if p[1] < min_y { min_y = p[1]; }
            if p[1] > max_y { max_y = p[1]; }
        }
    }
    if !min_x.is_finite() {
        return 1.0;
    }
    (max_x - min_x).max(max_y - min_y)
}

fn run_overlay_subj(contours: &[Vec<[f64; 2]>], fill_rule: FillRule) -> Vec<Vec<Vec<[f64; 2]>>> {
    if contours.is_empty() {
        return Vec::new();
    }
    // Use i64 integer engine for very large coordinate spans to prevent precision loss/overflow
    let span = compute_span(contours);
    if span > 1e6 {
        let mut ov = FloatOverlay::<[f64; 2], i64>::from_subj_custom(
            contours,
            default_overlay_options_i64(),
            Default::default(),
        );
        ov.overlay(OverlayRule::Subject, fill_rule)
    } else {
        let mut ov = FloatOverlay::<[f64; 2], i32>::from_subj_custom(
            contours,
            default_overlay_options(),
            Default::default(),
        );
        ov.overlay(OverlayRule::Subject, fill_rule)
    }
}

fn run_overlay_subj_clip(
    subj: &[Vec<[f64; 2]>],
    clip: &[Vec<[f64; 2]>],
    rule: OverlayRule,
    fill_rule: FillRule,
) -> Vec<Vec<Vec<[f64; 2]>>> {
    if subj.is_empty() {
        return Vec::new();
    }
    if clip.is_empty() {
        if matches!(rule, OverlayRule::Difference | OverlayRule::Subject) {
            return run_overlay_subj(subj, fill_rule);
        }
        return Vec::new();
    }
    let span = compute_span(subj).max(compute_span(clip));
    if span > 1e6 {
        let mut ov = FloatOverlay::<[f64; 2], i64>::from_subj_and_clip_custom(
            subj,
            clip,
            default_overlay_options_i64(),
            Default::default(),
        );
        ov.overlay(rule, fill_rule)
    } else {
        let mut ov = FloatOverlay::<[f64; 2], i32>::from_subj_and_clip_custom(
            subj,
            clip,
            default_overlay_options(),
            Default::default(),
        );
        ov.overlay(rule, fill_rule)
    }
}

fn convolve_edge_pairs(
    contours: &mut Vec<Vec<[f64; 2]>>,
    loop_a: &[[f64; 2]],
    loop_b: &[[f64; 2]],
) {
    let na = loop_a.len();
    let nb = loop_b.len();
    if na < 2 || nb < 2 {
        return;
    }
    for i in 0..na {
        let a1 = loop_a[i];
        let a2 = loop_a[(i + 1) % na];
        let ax = a2[0] - a1[0];
        let ay = a2[1] - a1[1];
        for j in 0..nb {
            let b1 = loop_b[j];
            let b2 = loop_b[(j + 1) % nb];
            let bx = b2[0] - b1[0];
            let by = b2[1] - b1[1];

            let c = ax * by - ay * bx;
            let len_sq_a = ax * ax + ay * ay;
            let len_sq_b = bx * bx + by * by;
            if c.abs() <= 1e-12 * (len_sq_a * len_sq_b).sqrt().max(1e-12) {
                continue;
            }

            let mut quad = vec![
                [a1[0] + b2[0], a1[1] + b2[1]],
                [a1[0] + b1[0], a1[1] + b1[1]],
                [a2[0] + b1[0], a2[1] + b1[1]],
                [a2[0] + b2[0], a2[1] + b2[1]],
            ];
            if signed_area(&quad) < 0.0 {
                quad.reverse();
            }
            contours.push(quad);
        }
    }
}

pub fn calculate_nfp_core(
    a_outer_raw: &[[f64; 2]],
    a_holes_raw: &[Vec<[f64; 2]>],
    b_outer_raw: &[[f64; 2]],
) -> Vec<NfpShape> {
    if a_outer_raw.len() < 3 || b_outer_raw.len() < 3 {
        return Vec::new();
    }

    // Preserve exact reference point B[0] from the caller before any cleaning/reversal
    let xshift = b_outer_raw[0][0];
    let yshift = b_outer_raw[0][1];

    let a_ccw = ensure_ccw(clean_ring(a_outer_raw.to_vec()));
    let neg_b_raw: Vec<[f64; 2]> = b_outer_raw.iter().map(|p| [-p[0], -p[1]]).collect();
    let neg_b_ccw = ensure_ccw(clean_ring(neg_b_raw));

    if a_ccw.len() < 3 || neg_b_ccw.len() < 3 {
        return Vec::new();
    }

    let mut holes_cw: Vec<Vec<[f64; 2]>> = Vec::with_capacity(a_holes_raw.len());
    for h in a_holes_raw {
        let hc = clean_ring(h.clone());
        if hc.len() >= 3 && signed_area(&hc).abs() > AREA_EPS {
            holes_cw.push(ensure_cw(hc));
        }
    }

    // Fast O(|A| + |B|) convex-convex Minkowski sum path
    if holes_cw.is_empty() && is_strictly_convex_ccw(&a_ccw) && is_strictly_convex_ccw(&neg_b_ccw) {
        let sum = minkowski_sum_convex(&a_ccw, &neg_b_ccw);
        if sum.len() >= 3 {
            return vec![NfpShape {
                outer: points_to_flat(&sum, xshift, yshift),
                holes: Vec::new(),
            }];
        }
    }

    // General Minkowski convolution path: (A \ holes) (+) (-B)
    // Exact boundary convolution + shifted interiors, all edge parallelograms normalized CCW
    // so opposite-winding quads never cancel each other.
    let mut contours: Vec<Vec<[f64; 2]>> = Vec::new();
    let b0 = neg_b_ccw[0];
    let a0 = a_ccw[0];

    // Add shifted A (+) b0 (and its holes) to fill the interior when A is larger than B.
    let a_shifted: Vec<[f64; 2]> = a_ccw.iter().map(|p| [p[0] + b0[0], p[1] + b0[1]]).collect();
    contours.push(a_shifted);
    for h in &holes_cw {
        let h_shifted: Vec<[f64; 2]> = h.iter().map(|p| [p[0] + b0[0], p[1] + b0[1]]).collect();
        contours.push(h_shifted);
    }

    // Add shifted (-B) (+) a0 to fill the interior when B is larger than A.
    let b_shifted: Vec<[f64; 2]> = neg_b_ccw.iter().map(|p| [p[0] + a0[0], p[1] + a0[1]]).collect();
    contours.push(b_shifted);

    // Convolve A outer edges and A hole edges with (-B) edges.
    convolve_edge_pairs(&mut contours, &a_ccw, &neg_b_ccw);
    for h in &holes_cw {
        convolve_edge_pairs(&mut contours, h, &neg_b_ccw);
    }

    let shapes = run_overlay_subj(&contours, FillRule::Positive);
    let mut result = Vec::with_capacity(shapes.len());
    for shape in shapes {
        if shape.is_empty() || shape[0].len() < 3 {
            continue;
        }
        let outer = points_to_flat(&shape[0], xshift, yshift);
        let mut holes = Vec::with_capacity(shape.len().saturating_sub(1));
        for h in shape.iter().skip(1) {
            if h.len() >= 3 {
                holes.push(points_to_flat(h, xshift, yshift));
            }
        }
        result.push(NfpShape { outer, holes });
    }
    result
}

fn normalize_shapes_input(shapes: Vec<Vec<Float64Array>>) -> Vec<Vec<[f64; 2]>> {
    let mut contours = Vec::new();
    for shape in shapes {
        for (idx, ring_arr) in shape.into_iter().enumerate() {
            let pts = flat_to_points(ring_arr.as_ref());
            if pts.len() < 3 {
                continue;
            }
            if idx == 0 {
                contours.push(ensure_ccw(pts));
            } else {
                contours.push(ensure_cw(pts));
            }
        }
    }
    contours
}

fn shapes_to_output(shapes: Vec<Vec<Vec<[f64; 2]>>>) -> Vec<Vec<Vec<f64>>> {
    let mut out = Vec::with_capacity(shapes.len());
    for shape in shapes {
        let mut rings = Vec::with_capacity(shape.len());
        for ring in shape {
            if ring.len() >= 3 {
                rings.push(points_to_flat(&ring, 0.0, 0.0));
            }
        }
        if !rings.is_empty() {
            out.push(rings);
        }
    }
    out
}

#[napi]
pub fn calculate_nfp(
    a_outer: Float64Array,
    a_holes: Vec<Float64Array>,
    b_outer: Float64Array,
) -> Vec<NfpShape> {
    let a_pts: Vec<[f64; 2]> = a_outer
        .as_ref()
        .chunks_exact(2)
        .map(|c| [c[0], c[1]])
        .collect();
    let b_pts: Vec<[f64; 2]> = b_outer
        .as_ref()
        .chunks_exact(2)
        .map(|c| [c[0], c[1]])
        .collect();
    let holes: Vec<Vec<[f64; 2]>> = a_holes
        .into_iter()
        .map(|h| {
            h.as_ref()
                .chunks_exact(2)
                .map(|c| [c[0], c[1]])
                .collect()
        })
        .collect();
    calculate_nfp_core(&a_pts, &holes, &b_pts)
}

#[napi]
pub fn boolean_union(shapes: Vec<Vec<Float64Array>>) -> Vec<Vec<Vec<f64>>> {
    let contours = normalize_shapes_input(shapes);
    if contours.is_empty() {
        return Vec::new();
    }
    let result = run_overlay_subj(&contours, FillRule::Positive);
    shapes_to_output(result)
}

#[napi]
pub fn boolean_difference(
    subject_shapes: Vec<Vec<Float64Array>>,
    clip_shapes: Vec<Vec<Float64Array>>,
) -> Vec<Vec<Vec<f64>>> {
    let subj = normalize_shapes_input(subject_shapes);
    if subj.is_empty() {
        return Vec::new();
    }
    let clip = normalize_shapes_input(clip_shapes);
    let result = run_overlay_subj_clip(&subj, &clip, OverlayRule::Difference, FillRule::Positive);
    shapes_to_output(result)
}

#[napi]
pub fn convex_hull(points: Float64Array) -> Vec<f64> {
    let slice = points.as_ref();
    let n = slice.len() / 2;
    if n == 0 {
        return Vec::new();
    }
    let mut pts: Vec<[f64; 2]> = Vec::with_capacity(n);
    for i in 0..n {
        let x = slice[i * 2];
        let y = slice[i * 2 + 1];
        if x.is_finite() && y.is_finite() {
            pts.push([x, y]);
        }
    }
    pts.sort_by(|a, b| {
        a[0].partial_cmp(&b[0])
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a[1].partial_cmp(&b[1]).unwrap_or(std::cmp::Ordering::Equal))
    });
    pts.dedup_by(|a, b| (a[0] - b[0]).abs() <= 1e-12 && (a[1] - b[1]).abs() <= 1e-12);

    if pts.len() <= 2 {
        return points_to_flat(&pts, 0.0, 0.0);
    }

    let mut lower: Vec<[f64; 2]> = Vec::with_capacity(pts.len());
    for &p in &pts {
        while lower.len() >= 2 && cross(lower[lower.len() - 2], lower[lower.len() - 1], p) <= 0.0 {
            lower.pop();
        }
        lower.push(p);
    }

    let mut upper: Vec<[f64; 2]> = Vec::with_capacity(pts.len());
    for &p in pts.iter().rev() {
        while upper.len() >= 2 && cross(upper[upper.len() - 2], upper[upper.len() - 1], p) <= 0.0 {
            upper.pop();
        }
        upper.push(p);
    }

    lower.pop();
    upper.pop();
    lower.extend(upper);
    points_to_flat(&lower, 0.0, 0.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn flat_area(flat: &[f64]) -> f64 {
        let pts: Vec<[f64; 2]> = flat.chunks_exact(2).map(|c| [c[0], c[1]]).collect();
        signed_area(&pts).abs()
    }

    #[test]
    fn test_convex_square_nfp_with_shift() {
        let a = vec![[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]];
        let b = vec![[2.0, 3.0], [7.0, 3.0], [7.0, 8.0], [2.0, 8.0]];
        let res = calculate_nfp_core(&a, &[], &b);
        assert_eq!(res.len(), 1);
        assert!(res[0].holes.is_empty());
        // A (10x10) + (-B) (5x5) = 15x15 = 225
        let area = flat_area(&res[0].outer);
        assert!((area - 225.0).abs() < 1e-4, "expected 225, got {area}");

        // Check bounds shifted by +B[0] = (2, 3):
        // A=[0..10], -B=[-7..-2], sum=[-7..8], +2 = [-5..10]
        // Y: A=[0..10], -B=[-8..-3], sum=[-8..7], +3 = [-5..10]
        let pts: Vec<[f64; 2]> = res[0].outer.chunks_exact(2).map(|c| [c[0], c[1]]).collect();
        let min_x = pts.iter().map(|p| p[0]).fold(f64::INFINITY, f64::min);
        let max_x = pts.iter().map(|p| p[0]).fold(f64::NEG_INFINITY, f64::max);
        let min_y = pts.iter().map(|p| p[1]).fold(f64::INFINITY, f64::min);
        let max_y = pts.iter().map(|p| p[1]).fold(f64::NEG_INFINITY, f64::max);
        assert!((min_x - -5.0).abs() < 1e-4);
        assert!((max_x - 10.0).abs() < 1e-4);
        assert!((min_y - -5.0).abs() < 1e-4);
        assert!((max_y - 10.0).abs() < 1e-4);
    }

    #[test]
    fn test_frame_inner_nfp_with_hole() {
        // Outer frame [-20..120, -20..120], inner sheet hole [0..100, 0..100]
        let frame = vec![[-20.0, -20.0], [120.0, -20.0], [120.0, 120.0], [-20.0, 120.0]];
        let hole = vec![[0.0, 0.0], [100.0, 0.0], [100.0, 100.0], [0.0, 100.0]];
        let part = vec![[0.0, 0.0], [20.0, 0.0], [20.0, 30.0], [0.0, 30.0]];
        let res = calculate_nfp_core(&frame, &[hole], &part);
        assert_eq!(res.len(), 1);
        assert_eq!(res[0].holes.len(), 1, "expected 1 inner hole NFP");
        // Valid inner region for 20x30 inside 100x100 is 80x70 = 5600
        let inner_area = flat_area(&res[0].holes[0]);
        assert!(
            (inner_area - 5600.0).abs() < 1e-2,
            "expected inner area 5600, got {inner_area}"
        );
    }

    #[test]
    fn test_concave_l_shape_nfp() {
        let a = vec![
            [0.0, 0.0],
            [20.0, 0.0],
            [20.0, 10.0],
            [10.0, 10.0],
            [10.0, 20.0],
            [0.0, 20.0],
        ];
        let b = vec![[0.0, 0.0], [8.0, 0.0], [8.0, 8.0], [0.0, 8.0]];
        let res = calculate_nfp_core(&a, &[], &b);
        assert_eq!(res.len(), 1);
        assert!(res[0].holes.is_empty());
        // Exact Minkowski sum of L(20x20, thickness 10) (+) [-8..0]x[-8..0]:
        // [-8..20]x[-8..10] U [-8..10]x[-8..20] = 28*18 + 18*28 - 18*18 = 684
        let area = flat_area(&res[0].outer);
        assert!((area - 684.0).abs() < 1e-2, "expected 684, got {area}");
    }

    #[test]
    fn test_union_preserves_holes_and_difference() {
        // Outer ring [0..100] with hole [20..80]
        let ring_outer = vec![[0.0, 0.0], [100.0, 0.0], [100.0, 100.0], [0.0, 100.0]];
        let ring_hole = vec![[20.0, 20.0], [20.0, 80.0], [80.0, 80.0], [80.0, 20.0]];
        // Second box partially outside right edge, leaving hole intact
        let side = vec![[90.0, 0.0], [120.0, 0.0], [120.0, 100.0], [90.0, 100.0]];
        let mut contours = vec![ring_outer, ring_hole, side];
        let union = run_overlay_subj(&contours, FillRule::Positive);
        assert_eq!(union.len(), 1);
        assert_eq!(union[0].len(), 2, "union must keep uncovered hole");
        let outer_a = signed_area(&union[0][0]).abs();
        let hole_a = signed_area(&union[0][1]).abs();
        assert!((outer_a - 12000.0).abs() < 1e-2);
        assert!((hole_a - 3600.0).abs() < 1e-2);

        // Difference: subtract inner hole box from outer rect
        let subj = vec![vec![[0.0, 0.0], [100.0, 0.0], [100.0, 100.0], [0.0, 100.0]]];
        let clip = vec![vec![[25.0, 25.0], [75.0, 25.0], [75.0, 75.0], [25.0, 75.0]]];
        let diff = run_overlay_subj_clip(&subj, &clip, OverlayRule::Difference, FillRule::Positive);
        assert_eq!(diff.len(), 1);
        assert_eq!(diff[0].len(), 2);
        assert!((signed_area(&diff[0][0]).abs() - 10000.0).abs() < 1e-2);
        assert!((signed_area(&diff[0][1]).abs() - 2500.0).abs() < 1e-2);
        contours.clear();
    }

    #[test]
    fn test_part_in_hole_cw_input_parity() {
        // Test CW winding for outer and CCW winding for hole — must produce identical result
        let frame = vec![[-20.0, -20.0], [-20.0, 120.0], [120.0, 120.0], [120.0, -20.0]];
        let hole = vec![[0.0, 0.0], [100.0, 0.0], [100.0, 100.0], [0.0, 100.0]];
        let part = vec![[0.0, 0.0], [0.0, 30.0], [20.0, 30.0], [20.0, 0.0]];
        let res = calculate_nfp_core(&frame, &[hole], &part);
        assert_eq!(res.len(), 1);
        assert_eq!(res[0].holes.len(), 1);
        let inner_area = flat_area(&res[0].holes[0]);
        assert!((inner_area - 5600.0).abs() < 1e-2, "expected 5600, got {inner_area}");
    }
}
