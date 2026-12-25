//! The documents the host serves and the headers on every answer: the phone
//! app's static assets, the sealed PDF frame, the CSP and the Permissions-Policy.

use super::*;

/// The one page another page may frame: the sealed pdf.js frame the markup
/// view renders PDF pages in (`mobile-web/pdf-frame.html`). It is loaded as
/// `<iframe sandbox="allow-scripts">` — an opaque origin with no cookie, no
/// storage and no API — and its own policy lets it run its script and draw,
/// and nothing else: no network, no forms, framed only by the PWA itself.
pub(super) const PDF_FRAME_PATH: &str = "/pdf-frame.html";

pub(super) const MOBILE_PERMISSIONS_POLICY: &str =
    "camera=(), microphone=(self), on-device-speech-recognition=(self), geolocation=(), payment=(), usb=()";

/// The phone page's policy with no linked desktop, and the one spelling of
/// it: `phone_csp` widens this text for the linked ones.
pub(super) const PHONE_CSP: &str = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";

/// The phone page's CSP for these linked desktops
/// (`docs/phone_multi_desktop_plan.md`): each may frame this page
/// (`frame-ancestors`), this page may frame each (`frame-src`) and probe its
/// `/healthz` (`connect-src`). None linked: `PHONE_CSP` itself. The widened
/// policy is `PHONE_CSP` with those directives replaced; one the replace no
/// longer finds, or a value that is no header, stays closed.
pub(super) fn phone_csp(linked: &[String]) -> HeaderValue {
    if linked.is_empty() {
        return HeaderValue::from_static(PHONE_CSP);
    }
    let list = linked.join(" ");
    let widened = PHONE_CSP
        .replace("connect-src 'self';", &format!("connect-src 'self' {list}; frame-src 'self' {list};"))
        .replace("frame-ancestors 'none';", &format!("frame-ancestors {list};"));
    HeaderValue::from_str(&widened).unwrap_or_else(|_| HeaderValue::from_static(PHONE_CSP))
}

/// `MOBILE_PERMISSIONS_POLICY` with the features it grants this page
/// (`(self)`: the microphone and speech recognition) delegable to the linked
/// desktops' frames: an `allow=` attribute on the frame cannot widen what
/// this header grants. None linked: the constant itself.
pub(super) fn permissions_policy(linked: &[String]) -> HeaderValue {
    if linked.is_empty() {
        return HeaderValue::from_static(MOBILE_PERMISSIONS_POLICY);
    }
    let quoted: String = linked.iter().map(|origin| format!(" \"{origin}\"")).collect();
    let widened = MOBILE_PERMISSIONS_POLICY.replace("(self)", &format!("(self{quoted})"));
    HeaderValue::from_str(&widened).unwrap_or_else(|_| HeaderValue::from_static(MOBILE_PERMISSIONS_POLICY))
}

pub(super) async fn security_headers(State(header_state): State<Arc<HeaderState>>, request: Request<Body>, next: Next) -> Response<Body> {
    let secure = header_state.secure;
    let sensitive = request.uri().path().starts_with("/api/") || request.uri().path() == "/healthz";
    let frame = request.uri().path() == PDF_FRAME_PATH;
    // The browser desktop client's pages get the desktop's CSP with its
    // socket allowed (`web_client::page_csp`), not the phone's.
    let desktop = request.uri().path() == "/desktop" || request.uri().path().starts_with("/desktop/");
    // The phone's documents are what a linked desktop frames; scripts and
    // styles under `/assets/` are never framed and keep the closed policy.
    let document = !sensitive && !frame && !desktop && !request.uri().path().starts_with("/assets/");
    let linked = if document {
        linked_for(secure, &header_state.state_dir, &header_state.origin)
    } else {
        Vec::new()
    };
    let host = request
        .headers()
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let mut response = next.run(request).await;
    // The sealed frame answers its own framing rules (`pdf_frame`); a miss
    // there falls back to everyone else's.
    let framed = frame && response.status() == StatusCode::OK;
    let headers = response.headers_mut();
    // An HTML file opened as a page (`as_page`) keeps its own sandbox policy:
    // the phone's would let it run as the app. Only a `sandbox` one is kept,
    // so no other handler can loosen the phone's policy by setting its own.
    let sandboxed_page = sensitive
        && headers
            .get(header::CONTENT_SECURITY_POLICY)
            .is_some_and(|value| value.as_bytes().starts_with(b"sandbox "));
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    // `X-Frame-Options` cannot name several origins; with desktops linked a
    // document leaves it to `frame-ancestors`, which outranks it anyway.
    if !framed && linked.is_empty() {
        headers.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    }
    headers.insert(
        header::STRICT_TRANSPORT_SECURITY,
        HeaderValue::from_static("max-age=31536000"),
    );
    // A handler that chose its own policy (`inbox_file`) keeps it.
    if sensitive && !headers.contains_key(header::CACHE_CONTROL) {
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    }
    headers.insert("permissions-policy", permissions_policy(&linked));
    if desktop {
        let hashes = headers
            .remove(web_client::INLINE_SCRIPT_HASHES)
            .and_then(|v| v.to_str().ok().map(str::to_string))
            .unwrap_or_default();
        let csp = web_client::page_csp(host.as_deref().unwrap_or("127.0.0.1"), &hashes, secure);
        if let Ok(value) = HeaderValue::from_str(&csp) {
            headers.insert(header::CONTENT_SECURITY_POLICY, value);
        }
    } else if !framed && !sandboxed_page {
        // `img-src blob:`: the files library's covers are drawn on the phone
        // and shown as object URLs (`mobile-web/src/thumbs.ts`).
        headers.insert(header::CONTENT_SECURITY_POLICY, phone_csp(&linked));
    }
    response
}

/// The sealed frame's policy. Inside a sandbox the document's origin is
/// opaque, and whether `'self'` still matches the server it came from differs
/// between engines — so the server is also named outright, from the `Host`
/// the request came in on (a host name, nothing else, or it is left out).
pub(super) fn pdf_frame_policy(host: Option<&HeaderValue>, linked: &[String]) -> String {
    let named = host
        .and_then(|value| value.to_str().ok())
        .filter(|host| {
            !host.is_empty()
                && host.len() <= 255
                && host.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b':'))
        })
        .map(|host| format!(" https://{host}"))
        .unwrap_or_default();
    // `frame-ancestors` checks every ancestor: under a linked desktop's
    // frame the PWA's own pdf.js frame has that desktop above it too.
    let ancestors: String = linked.iter().map(|origin| format!(" {origin}")).collect();
    format!(
        "default-src 'none'; script-src 'self'{named}; style-src 'unsafe-inline'; img-src blob: data:; font-src data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'{named}{ancestors}"
    )
}

/// `GET /pdf-frame.html` — the sealed frame (`PDF_FRAME_PATH`), with its own
/// framing rules. Only the frame's own bytes: a bundle without it is a 404,
/// never the app shell under a framable policy.
pub(super) async fn pdf_frame(State(state): State<HostState>, uri: Uri, headers: HeaderMap) -> Response<Body> {
    pdf_frame_response(&headers, &linked(&state), versioned_frame(&uri))
}

/// Whether the phone named the frame by its bundle (`?v=<entry hash>`,
/// `pdfFrameUrl`): that copy never changes under its name, so the browser may
/// keep it and bring it up offline for the phone's offline files — a
/// sandboxed frame's load never reaches the service worker.
pub(super) fn versioned_frame(uri: &Uri) -> bool {
    uri.query()
        .is_some_and(|query| query.split('&').any(|pair| pair.strip_prefix("v=").is_some_and(|v| !v.is_empty())))
}

/// How long the browser may keep a versioned frame: as `/assets/`.
pub(super) const FRAME_VERSIONED_CACHE: &str = "private, max-age=31536000, immutable";

/// [`pdf_frame`]'s answer for these linked desktops.
pub(super) fn pdf_frame_response(headers: &HeaderMap, linked: &[String], versioned: bool) -> Response<Body> {
    let Some((bytes, mime)) = embedded_asset(PDF_FRAME_PATH) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let mut response = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CACHE_CONTROL, if versioned { FRAME_VERSIONED_CACHE } else { "no-cache" })
        .header(header::CONTENT_SECURITY_POLICY, pdf_frame_policy(headers.get(header::HOST), linked));
    // `SAMEORIGIN` would refuse it under a linked desktop's frame.
    if linked.is_empty() {
        response = response.header(header::X_FRAME_OPTIONS, "SAMEORIGIN");
    }
    response
        .body(Body::from(bytes))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

pub(super) async fn static_asset(Path(path): Path<String>) -> Response<Body> {
    asset_response(&format!("/{path}"))
}

pub(super) async fn index() -> Response<Body> {
    asset_response("/index.html")
}

pub(super) fn asset_response(path: &str) -> Response<Body> {
    let requested = if path == "/" { "/index.html" } else { path };
    serve_asset(requested, embedded_asset)
}

/// One file of the bundle compiled into this binary. Every build, dev builds
/// included, serves the phone app from here alone: nothing on disk can stand
/// in for it (threat recheck 2026-10-08, gap 20).
fn embedded_asset(name: &str) -> Option<(bytes::Bytes, &'static str)> {
    MOBILE_ASSETS
        .iter()
        .find(|(asset, _, _)| *asset == name)
        .map(|(_, bytes, mime)| (bytes::Bytes::from_static(bytes), *mime))
}

/// The serving rules, over whichever bundle is in play.
fn serve_asset<F>(requested: &str, lookup: F) -> Response<Body>
where
    F: Fn(&str) -> Option<(bytes::Bytes, &'static str)>,
{
    // The SPA fallback must not cover hashed build output. Serving index.html
    // for `/assets/index-OLD.js` — with a one-year `immutable` header chosen
    // from the *requested* path — poisoned the service worker's cache with HTML
    // stored under a JavaScript URL after every upgrade.
    let hit = match lookup(requested) {
        Some(found) => Some((requested, found)),
        // The SPA fallback covers app routes only. A miss under `/assets/` or
        // `/api/` must be a plain 404: serving the shell for an unknown
        // endpoint turned a removed or mistyped route into a 200 full of HTML
        // that the client then tried to parse as JSON.
        None if requested.starts_with("/assets/") || requested.starts_with("/api/") => None,
        None => lookup("/index.html").map(|found| ("/index.html", found)),
    };
    let Some((name, (bytes, mime))) = hit else {
        return StatusCode::NOT_FOUND.into_response();
    };
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(
            header::CACHE_CONTROL,
            // Keyed off what is actually being served, not what was asked for.
            if name.starts_with("/assets/") {
                "public, max-age=31536000, immutable"
            } else {
                "no-cache"
            },
        )
        .body(Body::from(bytes))
        .unwrap()
}
