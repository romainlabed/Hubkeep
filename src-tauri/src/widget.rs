//! The quotas and agents in a small window laid over the Windows taskbar. Windows 11 takes no more toolbars in it, so we
//! stay a window of our own: owned by the taskbar, we would share its input queue and could freeze it.
use crate::Shared;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{HWND, POINT, RECT};
use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromPoint, MonitorFromWindow, HMONITOR, MONITORINFO, MONITOR_DEFAULTTONEAREST, MONITOR_DEFAULTTONULL, MONITOR_DEFAULTTOPRIMARY};
use windows::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};
use windows::Win32::UI::WindowsAndMessaging::{
    FindWindowExW, GetForegroundWindow, GetGUIThreadInfo, GetWindow, GetWindowLongPtrW, GetWindowRect, GetWindowThreadProcessId, IsWindowVisible, SetForegroundWindow, SetWindowLongPtrW, SetWindowPos, GUITHREADINFO,
    GWL_EXSTYLE, GW_HWNDPREV, HWND_TOPMOST, SWP_HIDEWINDOW, SWP_NOACTIVATE, SWP_NOZORDER, SWP_SHOWWINDOW, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
};

const LABEL: &str = "widget";
const AGENTS: &str = "widget-agents"; // the list of agents, there only while it is open
const AGENTS_SIZE: (f64, f64) = (494.0, 700.0); // CSS pixels; the page leaves empty what it does not need
const GAP: i32 = 8; // between the widget and the notification area

/// Where the user dropped it, in pixels of the screen. The right edge stays put when the width changes.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
struct Anchor {
    right: i32,
    middle: i32,
}

struct Place {
    anchor: Option<Anchor>, // None: next to the notification area
    size: (f64, f64),       // of the content, in CSS pixels; 0 = not known yet
    light: bool,
}

// both are only used on the main thread, except when the window is created
static PLACE: Mutex<Place> = Mutex::new(Place { anchor: None, size: (0.0, 0.0), light: false });
static DRAGGED: AtomicBool = AtomicBool::new(false);
static LISTED: AtomicBool = AtomicBool::new(false); // the list of agents has had the focus: it closes when it loses it
static CLOSED: Mutex<Option<Instant>> = Mutex::new(None); // when it did

fn file(state: &Shared) -> PathBuf {
    state.data_dir.join("widget.json") // not in the settings: their page saves them all from its own copy
}

/// Create or remove the window as the settings say. In a thread: creating one in a command would deadlock.
pub fn sync(state: &Shared) {
    static ONE: Mutex<()> = Mutex::new(());
    let state = state.clone();
    std::thread::spawn(move || {
        let _one = ONE.lock().unwrap();
        match (state.app.get_webview_window(LABEL), state.settings().widget) {
            (None, true) => {
                if let Err(err) = create(&state) {
                    eprintln!("widget: {err}");
                }
            }
            (Some(w), false) => {
                if let Some(list) = state.app.get_webview_window(AGENTS) {
                    let _ = list.destroy();
                }
                let _ = w.destroy();
                while state.app.get_webview_window(LABEL).is_some() {
                    std::thread::sleep(Duration::from_millis(20)); // its name must be free before it can come back
                }
            }
            _ => {}
        }
    });
}

fn create(state: &Shared) -> anyhow::Result<()> {
    let anchor = std::fs::read(file(state)).ok().and_then(|b| serde_json::from_slice(&b).ok());
    *PLACE.lock().unwrap() = Place { anchor, size: (0.0, 0.0), light: taskbar_light() };
    // shown by `tick` once its size is known
    let me = WebviewWindowBuilder::new(&state.app, LABEL, WebviewUrl::App("index.html#widget".into()))
        .title("Hubkeep")
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .resizable(false)
        .focusable(false)
        .visible(false)
        .build()?
        .hwnd()?;
    let id = me.0 as usize;
    unlist(HWND(me.0));
    let app = state.app.clone();
    std::thread::spawn(move || {
        while app.get_webview_window(LABEL).and_then(|w| w.hwnd().ok()).is_some_and(|h| h.0 as usize == id) {
            let a = app.clone();
            let _ = app.run_on_main_thread(move || tick(&a));
            std::thread::sleep(Duration::from_millis(250));
        }
    });
    Ok(())
}

/// No button in the taskbar and no place in Alt+Tab: that of a tool window.
fn unlist(h: HWND) {
    // SAFETY: called on a window we just made
    unsafe {
        let style = GetWindowLongPtrW(h, GWL_EXSTYLE) as u32;
        SetWindowLongPtrW(h, GWL_EXSTYLE, (style & !WS_EX_APPWINDOW.0 | WS_EX_TOOLWINDOW.0) as isize);
    }
}

/// Open the list of agents next to the widget, or close it. Not on the main thread: creating a window there would deadlock.
pub fn agents(app: &AppHandle) -> anyhow::Result<()> {
    static ONE: Mutex<()> = Mutex::new(());
    let _one = ONE.lock().unwrap();
    if let Some(list) = app.get_webview_window(AGENTS) {
        return Ok(list.destroy()?);
    }
    if CLOSED.lock().unwrap().is_some_and(|t| t.elapsed() < Duration::from_millis(400)) {
        return Ok(()); // pressing the widget took the focus from the list: this click was to close it
    }
    let Some(widget) = app.get_webview_window(LABEL) else { return Ok(()) };
    LISTED.store(false, Ordering::SeqCst);
    let (me, scale) = (HWND(widget.hwnd()?.0), widget.scale_factor()?);
    let size = ((AGENTS_SIZE.0 * scale) as i32, (AGENTS_SIZE.1 * scale) as i32);
    let (r, above) = beside(rect(me), size, area(unsafe { MonitorFromWindow(me, MONITOR_DEFAULTTONEAREST) }));
    let list = WebviewWindowBuilder::new(app, AGENTS, WebviewUrl::App(format!("index.html#{AGENTS}{}", if above { "-above" } else { "" }).into()))
        .title("Hubkeep")
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .resizable(false)
        .visible(false)
        .build()?;
    let h = HWND(list.hwnd()?.0);
    unlist(h);
    // SAFETY: the window was just made and is ours. Not Tauri's `show`: it would put it back in the taskbar
    unsafe {
        // placed twice: Windows resizes it when it lands on a screen with another scale
        for show in [SWP_NOACTIVATE, SWP_SHOWWINDOW] {
            SetWindowPos(h, Some(HWND_TOPMOST), r.left, r.top, r.right - r.left, r.bottom - r.top, show)?;
        }
        let _ = SetForegroundWindow(h);
    }
    Ok(())
}

/// Where the list goes, and whether that is above the widget: on the side with the most room, cut to it, its right edge on the widget's.
fn beside(widget: RECT, (w, h): (i32, i32), screen: RECT) -> (RECT, bool) {
    let above = widget.top - screen.top >= screen.bottom - widget.bottom;
    let (x, _) = spot(Anchor { right: widget.right, middle: 0 }, (w, h), screen);
    let (top, bottom) = if above { ((widget.top - h).max(screen.top), widget.top) } else { (widget.bottom, (widget.bottom + h).min(screen.bottom)) };
    (RECT { left: x, top, right: x + w, bottom }, above)
}

pub fn on_event(window: &tauri::Window, event: &WindowEvent) {
    if window.label() == AGENTS {
        // a click elsewhere, in any app; the focus also goes from the window to its page, which is no reason to close
        let front = window.hwnd().is_ok_and(|h| h.0 == unsafe { GetForegroundWindow() }.0);
        if matches!(event, WindowEvent::Focused(_)) && !front && LISTED.load(Ordering::SeqCst) {
            *CLOSED.lock().unwrap() = Some(Instant::now());
            let _ = window.destroy();
        } else if front {
            LISTED.store(true, Ordering::SeqCst);
        }
        return;
    }
    match event {
        WindowEvent::CloseRequested { api, .. } => api.prevent_close(), // the settings turn it off
        WindowEvent::Moved(_) if window.hwnd().is_ok_and(|h| in_hand(HWND(h.0))) => DRAGGED.store(true, Ordering::SeqCst),
        _ => {}
    }
}

/// The page tells how much room it takes.
pub fn fit(app: &AppHandle, width: f64, height: f64) {
    PLACE.lock().unwrap().size = (width, height);
    tick(app);
}

/// Put the window where it belongs: the taskbar comes to the front when it is clicked, moves, and gets more icons.
fn tick(app: &AppHandle) {
    let Some(w) = app.get_webview_window(LABEL) else { return };
    let Ok(me) = w.hwnd().map(|h| HWND(h.0)) else { return };
    let state = app.state::<Shared>();
    let light = taskbar_light();
    if std::mem::replace(&mut PLACE.lock().unwrap().light, light) != light {
        state.emit_changed(); // the page reads it again
    }
    if in_hand(me) {
        return;
    }
    let bars = taskbars();
    if DRAGGED.swap(false, Ordering::SeqCst) {
        let anchor = dropped(rect(me), area(unsafe { MonitorFromWindow(me, MONITOR_DEFAULTTONEAREST) }), &bars.iter().map(|b| rect(*b)).collect::<Vec<_>>());
        PLACE.lock().unwrap().anchor = Some(anchor);
        if let Err(err) = serde_json::to_vec(&anchor).map_err(anyhow::Error::from).and_then(|b| Ok(std::fs::write(file(&state), b)?)) {
            eprintln!("widget: {err}");
        }
    }
    let (saved, size) = { let p = PLACE.lock().unwrap(); (p.anchor, p.size) };
    if size.0 <= 0.0 {
        return;
    }
    let scale = w.scale_factor().unwrap_or(1.0);
    let size = ((size.0 * scale).ceil() as i32, (size.1 * scale).ceil() as i32);
    // SAFETY: plain window calls on handles that come from Windows; one closed meanwhile only makes them fail
    unsafe {
        let on = saved.map(|a| (a, MonitorFromPoint(POINT { x: a.right - 1, y: a.middle }, MONITOR_DEFAULTTONULL))).filter(|(_, m)| !m.is_invalid());
        let (anchor, screen) = on.map(|(a, m)| (a, area(m))).unwrap_or_else(|| {
            let screen = area(MonitorFromPoint(POINT::default(), MONITOR_DEFAULTTOPRIMARY));
            (beside_tray().unwrap_or(Anchor { right: screen.right - GAP, middle: screen.bottom }), screen)
        });
        let (x, y) = spot(anchor, size, screen);
        let show = !fullscreen(screen, &bars);
        let raise = show && covered(me, &bars);
        if rect(me) == (RECT { left: x, top: y, right: x + size.0, bottom: y + size.1 }) && IsWindowVisible(me).as_bool() == show && !raise {
            return;
        }
        let order = if raise { Default::default() } else { SWP_NOZORDER };
        let _ = SetWindowPos(me, Some(HWND_TOPMOST), x, y, size.0, size.1, SWP_NOACTIVATE | order | if show { SWP_SHOWWINDOW } else { SWP_HIDEWINDOW });
    }
}

/// Top left corner, always inside the screen.
fn spot(a: Anchor, (w, h): (i32, i32), screen: RECT) -> (i32, i32) {
    ((a.right - w).min(screen.right - w).max(screen.left), (a.middle - h / 2).min(screen.bottom - h).max(screen.top))
}

/// Where it stays once let go: centered in a taskbar when dropped on one.
fn dropped(r: RECT, screen: RECT, bars: &[RECT]) -> Anchor {
    let size = (r.right - r.left, r.bottom - r.top);
    let (cx, cy) = (r.left + size.0 / 2, r.top + size.1 / 2);
    let bar = bars.iter().find(|b| (b.left..b.right).contains(&cx) && (b.top..b.bottom).contains(&cy) && b.right - b.left > b.bottom - b.top);
    let (x, y) = spot(Anchor { right: r.right, middle: bar.map_or(cy, |b| (b.top + b.bottom) / 2) }, size, screen);
    Anchor { right: x + size.0, middle: y + size.1 / 2 }
}

fn rect(h: HWND) -> RECT {
    let mut r = RECT::default();
    let _ = unsafe { GetWindowRect(h, &mut r) };
    r
}

fn area(m: HMONITOR) -> RECT {
    let mut i = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
    let _ = unsafe { GetMonitorInfoW(m, &mut i) };
    i.rcMonitor
}

/// Is the user dragging it right now?
fn in_hand(me: HWND) -> bool {
    let mut i = GUITHREADINFO { cbSize: std::mem::size_of::<GUITHREADINFO>() as u32, ..Default::default() };
    unsafe { GetGUIThreadInfo(GetWindowThreadProcessId(me, None), &mut i).is_ok() && i.hwndMoveSize == me }
}

/// The taskbar of each screen.
fn taskbars() -> Vec<HWND> {
    let all = |class: PCWSTR| std::iter::successors(unsafe { FindWindowExW(None, None, class, None) }.ok(), move |h| unsafe { FindWindowExW(None, Some(*h), class, None) }.ok());
    all(w!("Shell_TrayWnd")).chain(all(w!("Shell_SecondaryTrayWnd"))).collect()
}

fn beside_tray() -> Option<Anchor> {
    let bar = unsafe { FindWindowExW(None, None, w!("Shell_TrayWnd"), None) }.ok()?;
    let tray = unsafe { FindWindowExW(Some(bar), None, w!("TrayNotifyWnd"), None) }.ok()?;
    let b = rect(bar);
    Some(Anchor { right: rect(tray).left - GAP, middle: (b.top + b.bottom) / 2 })
}

/// Is a taskbar in front of us?
fn covered(me: HWND, bars: &[HWND]) -> bool {
    std::iter::successors(Some(me), |h| unsafe { GetWindow(*h, GW_HWNDPREV) }.ok()).any(|h| bars.contains(&h))
}

/// Is a video or a game filling this screen? Windows then takes its taskbar out of the front, even with the focus elsewhere.
fn fullscreen(screen: RECT, bars: &[HWND]) -> bool {
    bars.iter().any(|b| unsafe { area(MonitorFromWindow(*b, MONITOR_DEFAULTTONEAREST)) == screen && GetWindowLongPtrW(*b, GWL_EXSTYLE) as u32 & WS_EX_TOPMOST.0 == 0 })
}

/// Windows has a light or dark mode for the taskbar, apart from that of the apps.
pub fn taskbar_light() -> bool {
    let (mut v, mut n) = (0u32, 4u32);
    // SAFETY: the value is read as a DWORD, into one
    let r = unsafe { RegGetValueW(HKEY_CURRENT_USER, w!("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize"), w!("SystemUsesLightTheme"), RRF_RT_REG_DWORD, None, Some(&mut v as *mut u32 as _), Some(&mut n)) };
    r.is_ok() && v == 1
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCREEN: RECT = RECT { left: 1920, top: 0, right: 3840, bottom: 1080 };
    const BAR: RECT = RECT { left: 1920, top: 1032, right: 3840, bottom: 1080 };

    #[test]
    fn stays_on_the_screen_with_its_right_edge_in_place() {
        let a = Anchor { right: 3000, middle: 1056 };
        assert_eq!(spot(a, (200, 40), SCREEN), (2800, 1036));
        assert_eq!(spot(a, (300, 40), SCREEN), (2700, 1036));
        assert_eq!(spot(Anchor { right: 9000, middle: 1200 }, (200, 40), SCREEN), (3640, 1040), "a hidden taskbar is below the screen");
        assert_eq!(spot(Anchor { right: 1930, middle: 0 }, (200, 40), SCREEN), (1920, 0));
    }

    #[test]
    fn the_list_opens_where_there_is_room() {
        let r = |left, top, right, bottom| RECT { left, top, right, bottom };
        assert_eq!(beside(r(3300, 1036, 3600, 1076), (494, 700), SCREEN), (r(3106, 336, 3600, 1036), true));
        assert_eq!(beside(r(1930, 0, 2230, 40), (494, 700), SCREEN), (r(1920, 40, 2414, 740), false), "taskbar at the top, against the left edge");
        assert_eq!(beside(r(3000, 600, 3300, 640), (494, 700), SCREEN), (r(2806, 0, 3300, 600), true), "cut to the room there is");
    }

    #[test]
    fn centers_in_the_taskbar_it_is_dropped_on() {
        let r = |left, top| RECT { left, top, right: left + 200, bottom: top + 40 };
        assert_eq!(dropped(r(2500, 1020), SCREEN, &[BAR]), Anchor { right: 2700, middle: 1056 });
        assert_eq!(dropped(r(2500, 500), SCREEN, &[BAR]), Anchor { right: 2700, middle: 520 }, "elsewhere, as dropped");
        assert_eq!(dropped(r(3750, 500), SCREEN, &[BAR]), Anchor { right: 3840, middle: 520 }, "pushed back on the screen");
    }
}
