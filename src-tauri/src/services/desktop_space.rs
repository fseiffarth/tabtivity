//! The one coordinate space windows, screens and the pointer share.
//!
//! On X11 and Windows the desktop has a physical pixel grid, so every number
//! Tauri reports is already in one space. macOS has none: its global space is
//! logical points, and tao turns a value into "physical" with the scale of
//! whatever it belongs to — a window's with that window's, a screen's with that
//! screen's, the pointer with the main screen's. Beside a Retina panel, a 1x
//! screen's own origin and the origin of a window standing on it are then two
//! different numbers, and a physical setter divides by the scale of the screen
//! the window is *leaving*. So there everything is taken back to points where
//! it is read, and handed back as points.
//!
//! The frontend does the same in `src/lib/window/coords.ts`. A rect saved by a
//! build before this holds the larger physical numbers; the resolvers in
//! `window_state` fit it to a connected screen like any other stale rect.

use super::window_state::MonitorRect;

/// Whether the shared space is points (macOS) rather than physical px.
pub const POINTS: bool = cfg!(target_os = "macos");

/// `v`, reported with `scale`, in the shared space.
pub fn shared(v: f64, scale: f64, points: bool) -> f64 {
    if points && scale > 0.0 {
        v / scale
    } else {
        v
    }
}

/// A rect reported with one `scale`, in the shared space.
pub fn shared_rect(pos: (i32, i32), size: (u32, u32), scale: f64, points: bool) -> MonitorRect {
    let at = |v: i32| shared(f64::from(v), scale, points).round() as i32;
    let len = |v: u32| shared(f64::from(v), scale, points).round() as u32;
    MonitorRect {
        x: at(pos.0),
        y: at(pos.1),
        w: len(size.0),
        h: len(size.1),
    }
}

#[cfg(feature = "desktop")]
mod live {
    use super::*;
    use tauri::{
        LogicalPosition, LogicalSize, PhysicalPosition, PhysicalSize, Position, Size, WebviewWindow,
    };

    pub fn monitor_rect(m: &tauri::Monitor) -> MonitorRect {
        let (p, s) = (m.position(), m.size());
        shared_rect((p.x, p.y), (s.width, s.height), m.scale_factor(), POINTS)
    }

    /// Every connected screen, as `win` sees them.
    pub fn monitor_rects(win: &WebviewWindow) -> Vec<MonitorRect> {
        win.available_monitors()
            .unwrap_or_default()
            .iter()
            .map(monitor_rect)
            .collect()
    }

    /// A shared-space point, in the unit `set_position` takes unconverted.
    pub fn position(x: i32, y: i32) -> Position {
        if POINTS {
            LogicalPosition::new(f64::from(x), f64::from(y)).into()
        } else {
            PhysicalPosition::new(x, y).into()
        }
    }

    /// A shared-space size, in the unit `set_size` takes unconverted.
    pub fn size(w: u32, h: u32) -> Size {
        if POINTS {
            LogicalSize::new(f64::from(w), f64::from(h)).into()
        } else {
            PhysicalSize::new(w, h).into()
        }
    }

    /// `win`'s outer position with its inner and outer size.
    pub struct WindowGeometry {
        pub pos: (i32, i32),
        pub inner: (u32, u32),
        pub outer: (u32, u32),
    }

    pub fn window_geometry(win: &WebviewWindow) -> Option<WindowGeometry> {
        let (p, i, o) = (
            win.outer_position().ok()?,
            win.inner_size().ok()?,
            win.outer_size().ok()?,
        );
        let scale = if POINTS { win.scale_factor().ok()? } else { 1.0 };
        let inner = shared_rect((p.x, p.y), (i.width, i.height), scale, POINTS);
        let outer = shared_rect((p.x, p.y), (o.width, o.height), scale, POINTS);
        Some(WindowGeometry {
            pos: (outer.x, outer.y),
            inner: (inner.w, inner.h),
            outer: (outer.w, outer.h),
        })
    }
}
#[cfg(feature = "desktop")]
pub use live::*;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::schema::settings::WindowState;
    use crate::services::window_state::{resolve_detached_geometry, resolve_startup_geometry};

    /// A 1440x900 pt Retina laptop with a 1x 1920x1080 projector on its right,
    /// each as tao reports it: origin and size times that screen's own scale.
    fn laptop_and_projector() -> [MonitorRect; 2] {
        [
            shared_rect((0, 0), (2880, 1800), 2.0, true),
            shared_rect((1440, 0), (1920, 1080), 1.0, true),
        ]
    }

    #[test]
    fn screens_of_different_scale_line_up_in_points() {
        let [laptop, projector] = laptop_and_projector();
        assert_eq!(laptop, MonitorRect { x: 0, y: 0, w: 1440, h: 900 });
        assert_eq!(projector.x, laptop.x + laptop.w as i32);
        assert_eq!((projector.w, projector.h), (1920, 1080));
    }

    #[test]
    fn a_window_reads_on_the_screen_it_stands_on() {
        // The same point, read off a window that was on the laptop (2x) and one
        // that is on the projector (1x).
        let from_laptop = shared_rect((3000, 200), (1600, 1200), 2.0, true);
        let from_projector = shared_rect((1500, 100), (800, 600), 1.0, true);
        assert_eq!(from_laptop, from_projector);
    }

    #[test]
    fn physical_desktops_are_left_alone() {
        let r = shared_rect((-1920, 40), (2560, 1440), 1.5, false);
        assert_eq!(r, MonitorRect { x: -1920, y: 40, w: 2560, h: 1440 });
        assert_eq!(shared(7.5, 0.0, true), 7.5);
    }

    #[test]
    fn a_rect_saved_in_physical_pixels_still_lands_on_a_screen() {
        let screens = laptop_and_projector();
        let inside = |g: &WindowState| {
            screens.iter().any(|m| {
                g.x >= m.x
                    && g.y >= m.y
                    && g.x + g.w as i32 <= m.x + m.w as i32
                    && g.y + g.h as i32 <= m.y + m.h as i32
            })
        };
        // Saved on the laptop by an older build: 100,100 1200x700 pt, doubled.
        let saved = WindowState { x: 200, y: 200, w: 2400, h: 1400, maximized: false };
        assert!(inside(&resolve_startup_geometry(Some(saved), &screens).unwrap()));
        assert!(inside(&resolve_detached_geometry(saved, &screens).unwrap()));
        // Off every screen once read as points: refused, never placed there.
        let far = WindowState { x: 6000, y: 200, w: 1200, h: 800, maximized: false };
        assert!(resolve_detached_geometry(far, &screens).is_none());
    }
}
