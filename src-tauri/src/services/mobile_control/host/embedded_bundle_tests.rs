use super::*;
use axum::body::to_bytes;

/// Threat recheck 2026-10-08, gap 20: the phone app comes from the bundle
/// compiled into the binary and nowhere else. The dev-only overlay that
/// served `target/mobile-pwa/` (any agent could write there) is gone, and
/// the generated asset table names no folder to read one from.
#[tokio::test]
async fn the_phone_app_is_served_from_the_binary_only() {
    let generated = include_str!(concat!(env!("OUT_DIR"), "/mobile_assets.rs"));
    assert_eq!(generated.matches("pub ").count(), 1, "only MOBILE_ASSETS is generated");
    assert!(generated.starts_with("pub static MOBILE_ASSETS:"));

    let embedded = |name: &str| {
        MOBILE_ASSETS.iter().find(|(asset, _, _)| *asset == name).map(|(_, bytes, _)| bytes.to_vec())
    };
    let body = |response: Response<Body>| async move {
        let status = response.status();
        (status, to_bytes(response.into_body(), usize::MAX).await.unwrap().to_vec())
    };
    let shell = embedded("/index.html").expect("an index is always embedded");
    for path in ["/", "/index.html", "/some/app/route"] {
        assert_eq!(body(asset_response(path)).await, (StatusCode::OK, shell.clone()), "{path}");
    }
    assert_eq!(body(asset_response("/assets/index-planted.js")).await.0, StatusCode::NOT_FOUND);
    let frame = body(pdf_frame_response(&HeaderMap::new(), &[], false)).await;
    match embedded(PDF_FRAME_PATH) {
        Some(bytes) => assert_eq!(frame, (StatusCode::OK, bytes)),
        None => assert_eq!(frame.0, StatusCode::NOT_FOUND),
    }
}
