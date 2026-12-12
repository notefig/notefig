//! A double click on the page's title bar (MET-305).
//!
//! The window draws no title bar of its own (`titleBarStyle: "Overlay"`),
//! so the shell decides which presses are on its title bar
//! (`useTitleBarSurface`, components/titlebar.tsx) and asks here for what a double click does. A
//! native title bar follows System Settings → Desktop & Dock → "Double-click
//! a window's title bar to"; so does this, instead of always zooming as
//! Tauri's own drag regions do.

/// What a double click on the title bar does, as the user set it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DoubleClickAction {
    Zoom,
    Minimize,
    None,
}

/// Reads the setting the way AppKit does: `AppleActionOnDoubleClick`
/// ("Maximize" for Zoom, "Fill" on macOS 15+, "Minimize", "None"), and
/// before it existed the `AppleMiniaturizeOnDoubleClick` switch. Unset is
/// the system default, Zoom. Pure so it is testable off macOS.
pub fn double_click_action(action: Option<&str>, legacy_minimize: bool) -> DoubleClickAction {
    match action {
        Some("Minimize") => DoubleClickAction::Minimize,
        Some("None") => DoubleClickAction::None,
        Some(_) => DoubleClickAction::Zoom,
        None if legacy_minimize => DoubleClickAction::Minimize,
        None => DoubleClickAction::Zoom,
    }
}

/// Does what the user's setting says a double click on a title bar does.
#[tauri::command]
pub fn title_bar_double_click<R: tauri::Runtime>(window: tauri::Window<R>) {
    #[cfg(target_os = "macos")]
    {
        let handle = window.clone();
        // AppKit is main-thread only; sync commands already run there.
        if objc2::MainThreadMarker::new().is_some() {
            perform(&handle);
        } else {
            let _ = window.run_on_main_thread(move || perform(&handle));
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = window;
}

#[cfg(target_os = "macos")]
fn perform<R: tauri::Runtime>(window: &tauri::Window<R>) {
    use objc2_app_kit::NSWindow;
    use objc2_foundation::{NSString, NSUserDefaults};

    let defaults = NSUserDefaults::standardUserDefaults();
    let action = defaults
        .stringForKey(&NSString::from_str("AppleActionOnDoubleClick"))
        .map(|value| value.to_string());
    let legacy_minimize = defaults.boolForKey(&NSString::from_str("AppleMiniaturizeOnDoubleClick"));

    let Ok(ptr) = window.ns_window() else { return };
    // SAFETY: `ns_window()` hands back a live NSWindow pointer for this
    // window, and we are on the main thread (checked by the caller).
    let ns_window: &NSWindow = unsafe { &*(ptr as *const NSWindow) };
    match double_click_action(action.as_deref(), legacy_minimize) {
        DoubleClickAction::Zoom => ns_window.performZoom(None),
        DoubleClickAction::Minimize => ns_window.performMiniaturize(None),
        DoubleClickAction::None => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn follows_the_users_setting() {
        assert_eq!(double_click_action(Some("Maximize"), false), DoubleClickAction::Zoom);
        assert_eq!(double_click_action(Some("Fill"), false), DoubleClickAction::Zoom);
        assert_eq!(double_click_action(Some("Minimize"), false), DoubleClickAction::Minimize);
        assert_eq!(double_click_action(Some("None"), true), DoubleClickAction::None);
    }

    #[test]
    fn unset_falls_back_to_the_old_switch_then_zoom() {
        assert_eq!(double_click_action(None, true), DoubleClickAction::Minimize);
        assert_eq!(double_click_action(None, false), DoubleClickAction::Zoom);
    }
}
