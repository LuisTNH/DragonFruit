//! Tauri commands over the overhang classifier in `dragonfruit-mesh-scan`.

pub use dragonfruit_mesh_scan::overhang::*;

/// Tauri IPC command: weld a world-space triangle soup (9 floats per triangle)
/// and classify overhang regions with projected-footprint masks. Stateless —
/// no model cache. Mirrors `scan_mesh_minima`'s shape.
///
/// Also emits the topple report ([`compute_stability_report`]) on the same
/// welded soup. This command is the one every model passes through — the
/// sideload path re-classifies here because its triangle ids do not match the
/// rendered geometry, and the client-side fallback has nowhere else to run —
/// so the report is logged here rather than from `scan_islands_from_path`.
#[tauri::command]
pub async fn scan_overhangs(
    positions: Vec<f32>,
    self_support_angle_deg: f32,
    px_mm: f32,
    label: Option<String>,
    has_raft: Option<bool>,
) -> Result<OverhangScan, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (regions, report) = overhang_and_stability_from_soup(
            &positions,
            self_support_angle_deg,
            px_mm,
            has_raft.unwrap_or(false),
        );
        if let Some(report) = &report {
            log::info!(
                "[stability] {}: {}",
                label.as_deref().unwrap_or("world soup"),
                report.to_log_line(),
            );
            if !regions.is_empty() {
                log::info!(
                    "[stability] regions by drag moment (pose total {:.0}mm³): {}",
                    report.drag_moment_mm3,
                    region_moment_ranking(&regions, report.drag_moment_mm3, 4),
                );
            }
        }
        log::info!(
            "[overhang] scan complete: {} regions from {} triangles",
            regions.len(),
            positions.len() / 9,
        );
        Ok(OverhangScan {
            regions,
            stability: report,
        })
    })
    .await
    .map_err(|e| format!("Overhang scan task panicked: {e}"))?
}

/// Tauri IPC command: classify the stored world-space triangle soup.
///
/// The returned triangle ids index the frontend geometry and the command consumes its stored soup.
#[tauri::command]
pub async fn scan_overhangs_staged(
    mesh_id: String,
    self_support_angle_deg: f32,
    px_mm: f32,
    label: Option<String>,
    has_raft: Option<bool>,
) -> Result<OverhangScan, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let soup = crate::take_stored_soup(&mesh_id, "Staged overhang scan")?;
        let (regions, report) = overhang_and_stability_from_soup(
            &soup,
            self_support_angle_deg,
            px_mm,
            has_raft.unwrap_or(false),
        );
        if let Some(report) = &report {
            log::info!(
                "[stability] {}: {}",
                label.as_deref().unwrap_or("world soup"),
                report.to_log_line(),
            );
            if !regions.is_empty() {
                log::info!(
                    "[stability] regions by drag moment (pose total {:.0}mm?): {}",
                    report.drag_moment_mm3,
                    region_moment_ranking(&regions, report.drag_moment_mm3, 4),
                );
            }
        }
        log::info!(
            "[overhang] staged scan complete: {} regions from {} triangles",
            regions.len(),
            soup.len() / 9,
        );
        Ok(OverhangScan {
            regions,
            stability: report,
        })
    })
    .await
    .map_err(|e| format!("Staged overhang scan task panicked: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store_soup(owner: &str, soup: &[f32]) -> String {
        use crate::mesh_store::{self, Entry, Owner};
        let bytes = soup.iter().flat_map(|v| v.to_le_bytes()).collect();
        mesh_store::global().put(Owner::Frontend(owner.to_string()), Entry::Soup(bytes))
    }

    fn cube_soup() -> Vec<f32> {
        let vertices = [
            [0.0, 0.0, 0.0],
            [10.0, 0.0, 0.0],
            [10.0, 10.0, 0.0],
            [0.0, 10.0, 0.0],
            [0.0, 0.0, 10.0],
            [10.0, 0.0, 10.0],
            [10.0, 10.0, 10.0],
            [0.0, 10.0, 10.0],
        ];
        let faces = [
            [0, 2, 1],
            [0, 3, 2],
            [4, 5, 6],
            [4, 6, 7],
            [0, 1, 5],
            [0, 5, 4],
            [1, 2, 6],
            [1, 6, 5],
            [2, 3, 7],
            [2, 7, 6],
            [3, 0, 4],
            [3, 4, 7],
        ];
        faces
            .into_iter()
            .flat_map(|face| face.into_iter().flat_map(|i| vertices[i]))
            .collect()
    }

    fn scan_stored(mesh_id: String) -> Result<OverhangScan, String> {
        tauri::async_runtime::block_on(scan_overhangs_staged(mesh_id, 45.0, 0.5, None, None))
    }

    #[test]
    fn an_overhang_scan_consumes_its_stored_soup() {
        let id = store_soup("overhang-consumes", &cube_soup());
        scan_stored(id.clone()).unwrap();
        assert!(scan_stored(id)
            .unwrap_err()
            .starts_with("mesh-store/unknown"));
    }

    #[test]
    fn an_overhang_scan_on_the_wrong_id_says_why() {
        use crate::mesh_store::{self, Entry, Owner};
        let store = mesh_store::global();
        let buffer = store.put(
            Owner::Frontend("overhang-errors".into()),
            Entry::Buffer(vec![0; 36]),
        );
        assert!(scan_stored(buffer.clone())
            .unwrap_err()
            .starts_with("mesh-store/wrong_kind"));
        assert!(store.read_bytes(&buffer).is_ok());

        let ragged = store_soup("overhang-errors", &[0.0; 10]);
        assert!(scan_stored(ragged)
            .unwrap_err()
            .contains("9 floats per triangle"));
    }
}
