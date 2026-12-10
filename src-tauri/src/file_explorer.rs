use serde::Serialize;
use std::{
    fs::{self, OpenOptions},
    path::{Path, PathBuf},
};

const MAX_DIRECTORY_ENTRIES: usize = 20_000;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryEntry {
    name: String,
    path: String,
    is_dir: bool,
}

fn validate_entry_name(name: &str) -> Result<&str, String> {
    let name = name.trim();
    if name.is_empty() || name == "." || name == ".." {
        return Err("Enter a valid file or folder name.".to_string());
    }
    if name
        .chars()
        .any(|c| c.is_control() || matches!(c, '/' | '\\' | '<' | '>' | ':' | '"' | '|' | '?' | '*'))
    {
        return Err("Names cannot contain / \\ : * ? \" < > | or control characters.".to_string());
    }
    Ok(name)
}

#[tauri::command]
pub fn list_directory(path: String) -> Result<Vec<DirectoryEntry>, String> {
    let base = Path::new(&path);
    let reader = fs::read_dir(base).map_err(|error| format!("Could not open folder: {error}"))?;
    let mut entries = Vec::new();
    for item in reader.flatten().take(MAX_DIRECTORY_ENTRIES) {
        let entry_path = item.path();
        // Follow symlinks so linked folders open like folders; broken links count as files.
        let is_dir = fs::metadata(&entry_path)
            .map(|metadata| metadata.is_dir())
            .unwrap_or(false);
        entries.push(DirectoryEntry {
            name: item.file_name().to_string_lossy().into_owned(),
            path: entry_path.to_string_lossy().into_owned(),
            is_dir,
        });
    }
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(entries)
}

#[tauri::command]
pub fn create_entry(parent: String, name: String, is_dir: bool) -> Result<String, String> {
    let name = validate_entry_name(&name)?;
    let parent = Path::new(&parent);
    if !parent.is_dir() {
        return Err("The destination folder no longer exists.".to_string());
    }
    let destination = parent.join(name);
    if destination.exists() {
        return Err(format!("\"{name}\" already exists in this folder."));
    }
    if is_dir {
        fs::create_dir(&destination).map_err(|error| format!("Could not create folder: {error}"))?;
    } else {
        OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&destination)
            .map_err(|error| format!("Could not create file: {error}"))?;
    }
    Ok(destination.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn rename_entry(path: String, new_name: String) -> Result<String, String> {
    let new_name = validate_entry_name(&new_name)?;
    let source = Path::new(&path);
    let parent = source
        .parent()
        .ok_or_else(|| "This item cannot be renamed.".to_string())?;
    let destination: PathBuf = parent.join(new_name);
    if destination == source {
        return Ok(path);
    }
    let case_only_change = destination.to_string_lossy().to_lowercase()
        == source.to_string_lossy().to_lowercase();
    if destination.exists() && !case_only_change {
        return Err(format!("\"{new_name}\" already exists in this folder."));
    }
    fs::rename(source, &destination).map_err(|error| format!("Could not rename: {error}"))?;
    Ok(destination.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn delete_entry(path: String) -> Result<(), String> {
    let target = Path::new(&path);
    if target.parent().is_none() {
        return Err("A drive or filesystem root cannot be deleted.".to_string());
    }
    let metadata = fs::symlink_metadata(target)
        .map_err(|error| format!("Could not inspect the item: {error}"))?;
    if metadata.is_dir() {
        fs::remove_dir_all(target).map_err(|error| format!("Could not delete folder: {error}"))
    } else {
        fs::remove_file(target).map_err(|error| format!("Could not delete file: {error}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_folders_first_and_sorts_case_insensitively() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("b.txt"), "").unwrap();
        fs::write(dir.path().join("A.txt"), "").unwrap();
        fs::create_dir(dir.path().join("zeta")).unwrap();
        let names: Vec<String> = list_directory(dir.path().to_string_lossy().into_owned())
            .unwrap()
            .into_iter()
            .map(|entry| entry.name)
            .collect();
        assert_eq!(names, ["zeta", "A.txt", "b.txt"]);
    }

    #[test]
    fn create_rename_and_delete_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_string_lossy().into_owned();
        let file = create_entry(root.clone(), "note.txt".into(), false).unwrap();
        assert!(create_entry(root.clone(), "note.txt".into(), false).is_err());
        let folder = create_entry(root.clone(), "sub".into(), true).unwrap();
        let renamed = rename_entry(file, "other.txt".into()).unwrap();
        assert!(Path::new(&renamed).is_file());
        assert!(rename_entry(renamed.clone(), "sub".into()).is_err());
        delete_entry(renamed.clone()).unwrap();
        delete_entry(folder.clone()).unwrap();
        assert!(!Path::new(&renamed).exists() && !Path::new(&folder).exists());
    }

    #[test]
    fn names_reject_separators_and_dots() {
        assert!(validate_entry_name("a/b").is_err());
        assert!(validate_entry_name("..").is_err());
        assert!(validate_entry_name("  ").is_err());
        assert!(validate_entry_name(".gitignore").is_ok());
    }
}

/// Tells the UI whether a dropped path is a folder or a file.
#[tauri::command]
pub fn path_kind(path: String) -> String {
    match fs::metadata(&path) {
        Ok(metadata) if metadata.is_dir() => "dir",
        Ok(_) => "file",
        Err(_) => "none",
    }
    .to_string()
}
