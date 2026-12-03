//! The user's accounts on GitHub and GitLab (Settings → Git accounts), and
//! their repositories there: listed for "Open from remote", and created for
//! "Publish" (MET-276), through each host's own API.
//!
//! A host can have several accounts: those added under Git accounts (the
//! first is the host's default), then whatever the user's own tools sign
//! in with (git's credential helper, the GitHub CLI). Repositories are
//! listed across all of them, each with the account that sees it. Tokens
//! go only to their host's API, from here; JS learns who each account is
//! and its repositories, never a secret.

use serde::Serialize;
use serde_json::{json, Value};

use crate::credentials::{self, Credential};
use crate::git_http::shared_client;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Host {
    GitHub,
    GitLab,
}

impl Host {
    const ALL: [Host; 2] = [Host::GitHub, Host::GitLab];

    fn of(name: &str) -> Option<Host> {
        Host::ALL.into_iter().find(|host| host.name() == name)
    }

    fn name(self) -> &'static str {
        match self {
            Host::GitHub => "github.com",
            Host::GitLab => "gitlab.com",
        }
    }

    fn label(self) -> &'static str {
        match self {
            Host::GitHub => "GitHub",
            Host::GitLab => "GitLab",
        }
    }

    fn api(self, path: &str) -> String {
        match self {
            Host::GitHub => format!("https://api.github.com{path}"),
            Host::GitLab => format!("https://gitlab.com/api/v4{path}"),
        }
    }
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HostRepo {
    host: String,
    /// `owner/name` (GitLab: the whole namespace path).
    full_name: String,
    /// The HTTPS clone URL.
    url: String,
    private: bool,
    default_branch: Option<String>,
    /// What the host reports, in KiB; GitHub only.
    size_kb: Option<u64>,
    /// The login of the account that sees it.
    account: Option<String>,
}

/// One account the user can sign in to a host as.
#[derive(Serialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct GitAccount {
    host: String,
    /// Where its token comes from.
    source: credentials::Source,
    /// Their login on the host, when it answered.
    login: Option<String>,
    /// What every remote on the host signs in with unless one is chosen.
    is_default: bool,
    /// The host refused the token.
    rejected: bool,
}

/// A host the user is signed in to, and their repositories there.
#[derive(Serialize)]
pub struct HostListing {
    host: String,
    repos: Vec<HostRepo>,
}

fn repo_of(host: Host, value: &Value) -> Option<HostRepo> {
    let text = |key: &str| value.get(key).and_then(Value::as_str).map(str::to_string);
    Some(match host {
        Host::GitHub => HostRepo {
            host: host.name().into(),
            full_name: text("full_name")?,
            url: text("clone_url")?,
            private: value.get("private").and_then(Value::as_bool).unwrap_or(false),
            default_branch: text("default_branch"),
            size_kb: value.get("size").and_then(Value::as_u64),
            account: None,
        },
        Host::GitLab => HostRepo {
            host: host.name().into(),
            full_name: text("path_with_namespace")?,
            url: text("http_url_to_repo")?,
            private: text("visibility").as_deref() != Some("public"),
            default_branch: text("default_branch"),
            size_kb: None,
            account: None,
        },
    })
}

/// One call to a host's API with `token`: the status and the JSON body.
/// Err: no answer.
async fn call_with(host: Host, token: &str, method: reqwest::Method, path: &str, body: Option<Value>) -> Result<(u16, Value), String> {
    let mut request = shared_client()?
        .request(method, host.api(path))
        .header(reqwest::header::AUTHORIZATION, format!("Bearer {token}"))
        .header(reqwest::header::USER_AGENT, "Notefig")
        .header(reqwest::header::ACCEPT, "application/json");
    if let Some(body) = body {
        request = request.header(reqwest::header::CONTENT_TYPE, "application/json").body(body.to_string());
    }
    let response = request.send().await.map_err(|e| e.to_string())?;
    let status = response.status().as_u16();
    let bytes = response.bytes().await.map_err(|e| e.to_string())?;
    Ok((status, serde_json::from_slice(&bytes).unwrap_or(Value::Null)))
}

/// Repositories a host lists per page, and the most pages read.
const PAGE_SIZE: usize = 100;
const MAX_PAGES: usize = 10;

/// One account's repositories on `host`, page by page until a short page
/// (or `MAX_PAGES`); None if it couldn't list the first.
async fn list_account(host: Host, credential: &Credential, login: Option<String>) -> Option<Vec<HostRepo>> {
    let query = match host {
        Host::GitHub => "/user/repos?sort=pushed",
        Host::GitLab => "/projects?membership=true&order_by=last_activity_at&simple=true",
    };
    let mut repos = Vec::new();
    for page in 1..=MAX_PAGES {
        let path = format!("{query}&per_page={PAGE_SIZE}&page={page}");
        let listed = match call_with(host, &credential.token, reqwest::Method::GET, &path, None).await {
            Ok((200, body)) => body.as_array().cloned(),
            _ => None,
        };
        // A later page that fails keeps what the earlier ones found.
        let Some(listed) = listed else { return (page > 1).then_some(repos) };
        repos.extend(listed.iter().filter_map(|value| repo_of(host, value)).map(|repo| HostRepo { account: login.clone(), ..repo }));
        if listed.len() < PAGE_SIZE {
            break;
        }
    }
    Some(repos)
}

/// Every account's repositories on `host`, each listed once (under the
/// first account that sees it, the default first); None if no account
/// listed any.
async fn list_host(host: Host) -> Option<HostListing> {
    let mut repos: Vec<HostRepo> = Vec::new();
    let mut listed = false;
    for (account, credential) in accounts_on(host).await.into_iter().filter(|(account, _)| !account.rejected) {
        let Some(found) = list_account(host, &credential, account.login).await else { continue };
        listed = true;
        for repo in found {
            if !repos.iter().any(|seen| seen.full_name == repo.full_name) {
                repos.push(repo);
            }
        }
    }
    listed.then(|| HostListing { host: host.name().into(), repos })
}

/// The repositories on each host the user is signed in to, most recently
/// active first; a host they aren't signed in to is left out.
#[tauri::command]
pub async fn host_repos_list() -> Result<Vec<HostListing>, String> {
    let (github, gitlab) = tokio::join!(list_host(Host::GitHub), list_host(Host::GitLab));
    Ok([github, gitlab].into_iter().flatten().collect())
}

/// The login in a host's `/user` answer.
fn login_of(host: Host, body: &Value) -> Option<String> {
    let key = match host {
        Host::GitHub => "login",
        Host::GitLab => "username",
    };
    body.get(key).and_then(Value::as_str).map(str::to_string)
}

/// Who `credential` signs in as on `host`, and whether the host refused it.
async fn who(host: Host, credential: &Credential) -> (Option<String>, bool) {
    match call_with(host, &credential.token, reqwest::Method::GET, "/user", None).await {
        Ok((401, _)) => (credential.login.clone(), true),
        Ok((_, body)) => (login_of(host, &body).or_else(|| credential.login.clone()), false),
        Err(_) => (credential.login.clone(), false),
    }
}

/// Every account the user can sign in to `host` as, the default first:
/// those added (in order), then their own tools'. The same login through
/// two ways is listed once, the first way.
/// The credential one of the user's tools signs in to `host` with as
/// `login`, if one does.
pub(crate) async fn tool_account(host: &str, login: &str) -> Option<Credential> {
    let host_name = host;
    let host = Host::of(host)?;
    for credential in credentials::user_tools(host_name).await.into_iter().flatten() {
        if let (Some(found), false) = who(host, &credential).await {
            if found == login {
                return Some(Credential { login: Some(found), ..credential });
            }
        }
    }
    None
}

async fn accounts_on(host: Host) -> Vec<(GitAccount, Credential)> {
    let mut found = Vec::new();
    for added in credentials::added_accounts().await.into_iter().filter(|a| a.host == host.name()) {
        found.extend(credentials::account(host.name(), &added.login).await);
    }
    found.extend(credentials::user_tools(host.name()).await.into_iter().flatten());
    let mut accounts: Vec<(GitAccount, Credential)> = Vec::new();
    for credential in found {
        let (login, rejected) = who(host, &credential).await;
        if login.is_some() && accounts.iter().any(|(account, _)| account.login == login) {
            continue;
        }
        let account = GitAccount {
            host: host.name().into(),
            source: credential.source,
            login,
            is_default: accounts.is_empty(),
            rejected,
        };
        accounts.push((account, credential));
    }
    accounts
}

fn host_of(name: &str) -> Result<Host, String> {
    Host::of(name).ok_or_else(|| "Git accounts are for GitHub and GitLab.".into())
}

/// Every account on each host, the default first.
#[tauri::command]
pub async fn git_accounts_list() -> Result<Vec<GitAccount>, String> {
    list_accounts().await
}

/// Look again: forget what was found for every remote, then list.
#[tauri::command]
pub async fn git_accounts_refresh() -> Result<Vec<GitAccount>, String> {
    credentials::forget_session();
    list_accounts().await
}

async fn list_accounts() -> Result<Vec<GitAccount>, String> {
    let (github, gitlab) = tokio::join!(accounts_on(Host::GitHub), accounts_on(Host::GitLab));
    Ok(github.into_iter().chain(gitlab).map(|(account, _)| account).collect())
}

/// Add an account on `host` with a pasted token, once the host says whose
/// it is. Adding one already there replaces its token.
#[tauri::command]
pub async fn git_accounts_set(host: String, token: String) -> Result<Vec<GitAccount>, String> {
    let host = host_of(&host)?;
    let token = credentials::clean_token(&token)?;
    let (status, body) = call_with(host, &token, reqwest::Method::GET, "/user", None).await?;
    let login = match (status, login_of(host, &body)) {
        (200, Some(login)) => login,
        (401, _) => return Err(format!("{} didn't accept that token.", host.label())),
        _ => return Err(format!("{} couldn't check that token ({status}). Try again.", host.label())),
    };
    credentials::add_account(host.name(), &login, &token).await?;
    git_accounts_list().await
}

/// Remove an account added on `host`.
#[tauri::command]
pub async fn git_accounts_delete(host: String, login: String) -> Result<Vec<GitAccount>, String> {
    credentials::remove_account(host_of(&host)?.name(), &login).await?;
    git_accounts_list().await
}

/// Make an added account its host's default.
#[tauri::command]
pub async fn git_accounts_set_default(host: String, login: String) -> Result<Vec<GitAccount>, String> {
    credentials::make_default(host_of(&host)?.name(), &login).await?;
    git_accounts_list().await
}

/// What a refused create means, for the user.
fn create_error(host: Host, name: &str, status: u16, body: &Value) -> String {
    let label = host.label();
    let taken = body.to_string().contains("already") || body.to_string().contains("taken");
    match status {
        401 => format!("{label} didn't accept your sign-in. Check it under Git accounts, or paste the URL of an empty repository."),
        400 | 422 if taken => format!("You already have a repository named {name} on {label}."),
        403 | 404 => format!("Your {label} sign-in can't create repositories. Create an empty one there and paste its URL."),
        _ => format!("{label} couldn't create the repository ({status})."),
    }
}

/// Create an empty private repository named `name` under the account
/// `login` on `host`.
#[tauri::command]
pub async fn host_repos_create(host: String, login: String, name: String) -> Result<HostRepo, String> {
    let host = Host::of(&host).ok_or("Repositories can be created on GitHub and GitLab.")?;
    let name = name.trim().to_string();
    if name.is_empty() || name.contains('/') || name.contains(char::is_whitespace) {
        return Err("A repository name has no spaces or slashes.".into());
    }
    let (path, body) = match host {
        Host::GitHub => ("/user/repos", json!({ "name": name, "private": true })),
        Host::GitLab => ("/projects", json!({ "name": name, "path": name, "visibility": "private" })),
    };
    let accounts = accounts_on(host).await;
    let (_, credential) = accounts
        .iter()
        .find(|(account, _)| account.login.as_deref() == Some(login.as_str()))
        .ok_or_else(|| format!("You're not signed in to {} as {login}.", host.label()))?;
    let (status, reply) = call_with(host, &credential.token, reqwest::Method::POST, path, Some(body)).await?;
    if status != 201 {
        return Err(create_error(host, &name, status, &reply));
    }
    let repo = repo_of(host, &reply).ok_or_else(|| format!("{} answered in a way Notefig doesn't understand.", host.label()))?;
    Ok(HostRepo { account: Some(login), ..repo })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_each_hosts_repositories() {
        let github = json!({ "full_name": "ada/notes", "clone_url": "https://github.com/ada/notes.git", "private": true, "default_branch": "main", "size": 42 });
        assert_eq!(
            repo_of(Host::GitHub, &github),
            Some(HostRepo {
                host: "github.com".into(),
                full_name: "ada/notes".into(),
                url: "https://github.com/ada/notes.git".into(),
                private: true,
                default_branch: Some("main".into()),
                size_kb: Some(42),
                account: None,
            })
        );
        let gitlab = json!({ "path_with_namespace": "team/sub/notes", "http_url_to_repo": "https://gitlab.com/team/sub/notes.git", "visibility": "internal" });
        let repo = repo_of(Host::GitLab, &gitlab).unwrap();
        assert_eq!((repo.full_name.as_str(), repo.private, repo.default_branch), ("team/sub/notes", true, None));
        assert_eq!(repo_of(Host::GitHub, &json!({ "full_name": "x" })), None);
    }

    #[test]
    fn reads_each_hosts_login() {
        assert_eq!(login_of(Host::GitHub, &json!({ "login": "ada" })), Some("ada".into()));
        assert_eq!(login_of(Host::GitLab, &json!({ "username": "ada" })), Some("ada".into()));
        assert_eq!(login_of(Host::GitLab, &json!({ "login": "ada" })), None);
        assert!(host_of("example.com").is_err());
    }

    #[test]
    fn says_why_a_create_was_refused() {
        let taken = json!({ "errors": [{ "message": "name already exists on this account" }] });
        assert_eq!(create_error(Host::GitHub, "notes", 422, &taken), "You already have a repository named notes on GitHub.");
        assert!(create_error(Host::GitLab, "notes", 403, &Value::Null).contains("can't create repositories"));
        assert!(create_error(Host::GitHub, "notes", 500, &Value::Null).contains("(500)"));
    }
}
