//! Git branch listing and workspace/worktree preparation for a paired phone.
//! Confined to folders inside the user's home directory, mirroring `directories.rs`.
use std::{
    path::{Path, PathBuf},
    process::Command,
};
use uuid::Uuid;

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
pub struct GitBranchInfo {
    pub is_git_repo: bool,
    pub repo_root: Option<String>,
    pub current_branch: Option<String>,
    pub branches: Vec<String>,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
pub struct PreparedGitWorkspace {
    pub path: String,
    pub branch: Option<String>,
    pub is_worktree: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub enum GitWorkspaceError {
    Forbidden,
    Unavailable(String),
    GitFailed(String),
}

fn resolve_in_home(raw: &str, home: &Path) -> Result<PathBuf, GitWorkspaceError> {
    let home = home
        .canonicalize()
        .map_err(|_| GitWorkspaceError::Unavailable("Home directory unavailable.".into()))?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(GitWorkspaceError::Unavailable(
            "Project path is empty.".into(),
        ));
    }
    let requested = if trimmed == "~" {
        home.clone()
    } else if let Some(rest) = trimmed.strip_prefix("~/") {
        home.join(rest)
    } else {
        PathBuf::from(trimmed)
    };
    let dir = requested
        .canonicalize()
        .map_err(|_| GitWorkspaceError::Unavailable("Project folder not found.".into()))?;
    if !dir.starts_with(&home) {
        return Err(GitWorkspaceError::Forbidden);
    }
    if !dir.is_dir() {
        return Err(GitWorkspaceError::Unavailable(
            "Project path is not a directory.".into(),
        ));
    }
    Ok(dir)
}

fn run_git(dir: &Path, args: &[&str]) -> Result<String, String> {
    let output = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .output()
        .map_err(|e| format!("Failed to invoke git: {e}"))?;
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        Err(if !stderr.is_empty() { stderr } else { stdout })
    }
}

fn is_safe_ref_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 160
        && !name.starts_with('-')
        && !name.contains("..")
        && !name.contains('\0')
        && !name.chars().any(|c| c.is_whitespace())
}

pub fn list_git_branches(path: &str, home: &Path) -> Result<GitBranchInfo, GitWorkspaceError> {
    let dir = resolve_in_home(path, home)?;
    let Ok(root) = run_git(&dir, &["rev-parse", "--show-toplevel"]) else {
        return Ok(GitBranchInfo {
            is_git_repo: false,
            repo_root: None,
            current_branch: None,
            branches: Vec::new(),
        });
    };
    let current = run_git(&dir, &["rev-parse", "--abbrev-ref", "HEAD"])
        .ok()
        .filter(|b| !b.is_empty() && b != "HEAD");
    let raw_branches = run_git(
        &dir,
        &[
            "for-each-ref",
            "--sort=-committerdate",
            "--format=%(refname:short)",
            "refs/heads",
        ],
    )
    .unwrap_or_default();
    let mut branches: Vec<String> = raw_branches
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(String::from)
        .take(200)
        .collect();
    if let Some(ref curr) = current {
        if let Some(pos) = branches.iter().position(|b| b == curr) {
            branches.remove(pos);
        }
        branches.insert(0, curr.clone());
    }
    Ok(GitBranchInfo {
        is_git_repo: true,
        repo_root: Some(root),
        current_branch: current,
        branches,
    })
}

pub fn prepare_git_workspace(
    path: &str,
    mode: &str,
    branch: Option<&str>,
    home: &Path,
) -> Result<PreparedGitWorkspace, GitWorkspaceError> {
    let dir = resolve_in_home(path, home)?;
    let info = list_git_branches(path, home)?;
    if !info.is_git_repo {
        return Err(GitWorkspaceError::GitFailed(
            "Selected folder is not a Git repository.".into(),
        ));
    }
    let repo_root = PathBuf::from(
        info.repo_root
            .ok_or_else(|| GitWorkspaceError::GitFailed("Unable to resolve Git root.".into()))?,
    );
    let requested_branch = branch.map(str::trim).filter(|b| !b.is_empty());
    if let Some(b) = requested_branch {
        if !is_safe_ref_name(b) {
            return Err(GitWorkspaceError::GitFailed(
                "Invalid Git branch name.".into(),
            ));
        }
    }

    match mode {
        "current" => {
            if let Some(target) = requested_branch {
                if info.current_branch.as_deref() != Some(target) {
                    run_git(&dir, &["checkout", target]).map_err(GitWorkspaceError::GitFailed)?;
                }
            }
            let active = run_git(&dir, &["rev-parse", "--abbrev-ref", "HEAD"])
                .ok()
                .filter(|b| !b.is_empty() && b != "HEAD");
            Ok(PreparedGitWorkspace {
                path: dir.to_string_lossy().into_owned(),
                branch: active,
                is_worktree: false,
            })
        }
        "worktree" => {
            let canonical_home = home.canonicalize().map_err(|_| {
                GitWorkspaceError::Unavailable("Home directory unavailable.".into())
            })?;
            let repo_name = repo_root
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("repo");
            let base_ref = requested_branch
                .or(info.current_branch.as_deref())
                .unwrap_or("HEAD");
            let short_id = &Uuid::new_v4().simple().to_string()[..6];
            let safe_base: String = base_ref
                .chars()
                .map(|c| {
                    if c.is_ascii_alphanumeric() || c == '-' {
                        c
                    } else {
                        '-'
                    }
                })
                .take(24)
                .collect();
            let new_branch = format!("arclink/{safe_base}-{short_id}");
            let worktree_parent = canonical_home
                .join(".arclink")
                .join("worktrees")
                .join(repo_name);
            std::fs::create_dir_all(&worktree_parent).map_err(|e| {
                GitWorkspaceError::Unavailable(format!("Cannot create worktree directory: {e}"))
            })?;
            let worktree_path = worktree_parent.join(format!("{safe_base}-{short_id}"));
            let worktree_str = worktree_path.to_string_lossy().into_owned();
            run_git(
                &repo_root,
                &[
                    "worktree",
                    "add",
                    "-b",
                    &new_branch,
                    &worktree_str,
                    base_ref,
                ],
            )
            .map_err(GitWorkspaceError::GitFailed)?;
            Ok(PreparedGitWorkspace {
                path: worktree_str,
                branch: Some(new_branch),
                is_worktree: true,
            })
        }
        _ => Err(GitWorkspaceError::GitFailed(
            "Unsupported workspace mode. Expected 'current' or 'worktree'.".into(),
        )),
    }
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
pub struct GitChangedFile {
    pub path: String,
    pub status: String,
    pub insertions: u32,
    pub deletions: u32,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
pub struct GitStatusInfo {
    pub is_git_repo: bool,
    pub current_branch: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub insertions: u32,
    pub deletions: u32,
    pub files: Vec<GitChangedFile>,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
pub struct GitDiffOutput {
    pub diff: String,
    pub truncated: bool,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
pub struct GitCommitResult {
    pub summary: String,
    pub pushed: bool,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
pub struct WorkspaceFileContent {
    pub path: String,
    pub content: String,
    pub truncated: bool,
}

pub fn git_status(path: &str, home: &Path) -> Result<GitStatusInfo, GitWorkspaceError> {
    let dir = resolve_in_home(path, home)?;
    if run_git(&dir, &["rev-parse", "--show-toplevel"]).is_err() {
        return Ok(GitStatusInfo {
            is_git_repo: false,
            current_branch: None,
            upstream: None,
            ahead: 0,
            behind: 0,
            insertions: 0,
            deletions: 0,
            files: Vec::new(),
        });
    }

    let current_branch = run_git(&dir, &["rev-parse", "--abbrev-ref", "HEAD"])
        .ok()
        .filter(|b| !b.is_empty() && b != "HEAD");
    let upstream = run_git(
        &dir,
        &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
    )
    .ok()
    .filter(|u| !u.is_empty());

    let (ahead, behind) = if upstream.is_some() {
        run_git(&dir, &["rev-list", "--left-right", "--count", "HEAD...@{u}"])
            .ok()
            .and_then(|s| {
                let mut parts = s.split_whitespace();
                let a = parts.next()?.parse::<u32>().ok()?;
                let b = parts.next()?.parse::<u32>().ok()?;
                Some((a, b))
            })
            .unwrap_or((0, 0))
    } else {
        (0, 0)
    };

    // Per-file numstat against HEAD (fallback to plain diff if unborn HEAD)
    let mut stats = std::collections::HashMap::<String, (u32, u32)>::new();
    let numstat = run_git(&dir, &["diff", "--numstat", "HEAD"])
        .or_else(|_| run_git(&dir, &["diff", "--numstat"]))
        .unwrap_or_default();
    for line in numstat.lines() {
        let mut parts = line.splitn(3, '\t');
        let add = parts
            .next()
            .and_then(|v| v.parse::<u32>().ok())
            .unwrap_or(0);
        let del = parts
            .next()
            .and_then(|v| v.parse::<u32>().ok())
            .unwrap_or(0);
        if let Some(file_path) = parts.next() {
            stats.insert(file_path.trim().to_string(), (add, del));
        }
    }

    let porcelain = run_git(&dir, &["status", "--porcelain=v1", "-uall"]).unwrap_or_default();
    let mut files = Vec::new();
    let mut total_ins = 0u32;
    let mut total_del = 0u32;

    for line in porcelain.lines() {
        if line.len() < 4 {
            continue;
        }
        let code = &line[..2];
        let raw_path = line[3..].trim();
        let file_path = raw_path
            .rsplit_once(" -> ")
            .map(|(_, dst)| dst)
            .unwrap_or(raw_path)
            .trim_matches('"')
            .to_string();

        let status = if code == "??" {
            "untracked"
        } else if code.contains('D') {
            "deleted"
        } else if code.contains('A') {
            "added"
        } else if code.contains('R') {
            "renamed"
        } else {
            "modified"
        }
        .to_string();

        let (ins, del) = stats.get(&file_path).copied().unwrap_or_else(|| {
            if status == "untracked" {
                let full = dir.join(&file_path);
                let line_count = std::fs::read(&full)
                    .ok()
                    .filter(|b| b.len() <= 512 * 1024 && !b.contains(&0))
                    .map(|b| b.iter().filter(|&&c| c == b'\n').count() as u32)
                    .unwrap_or(0);
                (line_count, 0)
            } else {
                (0, 0)
            }
        });
        total_ins = total_ins.saturating_add(ins);
        total_del = total_del.saturating_add(del);

        files.push(GitChangedFile {
            path: file_path,
            status,
            insertions: ins,
            deletions: del,
        });
        if files.len() >= 300 {
            break;
        }
    }

    Ok(GitStatusInfo {
        is_git_repo: true,
        current_branch,
        upstream,
        ahead,
        behind,
        insertions: total_ins,
        deletions: total_del,
        files,
    })
}

pub fn git_diff(
    path: &str,
    file: Option<&str>,
    home: &Path,
) -> Result<GitDiffOutput, GitWorkspaceError> {
    const MAX_BYTES: usize = 160 * 1024;
    let dir = resolve_in_home(path, home)?;
    let mut args: Vec<&str> = vec!["diff", "HEAD"];
    if let Some(f) = file.map(str::trim).filter(|f| !f.is_empty()) {
        args.push("--");
        args.push(f);
    }
    let mut diff = run_git(&dir, &args).unwrap_or_default();

    // If diff against HEAD is empty for a single untracked file, synthesize an added-file diff.
    if diff.is_empty() {
        if let Some(f) = file.map(str::trim).filter(|f| !f.is_empty()) {
            let candidate = dir.join(f);
            if let Ok(canon) = candidate.canonicalize() {
                if canon.starts_with(&dir) && canon.is_file() {
                    if let Ok(bytes) = std::fs::read(&canon) {
                        if bytes.contains(&0) {
                            diff = format!("Binary file {f}");
                        } else {
                            let text = String::from_utf8_lossy(&bytes);
                            let mut out = format!("--- /dev/null\n+++ b/{f}\n");
                            for line in text.lines() {
                                out.push('+');
                                out.push_str(line);
                                out.push('\n');
                                if out.len() >= MAX_BYTES {
                                    break;
                                }
                            }
                            diff = out;
                        }
                    }
                }
            }
        }
    }

    let truncated = diff.len() > MAX_BYTES;
    if truncated {
        let mut end = MAX_BYTES;
        while end > 0 && !diff.is_char_boundary(end) {
            end -= 1;
        }
        diff.truncate(end);
    }
    Ok(GitDiffOutput { diff, truncated })
}

pub fn git_checkout(
    path: &str,
    branch: &str,
    home: &Path,
) -> Result<GitBranchInfo, GitWorkspaceError> {
    let dir = resolve_in_home(path, home)?;
    let target = branch.trim();
    if !is_safe_ref_name(target) {
        return Err(GitWorkspaceError::GitFailed("Invalid Git branch name.".into()));
    }
    run_git(&dir, &["checkout", target]).map_err(GitWorkspaceError::GitFailed)?;
    list_git_branches(path, home)
}

pub fn git_commit(
    path: &str,
    message: &str,
    push: bool,
    home: &Path,
) -> Result<GitCommitResult, GitWorkspaceError> {
    let dir = resolve_in_home(path, home)?;
    let msg = message.trim();
    if msg.is_empty() {
        return Err(GitWorkspaceError::GitFailed("Commit message cannot be empty.".into()));
    }
    run_git(&dir, &["add", "-A"]).map_err(GitWorkspaceError::GitFailed)?;
    let commit_out = run_git(&dir, &["commit", "-m", msg]).map_err(GitWorkspaceError::GitFailed)?;
    let mut pushed = false;
    let mut summary = commit_out;
    if push {
        match run_git(&dir, &["push"]) {
            Ok(push_out) => {
                pushed = true;
                if !push_out.is_empty() {
                    summary.push('\n');
                    summary.push_str(&push_out);
                }
            }
            Err(err) => {
                return Err(GitWorkspaceError::GitFailed(format!(
                    "已本地提交，但推送失败：{err}"
                )));
            }
        }
    }
    Ok(GitCommitResult { summary, pushed })
}

pub fn list_workspace_files(
    path: &str,
    query: Option<&str>,
    limit: usize,
    home: &Path,
) -> Result<Vec<String>, GitWorkspaceError> {
    let dir = resolve_in_home(path, home)?;
    let max_items = limit.clamp(1, 500);
    let q = query.unwrap_or("").trim().to_lowercase();

    let raw_files: Vec<String> = if let Ok(out) =
        run_git(&dir, &["ls-files", "--cached", "--others", "--exclude-standard"])
    {
        out.lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .map(String::from)
            .collect()
    } else {
        let mut collected = Vec::new();
        let mut stack = vec![(dir.clone(), String::new(), 0usize)];
        while let Some((cur, prefix, depth)) = stack.pop() {
            if depth > 5 || collected.len() >= 2000 {
                continue;
            }
            let Ok(entries) = std::fs::read_dir(&cur) else {
                continue;
            };
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().into_owned();
                if matches!(
                    name.as_str(),
                    ".git" | "node_modules" | "target" | "dist" | ".next" | ".turbo" | ".venv"
                ) {
                    continue;
                }
                let rel = if prefix.is_empty() {
                    name.clone()
                } else {
                    format!("{prefix}/{name}")
                };
                let Ok(ft) = entry.file_type() else {
                    continue;
                };
                if ft.is_dir() {
                    stack.push((entry.path(), rel, depth + 1));
                } else if ft.is_file() {
                    collected.push(rel);
                }
            }
        }
        collected.sort();
        collected
    };

    let filtered: Vec<String> = if q.is_empty() {
        raw_files.into_iter().take(max_items).collect()
    } else {
        raw_files
            .into_iter()
            .filter(|f| f.to_lowercase().contains(&q))
            .take(max_items)
            .collect()
    };

    Ok(filtered)
}

pub fn read_workspace_file(
    path: &str,
    rel_path: &str,
    home: &Path,
) -> Result<WorkspaceFileContent, GitWorkspaceError> {
    const MAX_BYTES: usize = 128 * 1024;
    let dir = resolve_in_home(path, home)?;
    let clean_rel = rel_path.trim().trim_start_matches("./");
    if clean_rel.is_empty() || clean_rel.contains('\0') {
        return Err(GitWorkspaceError::Unavailable("Invalid file path.".into()));
    }
    let full = dir
        .join(clean_rel)
        .canonicalize()
        .map_err(|_| GitWorkspaceError::Unavailable("File not found.".into()))?;
    if !full.starts_with(&dir) || !full.is_file() {
        return Err(GitWorkspaceError::Forbidden);
    }
    let bytes = std::fs::read(&full)
        .map_err(|e| GitWorkspaceError::Unavailable(format!("Failed to read file: {e}")))?;
    if bytes.contains(&0) {
        return Ok(WorkspaceFileContent {
            path: clean_rel.to_string(),
            content: "[二进制文件，暂不支持文本预览]".into(),
            truncated: false,
        });
    }
    let truncated = bytes.len() > MAX_BYTES;
    let slice = if truncated { &bytes[..MAX_BYTES] } else { &bytes };
    let content = String::from_utf8_lossy(slice).into_owned();
    Ok(WorkspaceFileContent {
        path: clean_rel.to_string(),
        content,
        truncated,
    })
}

pub fn git_discard_file(
    path: &str,
    rel_path: &str,
    home: &Path,
) -> Result<(), GitWorkspaceError> {
    let dir = resolve_in_home(path, home)?;
    let clean_rel = rel_path.trim().trim_start_matches("./");
    if clean_rel.is_empty() || clean_rel.contains('\0') || clean_rel.starts_with('-') {
        return Err(GitWorkspaceError::Unavailable("Invalid file path.".into()));
    }
    let status = run_git(&dir, &["status", "--porcelain=v1", "--", clean_rel])
        .unwrap_or_default();
    if status.trim_start().starts_with("??") {
        let full = dir
            .join(clean_rel)
            .canonicalize()
            .map_err(|_| GitWorkspaceError::Unavailable("File not found.".into()))?;
        if !full.starts_with(&dir) {
            return Err(GitWorkspaceError::Forbidden);
        }
        if full.is_file() {
            std::fs::remove_file(&full).map_err(|e| {
                GitWorkspaceError::GitFailed(format!("删除未跟踪文件失败：{e}"))
            })?;
        }
        return Ok(());
    }
    let _ = run_git(&dir, &["reset", "HEAD", "--", clean_rel]);
    run_git(&dir, &["checkout", "--", clean_rel]).map_err(GitWorkspaceError::GitFailed)?;
    Ok(())
}
