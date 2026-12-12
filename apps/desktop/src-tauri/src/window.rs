//! The app's one window: showing and hiding it, with Gomfeed in the Dock only while it shows, what
//! closing it does, and on macOS the app menu, whose Cmd+Q closes the window like its red button.
use crate::app::App;
use crate::prefs;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Manager};

const MAIN: &str = "main";

/// The app menu's item that stands in for Quit (Cmd+Q).
pub const MENU_CLOSE: &str = "app-close";

/// What closing the window does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CloseAction {
    /// Close it for real, and the app with it: the "move to Applications" screen has no tray.
    Close,
    /// Ask whether to quit and stop the server: with "keep running" off, nobody could open Gomfeed
    /// again once the window is gone.
    AskToQuit,
    /// Hide it; the tray stays.
    Hide,
}

pub fn close_action(in_applications: bool, is_server: bool, keep_running: bool) -> CloseAction {
    if !in_applications {
        CloseAction::Close
    } else if is_server && !keep_running {
        CloseAction::AskToQuit
    } else {
        CloseAction::Hide
    }
}

/// Shows the window and brings it forward, with Gomfeed in the Dock while it shows.
pub fn show_main(handle: &AppHandle) {
    let Some(window) = handle.get_webview_window(MAIN) else {
        return;
    };
    // Before the window shows, so it opens as a regular app's window with its menu bar.
    #[cfg(target_os = "macos")]
    let _ = handle.set_activation_policy(tauri::ActivationPolicy::Regular);
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
    // The window re-reads the state each time it is shown.
    let _ = tauri::Emitter::emit(&window, "wizard-shown", ());
}

/// Hides the window, and Gomfeed leaves the Dock: it lives on in the menu bar.
pub fn hide_main(handle: &AppHandle) {
    if let Some(window) = handle.get_webview_window(MAIN) {
        let _ = window.hide();
    }
    #[cfg(target_os = "macos")]
    let _ = handle.set_activation_policy(tauri::ActivationPolicy::Accessory);
}

/// The red button, Cmd+W and Cmd+Q. Returns true when the window stays open (its close is held back):
/// it is hidden, or the person is asked first.
pub fn request_close(handle: &AppHandle) -> bool {
    let app = handle.state::<Arc<App>>();
    // Closing the window answers "turn posting on?" with no.
    app.writes_confirm(true);
    let keep_running = app
        .config_dir
        .as_deref()
        .map(prefs::Prefs::load)
        .unwrap_or_default()
        .keep_running;
    match close_action(app.in_applications, app.is_server(), keep_running) {
        CloseAction::Close => false,
        CloseAction::AskToQuit => {
            ask_to_quit(handle, &app);
            true
        }
        CloseAction::Hide => {
            hide_main(handle);
            true
        }
    }
}

/// The app menu's "Close Gomfeed": what the red button does. Closing for real goes through the
/// window, so its close event runs as for the button.
pub fn close_from_menu(handle: &AppHandle) {
    if !request_close(handle)
        && let Some(window) = handle.get_webview_window(MAIN)
    {
        let _ = window.close();
    }
}

/// The window's frame for what it shows. A window with the sidebar (the server's control center, a
/// member's settings) draws under a title bar with no title, its traffic lights over the sidebar's top
/// strip, on macOS; the role question and the setup steps keep the system's title bar. Windows keeps its
/// title bar always.
#[cfg_attr(not(target_os = "macos"), allow(unused_variables))]
pub fn fit_chrome(handle: &AppHandle, sidebar: bool) {
    #[cfg(target_os = "macos")]
    {
        use tauri::TitleBarStyle;
        let Some(window) = handle.get_webview_window(MAIN) else {
            return;
        };
        let style = if sidebar {
            TitleBarStyle::Overlay
        } else {
            TitleBarStyle::Visible
        };
        let _ = window.set_title_bar_style(style);
        let target = window.clone();
        // AppKit only on the main thread; queued after the style change, so it runs after it.
        let _ = window.run_on_main_thread(move || {
            let Ok(ns_window) = target.ns_window() else {
                return;
            };
            // NSWindowTitleVisibility: 0 visible, 1 hidden.
            let visibility: isize = if sidebar { 1 } else { 0 };
            // SAFETY: Tauri's own NSWindow, alive while `target` is, used on the main thread.
            unsafe {
                let ns_window = &*(ns_window as *const objc2::runtime::AnyObject);
                let () = objc2::msg_send![ns_window, setTitleVisibility: visibility];
            }
        });
    }
}

/// Set while the "quit and stop the server?" question is open, so a second close does not ask again.
static ASKING_TO_QUIT: AtomicBool = AtomicBool::new(false);

/// With "keep running" off, closing the server's window quits the app, and the server with it, once
/// the person agrees: nobody else can open Gomfeed afterwards.
fn ask_to_quit(handle: &AppHandle, app: &App) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    if ASKING_TO_QUIT.swap(true, Ordering::SeqCst) {
        return;
    }
    let t = |key: &str| app.t(key);
    let handle_for_answer = handle.clone();
    handle
        .dialog()
        .message(t("server.quitOnClose.body"))
        .title(t("server.quitOnClose.title"))
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            t("server.quitOnClose.quit"),
            t("server.quitOnClose.cancel"),
        ))
        .show(move |quit| {
            ASKING_TO_QUIT.store(false, Ordering::SeqCst);
            if quit {
                // An exit with a code is not held back for the tray; `RunEvent::Exit` stops the server.
                handle_for_answer.exit(0);
            }
        });
}

/// The macOS app menu: Tauri's default one, except that its Quit, which ends the app at once with the
/// server in it, becomes "Close Gomfeed" with the same Cmd+Q. Edit stays, or Cmd+C and Cmd+V stop
/// working in the window's fields. Quitting for real is the tray's.
#[cfg(target_os = "macos")]
pub fn app_menu(handle: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    // The app's own state is not managed yet when the menu is built: the language it will pick.
    let lang = handle
        .path()
        .app_config_dir()
        .map(|dir| prefs::Prefs::load(&dir).language.resolve())
        .unwrap_or_else(|_| crate::i18n::Lang::detect());
    build_app_menu(handle, lang)
}

/// Builds the app menu again in `lang`, on the main thread as menus must be. Where the app has no
/// menu of its own (outside macOS) there is nothing to change.
#[cfg(target_os = "macos")]
pub fn show_app_menu_in(handle: &AppHandle, lang: crate::i18n::Lang) {
    let menu_handle = handle.clone();
    let _ = handle.run_on_main_thread(move || {
        if let Ok(menu) = build_app_menu(&menu_handle, lang) {
            let _ = menu_handle.set_menu(menu);
        }
    });
}

#[cfg(not(target_os = "macos"))]
pub fn show_app_menu_in(_handle: &AppHandle, _lang: crate::i18n::Lang) {}

/// The app menu in `lang`.
#[cfg(target_os = "macos")]
fn build_app_menu(
    handle: &AppHandle,
    lang: crate::i18n::Lang,
) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu};

    let strings = crate::i18n::Strings::of(lang);
    let info = handle.package_info();
    let about = AboutMetadata {
        name: Some(info.name.clone()),
        version: Some(info.version.to_string()),
        ..Default::default()
    };
    let separator = || PredefinedMenuItem::separator(handle);
    let app_items = Submenu::with_items(
        handle,
        info.name.clone(),
        true,
        &[
            &PredefinedMenuItem::about(handle, None, Some(about))?,
            &separator()?,
            &PredefinedMenuItem::services(handle, None)?,
            &separator()?,
            &PredefinedMenuItem::hide(handle, None)?,
            &PredefinedMenuItem::hide_others(handle, None)?,
            &PredefinedMenuItem::show_all(handle, None)?,
            &separator()?,
            &MenuItem::with_id(
                handle,
                MENU_CLOSE,
                strings.get("menu.close"),
                true,
                Some("CmdOrCtrl+Q"),
            )?,
        ],
    )?;
    let edit = Submenu::with_items(
        handle,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(handle, None)?,
            &PredefinedMenuItem::redo(handle, None)?,
            &separator()?,
            &PredefinedMenuItem::cut(handle, None)?,
            &PredefinedMenuItem::copy(handle, None)?,
            &PredefinedMenuItem::paste(handle, None)?,
            &PredefinedMenuItem::select_all(handle, None)?,
        ],
    )?;
    // The id makes it the system's Window menu, which lists the open windows.
    let window = Submenu::with_id_and_items(
        handle,
        tauri::menu::WINDOW_SUBMENU_ID,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(handle, None)?,
            &PredefinedMenuItem::maximize(handle, None)?,
            &separator()?,
            &PredefinedMenuItem::close_window(handle, None)?,
        ],
    )?;
    Menu::with_items(handle, &[&app_items, &edit, &window])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn closing_outside_applications_closes_for_real() {
        for is_server in [false, true] {
            for keep_running in [false, true] {
                assert_eq!(
                    close_action(false, is_server, keep_running),
                    CloseAction::Close
                );
            }
        }
    }

    #[test]
    fn closing_the_server_with_keep_running_off_asks_first() {
        assert_eq!(close_action(true, true, false), CloseAction::AskToQuit);
    }

    #[test]
    fn closing_otherwise_hides_the_window() {
        assert_eq!(close_action(true, true, true), CloseAction::Hide);
        assert_eq!(close_action(true, false, true), CloseAction::Hide);
        assert_eq!(close_action(true, false, false), CloseAction::Hide);
    }

    #[test]
    fn the_menu_close_label_exists_in_both_languages() {
        use crate::i18n::{Lang, Strings};
        for lang in Lang::ALL {
            assert_ne!(Strings::of(lang).get("menu.close"), "menu.close");
        }
    }
}
