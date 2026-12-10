use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Serialize)]
pub struct ShellInfo {
    name: String,
    path: String,
}

fn push(list: &mut Vec<ShellInfo>, name: &str, path: PathBuf) {
    if !path.is_file() {
        return;
    }
    let text = path.to_string_lossy().to_string();
    if list.iter().any(|item| item.path.eq_ignore_ascii_case(&text)) {
        return;
    }
    list.push(ShellInfo { name: name.to_string(), path: text });
}

fn find_on_path(name: &str) -> Option<PathBuf> {
    std::env::var_os("PATH").and_then(|paths| {
        std::env::split_paths(&paths)
            .map(|dir| dir.join(name))
            .find(|candidate| candidate.is_file())
    })
}

#[cfg(windows)]
fn detect() -> Vec<ShellInfo> {
    let mut list = Vec::new();
    let env = |key: &str| std::env::var_os(key).map(PathBuf::from);
    let system = env("SystemRoot").unwrap_or_else(|| PathBuf::from(r"C:\Windows")).join("System32");

    if let Some(path) = find_on_path("pwsh.exe") {
        push(&mut list, "PowerShell 7", path);
    }
    if let Some(files) = env("ProgramFiles") {
        push(&mut list, "PowerShell 7", files.join(r"PowerShell\7\pwsh.exe"));
    }
    push(&mut list, "Windows PowerShell", system.join(r"WindowsPowerShell\v1.0\powershell.exe"));
    push(&mut list, "Command Prompt", system.join("cmd.exe"));
    push(&mut list, "WSL", system.join("wsl.exe"));
    for key in ["ProgramFiles", "ProgramFiles(x86)", "LocalAppData"] {
        if let Some(base) = env(key) {
            let git = if key == "LocalAppData" { base.join("Programs").join("Git") } else { base.join("Git") };
            push(&mut list, "Git Bash", git.join(r"bin\bash.exe"));
        }
    }
    for (name, exe) in [("Nushell", "nu.exe"), ("Fish", "fish.exe"), ("Zsh", "zsh.exe")] {
        if let Some(path) = find_on_path(exe) {
            push(&mut list, name, path);
        }
    }
    list
}

#[cfg(not(windows))]
fn detect() -> Vec<ShellInfo> {
    let mut list = Vec::new();
    if let Ok(text) = std::fs::read_to_string("/etc/shells") {
        for line in text.lines().map(str::trim).filter(|line| line.starts_with('/')) {
            let path = Path::new(line);
            let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            push(&mut list, &name, path.to_path_buf());
        }
    }
    list
}

/// Shells installed on this computer, for the Settings picker.
#[tauri::command]
pub fn list_shells() -> Vec<ShellInfo> {
    detect()
}

/// Checks a user-chosen shell: an existing file or a bare command found on PATH.
pub fn validate_shell(shell: &str) -> Result<(), String> {
    let invalid = shell.trim().is_empty() || shell.chars().any(char::is_control);
    let exists = Path::new(shell).is_file() || (!shell.contains(['/', '\\']) && find_on_path(shell).is_some());
    if invalid || !exists {
        return Err(format!("The shell \"{shell}\" could not be found."));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_at_least_one_shell_and_validates_paths() {
        let shells = detect();
        assert!(!shells.is_empty());
        assert!(validate_shell(&shells[0].path).is_ok());
        assert!(validate_shell("definitely-not-a-shell-xyz").is_err());
        assert!(validate_shell("bad\npath").is_err());
    }
}
