//! Library crate for the Notefig desktop backend.
//!
//! Holds the Tauri command modules and the single `register_handlers`
//! registration shared by three consumers so the command handler list has
//! exactly one source of truth (MET-73):
//!   - the app binary (`main.rs`) on the real `Wry` runtime,
//!   - the `MockRuntime` dispatch tests (`test_support`),
//!   - the real-backend e2e shim (`test-shim` crate, a workspace sibling).

pub mod agent_proc;
pub mod app_status;
pub mod credentials;
pub mod db_ops;
pub mod file_watcher;
pub mod fs_ops;
pub mod git_http;
mod host_repos;
mod git_ssh;
pub mod line_stream;
pub mod mcp_bridge;
pub mod quit;
pub mod search;
pub mod traffic_lights;
pub mod walkdir_utils;
pub mod zoom;

#[cfg(test)]
mod test_support;

/// Registers every `#[tauri::command]` the app exposes on a builder. Generic
/// over the runtime so the same registration drives the real `Wry` runtime, the
/// test `MockRuntime`, and the shim's mock app — no mirrored copy to drift.
pub fn register_handlers<R: tauri::Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    builder
        .manage(traffic_lights::TrafficLightsPin::default())
        .manage(zoom::Zoom::default())
        .invoke_handler(tauri::generate_handler![
        // File system commands (errors-as-values pattern)
        fs_ops::read_directory,
        fs_ops::create_directories,
        fs_ops::delete_directories,
        fs_ops::move_directory,
        fs_ops::read_file,
        fs_ops::read_binary_file,
        fs_ops::read_binary_range,
        fs_ops::write_file,
        fs_ops::create_files,
        fs_ops::delete_files,
        fs_ops::move_file,
        fs_ops::copy_file,
        fs_ops::check_exists,
        fs_ops::get_metadata,
        fs_ops::write_binary_file,
        // File watcher commands
        file_watcher::start_watching_metadata,
        file_watcher::start_watching_content,
        file_watcher::stop_watching,
        // Search commands
        search::search_content,
        // Agent process host (errors-as-values pattern)
        agent_proc::spawn_agent,
        agent_proc::write_agent_stdin,
        agent_proc::kill_agent,
        agent_proc::run_shell_command,
        // MCP tool bridge (Stage 3.5, errors-as-values pattern)
        mcp_bridge::start_mcp_relay,
        mcp_bridge::stop_mcp_relay,
        mcp_bridge::write_mcp_line,
        // Pull-based line streaming (MET-98)
        line_stream::pull_stream_lines,
        // SQLite storage behind the adapter's `db` surface (MET-123)
        db_ops::db_execute,
        db_ops::db_query,
        db_ops::db_close,
        db_ops::db_reset,
        // Git's HTTP transport and its keychain tokens
        git_http::git_http_request,
        credentials::credentials_status,
        credentials::credentials_set,
        credentials::credentials_delete,
        credentials::credentials_remote_account,
        credentials::credentials_set_remote_account,
        host_repos::git_accounts_list,
        host_repos::git_accounts_refresh,
        host_repos::git_accounts_set,
        host_repos::git_accounts_delete,
        host_repos::git_accounts_set_default,
        // The user's repositories on GitHub and GitLab
        host_repos::host_repos_list,
        host_repos::host_repos_create,
        // macOS traffic-light pinning (errors-as-values pattern)
        traffic_lights::place_traffic_lights,
        // The menu-bar item, drawn from the frontend's status
        app_status::publish_app_status,
        // A quit that waits for sync's goodbye
        quit::hold_quit,
        // A pinch: one step between the View menu's zoom levels
        zoom::step_zoom,
    ])
}
