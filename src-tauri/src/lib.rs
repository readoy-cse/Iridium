mod credentials;
mod dns_lookup;
mod file_explorer;
#[cfg(windows)]
mod hotkey;
mod net_tools;
mod port_info;
mod port_scan;
mod sftp;
mod shells;
mod telnet;
mod terminal;
mod text_files;
mod wake_on_lan;
mod web_check;
mod whois_lookup;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .setup(|app| {
            #[cfg(windows)]
            hotkey::install(app.handle().clone());
            let _ = app;
            Ok(())
        })
        .manage(terminal::TerminalManager::default())
        .manage(net_tools::NetToolState::default())
        .manage(sftp::SftpManager::default())
        .invoke_handler(tauri::generate_handler![
            port_scan::scan_ports,
            net_tools::ping_host,
            net_tools::trace_route,
            net_tools::cancel_network_tool,
            dns_lookup::dns_lookup,
            whois_lookup::whois_lookup,
            wake_on_lan::wake_on_lan,
            web_check::http_check,
            web_check::tls_check,
            credentials::save_ssh_password,
            credentials::delete_ssh_password,
            terminal::create_terminal,
            shells::list_shells,
            terminal::create_ssh_terminal,
            terminal::create_telnet_terminal,
            terminal::write_terminal,
            terminal::resize_terminal,
            terminal::close_terminal,
            text_files::read_text_file,
            text_files::write_text_file,
            text_files::read_remote_text_file,
            text_files::write_remote_text_file,
            file_explorer::list_directory,
            file_explorer::create_entry,
            file_explorer::rename_entry,
            file_explorer::delete_entry,
            file_explorer::path_kind,
            sftp::sftp_connect,
            sftp::sftp_disconnect,
            sftp::detect_host_os,
            sftp::sftp_list,
            sftp::sftp_read_text,
            sftp::sftp_write_text,
            sftp::sftp_mkdir,
            sftp::sftp_rename,
            sftp::sftp_delete,
            sftp::sftp_local_list,
            sftp::sftp_local_mkdir,
            sftp::sftp_local_rename,
            sftp::sftp_local_delete,
            sftp::sftp_upload,
            sftp::sftp_download,
            sftp::sftp_cancel_transfer,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
