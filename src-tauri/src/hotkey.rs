//! Win+Space for the command palette.
//!
//! Windows reserves Win+Space for the input-language switcher, so the web page never receives it
//! (and `RegisterHotKey` refuses it). A low-level keyboard hook sees the keys first: while an
//! Iridium window is in the foreground it swallows Win+Space and tells the UI to open the palette.
//! Other applications are never affected.

use std::sync::{
    OnceLock,
    atomic::{AtomicBool, Ordering},
};
use tauri::{AppHandle, Emitter};
use windows_sys::Win32::{
    System::{LibraryLoader::GetModuleHandleW, Threading::GetCurrentProcessId},
    UI::{
        Input::KeyboardAndMouse::{
            GetAsyncKeyState, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, SendInput,
            VK_LWIN, VK_RWIN, VK_SPACE,
        },
        WindowsAndMessaging::{
            CallNextHookEx, GetForegroundWindow, GetMessageW, GetWindowThreadProcessId, KBDLLHOOKSTRUCT,
            MSG, SetWindowsHookExW, WH_KEYBOARD_LL, WM_KEYDOWN, WM_KEYUP, WM_SYSKEYDOWN, WM_SYSKEYUP,
        },
    },
};

static APP: OnceLock<AppHandle> = OnceLock::new();
static SPACE_HELD: AtomicBool = AtomicBool::new(false);
static WIN_HELD: AtomicBool = AtomicBool::new(false);

fn win_is_down() -> bool {
    WIN_HELD.load(Ordering::SeqCst) ||
        unsafe { (GetAsyncKeyState(VK_LWIN as i32) as u16 & 0x8000) != 0 || (GetAsyncKeyState(VK_RWIN as i32) as u16 & 0x8000) != 0 }
}

fn iridium_is_foreground() -> bool {
    unsafe {
        let window = GetForegroundWindow();
        if window.is_null() {
            return false;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(window, &mut pid);
        pid == GetCurrentProcessId()
    }
}

/// Presses an unassigned key so releasing Win afterwards does not open the Start menu.
fn cancel_start_menu() {
    let key = |flags| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT { wVk: 0xE8, wScan: 0, dwFlags: flags, time: 0, dwExtraInfo: 0 },
        },
    };
    let inputs = [key(0), key(KEYEVENTF_KEYUP)];
    unsafe {
        SendInput(2, inputs.as_ptr(), std::mem::size_of::<INPUT>() as i32);
    }
}

unsafe extern "system" fn keyboard_proc(code: i32, wparam: usize, lparam: isize) -> isize {
    if code >= 0 {
        let event = unsafe { &*(lparam as *const KBDLLHOOKSTRUCT) };
        let message = wparam as u32;
        if event.vkCode == VK_LWIN as u32 || event.vkCode == VK_RWIN as u32 {
            if message == WM_KEYDOWN || message == WM_SYSKEYDOWN {
                WIN_HELD.store(true, Ordering::SeqCst);
            } else if message == WM_KEYUP || message == WM_SYSKEYUP {
                let combo_was_held = SPACE_HELD.load(Ordering::SeqCst);
                WIN_HELD.store(false, Ordering::SeqCst);
                if combo_was_held && iridium_is_foreground() {
                    return 1;
                }
            }
        }
        if event.vkCode == VK_SPACE as u32 {
            if (message == WM_KEYDOWN || message == WM_SYSKEYDOWN) && win_is_down() && iridium_is_foreground() {
                if !SPACE_HELD.swap(true, Ordering::SeqCst) {
                    if let Some(app) = APP.get() {
                        let _ = app.emit("open-palette", ());
                    }
                    cancel_start_menu();
                }
                return 1;
            }
            if (message == WM_KEYUP || message == WM_SYSKEYUP) && SPACE_HELD.swap(false, Ordering::SeqCst) {
                return 1;
            }
        }
    }
    unsafe { CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam) }
}

pub fn install(app: AppHandle) {
    let _ = APP.set(app);
    std::thread::spawn(|| unsafe {
        // A real module handle is required for low-level hooks on some Windows builds.
        let module = GetModuleHandleW(std::ptr::null());
        let hook = SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_proc), module, 0);
        if hook.is_null() {
            eprintln!("Iridium: could not install the Win+Space keyboard hook");
            return;
        }
        let mut message: MSG = std::mem::zeroed();
        while GetMessageW(&mut message, std::ptr::null_mut(), 0, 0) > 0 {}
    });
}
