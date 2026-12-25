use super::*;

#[test]
fn release_status_reads_the_stored_lookup_against_the_running_build() {
    use crate::services::agent_latest::{Checked, Store, APP_RELEASE_KEY};

    let none = release_status_from(&Store::new(), "0.2.132");
    assert_eq!((none.latest, none.update_available, none.checked_at), (None, false, None));

    let mut store = Store::new();
    let at = |latest: &str| Checked { latest: Some(latest.into()), error: None, checked_at: 1_700_000_000 };
    store.insert(APP_RELEASE_KEY.into(), at("0.2.140"));
    let newer = release_status_from(&store, "0.2.132");
    assert!(newer.update_available);
    assert_eq!(newer.latest.as_deref(), Some("0.2.140"));
    assert_eq!(newer.checked_at, Some(1_700_000_000));
    // Installed since the lookup: the stored answer no longer offers it.
    assert!(!release_status_from(&store, "0.2.140").update_available);
    assert!(!release_status_from(&store, "0.2.141").update_available);
    // A CLI's row never reads as the app's.
    let mut other = Store::new();
    other.insert("ollama".into(), at("9.9.9"));
    assert!(!release_status_from(&other, "0.2.132").update_available);
}

#[test]
fn newer_versions_compare_numerically_not_lexically() {
    assert!(is_newer("0.1.53", "0.1.52"));
    assert!(is_newer("0.2.0", "0.1.99"));
    // The lexical trap: "0.1.9" > "0.1.10" as strings.
    assert!(is_newer("0.1.10", "0.1.9"));
    assert!(!is_newer("0.1.52", "0.1.52"));
    assert!(!is_newer("0.1.51", "0.1.52"));
    assert!(is_newer("v0.1.53", "0.1.52"));
}

#[test]
fn a_prerelease_never_outranks_the_release_it_precedes() {
    assert!(!is_newer("0.2.0-rc1", "0.2.0"));
    assert!(is_newer("0.2.0", "0.2.0-rc1"));
    assert!(is_newer("0.2.0-rc1", "0.1.52"));
}

#[test]
fn a_garbage_tag_is_never_newer() {
    assert!(!is_newer("", "0.1.52"));
    assert!(!is_newer("nightly", "0.1.52"));
}

#[test]
fn only_this_repositorys_release_downloads_are_accepted() {
    assert!(is_repo_download_url(
        "https://github.com/fseiffarth/ProjectEldrun/releases/download/v0.1.53/Eldrun.AppImage"
    ));
    // A different repository, same host.
    assert!(!is_repo_download_url(
        "https://github.com/attacker/evil/releases/download/v1/Eldrun.AppImage"
    ));
    // A look-alike host.
    assert!(!is_repo_download_url(
        "https://github.com.example.org/fseiffarth/ProjectEldrun/releases/download/v1/x"
    ));
    assert!(!is_repo_download_url("http://github.com/fseiffarth/ProjectEldrun/releases/download/v1/x"));
    // The prefix alone names no file.
    assert!(!is_repo_download_url(
        "https://github.com/fseiffarth/ProjectEldrun/releases/download/"
    ));
}

#[test]
fn a_renamed_repository_of_the_same_owner_is_still_accepted() {
    assert!(is_repo_download_url(
        "https://github.com/fseiffarth/renamed-repo/releases/download/v0.3.0/App_0.3.0_amd64.deb"
    ));
    // The repository is exactly one path segment.
    for url in [
        "https://github.com/fseiffarth//releases/download/v1/x",
        "https://github.com/fseiffarth/../releases/download/v1/x",
        "https://github.com/fseiffarth/./releases/download/v1/x",
        "https://github.com/fseiffarth/a/b/releases/download/v1/x",
        "https://github.com/fseiffarth/a%2Fb/releases/download/v1/x",
        "https://github.com/fseiffarth/releases/download/v1/x",
        // Not a release download at all.
        "https://github.com/fseiffarth/renamed-repo/archive/refs/heads/main.zip",
        "https://github.com/fseiffarth/renamed-repo/releases/downloadx/v1/x",
        // An owner that merely starts or ends like ours.
        "https://github.com/fseiffarth-evil/ProjectEldrun/releases/download/v1/x",
        "https://github.com/evil/fseiffarth/releases/download/v1/x",
        "https://github.com/FSEIFFARTH@evil.example.org/x/releases/download/v1/x",
    ] {
        assert!(!is_repo_download_url(url), "{url}");
    }
}

/// Serve `responses` one per connection on a loopback port.
async fn serve_once_each(responses: Vec<String>) -> std::net::SocketAddr {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        for response in responses {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut seen = Vec::new();
            let mut buf = [0u8; 1024];
            while !seen.windows(4).any(|w| w == b"\r\n\r\n") {
                let n = stream.read(&mut buf).await.unwrap();
                if n == 0 {
                    break;
                }
                seen.extend_from_slice(&buf[..n]);
            }
            stream.write_all(response.as_bytes()).await.unwrap();
            let _ = stream.shutdown().await;
        }
    });
    addr
}

#[tokio::test]
async fn the_update_check_follows_a_renamed_repositorys_redirect() {
    let body = r#"{"tag_name":"v9.9.9"}"#;
    let addr = serve_once_each(vec![
        "HTTP/1.1 301 Moved Permanently\r\nLocation: /repositories/1/releases/latest\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_string(),
        format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        ),
    ])
    .await;
    let fetched = fetch_latest(&format!("http://{addr}/repos/old/name/releases/latest"))
        .await
        .unwrap();
    assert_eq!(fetched, body);
}

// ── signed checksums (#160) ──────────────────────────────────────────
//
// Fixtures from a throwaway key (its private half was never kept), signed
// with `openssl dgst -sha256 -sign` exactly as the release job does. One
// signature has a high S value: openssl doesn't normalise S, so the
// verifier must not demand low-S.

const TEST_PUB: &str = "-----BEGIN PUBLIC KEY-----
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEHzQNAoxlQCSV/JjopXBNKQsj3VAN
zWKrqHHacn3R/vU4reeTtE+MP1CZrcNAOYOmswDjH92r/YoK3ZxNK3NjBg==
-----END PUBLIC KEY-----
";
const TEST_SUMS: &str = "8b408ed68dfd56d503752ff2ee2ecb3c0ffa55a26f6fa107bd4444c3943ee6e1  Eldrun_0.2.0_amd64.AppImage
9cfa1468c93fc18652e34a000f0c6614b0fa18f6f4887477ad9b0d36ca6a7eaa  Eldrun_0.2.0_amd64.deb
";
const TEST_SIG_LOW_S: &str = "MEQCIDksJ5Qox68bOODi9plWkN+MSvMyyhyienbTI+SHfuY8AiA6gIwEB9xXCHx9ZaFu+abwEdntBgHFx59PMVZoY/83vw==";
const TEST_SIG_HIGH_S: &str = "MEUCIFvpBJKt154qAvElYHRkyWMqk+jSb5rsAoYH5fhELBVDAiEAy2tLXoINBN4hcIoGlq9/DYOT9Q3Ao7adg571gEh4tXM=";

fn der(b64: &str) -> Vec<u8> {
    use base64ct::{Base64, Encoding};
    Base64::decode_vec(b64).unwrap()
}

#[test]
fn the_compiled_in_release_key_parses() {
    release_verifying_key().unwrap();
}

#[test]
fn an_openssl_signed_checksum_list_verifies() {
    let key = verifying_key_from_pem(TEST_PUB).unwrap();
    verify_sums(&key, TEST_SUMS.as_bytes(), &der(TEST_SIG_LOW_S)).unwrap();
    verify_sums(&key, TEST_SUMS.as_bytes(), &der(TEST_SIG_HIGH_S)).unwrap();
}

#[test]
fn a_tampered_checksum_list_or_foreign_key_is_refused() {
    let key = verifying_key_from_pem(TEST_PUB).unwrap();
    let tampered = TEST_SUMS.replacen('8', "9", 1);
    assert!(verify_sums(&key, tampered.as_bytes(), &der(TEST_SIG_LOW_S)).is_err());
    assert!(verify_sums(&key, TEST_SUMS.as_bytes(), b"not a signature").is_err());
    // The release key did not sign the test list.
    let release = release_verifying_key().unwrap();
    assert!(verify_sums(&release, TEST_SUMS.as_bytes(), &der(TEST_SIG_LOW_S)).is_err());
}

#[test]
fn the_digest_comes_from_the_exact_asset_line() {
    assert_eq!(
        expected_digest(TEST_SUMS, "Eldrun_0.2.0_amd64.deb", "0.2.0").unwrap(),
        "9cfa1468c93fc18652e34a000f0c6614b0fa18f6f4887477ad9b0d36ca6a7eaa"
    );
    // Binary-mode marker, uppercase hex.
    let star = "ABCDEF0123456789abcdef0123456789abcdef0123456789abcdef0123456789 *Eldrun_0.2.0_x64-setup.exe\n";
    assert_eq!(
        expected_digest(star, "Eldrun_0.2.0_x64-setup.exe", "0.2.0").unwrap(),
        "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789"
    );
    // A name that is only a suffix or prefix of a listed one is not listed.
    assert!(expected_digest(TEST_SUMS, "Eldrun_0.2.0_amd64.App", "0.2.0").is_err());
    assert!(expected_digest(TEST_SUMS, "x/Eldrun_0.2.0_amd64.deb", "0.2.0").is_err());
}

#[test]
fn an_old_signed_build_under_a_newer_tag_is_refused() {
    // A signed 0.2.0 list re-published as the 0.3.0 release.
    assert!(expected_digest(TEST_SUMS, "Eldrun_0.2.0_amd64.deb", "0.3.0").is_err());
    assert!(expected_digest(TEST_SUMS, "Eldrun_0.2.0_amd64.deb", "").is_err());
}

#[test]
fn a_malformed_or_ambiguous_checksum_list_is_refused() {
    let short = "abc  Eldrun_0.2.0_amd64.deb\n";
    assert!(expected_digest(short, "Eldrun_0.2.0_amd64.deb", "0.2.0").is_err());
    let twice = format!("{TEST_SUMS}{TEST_SUMS}");
    assert!(expected_digest(&twice, "Eldrun_0.2.0_amd64.deb", "0.2.0").is_err());
}

#[test]
fn a_release_signature_needs_both_files_from_this_repository() {
    let mut assets = vec![asset("Eldrun_0.1.53_amd64.AppImage")];
    let picked = pick_asset(&assets, InstallKind::Appimage).unwrap();
    assert_eq!(picked.signature, None);

    assets.push(asset(SUMS_NAME));
    assert_eq!(pick_asset(&assets, InstallKind::Appimage).unwrap().signature, None);

    assets.push((
        SUMS_SIG_NAME.to_string(),
        "https://github.com/attacker/evil/releases/download/v1/SHA256SUMS.sig".to_string(),
        10,
    ));
    assert_eq!(pick_asset(&assets, InstallKind::Appimage).unwrap().signature, None);

    assets.push(asset(SUMS_SIG_NAME));
    let signature = pick_asset(&assets, InstallKind::Appimage)
        .unwrap()
        .signature
        .unwrap();
    assert!(signature.sums_url.ends_with("/SHA256SUMS"));
    assert!(signature.sig_url.ends_with("/SHA256SUMS.sig"));
    assert!(is_repo_download_url(&signature.sig_url));
}

fn cached_fixture(dir: &Path) -> (DownloadReceipt, p256::ecdsa::VerifyingKey) {
    use p256::ecdsa::signature::Signer;
    let key = p256::ecdsa::SigningKey::from_slice(&[7; 32]).unwrap();
    let name = "Update_999.0.0_x64-setup.exe";
    let path = dir.join(name);
    std::fs::write(&path, b"installer").unwrap();
    let sums = format!("{}  {name}\n", file_sha256(&path).unwrap());
    let signature: p256::ecdsa::Signature = key.sign(sums.as_bytes());
    let receipt = DownloadReceipt {
        name: name.to_string(), version: "999.0.0".to_string(),
        source_version: current_version().to_string(),
        source_commit: build_commit().map(str::to_string),
        sums, signature: signature.to_der().as_bytes().to_vec(),
    };
    (receipt, *key.verifying_key())
}

#[test]
fn a_download_survives_restart_with_its_signed_evidence() {
    let dir = tempfile::tempdir().unwrap();
    let (receipt, key) = cached_fixture(dir.path());
    save_receipt(dir.path(), &receipt).unwrap();
    let recovered = restore_staged(dir.path(), InstallKind::Nsis, &key).unwrap();
    assert_eq!(recovered.path, dir.path().join(&receipt.name));
    assert_eq!(recovered.version, "999.0.0");
    // A newly installed build must not keep offering the outgoing download.
    let mut installed = receipt;
    installed.source_version = "0.0.0".to_string();
    save_receipt(dir.path(), &installed).unwrap();
    assert!(restore_staged(dir.path(), InstallKind::Nsis, &key).is_err());
}

#[test]
fn recovery_refuses_tampered_missing_or_wrong_platform_installers() {
    let dir = tempfile::tempdir().unwrap();
    let (receipt, key) = cached_fixture(dir.path());
    save_receipt(dir.path(), &receipt).unwrap();
    assert!(restore_staged(dir.path(), InstallKind::Dmg, &key).is_err());
    let path = dir.path().join(&receipt.name);
    std::fs::write(&path, b"changed").unwrap();
    assert!(restore_staged(dir.path(), InstallKind::Nsis, &key).is_err());
    std::fs::remove_file(path).unwrap();
    assert!(restore_staged(dir.path(), InstallKind::Nsis, &key).is_err());
}

#[test]
fn local_receipt_edits_cannot_authorize_an_installer() {
    let dir = tempfile::tempdir().unwrap();
    let (mut receipt, key) = cached_fixture(dir.path());
    receipt.sums.push_str("tampered");
    save_receipt(dir.path(), &receipt).unwrap();
    assert!(restore_staged(dir.path(), InstallKind::Nsis, &key).is_err());
    receipt.name = "../Update_999.0.0_x64-setup.exe".to_string();
    save_receipt(dir.path(), &receipt).unwrap();
    assert!(restore_staged(dir.path(), InstallKind::Nsis, &key).is_err());
    std::fs::write(dir.path().join("staged.json"), b"incomplete JSON").unwrap();
    assert!(restore_staged(dir.path(), InstallKind::Nsis, &key).is_err());
}

#[test]
fn a_staged_file_is_hashed_the_way_the_download_was() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("f");
    std::fs::write(&path, "deb").unwrap();
    assert_eq!(
        file_sha256(&path).unwrap(),
        "9cfa1468c93fc18652e34a000f0c6614b0fa18f6f4887477ad9b0d36ca6a7eaa"
    );
}

fn asset(name: &str) -> (String, String, u64) {
    (
        name.to_string(),
        format!("https://github.com/fseiffarth/ProjectEldrun/releases/download/v0.1.53/{name}"),
        10,
    )
}

#[test]
fn asset_selection_follows_the_platform_not_the_release_order() {
    let assets = vec![
        asset("eldrun_0.1.53_amd64.deb"),
        asset("Eldrun_0.1.53_x64-setup.exe"),
        asset("eldrun_0.1.53_amd64.AppImage"),
        asset("Eldrun_0.1.53_universal.dmg"),
    ];
    assert_eq!(
        pick_asset(&assets, InstallKind::Nsis).unwrap().name,
        "Eldrun_0.1.53_x64-setup.exe"
    );
    assert_eq!(
        pick_asset(&assets, InstallKind::Dmg).unwrap().name,
        "Eldrun_0.1.53_universal.dmg"
    );
    // AppImage wins over the .deb for both Linux kinds.
    assert_eq!(
        pick_asset(&assets, InstallKind::Appimage).unwrap().name,
        "eldrun_0.1.53_amd64.AppImage"
    );
    assert_eq!(
        pick_asset(&assets, InstallKind::Manual).unwrap().name,
        "eldrun_0.1.53_amd64.AppImage"
    );
}

#[test]
fn an_asset_hosted_elsewhere_is_not_offered() {
    let assets = vec![(
        "Eldrun_0.1.53_x64-setup.exe".to_string(),
        "https://evil.example.org/Eldrun_0.1.53_x64-setup.exe".to_string(),
        10,
    )];
    assert!(pick_asset(&assets, InstallKind::Nsis).is_none());
}

#[test]
fn the_server_package_is_never_a_desktop_update() {
    let server = concat!(crate::app_slug!(), "-server_0.1.53_amd64.deb");
    let assets = vec![asset(server), asset("Desktop_0.1.53_amd64.deb")];
    assert_eq!(pick_asset(&assets, InstallKind::Manual).unwrap().name, "Desktop_0.1.53_amd64.deb");
    assert!(pick_asset(&[asset(server)], InstallKind::Manual).is_none());
}

#[test]
fn a_release_with_no_artifact_for_us_picks_nothing() {
    let assets = vec![asset("eldrun_0.1.53_amd64.deb")];
    assert!(pick_asset(&assets, InstallKind::Nsis).is_none());
    assert!(pick_asset(&assets, InstallKind::Dmg).is_none());
}

#[test]
fn an_untrusted_asset_name_cannot_choose_where_the_file_lands() {
    assert_eq!(safe_file_name("../../.bashrc"), "bashrc");
    assert_eq!(safe_file_name("a/b/c.AppImage"), "abc.AppImage");
    assert_eq!(safe_file_name(""), concat!(crate::app_slug!(), "-update"));
    assert_eq!(safe_file_name("..."), concat!(crate::app_slug!(), "-update"));
    assert_eq!(
        safe_file_name("Eldrun_0.1.53_amd64.AppImage"),
        "Eldrun_0.1.53_amd64.AppImage"
    );
}

const RELEASE_JSON: &str = r#"{
      "tag_name": "v0.1.53",
      "name": "Eldrun 0.1.53",
      "body": "- Linux: `.AppImage` (portable) and `.deb`",
      "published_at": "2026-08-20T10:00:00Z",
      "html_url": "https://github.com/fseiffarth/ProjectEldrun/releases/tag/v0.1.53",
      "assets": [
        {"name": "eldrun_0.1.53_amd64.AppImage", "size": 120,
         "browser_download_url": "https://github.com/fseiffarth/ProjectEldrun/releases/download/v0.1.53/eldrun_0.1.53_amd64.AppImage"},
        {"name": "Eldrun_0.1.53_x64-setup.exe", "size": 130,
         "browser_download_url": "https://github.com/fseiffarth/ProjectEldrun/releases/download/v0.1.53/Eldrun_0.1.53_x64-setup.exe"}
      ]
    }"#;

#[test]
fn a_newer_release_reports_an_asset_for_this_platform() {
    let check = parse_release(RELEASE_JSON, "0.1.52", InstallKind::Appimage).unwrap();
    assert!(check.update_available);
    assert_eq!(check.latest.as_deref(), Some("0.1.53"));
    assert_eq!(check.tag.as_deref(), Some("v0.1.53"));
    assert_eq!(
        check.asset.as_ref().unwrap().name,
        "eldrun_0.1.53_amd64.AppImage"
    );
    assert_eq!(check.asset.unwrap().size, 120);
}

#[test]
fn being_current_offers_nothing_to_download() {
    let check = parse_release(RELEASE_JSON, "0.1.53", InstallKind::Appimage).unwrap();
    assert!(!check.update_available);
    assert!(check.asset.is_none());
    // A newer local build (a dev checkout ahead of the tag) is not "behind".
    let ahead = parse_release(RELEASE_JSON, "0.2.0", InstallKind::Appimage).unwrap();
    assert!(!ahead.update_available);
}

const RELEASE_WITH_COMMIT_JSON: &str = r#"{
      "tag_name": "v0.1.53",
      "name": "v0.1.53",
      "body": "Built from commit `D2D6083CD4E4a6f8c7dd22810b1c90341935d319`.\n",
      "assets": [
        {"name": "eldrun_0.1.53_amd64.AppImage", "size": 120,
         "browser_download_url": "https://github.com/fseiffarth/ProjectEldrun/releases/download/v0.1.53/eldrun_0.1.53_amd64.AppImage"}
      ]
    }"#;

#[test]
fn the_release_commit_is_read_off_the_notes() {
    assert_eq!(
        release_commit("Built from commit `D2d6083cd4e`.").as_deref(),
        Some("d2d6083cd4e")
    );
    assert_eq!(release_commit("Built from commit `abc`."), None);
    assert_eq!(release_commit("no commit here"), None);
}

#[test]
fn a_build_of_the_released_version_from_other_code_is_offered_the_release() {
    let other = parse_release_for(
        RELEASE_WITH_COMMIT_JSON,
        "0.1.53",
        Some("1234567"),
        InstallKind::Appimage,
    )
    .unwrap();
    assert!(other.other_build && other.update_available);
    assert!(other.asset.is_some());
    assert_eq!(other.release_commit.as_deref().map(|c| &c[..7]), Some("d2d6083"));
}

#[test]
fn the_released_build_itself_is_up_to_date() {
    let same = parse_release_for(
        RELEASE_WITH_COMMIT_JSON,
        "0.1.53",
        Some("d2d6083"),
        InstallKind::Appimage,
    )
    .unwrap();
    assert!(!same.other_build && !same.update_available);
    // Without a commit on either side only the version decides.
    let unknown = parse_release_for(RELEASE_WITH_COMMIT_JSON, "0.1.53", None, InstallKind::Appimage).unwrap();
    assert!(!unknown.update_available);
    let no_notes = parse_release_for(RELEASE_JSON, "0.1.53", Some("1234567"), InstallKind::Appimage).unwrap();
    assert!(!no_notes.update_available);
    // A newer local number is never "another build" of the older release.
    let ahead = parse_release_for(RELEASE_WITH_COMMIT_JSON, "0.2.0", Some("1234567"), InstallKind::Appimage).unwrap();
    assert!(!ahead.update_available);
}

#[test]
fn a_release_page_link_is_never_taken_from_an_arbitrary_host() {
    let hostile = r#"{"tag_name":"v9.9.9","html_url":"https://evil.example.org/x","assets":[]}"#;
    let check = parse_release(hostile, "0.1.52", InstallKind::Appimage).unwrap();
    assert_eq!(check.html_url, RELEASES_PAGE);
    assert!(check.asset.is_none());
}

#[test]
fn an_empty_body_is_reported_as_no_notes_rather_than_an_empty_card() {
    let json = r#"{"tag_name":"v0.1.53","body":"   ","name":"","assets":[]}"#;
    let check = parse_release(json, "0.1.52", InstallKind::Appimage).unwrap();
    assert!(check.notes.is_none());
    assert!(check.name.is_none());
}

#[test]
fn a_non_json_answer_is_an_error_not_a_panic() {
    assert!(parse_release("<html>502</html>", "0.1.52", InstallKind::Appimage).is_err());
}

#[test]
fn a_server_is_offered_no_download() {
    assert_eq!(install_kind_for(true), InstallKind::Server);
    let server = concat!(crate::app_slug!(), "-server_0.1.53_amd64.deb");
    let assets = vec![asset(server), asset("Desktop_0.1.53_amd64.deb"), asset("Desktop_0.1.53_amd64.AppImage")];
    assert!(pick_asset(&assets, InstallKind::Server).is_none(), "neither a desktop bundle nor the server package");
}

#[tokio::test]
async fn a_server_stages_nothing_even_if_asked() {
    let asset = UpdateAsset {
        name: "Desktop_0.1.53_amd64.deb".into(),
        url: format!("https://github.com/{REPO}/releases/download/v0.1.53/Desktop_0.1.53_amd64.deb"),
        size: 1,
        signature: None,
    };
    let refused = stage_download(&asset, "0.1.53", InstallKind::Server, |_, _| {}).await;
    assert_eq!(refused.err().as_deref(), Some(SERVER_REFUSAL));
}

#[test]
fn a_deb_install_takes_the_deb_and_a_source_build_keeps_the_appimage() {
    let asset = |name: &str| {
        (name.to_string(), format!("https://github.com/fseiffarth/x/releases/download/v1/{name}"), 1)
    };
    let assets = [asset("Desktop_0.1.53_amd64.AppImage"), asset("Desktop_0.1.53_amd64.deb")];
    assert_eq!(pick_asset(&assets, InstallKind::Deb).unwrap().name, "Desktop_0.1.53_amd64.deb");
    assert_eq!(pick_asset(&assets, InstallKind::Manual).unwrap().name, "Desktop_0.1.53_amd64.AppImage");
    // A release with no `.deb` offers a `.deb` install nothing to hand to apt.
    assert!(pick_asset(&assets[..1], InstallKind::Deb).is_none());

    assert_eq!(linux_install_kind(true, || true), InstallKind::Appimage);
    assert_eq!(linux_install_kind(false, || true), InstallKind::Deb);
    assert_eq!(linux_install_kind(false, || false), InstallKind::Manual);
}
