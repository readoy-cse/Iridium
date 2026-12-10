use keyring::{Entry, Error as KeyringError};
use zeroize::Zeroizing;

const SSH_PASSWORD_SERVICE: &str = "com.iridium.ssh-password";

fn validate_host_id(host_id: &str) -> Result<(), String> {
    if host_id.is_empty()
        || host_id.len() > 128
        || !host_id
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_'))
    {
        return Err("Invalid host profile identifier.".to_string());
    }
    Ok(())
}

fn password_entry(host_id: &str) -> Result<Entry, String> {
    validate_host_id(host_id)?;
    Entry::new(SSH_PASSWORD_SERVICE, host_id)
        .map_err(|error| format!("Could not access system credential storage: {error}"))
}

#[tauri::command]
pub fn save_ssh_password(host_id: String, password: String) -> Result<(), String> {
    let password = Zeroizing::new(password);
    if password.is_empty() {
        return Err("Enter a password before saving it.".to_string());
    }
    password_entry(&host_id)?
        .set_password(password.as_str())
        .map_err(|error| format!("Could not save the SSH password securely: {error}"))
}

#[tauri::command]
pub fn delete_ssh_password(host_id: String) -> Result<(), String> {
    match password_entry(&host_id)?.delete_credential() {
        Ok(()) | Err(KeyringError::NoEntry) => Ok(()),
        Err(error) => Err(format!("Could not remove the saved SSH password: {error}")),
    }
}

pub(crate) fn get_ssh_password(host_id: &str) -> Result<Option<String>, String> {
    match password_entry(host_id)?.get_password() {
        Ok(password) => Ok(Some(password)),
        Err(KeyringError::NoEntry) => Ok(None),
        Err(error) => Err(format!("Could not read the saved SSH password: {error}")),
    }
}

#[cfg(test)]
mod tests {
    use super::validate_host_id;

    #[test]
    fn host_ids_are_safe_credential_store_keys() {
        assert!(validate_host_id("3d12a0f4-902f-45c7").is_ok());
        assert!(validate_host_id("").is_err());
        assert!(validate_host_id("../profile").is_err());
        assert!(validate_host_id("profile\nother").is_err());
    }
}
