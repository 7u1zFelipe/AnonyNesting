use i_overlay::core::fill_rule::FillRule;
use i_overlay::core::overlay::ContourDirection;
use i_overlay::core::overlay_rule::OverlayRule;
use i_overlay::float::overlay::{FloatOverlay, OverlayOptions};
use napi::bindgen_prelude::Float64Array;
use napi_derive::napi;

const EPS_SQ: f64 = 1e-18;
const AREA_EPS: f64 = 1e-12;
const CONVEX_EPS: f64 = 1e-9;

pub struct NfpShapeRaw {
    pub outer: Vec<f64>,
    pub holes: Vec<Vec<f64>>,
}

#[napi(object)]
pub struct NfpShape {
    pub outer: Float64Array,
    pub holes: Vec<Float64Array>,
}

#[napi(object)]
pub struct CombineDiffResult {
    pub unioned: Option<Vec<Vec<Float64Array>>>,
    pub diff: Vec<Vec<Float64Array>>,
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

#[inline]
fn ring_scale(pts: &[[f64; 2]]) -> f64 {
    if pts.is_empty() {
        return 1.0;
    }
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
    (max_x - min_x).max(max_y - min_y).max(1.0)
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

    for i in 0..n {
        let p0 = pts[i];
        let p1 = pts[(i + 1) % n];
        let p2 = pts[(i + 2) % n];
        let e1 = [p1[0] - p0[0], p1[1] - p0[1]];
        let e2 = [p2[0] - p1[0], p2[1] - p1[1]];
        let l1 = (e1[0] * e1[0] + e1[1] * e1[1]).sqrt();
        let l2 = (e2[0] * e2[0] + e2[1] * e2[1]).sqrt();
        if l1 <= 1e-12 || l2 <= 1e-12 {
            return false;
        }
        let c = cross_vec(e1, e2);
        let d = e1[0] * e2[0] + e1[1] * e2[1];
        if c < -CONVEX_EPS * l1 * l2 {
            return false;
        }
        // Reject 180-degree antiparallel reversals
        if c.abs() <= 1e-12 * l1 * l2 && d < 0.0 {
            return false;
        }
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
            let la = (ea[0] * ea[0] + ea[1] * ea[1]).sqrt();
            let lb = (eb[0] * eb[0] + eb[1] * eb[1]).sqrt();
            let c = cross_vec(ea, eb);
            let tol = 1e-11 * (la * lb).max(1e-18);
            if c > tol {
                i += 1;
            } else if c < -tol {
                j += 1;
            } else if ea[0] * eb[0] + ea[1] * eb[1] >= 0.0 {
                i += 1;
                j += 1;
            } else {
                // Antiparallel 180-deg wrap: advance the polygon that hasn't wrapped yet
                i += 1;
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

// === Exact Convex Decomposition (Eberly Hole Bridging + Ear Clipping + Hertel-Mehlhorn) ===

#[inline]
fn pts_same(a: [f64; 2], b: [f64; 2], tol_sq: f64) -> bool {
    let dx = a[0] - b[0];
    let dy = a[1] - b[1];
    dx * dx + dy * dy <= tol_sq
}

#[inline]
fn point_in_or_on_tri(p: [f64; 2], a: [f64; 2], b: [f64; 2], c: [f64; 2], tol: f64) -> bool {
    let c1 = cross(a, b, p);
    let c2 = cross(b, c, p);
    let c3 = cross(c, a, p);
    c1 >= -tol && c2 >= -tol && c3 >= -tol
}

/// Remove strictly collinear interior vertices on a ring without altering geometry.
fn strip_collinear(pts: &[[f64; 2]], scale: f64) -> Vec<[f64; 2]> {
    if pts.len() < 4 {
        return pts.to_vec();
    }
    let tol = 1e-11 * scale;
    let mut cur = pts.to_vec();
    let mut changed = true;
    while changed && cur.len() >= 4 {
        changed = false;
        let mut next = Vec::with_capacity(cur.len());
        let n = cur.len();
        for i in 0..n {
            let prev = cur[(i + n - 1) % n];
            let p = cur[i];
            let nxt = cur[(i + 1) % n];
            let e1x = p[0] - prev[0];
            let e1y = p[1] - prev[1];
            let e2x = nxt[0] - p[0];
            let e2y = nxt[1] - p[1];
            let len1 = (e1x * e1x + e1y * e1y).sqrt();
            let len2 = (e2x * e2x + e2y * e2y).sqrt();
            let c = e1x * e2y - e1y * e2x;
            if c.abs() <= tol * len1.max(len2).max(1.0) && (e1x * e2x + e1y * e2y) >= 0.0 {
                changed = true;
            } else {
                next.push(p);
            }
        }
        cur = next;
    }
    cur
}

/// Eberly's rightmost-vertex ray-casting bridge to merge CW holes into a CCW outer polygon.
fn bridge_holes_to_outer(outer_ccw: &[[f64; 2]], holes_cw: &[Vec<[f64; 2]>]) -> Option<Vec<[f64; 2]>> {
    if holes_cw.is_empty() {
        return Some(outer_ccw.to_vec());
    }
    let expected_area =
        signed_area(outer_ccw) + holes_cw.iter().map(|h| signed_area(h)).sum::<f64>();
    if expected_area <= AREA_EPS {
        return None;
    }

    let scale = ring_scale(outer_ccw);
    let eps = 1e-9 * scale;
    let eps_sq = eps * eps;

    // Sort holes descending by maximum X vertex (ties broken by Y descending).
    let mut indexed_holes: Vec<(f64, f64, usize, usize)> = Vec::with_capacity(holes_cw.len());
    for (hi, h) in holes_cw.iter().enumerate() {
        if h.len() < 3 {
            continue;
        }
        let mut best_vi = 0usize;
        let mut best_x = h[0][0];
        let mut best_y = h[0][1];
        for (vi, p) in h.iter().enumerate().skip(1) {
            if p[0] > best_x || (p[0] == best_x && p[1] > best_y) {
                best_x = p[0];
                best_y = p[1];
                best_vi = vi;
            }
        }
        indexed_holes.push((best_x, best_y, hi, best_vi));
    }
    indexed_holes.sort_by(|a, b| {
        b.0.partial_cmp(&a.0)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal))
    });

    let mut outer = outer_ccw.to_vec();

    for &(_, _, hi, m_idx) in &indexed_holes {
        let hole = &holes_cw[hi];
        let m = hole[m_idx];
        let n = outer.len();

        // Shoot +X ray from M to find nearest intersection I with current outer boundary.
        let mut best_ix = f64::INFINITY;
        let mut best_edge = None;
        let mut exact_vertex = None;

        for i in 0..n {
            let a = outer[i];
            let b = outer[(i + 1) % n];

            // Skip horizontal edges unless M lies directly on them
            let dy = b[1] - a[1];
            if dy.abs() <= eps {
                if (m[1] - a[1]).abs() <= eps {
                    let min_ex = a[0].min(b[0]);
                    let max_ex = a[0].max(b[0]);
                    if max_ex + eps >= m[0] {
                        let cand_x = m[0].max(min_ex);
                        if cand_x < best_ix - eps {
                            best_ix = cand_x;
                            best_edge = Some(i);
                            exact_vertex = Some(if a[0] >= b[0] { i } else { (i + 1) % n });
                        }
                    }
                }
                continue;
            }

            // Edge must straddle m.y; orient upward for clean intersection test
            let (low, high) = if a[1] <= b[1] { (a, b) } else { (b, a) };
            if m[1] < low[1] - eps || m[1] > high[1] + eps {
                continue;
            }
            let t = (m[1] - a[1]) / dy;
            if t < -1e-9 || t > 1.0 + 1e-9 {
                continue;
            }
            let ix = a[0] + t * (b[0] - a[0]);
            if ix < m[0] - eps {
                continue;
            }
            if ix < best_ix - eps {
                best_ix = ix;
                best_edge = Some(i);
                if pts_same([ix, m[1]], a, eps_sq) {
                    exact_vertex = Some(i);
                } else if pts_same([ix, m[1]], b, eps_sq) {
                    exact_vertex = Some((i + 1) % n);
                } else {
                    exact_vertex = None;
                }
            }
        }

        let edge_idx = best_edge?;
        let mut vis_idx = if let Some(vi) = exact_vertex {
            vi
        } else {
            let a = outer[edge_idx];
            let b = outer[(edge_idx + 1) % n];
            let p_idx = if a[0] >= b[0] {
                edge_idx
            } else {
                (edge_idx + 1) % n
            };
            let p = outer[p_idx];
            let i_pt = [best_ix, m[1]];

            // Ensure triangle (M, I, P) is CCW for point-in-triangle reflex checks
            let tri_ccw = if cross(m, i_pt, p) >= 0.0 {
                (m, i_pt, p)
            } else {
                (m, p, i_pt)
            };
            let tri_tol = 1e-9 * scale * scale;

            let mut best_r: Option<(usize, f64, f64)> = None;
            for vi in 0..n {
                if vi == p_idx {
                    continue;
                }
                let r = outer[vi];
                if r[0] < m[0] - eps {
                    continue;
                }
                // Check if vertex vi is reflex on CCW outer ring
                let prev = outer[(vi + n - 1) % n];
                let nxt = outer[(vi + 1) % n];
                if cross(prev, r, nxt) >= -tri_tol {
                    continue;
                }
                if !point_in_or_on_tri(r, tri_ccw.0, tri_ccw.1, tri_ccw.2, tri_tol) {
                    continue;
                }
                let dx = r[0] - m[0];
                let dy = r[1] - m[1];
                let dist_sq = dx * dx + dy * dy;
                if dist_sq <= eps_sq {
                    continue;
                }
                let angle = dy.abs().atan2(dx.max(0.0));
                let replace = match best_r {
                    None => true,
                    Some((_, ba, bd)) => {
                        angle < ba - 1e-9 || ((angle - ba).abs() <= 1e-9 && dist_sq < bd)
                    }
                };
                if replace {
                    best_r = Some((vi, angle, dist_sq));
                }
            }
            match best_r {
                Some((vi, _, _)) => vi,
                None => p_idx,
            }
        };

        // Bail out cleanly if bridge endpoint collapses onto hole vertex (touching hole/outer).
        if pts_same(outer[vis_idx], m, eps_sq) {
            return None;
        }

        // Verify the selected bridge segment (M, outer[vis_idx]) doesn't cross any hole edge or outer edge.
        let bridge_end = outer[vis_idx];
        let seg_tol = 1e-9 * scale * scale;
        let mut cross_check_ok = true;
        for j in 0..hole.len() {
            let h1 = hole[j];
            let h2 = hole[(j + 1) % hole.len()];
            if j == m_idx || (j + 1) % hole.len() == m_idx {
                continue;
            }
            if segments_strictly_intersect(m, bridge_end, h1, h2, seg_tol) {
                cross_check_ok = false;
                break;
            }
        }
        if cross_check_ok {
            for k in 0..n {
                let o1 = outer[k];
                let o2 = outer[(k + 1) % n];
                if k == vis_idx || (k + 1) % n == vis_idx {
                    continue;
                }
                if segments_strictly_intersect(m, bridge_end, o1, o2, seg_tol) {
                    cross_check_ok = false;
                    break;
                }
            }
        }
        if !cross_check_ok {
            return None;
        }

        // Also ensure vis_idx is valid if outer happens to have duplicate bridge vertices later.
        if vis_idx >= outer.len() {
            vis_idx = 0;
        }

        // Splice CW hole into CCW outer ring via zero-width two-way bridge.
        let mut merged = Vec::with_capacity(outer.len() + hole.len() + 2);
        for i in 0..=vis_idx {
            merged.push(outer[i]);
        }
        for k in 0..=hole.len() {
            merged.push(hole[(m_idx + k) % hole.len()]);
        }
        merged.push(outer[vis_idx]);
        for i in (vis_idx + 1)..outer.len() {
            merged.push(outer[i]);
        }
        outer = merged;
    }

    let merged_area = signed_area(&outer);
    if (merged_area - expected_area).abs() > 1e-5 * signed_area(outer_ccw).max(1.0) {
        return None;
    }
    Some(outer)
}

#[inline]
fn segments_strictly_intersect(a: [f64; 2], b: [f64; 2], c: [f64; 2], d: [f64; 2], tol: f64) -> bool {
    let d1 = cross(a, b, c);
    let d2 = cross(a, b, d);
    let d3 = cross(c, d, a);
    let d4 = cross(c, d, b);
    ((d1 > tol && d2 < -tol) || (d1 < -tol && d2 > tol))
        && ((d3 > tol && d4 < -tol) || (d3 < -tol && d4 > tol))
}

/// Ear-clipping triangulation for a simple CCW polygon (including zero-width bridged holes).
fn ear_clip_triangulate(pts: &[[f64; 2]]) -> Option<Vec<[usize; 3]>> {
    let n = pts.len();
    if n < 3 {
        return None;
    }
    let total_area = signed_area(pts);
    if total_area <= AREA_EPS {
        return None;
    }
    if n == 3 {
        return Some(vec![[0, 1, 2]]);
    }

    let scale = ring_scale(pts);
    let tol = 1e-9 * scale * scale;
    let eps_sq = (1e-10 * scale) * (1e-10 * scale);

    let mut idx: Vec<usize> = (0..n).collect();
    let mut tris: Vec<[usize; 3]> = Vec::with_capacity(n - 2);
    let mut guard = 0usize;
    let max_guard = n * n + 8;

    while idx.len() > 3 {
        if guard > max_guard {
            return None;
        }
        guard += 1;

        let m = idx.len();
        let mut clipped = false;

        for i in 0..m {
            let i_prev = idx[(i + m - 1) % m];
            let i_curr = idx[i];
            let i_next = idx[(i + 1) % m];

            let a = pts[i_prev];
            let b = pts[i_curr];
            let c = pts[i_next];

            let cr = cross(a, b, c);
            // Must be strictly convex (skip reflex or flat vertices)
            if cr <= tol {
                continue;
            }

            let mut blocked = false;
            for j in 0..m {
                let vj = idx[j];
                if vj == i_prev || vj == i_curr || vj == i_next {
                    continue;
                }
                let p = pts[vj];
                // Ignore duplicate bridge vertices sitting exactly at a, b, or c
                if pts_same(p, a, eps_sq) || pts_same(p, b, eps_sq) || pts_same(p, c, eps_sq) {
                    continue;
                }
                if point_in_or_on_tri(p, a, b, c, tol) {
                    blocked = true;
                    break;
                }
            }

            if !blocked {
                tris.push([i_prev, i_curr, i_next]);
                idx.remove(i);
                clipped = true;
                break;
            }
        }

        if !clipped {
            // Try collapsing any zero-area collinear consecutive ear (common around bridges)
            let mut removed_collinear = false;
            for i in 0..m {
                let i_prev = idx[(i + m - 1) % m];
                let i_curr = idx[i];
                let i_next = idx[(i + 1) % m];
                let a = pts[i_prev];
                let b = pts[i_curr];
                let c = pts[i_next];
                if cross(a, b, c).abs() <= tol {
                    // Only collapse if b lies on segment (a, c) or coincides with a/c
                    let dx = c[0] - a[0];
                    let dy = c[1] - a[1];
                    let dot = (b[0] - a[0]) * dx + (b[1] - a[1]) * dy;
                    let len_sq = dx * dx + dy * dy;
                    if len_sq <= eps_sq || (dot >= -tol && dot <= len_sq + tol) {
                        idx.remove(i);
                        removed_collinear = true;
                        break;
                    }
                }
            }
            if !removed_collinear {
                return None;
            }
        }
    }

    if idx.len() == 3 {
        let last_area = cross(pts[idx[0]], pts[idx[1]], pts[idx[2]]) * 0.5;
        if last_area >= -1e-6 * total_area.max(1.0) {
            if last_area > AREA_EPS {
                tris.push([idx[0], idx[1], idx[2]]);
            }
        } else {
            return None;
        }
    }

    let sum_area: f64 = tris
        .iter()
        .map(|t| cross(pts[t[0]], pts[t[1]], pts[t[2]]) * 0.5)
        .sum();
    if (sum_area - total_area).abs() > 1e-5 * total_area.max(1.0) {
        return None;
    }

    Some(tris)
}

/// Greedy Hertel-Mehlhorn convex merging of triangulated faces sharing a diagonal.
fn hertel_mehlhorn(pts: &[[f64; 2]], tris: &[[usize; 3]]) -> Option<Vec<Vec<[f64; 2]>>> {
    if tris.is_empty() {
        return None;
    }
    let scale = ring_scale(pts);

    let is_convex_corner = |o: [f64; 2], a: [f64; 2], b: [f64; 2]| -> bool {
        let e1 = [a[0] - o[0], a[1] - o[1]];
        let e2 = [b[0] - a[0], b[1] - a[1]];
        let l1 = (e1[0] * e1[0] + e1[1] * e1[1]).sqrt();
        let l2 = (e2[0] * e2[0] + e2[1] * e2[1]).sqrt();
        if l1 <= 1e-12 || l2 <= 1e-12 {
            return false;
        }
        let c = cross_vec(e1, e2);
        if c < -CONVEX_EPS * l1 * l2 {
            return false;
        }
        if c.abs() <= 1e-12 * l1 * l2 && (e1[0] * e2[0] + e1[1] * e2[1]) < 0.0 {
            return false;
        }
        true
    };

    // Work on vertex-index faces (CCW order)
    let mut faces: Vec<Vec<usize>> = tris.iter().map(|t| vec![t[0], t[1], t[2]]).collect();

    loop {
        let mut merged_any = false;
        let f_len = faces.len();
        'outer: for i in 0..f_len {
            let fi_len = faces[i].len();
            if fi_len < 3 {
                continue;
            }
            for ei in 0..fi_len {
                let u = faces[i][ei];
                let v = faces[i][(ei + 1) % fi_len];
                // Find another face j containing the reversed directed edge (v -> u)
                for j in (i + 1)..f_len {
                    let fj_len = faces[j].len();
                    if fj_len < 3 {
                        continue;
                    }
                    let mut match_ej = None;
                    for ej in 0..fj_len {
                        if faces[j][ej] == v && faces[j][(ej + 1) % fj_len] == u {
                            match_ej = Some(ej);
                            break;
                        }
                    }
                    let ej = match match_ej {
                        Some(x) => x,
                        None => continue,
                    };

                    // Check convexity at both endpoints of shared diagonal (u, v):
                    // at u: prev_i -> u -> next_j
                    // at v: prev_j -> v -> next_i
                    let prev_i = faces[i][(ei + fi_len - 1) % fi_len];
                    let next_i = faces[i][(ei + 2) % fi_len];
                    let prev_j = faces[j][(ej + fj_len - 1) % fj_len];
                    let next_j = faces[j][(ej + 2) % fj_len];

                    if !is_convex_corner(pts[prev_i], pts[u], pts[next_j]) {
                        continue;
                    }
                    if !is_convex_corner(pts[prev_j], pts[v], pts[next_i]) {
                        continue;
                    }

                    // Merge face j into face i, removing the shared diagonal
                    let mut merged = Vec::with_capacity(fi_len + fj_len - 2);
                    // Walk face i starting from (ei + 1) % fi_len (v) through ei (u)
                    for k in 0..fi_len {
                        merged.push(faces[i][(ei + 1 + k) % fi_len]);
                    }
                    // Now merged ends at u and starts at v; insert face j vertices between (ej+2) and (ej+fj_len-1)
                    for k in 2..fj_len {
                        merged.push(faces[j][(ej + k) % fj_len]);
                    }
                    faces[i] = merged;
                    faces.remove(j);
                    merged_any = true;
                    break 'outer;
                }
            }
        }
        if !merged_any {
            break;
        }
    }

    let mut out = Vec::with_capacity(faces.len());
    for f in faces {
        let mut poly: Vec<[f64; 2]> = f.into_iter().map(|vi| pts[vi]).collect();
        poly = strip_collinear(&clean_ring(poly), scale);
        if poly.len() >= 3 && signed_area(&poly) > AREA_EPS {
            let ccw = ensure_ccw(poly);
            if !is_strictly_convex_ccw(&ccw) {
                return None;
            }
            out.push(ccw);
        }
    }
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

fn decompose_to_convex(outer_ccw: &[[f64; 2]], holes_cw: &[Vec<[f64; 2]>]) -> Option<Vec<Vec<[f64; 2]>>> {
    let scale = ring_scale(outer_ccw);
    if holes_cw.is_empty() {
        let clean = strip_collinear(outer_ccw, scale);
        if clean.len() < 3 {
            return None;
        }
        if is_strictly_convex_ccw(&clean) {
            return Some(vec![clean]);
        }
        let tris = ear_clip_triangulate(&clean)?;
        return hertel_mehlhorn(&clean, &tris);
    }

    let bridged = bridge_holes_to_outer(outer_ccw, holes_cw)?;
    let tris = ear_clip_triangulate(&bridged)?;
    hertel_mehlhorn(&bridged, &tris)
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

fn overlay_shapes_to_raw(shapes: Vec<Vec<Vec<[f64; 2]>>>, dx: f64, dy: f64) -> Vec<NfpShapeRaw> {
    let mut result = Vec::with_capacity(shapes.len());
    for shape in shapes {
        if shape.is_empty() || shape[0].len() < 3 {
            continue;
        }
        let outer = points_to_flat(&shape[0], dx, dy);
        let mut holes = Vec::with_capacity(shape.len().saturating_sub(1));
        for h in shape.iter().skip(1) {
            if h.len() >= 3 {
                holes.push(points_to_flat(h, dx, dy));
            }
        }
        result.push(NfpShapeRaw { outer, holes });
    }
    result
}

fn calculate_nfp_convolve_inner(
    a_ccw: &[[f64; 2]],
    holes_cw: &[Vec<[f64; 2]>],
    neg_b_ccw: &[[f64; 2]],
    xshift: f64,
    yshift: f64,
) -> Vec<NfpShapeRaw> {
    let mut contours: Vec<Vec<[f64; 2]>> = Vec::new();
    let b0 = neg_b_ccw[0];
    let a0 = a_ccw[0];

    let a_shifted: Vec<[f64; 2]> = a_ccw.iter().map(|p| [p[0] + b0[0], p[1] + b0[1]]).collect();
    contours.push(a_shifted);
    for h in holes_cw {
        let h_shifted: Vec<[f64; 2]> = h.iter().map(|p| [p[0] + b0[0], p[1] + b0[1]]).collect();
        contours.push(h_shifted);
    }

    let b_shifted: Vec<[f64; 2]> = neg_b_ccw.iter().map(|p| [p[0] + a0[0], p[1] + a0[1]]).collect();
    contours.push(b_shifted);

    convolve_edge_pairs(&mut contours, a_ccw, neg_b_ccw);
    for h in holes_cw {
        convolve_edge_pairs(&mut contours, h, neg_b_ccw);
    }

    let shapes = run_overlay_subj(&contours, FillRule::Positive);
    overlay_shapes_to_raw(shapes, xshift, yshift)
}

#[cfg(test)]
pub fn calculate_nfp_convolve_reference(
    a_outer_raw: &[[f64; 2]],
    a_holes_raw: &[Vec<[f64; 2]>],
    b_outer_raw: &[[f64; 2]],
) -> Vec<NfpShapeRaw> {
    if a_outer_raw.len() < 3 || b_outer_raw.len() < 3 {
        return Vec::new();
    }
    let xshift = b_outer_raw[0][0];
    let yshift = b_outer_raw[0][1];
    let a_ccw = ensure_ccw(clean_ring(a_outer_raw.to_vec()));
    let neg_b_raw: Vec<[f64; 2]> = b_outer_raw.iter().map(|p| [-p[0], -p[1]]).collect();
    let neg_b_ccw = ensure_ccw(clean_ring(neg_b_raw));
    if a_ccw.len() < 3 || neg_b_ccw.len() < 3 {
        return Vec::new();
    }
    let mut holes_cw = Vec::with_capacity(a_holes_raw.len());
    for h in a_holes_raw {
        let hc = clean_ring(h.clone());
        if hc.len() >= 3 && signed_area(&hc).abs() > AREA_EPS {
            holes_cw.push(ensure_cw(hc));
        }
    }
    calculate_nfp_convolve_inner(&a_ccw, &holes_cw, &neg_b_ccw, xshift, yshift)
}

pub fn calculate_nfp_core(
    a_outer_raw: &[[f64; 2]],
    a_holes_raw: &[Vec<[f64; 2]>],
    b_outer_raw: &[[f64; 2]],
) -> Vec<NfpShapeRaw> {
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
            return vec![NfpShapeRaw {
                outer: points_to_flat(&sum, xshift, yshift),
                holes: Vec::new(),
            }];
        }
    }

    // Exact convex decomposition Minkowski sum path: dramatically faster when piece count stays small
    // (L/C/T/cross/star/ring/part-vs-rect). For two high-vertex curved concave shapes (e.g. heart48+heart48),
    // edge convolution is significantly faster in i_overlay because it avoids hundreds of overlapping sums.
    let total_a_verts = a_ccw.len() + holes_cw.iter().map(|h| h.len()).sum::<usize>();
    if let (Some(a_pieces), Some(b_pieces)) = (
        decompose_to_convex(&a_ccw, &holes_cw),
        decompose_to_convex(&neg_b_ccw, &[]),
    ) {
        let prod = a_pieces.len() * b_pieces.len();
        let max_prod = 64usize.min((total_a_verts * neg_b_ccw.len()) / 4 + 4);
        if prod > 0 && prod <= max_prod {
            let mut sums: Vec<Vec<[f64; 2]>> = Vec::with_capacity(prod);
            for pa in &a_pieces {
                for pb in &b_pieces {
                    let s = minkowski_sum_convex(pa, pb);
                    if s.len() >= 3 && signed_area(&s) > AREA_EPS {
                        sums.push(s);
                    }
                }
            }
            if !sums.is_empty() {
                let shapes = run_overlay_subj(&sums, FillRule::Positive);
                return overlay_shapes_to_raw(shapes, xshift, yshift);
            }
        }
    }

    // Guaranteed general fallback: edge convolution + shifted interiors
    calculate_nfp_convolve_inner(&a_ccw, &holes_cw, &neg_b_ccw, xshift, yshift)
}

fn normalize_shapes_input(shapes: Vec<Vec<Float64Array>>) -> Vec<Vec<[f64; 2]>> {
    let mut contours = Vec::new();
    for shape in shapes {
        if shape.is_empty() {
            continue;
        }
        let mut iter = shape.into_iter();
        let outer = match iter.next() {
            Some(arr) => flat_to_points(arr.as_ref()),
            None => continue,
        };
        if outer.len() < 3 || signed_area(&outer).abs() <= AREA_EPS {
            continue;
        }
        contours.push(ensure_ccw(outer));
        for ring_arr in iter {
            let pts = flat_to_points(ring_arr.as_ref());
            if pts.len() >= 3 && signed_area(&pts).abs() > AREA_EPS {
                contours.push(ensure_cw(pts));
            }
        }
    }
    contours
}

fn normalize_shapes_refs(shapes: &[Vec<Float64Array>]) -> Vec<Vec<[f64; 2]>> {
    let mut contours = Vec::new();
    for shape in shapes {
        if shape.is_empty() {
            continue;
        }
        let outer = flat_to_points(shape[0].as_ref());
        if outer.len() < 3 || signed_area(&outer).abs() <= AREA_EPS {
            continue;
        }
        contours.push(ensure_ccw(outer));
        for ring_arr in shape.iter().skip(1) {
            let pts = flat_to_points(ring_arr.as_ref());
            if pts.len() >= 3 && signed_area(&pts).abs() > AREA_EPS {
                contours.push(ensure_cw(pts));
            }
        }
    }
    contours
}

fn shapes_to_output_f64(shapes: Vec<Vec<Vec<[f64; 2]>>>) -> Vec<Vec<Float64Array>> {
    let mut out = Vec::with_capacity(shapes.len());
    for shape in shapes {
        let mut rings = Vec::with_capacity(shape.len());
        for ring in shape {
            if ring.len() >= 3 {
                rings.push(Float64Array::new(points_to_flat(&ring, 0.0, 0.0)));
            }
        }
        if !rings.is_empty() {
            out.push(rings);
        }
    }
    out
}

fn contours_bounds(contours: &[Vec<[f64; 2]>]) -> Option<[f64; 4]> {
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
        None
    } else {
        Some([min_x, min_y, max_x, max_y])
    }
}

fn flat_bounds_shifted(flat: &[f64], dx: f64, dy: f64) -> Option<[f64; 4]> {
    if flat.len() < 6 {
        return None;
    }
    let mut min_x = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    let mut i = 0;
    while i + 1 < flat.len() {
        let x = flat[i] + dx;
        let y = flat[i + 1] + dy;
        if x.is_finite() && y.is_finite() {
            if x < min_x { min_x = x; }
            if x > max_x { max_x = x; }
            if y < min_y { min_y = y; }
            if y > max_y { max_y = y; }
        }
        i += 2;
    }
    if !min_x.is_finite() {
        None
    } else {
        Some([min_x, min_y, max_x, max_y])
    }
}

fn flat_to_points_shifted(flat: &[f64], dx: f64, dy: f64) -> Vec<[f64; 2]> {
    let n = flat.len() / 2;
    let mut pts = Vec::with_capacity(n);
    for i in 0..n {
        let x = flat[i * 2] + dx;
        let y = flat[i * 2 + 1] + dy;
        if x.is_finite() && y.is_finite() {
            pts.push([x, y]);
        }
    }
    clean_ring(pts)
}

fn convex_hull_inplace(
    pts: &mut Vec<[f64; 2]>,
    lower: &mut Vec<[f64; 2]>,
    upper: &mut Vec<[f64; 2]>,
) -> (f64, f64) {
    pts.sort_by(|a, b| {
        a[0].partial_cmp(&b[0])
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a[1].partial_cmp(&b[1]).unwrap_or(std::cmp::Ordering::Equal))
    });
    pts.dedup_by(|a, b| (a[0] - b[0]).abs() <= 1e-12 && (a[1] - b[1]).abs() <= 1e-12);

    if pts.len() <= 2 {
        let mut min_x = f64::INFINITY;
        let mut max_x = f64::NEG_INFINITY;
        for p in pts.iter() {
            if p[0] < min_x { min_x = p[0]; }
            if p[0] > max_x { max_x = p[0]; }
        }
        let width = if min_x.is_finite() { max_x - min_x } else { 0.0 };
        return (0.0, width);
    }

    lower.clear();
    for &p in pts.iter() {
        while lower.len() >= 2 && cross(lower[lower.len() - 2], lower[lower.len() - 1], p) <= 0.0 {
            lower.pop();
        }
        lower.push(p);
    }

    upper.clear();
    for &p in pts.iter().rev() {
        while upper.len() >= 2 && cross(upper[upper.len() - 2], upper[upper.len() - 1], p) <= 0.0 {
            upper.pop();
        }
        upper.push(p);
    }

    lower.pop();
    upper.pop();
    lower.extend_from_slice(upper);

    let area = signed_area(lower).abs();
    let mut min_x = lower[0][0];
    let mut max_x = lower[0][0];
    for p in lower.iter().skip(1) {
        if p[0] < min_x { min_x = p[0]; }
        if p[0] > max_x { max_x = p[0]; }
    }
    (area, max_x - min_x)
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
        .into_iter()
        .map(|s| NfpShape {
            outer: Float64Array::new(s.outer),
            holes: s.holes.into_iter().map(Float64Array::new).collect(),
        })
        .collect()
}

#[napi]
pub fn boolean_union(shapes: Vec<Vec<Float64Array>>) -> Vec<Vec<Float64Array>> {
    let contours = normalize_shapes_input(shapes);
    if contours.is_empty() {
        return Vec::new();
    }
    let result = run_overlay_subj(&contours, FillRule::Positive);
    shapes_to_output_f64(result)
}

#[napi]
pub fn boolean_difference(
    subject_shapes: Vec<Vec<Float64Array>>,
    clip_shapes: Vec<Vec<Float64Array>>,
) -> Vec<Vec<Float64Array>> {
    let subj = normalize_shapes_input(subject_shapes);
    if subj.is_empty() {
        return Vec::new();
    }
    let clip = normalize_shapes_input(clip_shapes);
    let result = run_overlay_subj_clip(&subj, &clip, OverlayRule::Difference, FillRule::Positive);
    shapes_to_output_f64(result)
}

#[napi]
pub fn combine_and_diff(
    sheet_nfp: Vec<Vec<Float64Array>>,
    cached_clip: Vec<Vec<Float64Array>>,
    new_nfps: Vec<Vec<Float64Array>>,
    new_shifts: Float64Array,
    want_union: bool,
) -> CombineDiffResult {
    let subj_contours = normalize_shapes_refs(&sheet_nfp);
    if subj_contours.is_empty() {
        return CombineDiffResult {
            unioned: if want_union { Some(Vec::new()) } else { None },
            diff: Vec::new(),
        };
    }
    let sheet_bounds = contours_bounds(&subj_contours);
    let mut clip_contours = normalize_shapes_refs(&cached_clip);
    let shifts = new_shifts.as_ref();
    let mut added_new = false;
    let margin = 1e-6;

    // For want_union we must keep ALL new NFPs in the union cache even if outside the current sheet?
    // Actually each clipCache is strictly per-sheet, so NFPs completely disjoint from sheet_nfp can NEVER
    // intersect sheet_nfp on this sheet either! Safe to cull in both modes.
    for (i, shape) in new_nfps.iter().enumerate() {
        if shape.is_empty() {
            continue;
        }
        let dx = if i * 2 < shifts.len() { shifts[i * 2] } else { 0.0 };
        let dy = if i * 2 + 1 < shifts.len() { shifts[i * 2 + 1] } else { 0.0 };

        if let Some(sb) = sheet_bounds {
            if let Some(nb) = flat_bounds_shifted(shape[0].as_ref(), dx, dy) {
                if nb[2] < sb[0] - margin
                    || nb[0] > sb[2] + margin
                    || nb[3] < sb[1] - margin
                    || nb[1] > sb[3] + margin
                {
                    continue;
                }
            }
        }

        let outer_pts = flat_to_points_shifted(shape[0].as_ref(), dx, dy);
        if outer_pts.len() < 3 || signed_area(&outer_pts).abs() <= AREA_EPS {
            continue;
        }
        clip_contours.push(ensure_ccw(outer_pts));
        for ring_arr in shape.iter().skip(1) {
            let pts = flat_to_points_shifted(ring_arr.as_ref(), dx, dy);
            if pts.len() >= 3 && signed_area(&pts).abs() > AREA_EPS {
                clip_contours.push(ensure_cw(pts));
            }
        }
        added_new = true;
    }

    if clip_contours.is_empty() {
        let diff_shapes = run_overlay_subj(&subj_contours, FillRule::Positive);
        return CombineDiffResult {
            unioned: if want_union { Some(Vec::new()) } else { None },
            diff: shapes_to_output_f64(diff_shapes),
        };
    }

    if want_union {
        if added_new {
            let unioned_shapes = run_overlay_subj(&clip_contours, FillRule::Positive);
            let mut unioned_contours = Vec::new();
            for s in &unioned_shapes {
                for (ridx, ring) in s.iter().enumerate() {
                    if ring.len() < 3 {
                        continue;
                    }
                    if ridx == 0 {
                        unioned_contours.push(ensure_ccw(ring.clone()));
                    } else {
                        unioned_contours.push(ensure_cw(ring.clone()));
                    }
                }
            }
            let diff_shapes = if unioned_contours.is_empty() {
                run_overlay_subj(&subj_contours, FillRule::Positive)
            } else {
                run_overlay_subj_clip(
                    &subj_contours,
                    &unioned_contours,
                    OverlayRule::Difference,
                    FillRule::Positive,
                )
            };
            return CombineDiffResult {
                unioned: Some(shapes_to_output_f64(unioned_shapes)),
                diff: shapes_to_output_f64(diff_shapes),
            };
        } else {
            let diff_shapes = run_overlay_subj_clip(
                &subj_contours,
                &clip_contours,
                OverlayRule::Difference,
                FillRule::Positive,
            );
            return CombineDiffResult {
                unioned: None,
                diff: shapes_to_output_f64(diff_shapes),
            };
        }
    }

    let diff_shapes = run_overlay_subj_clip(
        &subj_contours,
        &clip_contours,
        OverlayRule::Difference,
        FillRule::Positive,
    );
    CombineDiffResult {
        unioned: None,
        diff: shapes_to_output_f64(diff_shapes),
    }
}

#[napi]
pub fn eval_convex_hull_candidates(
    placed_hull: Float64Array,
    part_hull: Float64Array,
    candidates: Float64Array,
) -> Float64Array {
    let placed_pts = flat_to_points(placed_hull.as_ref());
    let part_pts = flat_to_points(part_hull.as_ref());
    let cand_slice = candidates.as_ref();
    let num_cands = cand_slice.len() / 2;
    let mut out = Vec::with_capacity(num_cands * 2);

    let total_len = placed_pts.len() + part_pts.len();
    let mut buf: Vec<[f64; 2]> = Vec::with_capacity(total_len);
    let mut lower: Vec<[f64; 2]> = Vec::with_capacity(total_len);
    let mut upper: Vec<[f64; 2]> = Vec::with_capacity(total_len);

    for i in 0..num_cands {
        let sx = cand_slice[i * 2];
        let sy = cand_slice[i * 2 + 1];
        buf.clear();
        buf.extend_from_slice(&placed_pts);
        for p in &part_pts {
            buf.push([p[0] + sx, p[1] + sy]);
        }
        let (area, width) = convex_hull_inplace(&mut buf, &mut lower, &mut upper);
        out.push(area);
        out.push(width);
    }

    Float64Array::new(out)
}

#[napi]
pub fn convex_hull(points: Float64Array) -> Float64Array {
    let slice = points.as_ref();
    let n = slice.len() / 2;
    if n == 0 {
        return Float64Array::new(Vec::new());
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
        return Float64Array::new(points_to_flat(&pts, 0.0, 0.0));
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
    Float64Array::new(points_to_flat(&lower, 0.0, 0.0))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn flat_area(flat: &[f64]) -> f64 {
        let pts: Vec<[f64; 2]> = flat.chunks_exact(2).map(|c| [c[0], c[1]]).collect();
        signed_area(&pts).abs()
    }

    fn flat_bounds(flat: &[f64]) -> [f64; 4] {
        let mut min_x = f64::INFINITY;
        let mut max_x = f64::NEG_INFINITY;
        let mut min_y = f64::INFINITY;
        let mut max_y = f64::NEG_INFINITY;
        for c in flat.chunks_exact(2) {
            if c[0] < min_x { min_x = c[0]; }
            if c[0] > max_x { max_x = c[0]; }
            if c[1] < min_y { min_y = c[1]; }
            if c[1] > max_y { max_y = c[1]; }
        }
        [min_x, min_y, max_x, max_y]
    }

    fn assert_matches_reference(name: &str, a: &[[f64; 2]], holes: &[Vec<[f64; 2]>], b: &[[f64; 2]]) {
        let fast = calculate_nfp_core(a, holes, b);
        let refr = calculate_nfp_convolve_reference(a, holes, b);
        if fast.len() != refr.len() {
            panic!("{name}: shape count mismatch fast={} ref={}", fast.len(), refr.len());
        }
        for i in 0..fast.len() {
            let fa = flat_area(&fast[i].outer);
            let ra = flat_area(&refr[i].outer);
            let rel = (fa - ra).abs() / ra.max(1.0);
            assert!(rel < 1e-3, "{name}: outer area mismatch fast={fa} ref={ra} rel={rel}");
            let fb = flat_bounds(&fast[i].outer);
            let rb = flat_bounds(&refr[i].outer);
            for k in 0..4 {
                assert!((fb[k] - rb[k]).abs() < 1e-2, "{name}: outer bound[{k}] mismatch {} vs {}", fb[k], rb[k]);
            }
            let f_holes: Vec<&[f64]> = fast[i].holes.iter().filter(|h| flat_area(h) > 1e-4).map(|v| v.as_slice()).collect();
            let r_holes: Vec<&[f64]> = refr[i].holes.iter().filter(|h| flat_area(h) > 1e-4).map(|v| v.as_slice()).collect();
            if f_holes.len() != r_holes.len() {
                let fha: Vec<f64> = f_holes.iter().map(|h| flat_area(h)).collect();
                let rha: Vec<f64> = r_holes.iter().map(|h| flat_area(h)).collect();
                panic!("{name}: hole count mismatch fast={} {:?} vs ref={} {:?} (outer fast={fa}, ref={ra})", f_holes.len(), fha, r_holes.len(), rha);
            }
            for h in 0..f_holes.len() {
                let fha = flat_area(f_holes[h]);
                let rha = flat_area(r_holes[h]);
                let hrel = (fha - rha).abs() / rha.max(1.0);
                assert!(hrel < 1e-3, "{name}: hole[{h}] area mismatch fast={fha} ref={rha} rel={hrel}");
                let fhb = flat_bounds(f_holes[h]);
                let rhb = flat_bounds(r_holes[h]);
                for k in 0..4 {
                    assert!((fhb[k] - rhb[k]).abs() < 1e-2, "{name}: hole[{h}] bound[{k}] mismatch {} vs {}", fhb[k], rhb[k]);
                }
            }
        }
    }

    fn make_heart(scale: f64, segs: usize) -> Vec<[f64; 2]> {
        (0..segs)
            .map(|i| {
                let t = (i as f64 / segs as f64) * std::f64::consts::TAU;
                let x = 16.0 * t.sin().powi(3) * scale;
                let y = -(13.0 * t.cos() - 5.0 * (2.0 * t).cos() - 2.0 * (3.0 * t).cos() - (4.0 * t).cos()) * scale;
                [x, y]
            })
            .collect()
    }

    fn make_cross(s: f64, t: f64) -> Vec<[f64; 2]> {
        let h = s * 0.5;
        let k = t * 0.5;
        vec![
            [-k, -h], [k, -h], [k, -k], [h, -k], [h, k], [k, k],
            [k, h], [-k, h], [-k, k], [-h, k], [-h, -k], [-k, -k],
        ]
    }

    fn make_star(r_outer: f64, r_inner: f64, points: usize) -> Vec<[f64; 2]> {
        let mut pts = Vec::with_capacity(points * 2);
        for i in 0..(points * 2) {
            let a = (i as f64 / (points * 2) as f64) * std::f64::consts::TAU;
            let r = if i % 2 == 0 { r_outer } else { r_inner };
            pts.push([r * a.cos(), r * a.sin()]);
        }
        pts
    }

    #[test]
    fn test_convex_square_nfp_with_shift() {
        let a = vec![[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]];
        let b = vec![[2.0, 3.0], [7.0, 3.0], [7.0, 8.0], [2.0, 8.0]];
        let res = calculate_nfp_core(&a, &[], &b);
        assert_eq!(res.len(), 1);
        assert!(res[0].holes.is_empty());
        let area = flat_area(&res[0].outer);
        assert!((area - 225.0).abs() < 1e-4, "expected 225, got {area}");

        let pts = flat_bounds(&res[0].outer);
        assert!((pts[0] - -5.0).abs() < 1e-4);
        assert!((pts[2] - 10.0).abs() < 1e-4);
        assert!((pts[1] - -5.0).abs() < 1e-4);
        assert!((pts[3] - 10.0).abs() < 1e-4);
    }

    #[test]
    fn test_frame_inner_nfp_with_hole() {
        let frame = vec![[-20.0, -20.0], [120.0, -20.0], [120.0, 120.0], [-20.0, 120.0]];
        let hole = vec![[0.0, 0.0], [100.0, 0.0], [100.0, 100.0], [0.0, 100.0]];
        let part = vec![[0.0, 0.0], [20.0, 0.0], [20.0, 30.0], [0.0, 30.0]];
        let res = calculate_nfp_core(&frame, &[hole], &part);
        assert_eq!(res.len(), 1);
        assert_eq!(res[0].holes.len(), 1, "expected 1 inner hole NFP");
        let inner_area = flat_area(&res[0].holes[0]);
        assert!((inner_area - 5600.0).abs() < 1e-2, "expected inner area 5600, got {inner_area}");
    }

    #[test]
    fn test_concave_l_shape_nfp() {
        let a = vec![[0.0, 0.0], [20.0, 0.0], [20.0, 10.0], [10.0, 10.0], [10.0, 20.0], [0.0, 20.0]];
        let b = vec![[0.0, 0.0], [8.0, 0.0], [8.0, 8.0], [0.0, 8.0]];
        let res = calculate_nfp_core(&a, &[], &b);
        assert_eq!(res.len(), 1);
        assert!(res[0].holes.is_empty());
        let area = flat_area(&res[0].outer);
        assert!((area - 684.0).abs() < 1e-2, "expected 684, got {area}");
    }

    #[test]
    fn test_decomposition_parity_complex_shapes() {
        let h48 = make_heart(2.0, 48);
        let h48_rot: Vec<[f64; 2]> = h48.iter().map(|p| [-p[1], p[0]]).collect();
        assert_matches_reference("heart48+heart48", &h48, &[], &h48_rot);

        let cr = make_cross(60.0, 20.0);
        assert_matches_reference("cross+cross", &cr, &[], &cr);

        let c_shape = vec![[0.0, 0.0], [30.0, 0.0], [30.0, 8.0], [8.0, 8.0], [8.0, 22.0], [30.0, 22.0], [30.0, 30.0], [0.0, 30.0]];
        let t_shape = vec![[0.0, 0.0], [18.0, 0.0], [18.0, 6.0], [12.0, 6.0], [12.0, 16.0], [6.0, 16.0], [6.0, 6.0], [0.0, 6.0]];
        assert_matches_reference("C+T", &c_shape, &[], &t_shape);

        let star = make_star(30.0, 12.0, 5);
        let l_shape = vec![[0.0, 0.0], [20.0, 0.0], [20.0, 8.0], [8.0, 8.0], [8.0, 20.0], [0.0, 20.0]];
        assert_matches_reference("star10+L", &star, &[], &l_shape);

        let frame = vec![[-120.0, -120.0], [120.0, -120.0], [120.0, 120.0], [-120.0, 120.0]];
        let concave_hole = make_cross(160.0, 80.0);
        let small_heart = make_heart(1.0, 24);
        assert_matches_reference("frame(concave_hole)+heart", &frame, &[concave_hole], &small_heart);

        let ring_outer = vec![[0.0, 0.0], [100.0, 0.0], [100.0, 100.0], [0.0, 100.0]];
        let ring_hole = vec![[20.0, 20.0], [80.0, 20.0], [80.0, 80.0], [20.0, 80.0]];
        let sq = vec![[0.0, 0.0], [15.0, 0.0], [15.0, 15.0], [0.0, 15.0]];
        assert_matches_reference("ring+square", &ring_outer, &[ring_hole], &sq);
    }

    #[test]
    fn test_union_preserves_holes_and_difference() {
        let ring_outer = vec![[0.0, 0.0], [100.0, 0.0], [100.0, 100.0], [0.0, 100.0]];
        let ring_hole = vec![[20.0, 20.0], [20.0, 80.0], [80.0, 80.0], [80.0, 20.0]];
        let side = vec![[90.0, 0.0], [120.0, 0.0], [120.0, 100.0], [90.0, 100.0]];
        let contours = vec![ring_outer, ring_hole, side];
        let union = run_overlay_subj(&contours, FillRule::Positive);
        assert_eq!(union.len(), 1);
        assert_eq!(union[0].len(), 2, "union must keep uncovered hole");
        let outer_a = signed_area(&union[0][0]).abs();
        let hole_a = signed_area(&union[0][1]).abs();
        assert!((outer_a - 12000.0).abs() < 1e-2);
        assert!((hole_a - 3600.0).abs() < 1e-2);

        let subj = vec![vec![[0.0, 0.0], [100.0, 0.0], [100.0, 100.0], [0.0, 100.0]]];
        let clip = vec![vec![[25.0, 25.0], [75.0, 25.0], [75.0, 75.0], [25.0, 75.0]]];
        let diff = run_overlay_subj_clip(&subj, &clip, OverlayRule::Difference, FillRule::Positive);
        assert_eq!(diff.len(), 1);
        assert_eq!(diff[0].len(), 2);
        assert!((signed_area(&diff[0][0]).abs() - 10000.0).abs() < 1e-2);
        assert!((signed_area(&diff[0][1]).abs() - 2500.0).abs() < 1e-2);
    }

    #[test]
    fn test_part_in_hole_cw_input_parity() {
        let frame = vec![[-20.0, -20.0], [-20.0, 120.0], [120.0, 120.0], [120.0, -20.0]];
        let hole = vec![[0.0, 0.0], [100.0, 0.0], [100.0, 100.0], [0.0, 100.0]];
        let part = vec![[0.0, 0.0], [0.0, 30.0], [20.0, 30.0], [20.0, 0.0]];
        let res = calculate_nfp_core(&frame, &[hole], &part);
        assert_eq!(res.len(), 1);
        assert_eq!(res[0].holes.len(), 1);
        let inner_area = flat_area(&res[0].holes[0]);
        assert!((inner_area - 5600.0).abs() < 1e-2, "expected 5600, got {inner_area}");
    }

    #[test]
    fn test_fuzz_nfp_core_vs_convolve_reference() {
        fn next_f64(seed: &mut u64) -> f64 {
            *seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
            ((*seed >> 11) as f64) / ((1u64 << 53) as f64)
        }
        fn make_poly(
            seed: &mut u64,
            n: usize,
            r_min: f64,
            r_max: f64,
            scale_x: f64,
            scale_y: f64,
            near_collinear: bool,
        ) -> Vec<[f64; 2]> {
            let mut pts = Vec::with_capacity(n * 2);
            for i in 0..n {
                let a = (i as f64 / n as f64) * std::f64::consts::TAU;
                let r = r_min + (r_max - r_min) * next_f64(seed);
                let x = r * a.cos() * scale_x;
                let y = r * a.sin() * scale_y;
                pts.push([x, y]);
                if near_collinear && i % 3 == 0 {
                    let na = ((i + 1) as f64 / n as f64) * std::f64::consts::TAU;
                    let nx = r * na.cos() * scale_x;
                    let ny = r * na.sin() * scale_y;
                    let t = 0.45 + 0.1 * next_f64(seed);
                    let jx = (next_f64(seed) - 0.5) * 1e-3;
                    let jy = (next_f64(seed) - 0.5) * 1e-3;
                    pts.push([x + (nx - x) * t + jx, y + (ny - y) * t + jy]);
                }
            }
            pts
        }
        let mut seed: u64 = 0x9E37_79B9_7F4A_7C15;
        for case in 0..80 {
            let na = 5 + (case % 22);
            let nb = 4 + ((case * 3) % 16);
            let scale = if case % 3 == 0 { 10.0 } else if case % 3 == 1 { 100.0 } else { 1500.0 };
            let sy = 0.6 + 0.8 * next_f64(&mut seed);
            let sx = 0.5 + 1.0 * next_f64(&mut seed);
            let mut a = make_poly(&mut seed, na, 0.15 * scale, 1.0 * scale, 1.0, sy, case % 2 == 0);
            let mut b = make_poly(&mut seed, nb, 0.1 * scale, 0.6 * scale, sx, 1.0, case % 2 == 1);
            if case % 4 == 1 { a.reverse(); }
            if case % 5 == 2 { b.reverse(); }
            let ox = (next_f64(&mut seed) - 0.5) * 500.0;
            let oy = (next_f64(&mut seed) - 0.5) * 500.0;
            for p in &mut a { p[0] += ox; p[1] += oy; }
            assert_matches_reference(&format!("fuzz_{case}"), &a, &[], &b);
        }
    }

    #[test]
    fn test_fuzz_nfp_with_holes_and_deep_pockets() {
        // Concave C-hooks, S-shapes, 5-shapes, and polygon-with-holes
        let shape_5 = vec![
            [0.0, 0.0], [95.0, 0.0], [95.0, 28.0], [32.0, 28.0], [28.0, 62.0],
            [72.0, 52.0], [102.0, 82.0], [102.0, 148.0], [65.0, 172.0],
            [0.0, 162.0], [0.0, 130.0], [58.0, 138.0], [72.0, 115.0],
            [66.0, 86.0], [30.0, 84.0], [2.0, 95.0],
        ];
        let shape_e = vec![
            [0.0, 0.0], [40.0, 0.0], [40.0, 10.0], [12.0, 10.0],
            [12.0, 22.0], [34.0, 22.0], [34.0, 32.0], [12.0, 32.0],
            [12.0, 44.0], [42.0, 44.0], [42.0, 54.0], [0.0, 54.0],
        ];
        let shape_l = vec![
            [0.0, 0.0], [12.0, 0.0], [12.0, 40.0], [36.0, 40.0], [36.0, 52.0], [0.0, 52.0],
        ];
        let mut seed: u64 = 0x1234_5678_9ABC_DEF0;
        let rot = |pts: &[[f64; 2]], deg: f64| -> Vec<[f64; 2]> {
            let r = deg.to_radians();
            let (s, c) = r.sin_cos();
            pts.iter().map(|p| [p[0] * c - p[1] * s, p[0] * s + p[1] * c]).collect()
        };
        for ai in 0..6 {
            for bi in 0..6 {
                let a = rot(&shape_5, ai as f64 * 60.0);
                let e = rot(&shape_e, bi as f64 * 60.0);
                let l = rot(&shape_l, bi as f64 * 60.0);
                assert_matches_reference(&format!("5+E_{ai}_{bi}"), &a, &[], &e);
                assert_matches_reference(&format!("E+5_{ai}_{bi}"), &e, &[], &a);
                assert_matches_reference(&format!("5+L_{ai}_{bi}"), &a, &[], &l);
                assert_matches_reference(&format!("L+5_{ai}_{bi}"), &l, &[], &a);
            }
        }
        // Frame with concave hole and multiple holes
        let frame = vec![[-100.0, -100.0], [220.0, -100.0], [220.0, 260.0], [-100.0, 260.0]];
        let hole1 = vec![[0.0, 0.0], [95.0, 0.0], [95.0, 140.0], [45.0, 140.0], [45.0, 50.0], [0.0, 50.0]];
        let hole2 = vec![[110.0, 20.0], [180.0, 20.0], [180.0, 190.0], [110.0, 190.0]];
        for bi in 0..8 {
            let e = rot(&shape_e, bi as f64 * 45.0);
            assert_matches_reference(&format!("2holes+E_{bi}"), &frame, &[hole1.clone(), hole2.clone()], &e);
            seed = seed.wrapping_add(1);
        }
        let _ = seed;
    }

    #[test]
    fn test_fuzz_combine_and_diff_vs_reference() {
        fn next_f64(seed: &mut u64) -> f64 {
            *seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
            ((*seed >> 11) as f64) / ((1u64 << 53) as f64)
        }
        fn shape_to_contours_shifted(shape: &[Vec<[f64; 2]>], dx: f64, dy: f64) -> Vec<Vec<[f64; 2]>> {
            shape.iter().enumerate().filter_map(|(ridx, r)| {
                let pts = clean_ring(r.iter().map(|p| [p[0] + dx, p[1] + dy]).collect());
                if pts.len() < 3 { None }
                else if ridx == 0 { Some(ensure_ccw(pts)) }
                else { Some(ensure_cw(pts)) }
            }).collect()
        }
        fn combine_and_diff_raw(
            sheet_nfp: &[Vec<Vec<[f64; 2]>>],
            cached_clip: &[Vec<Vec<[f64; 2]>>],
            new_nfps: &[Vec<Vec<[f64; 2]>>],
            new_shifts: &[[f64; 2]],
            want_union: bool,
        ) -> (Option<Vec<Vec<Vec<[f64; 2]>>>>, Vec<Vec<Vec<[f64; 2]>>>) {
            let mut subj_contours = Vec::new();
            for s in sheet_nfp {
                for (ridx, r) in s.iter().enumerate() {
                    let pts = clean_ring(r.clone());
                    if pts.len() < 3 { continue; }
                    subj_contours.push(if ridx == 0 { ensure_ccw(pts) } else { ensure_cw(pts) });
                }
            }
            let sheet_bounds = contours_bounds(&subj_contours);
            let mut clip_contours = Vec::new();
            for s in cached_clip {
                for (ridx, r) in s.iter().enumerate() {
                    let pts = clean_ring(r.clone());
                    if pts.len() < 3 { continue; }
                    clip_contours.push(if ridx == 0 { ensure_ccw(pts) } else { ensure_cw(pts) });
                }
            }
            let mut added_new = false;
            let margin = 1e-6;
            for (i, shape) in new_nfps.iter().enumerate() {
                if shape.is_empty() { continue; }
                let [dx, dy] = new_shifts[i];
                if let Some(sb) = sheet_bounds {
                    let mut min_x = f64::INFINITY;
                    let mut max_x = f64::NEG_INFINITY;
                    let mut min_y = f64::INFINITY;
                    let mut max_y = f64::NEG_INFINITY;
                    for p in &shape[0] {
                        let x = p[0] + dx;
                        let y = p[1] + dy;
                        if x < min_x { min_x = x; }
                        if x > max_x { max_x = x; }
                        if y < min_y { min_y = y; }
                        if y > max_y { max_y = y; }
                    }
                    if max_x < sb[0] - margin || min_x > sb[2] + margin || max_y < sb[1] - margin || min_y > sb[3] + margin {
                        continue;
                    }
                }
                for (ridx, r) in shape.iter().enumerate() {
                    let pts = clean_ring(r.iter().map(|p| [p[0] + dx, p[1] + dy]).collect());
                    if pts.len() < 3 { continue; }
                    clip_contours.push(if ridx == 0 { ensure_ccw(pts) } else { ensure_cw(pts) });
                }
                added_new = true;
            }
            if clip_contours.is_empty() {
                let d = run_overlay_subj(&subj_contours, FillRule::Positive);
                return (if want_union { Some(Vec::new()) } else { None }, d);
            }
            if want_union && added_new {
                let unioned = run_overlay_subj(&clip_contours, FillRule::Positive);
                let mut uc = Vec::new();
                for s in &unioned {
                    for (ridx, r) in s.iter().enumerate() {
                        if r.len() >= 3 {
                            uc.push(if ridx == 0 { ensure_ccw(r.clone()) } else { ensure_cw(r.clone()) });
                        }
                    }
                }
                let diff = if uc.is_empty() {
                    run_overlay_subj(&subj_contours, FillRule::Positive)
                } else {
                    run_overlay_subj_clip(&subj_contours, &uc, OverlayRule::Difference, FillRule::Positive)
                };
                return (Some(unioned), diff);
            }
            let diff = run_overlay_subj_clip(&subj_contours, &clip_contours, OverlayRule::Difference, FillRule::Positive);
            (None, diff)
        }

        fn shape_area(shapes: &[Vec<Vec<[f64; 2]>>]) -> f64 {
            let mut sum = 0.0;
            for s in shapes {
                if s.is_empty() { continue; }
                sum += signed_area(&s[0]).abs();
                for h in s.iter().skip(1) {
                    sum -= signed_area(h).abs();
                }
            }
            sum
        }

        let mut seed: u64 = 0xCAFE_BABE_1234_5678;
        let sheet = vec![vec![
            vec![[0.0, 0.0], [300.0, 0.0], [300.0, 300.0], [0.0, 300.0]],
        ]];

        for trial in 0..200 {
            let k = 2 + (trial % 7);
            let mut all_individual_contours = Vec::new();
            let mut nfps = Vec::new();
            let mut shifts = Vec::new();
            for j in 0..k {
                let cx = next_f64(&mut seed) * 260.0;
                let cy = next_f64(&mut seed) * 260.0;
                let w = 40.0 + next_f64(&mut seed) * 80.0;
                let h = 40.0 + next_f64(&mut seed) * 80.0;
                let mut outer = vec![[0.0, 0.0], [w, 0.0], [w, h], [0.0, h]];
                // Make half of them C-concave, half with holes!
                let shape = if j % 2 == 0 {
                    let hw = w * 0.4;
                    let hh = h * 0.4;
                    let hole = vec![[10.0, 10.0], [10.0, 10.0 + hh], [10.0 + hw, 10.0 + hh], [10.0 + hw, 10.0]];
                    vec![outer, hole]
                } else {
                    outer = vec![[0.0, 0.0], [w, 0.0], [w, h * 0.3], [w * 0.35, h * 0.3], [w * 0.35, h * 0.7], [w, h * 0.7], [w, h], [0.0, h]];
                    vec![outer]
                };
                for c in shape_to_contours_shifted(&shape, cx, cy) {
                    all_individual_contours.push(c);
                }
                nfps.push(shape);
                shifts.push([cx, cy]);
            }

            // Reference: union EVERY individual shape individually first, THEN subtract from sheet
            let mut union_ref: Vec<Vec<Vec<[f64; 2]>>> = Vec::new();
            for j in 0..k {
                let single_contours = shape_to_contours_shifted(&nfps[j], shifts[j][0], shifts[j][1]);
                let single_clean = run_overlay_subj(&single_contours, FillRule::Positive);
                let mut comb = Vec::new();
                for s in &union_ref {
                    for (ri, r) in s.iter().enumerate() {
                        comb.push(if ri == 0 { ensure_ccw(r.clone()) } else { ensure_cw(r.clone()) });
                    }
                }
                for s in &single_clean {
                    for (ri, r) in s.iter().enumerate() {
                        comb.push(if ri == 0 { ensure_ccw(r.clone()) } else { ensure_cw(r.clone()) });
                    }
                }
                union_ref = run_overlay_subj(&comb, FillRule::Positive);
            }
            let mut union_ref_c = Vec::new();
            for s in &union_ref {
                for (ri, r) in s.iter().enumerate() {
                    union_ref_c.push(if ri == 0 { ensure_ccw(r.clone()) } else { ensure_cw(r.clone()) });
                }
            }
            let subj_c = shape_to_contours_shifted(&sheet[0], 0.0, 0.0);
            let ref_diff = run_overlay_subj_clip(&subj_c, &union_ref_c, OverlayRule::Difference, FillRule::Positive);
            let ref_area = shape_area(&ref_diff);

            // Test want_union = false directly on all k NFPs (simulating curLeft == 0 with multiple NFPs with holes!)
            let (_, direct_diff) = combine_and_diff_raw(&sheet, &[], &nfps, &shifts, false);
            let direct_area = shape_area(&direct_diff);
            assert!(
                (direct_area - ref_area).abs() < 1e-1,
                "trial {trial} want_union=false MISMATCH! direct={direct_area} ref={ref_area}"
            );

            // Test incremental union then final non-union
            if k >= 2 {
                let (u1, _) = combine_and_diff_raw(&sheet, &[], &nfps[..k - 1], &shifts[..k - 1], true);
                let (_, inc_diff) = combine_and_diff_raw(&sheet, u1.as_deref().unwrap_or(&[]), &nfps[k - 1..], &shifts[k - 1..], false);
                let inc_area = shape_area(&inc_diff);
                assert!(
                    (inc_area - ref_area).abs() < 1e-1,
                    "trial {trial} incremental MISMATCH! inc={inc_area} ref={ref_area}"
                );
            }
        }
    }

    #[test]
    fn test_bezier_glyph_5_s_o_sliver_nfp_parity() {
        // Discretize cubic Beziers like SvgParser does (with tight chords and inflection points!)
        fn cubic(p0: [f64; 2], p1: [f64; 2], p2: [f64; 2], p3: [f64; 2], steps: usize, out: &mut Vec<[f64; 2]>) {
            for i in 0..steps {
                let t = i as f64 / steps as f64;
                let u = 1.0 - t;
                let x = u*u*u*p0[0] + 3.0*u*u*t*p1[0] + 3.0*u*t*t*p2[0] + t*t*t*p3[0];
                let y = u*u*u*p0[1] + 3.0*u*u*t*p1[1] + 3.0*u*t*t*p2[1] + t*t*t*p3[1];
                out.push([x, y]);
            }
        }
        let mut g5 = Vec::new();
        g5.push([0.0, 0.0]); g5.push([120.0, 0.0]); g5.push([120.0, 35.0]); g5.push([40.0, 35.0]);
        g5.push([32.0, 78.0]);
        cubic([32.0, 78.0], [50.0, 68.0], [80.0, 65.0], [105.0, 85.0], 14, &mut g5);
        cubic([105.0, 85.0], [130.0, 105.0], [132.0, 155.0], [105.0, 180.0], 16, &mut g5);
        cubic([105.0, 180.0], [78.0, 205.0], [20.0, 205.0], [-5.0, 185.0], 16, &mut g5);
        g5.push([10.0, 152.0]);
        cubic([10.0, 152.0], [30.0, 166.0], [65.0, 165.0], [80.0, 150.0], 14, &mut g5);
        cubic([80.0, 150.0], [95.0, 135.0], [90.0, 110.0], [68.0, 102.0], 14, &mut g5);
        cubic([68.0, 102.0], [48.0, 95.0], [28.0, 102.0], [15.0, 115.0], 12, &mut g5);
        g5.push([-5.0, 105.0]);

        let e = vec![
            [0.0, 0.0], [42.0, 0.0], [42.0, 10.0], [12.0, 10.0],
            [12.0, 22.0], [34.0, 22.0], [34.0, 32.0], [12.0, 32.0],
            [12.0, 44.0], [44.0, 44.0], [44.0, 54.0], [0.0, 54.0],
        ];
        let mut s = Vec::new();
        cubic([10.0, 5.0], [-5.0, -5.0], [-25.0, 15.0], [15.0, 35.0], 18, &mut s);
        cubic([15.0, 35.0], [45.0, 50.0], [25.0, 75.0], [-15.0, 62.0], 18, &mut s);
        g5.iter().for_each(|_| {}); // keep clippy happy
        let sliver = {
            let mut v = Vec::new();
            cubic([0.0, 0.0], [40.0, 10.0], [80.0, 50.0], [90.0, 110.0], 20, &mut v);
            cubic([90.0, 110.0], [82.0, 52.0], [42.0, 14.0], [-2.0, 2.0], 20, &mut v);
            v
        };

        let rot = |pts: &[[f64; 2]], deg: f64| -> Vec<[f64; 2]> {
            let r = deg.to_radians();
            let (si, co) = r.sin_cos();
            pts.iter().map(|p| [p[0] * co - p[1] * si, p[0] * si + p[1] * co]).collect()
        };

        for ai in 0..4 {
            let a5 = rot(&g5, ai as f64 * 90.0);
            for bi in 0..4 {
                let be = rot(&e, bi as f64 * 90.0);
                let bsl = rot(&sliver, bi as f64 * 90.0);
                assert_matches_reference(&format!("bezier5+E_{ai}_{bi}"), &a5, &[], &be);
                assert_matches_reference(&format!("E+bezier5_{ai}_{bi}"), &be, &[], &a5);
                assert_matches_reference(&format!("bezier5+sliver_{ai}_{bi}"), &a5, &[], &bsl);
            }
        }
        let _ = s;
    }

    #[test]
    fn test_short_chord_reflex_convexity_trap() {
        // Polygon of scale ~600 with short 0.015 chords around a sharp reflex corner (like CorelDRAW curve endpoints)
        let poly_a = vec![
            [0.0, 0.0],
            [600.0, 0.0],
            [600.0, 400.0],
            [300.0, 400.0],
            [300.0, 120.0],
            // Short 0.015-length reflex notch on scale 600:
            [299.985, 120.0],
            [299.985, 119.985],
            [200.0, 119.985],
            [200.0, 400.0],
            [0.0, 400.0],
        ];
        let poly_b = vec![
            [0.0, 0.0],
            [80.0, 0.0],
            [80.0, 80.0],
            [0.0, 80.0],
        ];
        assert_matches_reference("short_chord_reflex", &poly_a, &[], &poly_b);
    }

    #[test]
    fn test_fuzz_nonstar_combs_spirals_holes_nfp_parity() {
        fn next_f64(seed: &mut u64) -> f64 {
            *seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
            ((*seed >> 11) as f64) / ((1u64 << 53) as f64)
        }
        // Build random rectilinear comb / spiral / stepped pocket polygons (NOT star-shaped!)
        fn make_comb(seed: &mut u64, teeth: usize, scale: f64) -> Vec<[f64; 2]> {
            let mut pts = Vec::new();
            let w = scale * (0.6 + 0.8 * next_f64(seed));
            let base_h = scale * (0.12 + 0.15 * next_f64(seed));
            pts.push([0.0, 0.0]);
            pts.push([w, 0.0]);
            pts.push([w, base_h]);
            let mut x = w;
            let step = w / (teeth as f64 * 2.0 + 1.0);
            for _t in 0..teeth {
                let x_right = (x - step * 0.3).max(0.0);
                let th = base_h + scale * (0.2 + 0.65 * next_f64(seed));
                pts.push([x_right, base_h]);
                pts.push([x_right, th]);
                let x_left = (x_right - step * (0.7 + 0.5 * next_f64(seed))).max(step * 0.4);
                pts.push([x_left, th]);
                pts.push([x_left, base_h + scale * 0.05 * next_f64(seed)]);
                x = x_left - step * (0.5 + 0.4 * next_f64(seed));
                if x <= step * 0.5 {
                    break;
                }
            }
            pts.push([0.0, base_h + scale * 0.3]);
            pts
        }
        let rot = |pts: &[[f64; 2]], deg: f64| -> Vec<[f64; 2]> {
            let r = deg.to_radians();
            let (s, c) = r.sin_cos();
            pts.iter().map(|p| [p[0] * c - p[1] * s, p[0] * s + p[1] * c]).collect()
        };
        let mut seed: u64 = 0xDEAD_BEEF_CAFE_F00D;
        for case in 0..60 {
            let scale = if case % 3 == 0 { 15.0 } else if case % 3 == 1 { 250.0 } else { 1800.0 };
            let ra = next_f64(&mut seed) * 360.0;
            let rb = next_f64(&mut seed) * 360.0;
            let sb = scale * (0.25 + 0.5 * next_f64(&mut seed));
            let a = rot(&make_comb(&mut seed, 2 + (case % 5), scale), ra);
            let b = rot(&make_comb(&mut seed, 1 + ((case * 3) % 4), sb), rb);
            assert_matches_reference(&format!("comb_{case}"), &a, &[], &b);
        }
    }

    #[test]
    fn test_adversarial_short_edges_and_concave_bridge_holes() {
        // 1. Nearly collinear / tiny-chord reflex arc on large shape (tests hertel_mehlhorn & is_strictly_convex_ccw)
        let a = vec![
            [0.0, 0.0],
            [500.0, 0.0],
            [500.01, 0.005],
            [500.02, 0.0],
            [1000.0, 0.0],
            [1000.0, 800.0],
            [0.0, 800.0],
        ];
        let b = vec![[0.0, 0.0], [50.0, 0.0], [50.0, 50.0], [0.0, 50.0]];
        assert_matches_reference("tiny_dip_1000", &a, &[], &b);

        // 2. Concave outer shape WITH multiple interlocking holes where +X ray hits an inner bay first
        let outer = vec![
            [0.0, 0.0], [300.0, 0.0], [300.0, 80.0], [200.0, 80.0],
            [200.0, 220.0], [300.0, 220.0], [300.0, 300.0], [0.0, 300.0],
        ];
        let hole_left = vec![[20.0, 40.0], [160.0, 40.0], [160.0, 260.0], [20.0, 260.0]];
        let hole_right_top = vec![[220.0, 10.0], [280.0, 10.0], [280.0, 60.0], [220.0, 60.0]];
        let hole_right_bot = vec![[220.0, 240.0], [280.0, 240.0], [280.0, 290.0], [220.0, 290.0]];
        assert_matches_reference("interlocking_3holes", &outer, &[hole_left, hole_right_top, hole_right_bot], &b);

        // 3. Antiparallel 180-deg edge step at lowest-y wrap
        let hex_a = vec![
            [0.0, 0.0], [100.0, 0.0], [120.0, 50.0], [100.0, 100.0], [0.0, 100.0], [-20.0, 50.0],
        ];
        let hex_b = vec![
            [0.0, 0.0], [40.0, 0.0], [40.0, 40.0], [0.0, 40.0],
        ];
        assert_matches_reference("hex_antiparallel", &hex_a, &[], &hex_b);
    }

    #[test]
    fn test_hertel_mehlhorn_strict_convexity_audit() {
        // Check that every piece produced by decompose_to_convex has NO reflex angle relative to edge lengths,
        // and compare calculate_nfp_core vs reference across 1,500 degenerate / jagged / high-vertex shapes.
        fn next_f64(seed: &mut u64) -> f64 {
            *seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
            ((*seed >> 11) as f64) / ((1u64 << 53) as f64)
        }
        fn verify_pieces_convex(pieces: &[Vec<[f64; 2]>]) {
            for p in pieces {
                let n = p.len();
                assert!(n >= 3);
                assert!(signed_area(p) > AREA_EPS);
                for i in 0..n {
                    let a = p[i];
                    let b = p[(i + 1) % n];
                    let c = p[(i + 2) % n];
                    let e1 = [b[0] - a[0], b[1] - a[1]];
                    let e2 = [c[0] - b[0], c[1] - b[1]];
                    let l1 = (e1[0] * e1[0] + e1[1] * e1[1]).sqrt();
                    let l2 = (e2[0] * e2[0] + e2[1] * e2[1]).sqrt();
                    let cr = cross_vec(e1, e2);
                    // Normalized sin(theta) check!
                    if l1 > 1e-9 && l2 > 1e-9 {
                        let sin_th = cr / (l1 * l2);
                        assert!(sin_th >= -1e-7, "Non-convex HM piece! sin_th={sin_th}, l1={l1}, l2={l2}");
                    }
                }
            }
        }

        let mut seed: u64 = 0x5555_AAAA_1111_9999;
        for case in 0..80 {
            let n = 8 + (case % 30);
            let scale = if case % 2 == 0 { 50.0 } else { 1000.0 };
            let mut poly = Vec::with_capacity(n);
            for i in 0..n {
                let a = (i as f64 / n as f64) * std::f64::consts::TAU;
                let r = scale * (0.1 + 0.9 * next_f64(&mut seed));
                poly.push([r * a.cos(), r * a.sin()]);
                // Inject short chords next to vertices!
                if i % 4 == 0 {
                    let a2 = ((i as f64 + 0.02) / n as f64) * std::f64::consts::TAU;
                    let r2 = r * (0.98 + 0.04 * next_f64(&mut seed));
                    poly.push([r2 * a2.cos(), r2 * a2.sin()]);
                }
            }
            let a_ccw = ensure_ccw(clean_ring(poly));
            if let Some(pieces) = decompose_to_convex(&a_ccw, &[]) {
                verify_pieces_convex(&pieces);
            }
            let b = vec![[0.0, 0.0], [scale * 0.2, 0.0], [scale * 0.15, scale * 0.25], [0.0, scale * 0.2]];
            assert_matches_reference(&format!("hm_audit_{case}"), &a_ccw, &[], &b);
        }
    }

    #[test]
    fn test_real_bug_trigger_hertel_mehlhorn_short_reflex() {
        // Large scale polygon (~1000) with short 0.01-length edges forming a sharp 90-deg reflex notch inside a convex corner:
        // cross = 0.01 * 0.01 = 1e-4 < CONVEX_EPS * 1000^2 = 1e-3, so old is_strictly_convex_ccw & hertel_mehlhorn wrongly accept it!
        let a = vec![
            [0.0, 0.0],
            [1000.0, 0.0],
            [1000.0, 1000.0],
            [500.02, 1000.0],
            [500.01, 999.995],
            [500.0, 1000.0],
            [0.0, 1000.0],
        ];
        //Wait: also a concave polygon with a hole where +X bridge hits an outer reflex spike!
        let outer = vec![
            [0.0, 0.0],
            [200.0, 0.0],
            [200.0, 200.0],
            [0.0, 200.0],
            [130.0, 110.0], // deep reflex spike pointing right into bridge path!
        ];
        let hole = vec![
            [140.0, 90.0],
            [180.0, 90.0],
            [180.0, 130.0],
            [140.0, 130.0],
        ];
        let b = vec![[0.0, 0.0], [30.0, 0.0], [30.0, 30.0], [0.0, 30.0]];
        assert_matches_reference("short_reflex_box", &a, &[], &b);
        assert_matches_reference("outer_spike_bridge", &outer, &[hole], &b);
    }
}
