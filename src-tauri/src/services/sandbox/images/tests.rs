use super::*;

use std::cell::RefCell;

struct Project {
    /// Holds the folder until the test ends; only a Unix test reads it.
    #[cfg_attr(not(unix), allow(dead_code))]
    base: tempfile::TempDir,
    dir: PathBuf,
}

impl Project {
    fn new(dockerfile: &str) -> Self {
        let base = tempfile::tempdir().unwrap();
        let dir = base.path().join("project");
        std::fs::create_dir(&dir).unwrap();
        let project = Project { base, dir };
        project.write("Dockerfile", dockerfile);
        project
    }

    fn write(&self, name: &str, text: &str) {
        std::fs::write(self.dir.join(name), text).unwrap();
    }

    fn hash(&self) -> String {
        inputs_hash(&self.dir, &self.dir.join("Dockerfile"), "Dockerfile")
    }
}

#[test]
fn the_hash_changes_with_the_dockerfile_the_ignore_file_and_a_copied_file() {
    let project = Project::new("FROM node\nCOPY package.json /app/\n");
    project.write("package.json", "{}");
    let first = project.hash();
    assert_eq!(first, project.hash(), "stable");

    project.write("unrelated.txt", "x");
    assert_eq!(first, project.hash(), "a file no COPY names is not an input");

    project.write("package.json", "{\"a\":1}");
    let second = project.hash();
    assert_ne!(first, second);

    project.write(".dockerignore", "node_modules\n");
    let third = project.hash();
    assert_ne!(second, third);

    project.write("Dockerfile", "FROM node:22\nCOPY package.json /app/\n");
    assert_ne!(third, project.hash());
}

#[test]
fn an_unreadable_source_is_part_of_the_hash_and_never_an_error() {
    let project = Project::new("FROM node\nCOPY requirements.txt src ../up /app/\n");
    let missing = project.hash();
    std::fs::create_dir(project.dir.join("src")).unwrap();
    let with_dir = project.hash();
    assert_ne!(missing, with_dir);
    std::fs::write(project.dir.join("src").join("a"), "1").unwrap();
    let with_file = project.hash();
    assert_ne!(with_dir, with_file, "a named folder is listed");
    project.write("requirements.txt", "flask");
    assert_ne!(with_file, project.hash());
}

#[test]
fn a_named_folder_and_a_pattern_are_followed_but_the_whole_context_is_not() {
    let project = Project::new("FROM node\nCOPY requirements/ req*.txt /app/\n");
    std::fs::create_dir_all(project.dir.join("requirements").join("deep")).unwrap();
    let first = project.hash();
    std::fs::write(project.dir.join("requirements").join("deep").join("a"), "1").unwrap();
    let nested = project.hash();
    assert_ne!(first, nested);
    project.write("req-dev.txt", "x");
    let matched = project.hash();
    assert_ne!(nested, matched);
    project.write("other.txt", "x");
    assert_eq!(matched, project.hash(), "no pattern names it");

    let whole = Project::new("FROM node\nCOPY . .\n");
    let before = whole.hash();
    whole.write("a", "1");
    assert_eq!(before, whole.hash());
}

#[test]
fn a_folder_with_too_many_files_is_not_followed() {
    let project = Project::new("FROM node\nCOPY src /app/\n");
    let src = project.dir.join("src");
    std::fs::create_dir(&src).unwrap();
    for i in 0..=MAX_LISTED {
        std::fs::write(src.join(i.to_string()), "").unwrap();
    }
    let first = project.hash();
    std::fs::write(src.join("one more"), "").unwrap();
    assert_eq!(first, project.hash());
}

#[test]
fn wildcards_match_whole_names() {
    let matches = |p: &str, n: &str| wildcard(&p.chars().collect::<Vec<_>>(), &n.chars().collect::<Vec<_>>());
    assert!(matches("req*.txt", "requirements.txt") && matches("req*.txt", "req.txt") && matches("*", ""));
    assert!(matches("a?c*", "abcd") && matches("*a*b", "xaxbab"));
    assert!(!matches("req*.txt", "req.txt.bak") && !matches("a?c", "ac") && !matches("", "a"));
}

#[test]
fn a_large_source_is_not_read_but_a_change_of_size_still_shows() {
    let project = Project::new("FROM node\nCOPY big /app/\n");
    let file = std::fs::File::create(project.dir.join("big")).unwrap();
    file.set_len(MAX_INPUT_BYTES + 1).unwrap();
    let first = project.hash();
    file.set_len(MAX_INPUT_BYTES + 2).unwrap();
    assert_ne!(first, project.hash());
}

#[cfg(unix)]
#[test]
fn a_link_out_of_the_project_is_never_read() {
    let project = Project::new("FROM node\nCOPY leak deep/leak /app/\n");
    let outside = project.base.path().join("secrets");
    std::fs::create_dir(&outside).unwrap();
    std::fs::write(outside.join("leak"), "one").unwrap();
    std::os::unix::fs::symlink(outside.join("leak"), project.dir.join("leak")).unwrap();
    std::os::unix::fs::symlink(&outside, project.dir.join("deep")).unwrap();
    let first = project.hash();
    std::fs::write(outside.join("leak"), "two").unwrap();
    assert_eq!(first, project.hash());
}

#[test]
fn copy_sources_are_the_ones_that_can_be_followed() {
    let text = "# syntax=docker/dockerfile:1\n\
                FROM a AS b\n\
                copy --chown=1:1 --chmod=755 package.json \\\n  # inside a continuation\n  lock.json ./\n\
                ADD [\"my file\", \"/x y\"]\n\
                COPY --from=b /out /out\n\
                COPY *.py $SRC a*/b [ab].c /x/\n\
                ADD https://example.org/a.tgz git@example.org:r.git /x/\n\
                COPY <<EOF /x\nEOF\n\
                COPY package.json /again\n\
                RUN cp a b\n";
    assert_eq!(copy_sources(text), ["package.json", "lock.json", "my file", "*.py"]);
    let many: String = (0..200).map(|i| format!("COPY f{i} /x\n")).collect();
    assert_eq!(copy_sources(&many).len(), MAX_SOURCES + 1);
    let backtick = "# escape=`\nCOPY a `\n b /x\n";
    assert_eq!(copy_sources(backtick), ["a", "b"]);
}

fn image(id: &str, tags: &[&str], labels: &[(&str, &str)]) -> Image {
    Image {
        id: id.into(),
        tags: tags.iter().map(|t| t.to_string()).collect(),
        labels: labels.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(),
    }
}

#[test]
fn a_build_is_skipped_only_for_this_projects_image_of_these_inputs() {
    let ours = image("1", &["t"], &[(PROJECT_LABEL, "p"), (INPUTS_LABEL, "h")]);
    assert!(!needs_build(Some(&ours), "p", "h"));
    assert!(needs_build(Some(&ours), "p", "other"));
    assert!(needs_build(Some(&ours), "q", "h"));
    assert!(needs_build(Some(&image("1", &["t"], &[])), "p", "h"), "an unlabelled image is stale");
    assert!(needs_build(None, "p", "h"));
}

#[test]
fn the_argv_labels_the_build_and_removes_anonymous_volumes_only() {
    let args = build_args("img:latest", "df", "ctx", "p", "h");
    let project = format!("{PROJECT_LABEL}=p");
    let inputs = format!("{INPUTS_LABEL}=h");
    assert_eq!(
        args,
        ["build", "-t", "img:latest", "-f", "df", "--label", &project, "--label", &inputs, "ctx"]
    );
    assert_eq!(RM_CONTAINER, ["rm", "-f", "-v"]);
}

#[test]
fn only_an_untagged_listed_image_is_removed_and_a_refusal_keeps_it_listed() {
    let ids: Vec<String> = ["current", "tagged", "free", "busy", "gone", "unknown", "alias"]
        .map(str::to_string)
        .to_vec();
    let asked = RefCell::new(Vec::new());
    let gone = sweep(
        &ids,
        Some("current"),
        |id| match id {
            "tagged" => Looked::Found(image(id, &["mine:latest"], &[])),
            "free" | "busy" => Looked::Found(image(id, &[], &[])),
            "alias" => Looked::Found(image("something-else", &[], &[])),
            "gone" => Looked::Missing,
            "unknown" => Looked::Unknown,
            other => panic!("{other} must not be looked up"),
        },
        |id| {
            asked.borrow_mut().push(id.to_string());
            id == "free"
        },
    );
    assert_eq!(*asked.borrow(), ["free", "busy"]);
    assert_eq!(gone, ["free", "gone"]);
}

#[test]
fn both_engines_inspect_output_is_read_and_a_missing_tag_list_is_not_no_tags() {
    let docker = br#"[{"Id":"sha256:ab","RepoTags":[],"Config":{"Labels":{"k":"v"}}}]"#;
    assert_eq!(parse_inspect(docker), Some(image("ab", &[], &[("k", "v")])));
    let podman = br#"[{"Id":"ab","RepoTags":["localhost/x:latest"],"Config":{}}]"#;
    assert_eq!(parse_inspect(podman), Some(image("ab", &["localhost/x:latest"], &[])));
    assert_eq!(parse_inspect(br#"[{"Id":"ab","RepoTags":null}]"#), Some(image("ab", &[], &[])));
    assert_eq!(parse_inspect(br#"[{"Id":"ab"}]"#), None);
    assert_eq!(parse_inspect(b"[]"), None);
}

#[test]
fn remembered_ids_are_unique_and_bounded() {
    let mut list = Vec::new();
    remember(&mut list, ["a".to_string(), "b".to_string(), "a".to_string()]);
    assert_eq!(list, ["b", "a"]);
    remember(&mut list, (0..MAX_REMEMBERED).map(|i| i.to_string()));
    assert_eq!(list.len(), MAX_REMEMBERED);
    assert_eq!(list.first().map(String::as_str), Some("0"));
}

#[test]
fn deleting_a_project_removes_only_a_tag_built_from_its_dockerfile() {
    let built = |v: serde_json::Value| was_built(Some(&v), false);
    assert!(built(serde_json::json!({"enabled": false, "dockerfile": "Dockerfile"})));
    assert!(!built(serde_json::json!({"enabled": true, "image": "node:22"})));
    assert!(!built(serde_json::json!({"enabled": true, "dockerfile": null})));
    assert!(!was_built(None, false));
    assert!(was_built(None, true), "built before the spec named an image");
    let uses = |v: serde_json::Value| builds_an_image(Some(&v));
    assert!(uses(serde_json::json!({"enabled": true, "dockerfile": "Dockerfile"})));
    assert!(!uses(serde_json::json!({"enabled": false, "dockerfile": "Dockerfile"})), "turned off");
    assert!(!uses(serde_json::json!({"enabled": true, "image": "node:22"})));
    assert!(!builds_an_image(None));
    assert_eq!(project_tag("p"), format!("{}p:latest", crate::brand::CONTAINER_PREFIX));
}
