//! The user's accounts on GitHub and GitLab (Settings → Git accounts), and
//! their repositories there: listed for "Open from remote", and created for
//! "Publish" (MET-276), through each host's own API.
//!
//! The account is the one the user signs in to the whole host with
//! (`credentials::for_host`): a token pasted under Git accounts, else their
//! own tools'. The token goes only to that host's API, from here; JS learns
//! who the account is and its repositories, never the secret. A host with
//! no account is skipped: its repositories are reached by pasting a URL.

use serde::Serialize;
use serde_json::{json, Value};

use crate::credentials;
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
}

/// Who the user is on a host, and how Notefig signs in there.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GitAccount {
    host: String,
    /// Where the token comes from; None: not signed in.
    source: Option<credentials::Source>,
    /// Their login on the host, when it answered.
    login: Option<String>,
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
        },
        Host::GitLab => HostRepo {
            host: host.name().into(),
            full_name: text("path_with_namespace")?,
            url: text("http_url_to_repo")?,
            private: text("visibility").as_deref() != Some("public"),
            default_branch: text("default_branch"),
            size_kb: None,
        },
    })
}

/// One call to a host's API with the host's credential: the status and
/// the JSON body. Err: no credential, or no answer.
async fn call(host: Host, method: reqwest::Method, path: &str, body: Option<Value>) -> Result<(u16, Value), String> {
    let found = credentials::for_host(host.name()).await.ok_or_else(|| format!("Not signed in to {}.", host.label()))?;
    call_with(host, &found.token, method, path, body).await
}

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

async fn list_host(host: Host) -> Option<HostListing> {
    let path = match host {
        Host::GitHub => "/user/repos?per_page=100&sort=pushed",
        Host::GitLab => "/projects?membership=true&order_by=last_activity_at&per_page=100&simple=true",
    };
    let (status, body) = call(host, reqwest::Method::GET, path, None).await.ok()?;
    if status != 200 {
        return None;
    }
    let repos = body.as_array()?.iter().filter_map(|value| repo_of(host, value)).collect();
    Some(HostListing { host: host.name().into(), repos })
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

async fn account_on(host: Host) -> GitAccount {
    let mut account = GitAccount { host: host.name().into(), source: None, login: None, rejected: false };
    let Some(found) = credentials::for_host(host.name()).await else {
        return account;
    };
    account.source = Some(found.source);
    account.login = found.login.clone();
    if let Ok((status, body)) = call_with(host, &found.token, reqwest::Method::GET, "/user", None).await {
        account.rejected = status == 401;
        account.login = login_of(host, &body).or(account.login);
    }
    account
}

fn host_of(name: &str) -> Result<Host, String> {
    Host::of(name).ok_or_else(|| "Git accounts are for GitHub and GitLab.".into())
}

/// The user's account on each host, and where its token comes from.
#[tauri::command]
pub async fn git_accounts_list() -> Result<Vec<GitAccount>, String> {
    let (github, gitlab) = tokio::join!(account_on(Host::GitHub), account_on(Host::GitLab));
    Ok(vec![github, gitlab])
}

/// Sign in to `host` with a pasted token, once the host says whose it is.
#[tauri::command]
pub async fn git_accounts_set(host: String, token: String) -> Result<GitAccount, String> {
    let host = host_of(&host)?;
    let token = credentials::clean_token(&token)?;
    let (status, body) = call_with(host, &token, reqwest::Method::GET, "/user", None).await?;
    let login = match (status, login_of(host, &body)) {
        (200, Some(login)) => login,
        (401, _) => return Err(format!("{} didn't accept that token.", host.label())),
        _ => return Err(format!("{} couldn't check that token ({status}). Try again.", host.label())),
    };
    credentials::set_account(host.name(), &token, &login).await?;
    Ok(account_on(host).await)
}

/// Forget the pasted token for `host`: back to the user's own tools.
#[tauri::command]
pub async fn git_accounts_delete(host: String) -> Result<GitAccount, String> {
    let host = host_of(&host)?;
    credentials::delete_account(host.name()).await?;
    Ok(account_on(host).await)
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

/// Create an empty private repository named `name` under the signed-in
/// account on `host`.
#[tauri::command]
pub async fn host_repos_create(host: String, name: String) -> Result<HostRepo, String> {
    let host = Host::of(&host).ok_or("Repositories can be created on GitHub and GitLab.")?;
    let name = name.trim().to_string();
    if name.is_empty() || name.contains('/') || name.contains(char::is_whitespace) {
        return Err("A repository name has no spaces or slashes.".into());
    }
    let (path, body) = match host {
        Host::GitHub => ("/user/repos", json!({ "name": name, "private": true })),
        Host::GitLab => ("/projects", json!({ "name": name, "path": name, "visibility": "private" })),
    };
    let (status, reply) = call(host, reqwest::Method::POST, path, Some(body)).await?;
    if status != 201 {
        return Err(create_error(host, &name, status, &reply));
    }
    repo_of(host, &reply).ok_or_else(|| format!("{} answered in a way Notefig doesn't understand.", host.label()))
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
