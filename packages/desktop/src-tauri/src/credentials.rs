//! Credentials for git remotes, used only by
//! `git_http.rs`: a token never reaches JS, the git worker or an agent.
//!
//! A remote's credential comes from, in order:
//! 1. a token pasted into Notefig for one project's remote, kept in the OS
//!    keychain per remote (`host/owner/repo`, see `git_http::remote_key`);
//! 2. one of the user's accounts on the remote's host, added under
//!    Settings → Git accounts (`account:<host>/<login>`): the one chosen
//!    for this remote (`remote-account:<key>`), else the host's default
//!    (the first added there, listed in `accounts`);
//! 3. git's own credential helper (`git credential fill`), when git is
//!    installed — whatever the user set up for git (osxkeychain, GCM,
//!    libsecret, a store file) works as it does for git;
//! 4. the GitHub CLI (`gh auth token`).
//!
//! What is found is held in memory for the session, never copied. A 401
//! drops it (see `retry_after`), and a refused git or gh credential is
//! skipped for the rest of the session (never rejected back to the user's
//! helper: it may be fine for their other repositories). The frontend learns the source and
//! username, never the secret.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

use crate::git_http::{remote_key, validate_url};

const SERVICE: &str = "com.notefig.app.git-remote";
/// A helper that opens a dialog (GCM) is cut off after this.
const HELPER_TIMEOUT: Duration = Duration::from_secs(20);
/// Where `git`/`gh` usually live when a GUI launch's PATH misses them.
const EXTRA_BIN_DIRS: [&str; 2] = ["/opt/homebrew/bin", "/usr/local/bin"];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Source {
    Stored,
    Account,
    Git,
    GithubCli,
    GitlabCli,
}

impl Source {
    /// A token the user pasted into Notefig: a 401 on it reaches them,
    /// instead of quietly moving on to another account.
    fn pasted(self) -> bool {
        matches!(self, Source::Stored | Source::Account)
    }
}

#[derive(Clone)]
pub struct Credential {
    pub username: String,
    pub token: String,
    pub(crate) source: Source,
    /// The account's login on its host, where known (a Git accounts token).
    pub(crate) login: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct Context {
    remote: String,
    repo: String,
}

fn context(remote: &str, repo: Option<&str>) -> Context {
    Context { remote: remote.to_string(), repo: repo.unwrap_or_default().to_string() }
}

#[derive(Serialize)]
pub struct Status {
    source: Source,
    username: String,
}

#[derive(Default)]
struct Session {
    /// Helper results are repository-local: conditional git config may pick
    /// a different helper/account for two clones of the same remote.
    found: HashMap<Context, Credential>,
    /// Remotes nothing was found for: requests go without a credential
    /// instead of running the helpers each time; an explicit status asks again.
    missing: HashSet<Context>,
    refused: HashSet<(Context, Source)>,
    /// Bumped by every credential change: a lookup that started before one
    /// doesn't save what it found.
    generation: u64,
}

static SESSION: Mutex<Option<Session>> = Mutex::new(None);
/// One resolution at a time: concurrent requests wait for the first.
static RESOLVING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn session<T>(run: impl FnOnce(&mut Session) -> T) -> T {
    run(SESSION.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(Session::default))
}

/// The username a host takes with a bare token.
fn token_username(key: &str) -> &'static str {
    if key.starts_with("gitlab.") { "oauth2" } else { "x-access-token" }
}

// ── 1. The keychain ─────────────────────────────────────────────────────

async fn keychain<T: Send + 'static>(
    run: impl FnOnce(keyring::Entry) -> keyring::Result<T> + Send + 'static,
    key: &str,
) -> Result<Option<T>, String> {
    let key = key.to_string();
    tauri::async_runtime::spawn_blocking(move || match run(keyring::Entry::new(SERVICE, &key)?) {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e),
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

// ── 2 and 3. The user's tools ───────────────────────────────────────────

pub(crate) fn find_tool(name: &str, path: Option<&str>) -> Option<PathBuf> {
    let exe = if cfg!(windows) { format!("{name}.exe") } else { name.to_string() };
    let dirs = path.map(|p| std::env::split_paths(p).collect::<Vec<_>>()).unwrap_or_default();
    let found = dirs
        .into_iter()
        .chain(EXTRA_BIN_DIRS.iter().map(PathBuf::from))
        .map(|dir| dir.join(&exe))
        .find(|candidate| candidate.is_file())?;
    // On a Mac without developer tools, /usr/bin/git is a stub that opens
    // the "install command line tools" dialog.
    let stub = cfg!(target_os = "macos")
        && found == Path::new("/usr/bin/git")
        && !Path::new("/Library/Developer/CommandLineTools/usr/bin/git").is_file()
        && !Path::new("/Applications/Xcode.app/Contents/Developer/usr/bin/git").is_file();
    (!stub).then_some(found)
}

/// Run a tool non-interactively; its stdout on success.
async fn run_tool(name: &str, args: &[&str], input: Option<String>, repo: Option<&str>) -> Option<String> {
    let path = crate::agent_proc::resolve_login_path().await.ok().flatten().or_else(|| std::env::var("PATH").ok());
    let program = find_tool(name, path.as_deref())?;
    let mut command = Command::new(program);
    command
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .env_remove("GIT_ASKPASS")
        .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    if let Some(path) = path {
        command.env("PATH", path);
    }
    // From inside the repository, so its own config and includes apply.
    if let Some(dir) = repo.filter(|dir| Path::new(dir).is_dir()) {
        command.current_dir(dir);
    }
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let mut child = command.spawn().ok()?;
    if let (Some(text), Some(mut stdin)) = (input, child.stdin.take()) {
        stdin.write_all(text.as_bytes()).await.ok()?;
    }
    let output = tokio::time::timeout(HELPER_TIMEOUT, child.wait_with_output()).await.ok()?.ok()?;
    output.status.success().then(|| String::from_utf8_lossy(&output.stdout).into_owned())
}

/// The `key=value` lines `git credential fill` prints.
fn parse_fill(output: &str) -> Option<(String, String)> {
    let field = |name: &str| {
        output.lines().find_map(|line| line.strip_prefix(name)?.strip_prefix('=')).filter(|v| !v.is_empty())
    };
    Some((field("username").unwrap_or("x-access-token").to_string(), field("password")?.to_string()))
}

async fn git_fill(key: &str, repo: Option<&str>) -> Option<Credential> {
    let (host, path) = key.split_once('/')?;
    let input = format!("protocol=https\nhost={host}\npath={path}.git\n\n");
    let (username, token) = parse_fill(&run_tool("git", &["credential", "fill"], Some(input), repo).await?)?;
    Some(Credential { username, token, source: Source::Git, login: None })
}

async fn github_cli(host: &str) -> Option<Credential> {
    let token = run_tool("gh", &["auth", "token", "--hostname", host], None, None).await?.trim().to_string();
    (!token.is_empty()).then(|| Credential { username: "x-access-token".into(), token, source: Source::GithubCli, login: None })
}

async fn gitlab_cli(host: &str) -> Option<Credential> {
    let token = run_tool("glab", &["config", "get", "token", "--host", host], None, None).await?.trim().to_string();
    (!token.is_empty()).then(|| Credential { username: "oauth2".into(), token, source: Source::GitlabCli, login: None })
}

/// Which host CLI signs in to `host`: `glab` for GitLab, `gh` otherwise.
fn cli_source(host: &str) -> Source {
    if host == "gitlab.com" || host.starts_with("gitlab.") { Source::GitlabCli } else { Source::GithubCli }
}

/// The host's own CLI sign-in, for the remote `key` (`host/path`).
async fn host_cli(key: &str) -> Option<Credential> {
    let (host, _) = key.split_once('/')?;
    match cli_source(host) {
        Source::GitlabCli => gitlab_cli(host).await,
        _ => github_cli(host).await,
    }
}

// ── The user's accounts (Settings → Git accounts) ──────────────────────

/// The keychain entry listing the accounts added, in order: the first on a
/// host is its default.
const ACCOUNTS_INDEX: &str = "accounts";

/// An account added under Git accounts: its token is kept on its own.
#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, PartialEq, Eq)]
pub(crate) struct AccountRef {
    pub host: String,
    pub login: String,
}

/// One read-modify-write of the index at a time.
static ACCOUNTS: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn token_key(host: &str, login: &str) -> String {
    format!("account:{host}/{login}")
}

fn choice_key(remote: &str) -> String {
    format!("remote-account:{remote}")
}

/// The accounts added, in order.
pub(crate) async fn added_accounts() -> Vec<AccountRef> {
    let saved = keychain(|entry| entry.get_password(), ACCOUNTS_INDEX).await.ok().flatten();
    saved.and_then(|json| serde_json::from_str(&json).ok()).unwrap_or_default()
}

async fn write_accounts(list: Vec<AccountRef>) -> Result<(), String> {
    let json = serde_json::to_string(&list).map_err(|e| e.to_string())?;
    keychain(move |entry| entry.set_password(&json), ACCOUNTS_INDEX).await?;
    Ok(())
}

/// The default account's login on `host`: the first added there.
pub(crate) fn default_login<'a>(list: &'a [AccountRef], host: &str) -> Option<&'a str> {
    list.iter().find(|account| account.host == host).map(|account| account.login.as_str())
}

/// `list` with `host`/`login` first among `host`'s accounts (its default),
/// the others in their order.
fn promoted(list: Vec<AccountRef>, host: &str, login: &str) -> Vec<AccountRef> {
    let (chosen, rest): (Vec<_>, Vec<_>) = list.into_iter().partition(|a| a.host == host && a.login == login);
    let mut out = Vec::with_capacity(chosen.len() + rest.len());
    let mut placed = false;
    for account in rest {
        if !placed && account.host == host {
            out.extend(chosen.iter().cloned());
            placed = true;
        }
        out.push(account);
    }
    if !placed {
        out.extend(chosen);
    }
    out
}

/// The token added for `login` on `host`, if any.
pub(crate) async fn account(host: &str, login: &str) -> Option<Credential> {
    let token = keychain(|entry| entry.get_password(), &token_key(host, login)).await.ok().flatten()?;
    Some(Credential { username: token_username(host).into(), token, source: Source::Account, login: Some(login.into()) })
}

async fn default_account(host: &str) -> Option<Credential> {
    let list = added_accounts().await;
    account(host, default_login(&list, host)?).await
}

/// Add `login`'s token on `host` (or replace it). The first account on a
/// host becomes its default.
pub(crate) async fn add_account(host: &str, login: &str, token: &str) -> Result<(), String> {
    let _one = ACCOUNTS.lock().await;
    let token = token.to_string();
    keychain(move |entry| entry.set_password(&token), &token_key(host, login)).await?;
    let mut list = added_accounts().await;
    if !list.iter().any(|a| a.host == host && a.login == login) {
        list.push(AccountRef { host: host.into(), login: login.into() });
        write_accounts(list).await?;
    }
    clear_host_session(host);
    Ok(())
}

/// Forget `login`'s token on `host`.
pub(crate) async fn remove_account(host: &str, login: &str) -> Result<(), String> {
    let _one = ACCOUNTS.lock().await;
    keychain(|entry| entry.delete_credential(), &token_key(host, login)).await?;
    let list = added_accounts().await.into_iter().filter(|a| !(a.host == host && a.login == login)).collect();
    write_accounts(list).await?;
    clear_host_session(host);
    Ok(())
}

/// Make `login` the account every remote on `host` uses by default.
pub(crate) async fn make_default(host: &str, login: &str) -> Result<(), String> {
    let _one = ACCOUNTS.lock().await;
    write_accounts(promoted(added_accounts().await, host, login)).await?;
    clear_host_session(host);
    Ok(())
}

/// The account chosen for the remote `key` (`host/owner/repo`), if one was.
pub(crate) async fn remote_account(key: &str) -> Option<String> {
    keychain(|entry| entry.get_password(), &choice_key(key)).await.ok().flatten()
}

/// Sign in to the remote `key` as `login`, or (None) as the host's default.
pub(crate) async fn set_remote_account(key: &str, login: Option<String>) -> Result<(), String> {
    match login {
        Some(login) => keychain(move |entry| entry.set_password(&login), &choice_key(key)).await?,
        None => keychain(|entry| entry.delete_credential(), &choice_key(key)).await?,
    };
    clear_remote_session(key);
    Ok(())
}

/// The account a remote signs in with: the one chosen for it (added here,
/// or one the user's own tools sign in as), else the host's default.
async fn account_for_remote(key: &str) -> Option<Credential> {
    let host = key.split('/').next().unwrap_or(key);
    if let Some(login) = remote_account(key).await {
        if let Some(found) = account(host, &login).await {
            return Some(found);
        }
        if let Some(found) = crate::host_repos::tool_account(host, &login).await {
            return Some(found);
        }
    }
    default_account(host).await
}

/// A token as pasted: trimmed, and one word.
pub(crate) fn clean_token(token: &str) -> Result<String, String> {
    let token = token.trim();
    if token.is_empty() || token.contains(char::is_whitespace) {
        return Err("That doesn't look like a token.".into());
    }
    Ok(token.to_string())
}

// ── Resolution ──────────────────────────────────────────────────────────

async fn resolve(key: &str, ask_again: bool, repo: Option<&str>) -> Option<Credential> {
    let _one = RESOLVING.lock().await;
    let context = context(key, repo);
    let (found, missing, generation) =
        session(|s| (s.found.get(&context).cloned(), s.missing.contains(&context), s.generation));
    if found.is_some() || (missing && !ask_again) {
        return found;
    }
    let stored = keychain(|entry| entry.get_password(), key).await.ok().flatten().map(|token| Credential {
        username: token_username(key).into(),
        token,
        source: Source::Stored,
        login: None,
    });
    let refused = |source| session(|s| s.refused.contains(&(context.clone(), source)));
    let stored = match stored {
        Some(found) => Some(found),
        // A tool's account chosen for the remote gives way after a 401, as
        // the tool would.
        None => account_for_remote(key).await.filter(|found| found.source.pasted() || !refused(found.source)),
    };
    let cli = cli_source(key.split_once('/').map_or(key, |(host, _)| host));
    let found = match stored {
        Some(found) => Some(found),
        None if !refused(Source::Git) => match git_fill(key, repo).await {
            Some(found) => Some(found),
            None if !refused(cli) => host_cli(key).await,
            None => None,
        },
        None if !refused(cli) => host_cli(key).await,
        None => None,
    };
    remember(context, found.as_ref(), generation);
    found
}

/// Keep what a lookup found, unless credentials changed while it looked.
fn remember(context: Context, found: Option<&Credential>, generation: u64) {
    session(|s| match found {
        _ if s.generation != generation => {}
        Some(found) => {
            s.missing.remove(&context);
            s.found.insert(context, found.clone());
        }
        None => {
            s.missing.insert(context);
        }
    });
}

/// What the user's own tools sign in to a whole host with: git's helper
/// (asked for the host alone), and the host's CLI (`gh` or `glab`).
pub(crate) async fn user_tools(host: &str) -> [Option<Credential>; 2] {
    let input = format!("protocol=https\nhost={host}\n\n");
    let git = run_tool("git", &["credential", "fill"], Some(input), None)
        .await
        .as_deref()
        .and_then(parse_fill)
        .map(|(username, token)| Credential { username, token, source: Source::Git, login: None });
    [git, host_cli(&format!("{host}/")).await]
}

/// The credential for a request to the remote `key`.
pub(crate) async fn for_remote(key: &str, repo: Option<&str>) -> Option<Credential> {
    resolve(key, false, repo).await
}

/// Whether to send a request again after this answer. A 401 drops the
/// credential: a git or gh one gives way to the next source, while a token
/// the user pasted stands until they replace it, so the 401 reaches them and
/// nothing goes out under an account they didn't choose. Any other status
/// says nothing about the credential: a 403 can be a read-only token on a
/// push, or a rate limit.
pub(crate) fn retry_after(key: &str, repo: Option<&str>, used: Option<&Credential>, status: u16) -> bool {
    let Some(used) = used.filter(|_| status == 401) else {
        return false;
    };
    let context = context(key, repo);
    session(|s| {
        // The user may have switched credentials while this request ran.
        if s.found.get(&context).is_some_and(|found| found.token == used.token) {
            s.found.remove(&context);
            if !used.source.pasted() {
                s.refused.insert((context, used.source));
            }
        }
    });
    !used.source.pasted()
}

/// Forget what was found for every remote on `host`.
fn clear_host_session(host: &str) {
    let on_host = |remote: &str| remote.split('/').next() == Some(host);
    session(|s| {
        s.generation += 1;
        s.found.retain(|ctx, _| !on_host(&ctx.remote));
        s.missing.retain(|ctx| !on_host(&ctx.remote));
        s.refused.retain(|(ctx, _)| !on_host(&ctx.remote));
    });
}

fn clear_remote_session(key: &str) {
    session(|s| {
        s.generation += 1;
        s.found.retain(|ctx, _| ctx.remote != key);
        s.missing.retain(|ctx| ctx.remote != key);
        s.refused.retain(|(ctx, _)| ctx.remote != key);
    });
}

/// Forget everything found, missing or refused: the user signed in (or
/// out) with their own tools, which Notefig only hears about when asked.
pub(crate) fn forget_session() {
    session(|s| *s = Session { generation: s.generation + 1, ..Session::default() });
}

fn key_of(remote_url: &str) -> Result<String, String> {
    remote_key(&validate_url(remote_url)?)
}

async fn status_of(key: &str, repo: &str) -> Option<Status> {
    resolve(key, true, Some(repo)).await.map(|found| Status { source: found.source, username: found.login.unwrap_or(found.username) })
}

/// What a request to this remote would use now.
#[tauri::command]
pub async fn credentials_status(remote_url: String, repo_path: String) -> Result<Option<Status>, String> {
    Ok(status_of(&key_of(&remote_url)?, &repo_path).await)
}

/// Keep a pasted token for the remote; it comes first from then on.
#[tauri::command]
pub async fn credentials_set(remote_url: String, repo_path: String, token: String) -> Result<Option<Status>, String> {
    let key = key_of(&remote_url)?;
    let token = clean_token(&token)?;
    keychain(move |entry| entry.set_password(&token), &key).await?;
    clear_remote_session(&key);
    Ok(status_of(&key, &repo_path).await)
}

/// Forget the pasted token: back to the user's git credentials.
#[tauri::command]
pub async fn credentials_delete(remote_url: String, repo_path: String) -> Result<Option<Status>, String> {
    let key = key_of(&remote_url)?;
    keychain(|entry| entry.delete_credential(), &key).await?;
    clear_remote_session(&key);
    Ok(status_of(&key, &repo_path).await)
}

/// The account chosen for this remote; None: the host's default.
#[tauri::command]
pub async fn credentials_remote_account(remote_url: String) -> Result<Option<String>, String> {
    Ok(remote_account(&key_of(&remote_url)?).await)
}

/// Sign in to this remote as `login`, or (None) as the host's default.
#[tauri::command]
pub async fn credentials_set_remote_account(remote_url: String, login: Option<String>) -> Result<(), String> {
    set_remote_account(&key_of(&remote_url)?, login).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gitlab_signs_in_through_glab_and_other_hosts_through_gh() {
        assert_eq!(cli_source("gitlab.com"), Source::GitlabCli);
        assert_eq!(cli_source("gitlab.example.org"), Source::GitlabCli);
        assert_eq!(cli_source("github.com"), Source::GithubCli);
        assert_eq!(cli_source("git.example.org"), Source::GithubCli);
    }

    #[test]
    fn reads_git_credential_fill_output() {
        assert_eq!(
            parse_fill("protocol=https\nhost=github.com\nusername=ada\npassword=tok\n"),
            Some(("ada".into(), "tok".into()))
        );
        assert_eq!(parse_fill("password=tok\n"), Some(("x-access-token".into(), "tok".into())));
        assert_eq!(parse_fill("username=ada\npassword=\n"), None);
    }

    #[test]
    fn names_the_token_username_per_host() {
        assert_eq!(token_username("gitlab.com/o/r"), "oauth2");
        assert_eq!(token_username("github.com/o/r"), "x-access-token");
    }

    fn credential(source: Source, token: &str) -> Credential {
        Credential { username: "u".into(), token: token.into(), source, login: None }
    }

    #[test]
    fn a_401_moves_past_a_helper_credential() {
        let key = "example.test/o/helper";
        let context = context(key, Some("/repo"));
        let git = credential(Source::Git, "a");
        session(|s| s.found.insert(context.clone(), git.clone()));
        assert!(retry_after(key, Some("/repo"), Some(&git), 401));
        session(|s| {
            assert!(s.found.get(&context).is_none());
            assert!(s.refused.contains(&(context.clone(), Source::Git)));
        });
    }

    #[test]
    fn a_401_on_a_pasted_token_reaches_the_user() {
        let key = "example.test/o/pasted";
        let context = context(key, Some("/repo"));
        let stored = credential(Source::Stored, "b");
        session(|s| s.found.insert(context.clone(), stored.clone()));
        assert!(!retry_after(key, Some("/repo"), Some(&stored), 401));
        session(|s| {
            assert!(s.found.get(&context).is_none());
            assert!(!s.refused.contains(&(context.clone(), Source::Stored)));
        });
    }

    #[test]
    fn a_401_on_an_account_token_reaches_the_user() {
        let key = "example.test/o/account";
        let account = credential(Source::Account, "c");
        session(|s| s.found.insert(context(key, Some("/repo")), account.clone()));
        assert!(!retry_after(key, Some("/repo"), Some(&account), 401));
    }

    #[test]
    fn a_lookup_started_before_a_credential_change_keeps_nothing() {
        let ctx = context("github.com/team/stale", Some("/stale"));
        let before = session(|s| s.generation);
        clear_remote_session("github.com/team/stale");
        remember(ctx.clone(), Some(&credential(Source::Git, "old")), before);
        assert!(session(|s| !s.found.contains_key(&ctx)));
        let now = session(|s| s.generation);
        remember(ctx.clone(), Some(&credential(Source::Git, "new")), now);
        assert!(session(|s| s.found.get(&ctx).is_some_and(|found| found.token == "new")));
    }

    #[test]
    fn an_account_change_forgets_every_remote_on_its_host() {
        let here = context("hosted.test/o/one", Some("/a"));
        let elsewhere = context("other.test/o/one", Some("/a"));
        session(|s| {
            s.found.insert(here.clone(), credential(Source::Git, "a"));
            s.found.insert(elsewhere.clone(), credential(Source::Git, "b"));
        });
        clear_host_session("hosted.test");
        session(|s| {
            assert!(!s.found.contains_key(&here));
            assert!(s.found.contains_key(&elsewhere));
        });
    }

    fn refs(pairs: &[(&str, &str)]) -> Vec<AccountRef> {
        pairs.iter().map(|(host, login)| AccountRef { host: (*host).into(), login: (*login).into() }).collect()
    }

    #[test]
    fn the_first_account_on_a_host_is_its_default() {
        let list = refs(&[("gitlab.com", "g"), ("github.com", "ada"), ("github.com", "work")]);
        assert_eq!(default_login(&list, "github.com"), Some("ada"));
        assert_eq!(default_login(&list, "gitlab.com"), Some("g"));
        assert_eq!(default_login(&list, "example.com"), None);
    }

    #[test]
    fn making_an_account_the_default_moves_it_first_on_its_host_only() {
        let list = refs(&[("gitlab.com", "g"), ("github.com", "ada"), ("github.com", "work")]);
        assert_eq!(
            promoted(list.clone(), "github.com", "work"),
            refs(&[("gitlab.com", "g"), ("github.com", "work"), ("github.com", "ada")])
        );
        assert_eq!(promoted(list.clone(), "github.com", "ada"), list);
        assert_eq!(promoted(list.clone(), "github.com", "nobody"), list);
    }

    #[test]
    fn checks_a_pasted_token() {
        assert_eq!(clean_token("  ghp_x \n"), Ok("ghp_x".into()));
        assert!(clean_token("two words").is_err());
        assert!(clean_token(" ").is_err());
    }

    #[test]
    fn only_a_401_says_the_credential_is_bad() {
        let key = "example.test/o/denied";
        let context = context(key, Some("/repo"));
        let git = credential(Source::Git, "a");
        session(|s| s.found.insert(context.clone(), git.clone()));
        for status in [200, 403, 404, 429, 500] {
            assert!(!retry_after(key, Some("/repo"), Some(&git), status));
        }
        assert!(!retry_after(key, Some("/repo"), None, 401));
        session(|s| {
            assert!(s.found.contains_key(&context));
            assert!(!s.refused.contains(&(context.clone(), Source::Git)));
        });
    }

    #[test]
    fn an_old_request_cant_refuse_the_credential_chosen_since() {
        let key = "example.test/o/switched";
        let context = context(key, Some("/repo"));
        let new = credential(Source::Git, "new");
        session(|s| s.found.insert(context.clone(), new.clone()));
        retry_after(key, Some("/repo"), Some(&credential(Source::Stored, "old")), 401);
        session(|s| assert_eq!(s.found.get(&context).map(|f| f.token.as_str()), Some("new")));
    }

    #[test]
    fn helper_results_are_local_to_the_repository_context() {
        let first = context("example.test/o/local", Some("/one"));
        let second = context("example.test/o/local", Some("/two"));
        session(|s| {
            s.found.insert(first, Credential { username: "one".into(), token: "a".into(), source: Source::Git, login: None });
            assert!(s.found.get(&second).is_none());
        });
    }
}
