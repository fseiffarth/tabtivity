//! Ollama's registry: a model ref's manifest and config (also Hugging Face's,
//! for an `hf.co/` ref), and the browse list read off ollama.com's search page.

use std::time::Duration;

use super::{hf, validate_model_name};

/// Ollama's own registry, where every model ref without a host lives.
const OLLAMA_REGISTRY: &str = "https://registry.ollama.ai/v2";

/// Where one model ref's manifest and blobs are served: the registry's `/v2`
/// root, the repo path under it and the tag.
#[derive(Debug, PartialEq)]
pub(super) struct RegistryRef {
    base: &'static str,
    repo: String,
    tag: String,
}

impl RegistryRef {
    pub(super) fn manifest_url(&self) -> String {
        format!("{}/{}/manifests/{}", self.base, self.repo, self.tag)
    }

    pub(super) fn blob_url(&self, hex: &str) -> String {
        format!("{}/{}/blobs/sha256:{hex}", self.base, self.repo)
    }

    pub(super) fn hugging_face(&self) -> bool {
        self.base == hf::REGISTRY
    }
}

/// Address a model ref on its registry, applying the implicit `library/`
/// namespace and defaulting the tag to `latest`. Shared by the manifest and
/// config-blob fetches so both address the exact same repo. A ref whose first
/// part is a host (`hf.co/user/repo:Q4_K_M`) is pulled by Ollama from that
/// host, so its manifest is read there too: Hugging Face is the one such host
/// answered; any other is refused rather than asked of Ollama's registry,
/// which would only ever say "not found".
pub(super) fn registry_ref(model: &str) -> Result<RegistryRef, String> {
    validate_model_name(model)?;

    // The tag follows the last `:` of the last path part, so a host's port
    // (`host:5000/ns/m`) is never taken for one.
    let (name, tag) = match model.rsplit_once(':') {
        Some((n, t)) if !t.contains('/') => (n, t),
        _ => (model, "latest"),
    };
    if let Some((host, rest)) = name.split_once('/').filter(|(host, _)| host.contains('.')) {
        if !hf::is_hf_host(host) {
            return Err(format!("{host} is not a registry whose models can be looked up"));
        }
        return Ok(RegistryRef {
            base: hf::REGISTRY,
            repo: rest.to_string(),
            tag: tag.to_string(),
        });
    }
    // Bare names live under the implicit `library/` namespace on the registry.
    let repo = if name.contains('/') {
        name.to_string()
    } else {
        format!("library/{name}")
    };
    Ok(RegistryRef {
        base: OLLAMA_REGISTRY,
        repo,
        tag: tag.to_string(),
    })
}

pub(super) fn registry_manifest_url(model: &str) -> Result<String, String> {
    Ok(registry_ref(model)?.manifest_url())
}

/// How long one request to the registry or ollama.com may take, connect
/// included. A manifest, a config blob and a search page are a few KB each.
const REGISTRY_TIMEOUT: Duration = Duration::from_secs(30);
/// The largest body [`registry_get`] reads: a manifest, a config blob and an
/// ollama.com search page are a few KB to a few hundred. A caller that
/// legitimately needs more passes its own cap to [`registry_response`].
pub(super) const REGISTRY_MAX_BYTES: usize = 2 * 1024 * 1024;

/// `GET url` from Ollama's registry or ollama.com: HTTPS only, redirects
/// followed (the registry hands blobs to a CDN, which `curl -L` followed too),
/// and bounded by [`REGISTRY_TIMEOUT`] and [`REGISTRY_MAX_BYTES`]. The `curl`
/// this replaced had no time limit, so a stalled server held its caller for as
/// long as TCP kept the connection (code screen B2). `Ok(None)` is an HTTP
/// error status, what `curl -f` failed on. `headers` are sent as given (fixed
/// names and values).
async fn registry_get(url: &str, headers: &[(&str, &str)]) -> Result<Option<Vec<u8>>, String> {
    Ok(registry_response(url, headers, REGISTRY_MAX_BYTES).await?.map(|(_, body)| body))
}

/// Refuse a body whose declared `Content-Length` is over `cap` before any of
/// it is read.
pub(super) fn declared_len_fits(declared: Option<u64>, cap: usize) -> Result<(), String> {
    match declared {
        Some(n) if n > cap as u64 => Err(format!("registry response too large ({n} bytes, at most {cap})")),
        _ => Ok(()),
    }
}

/// Append one streamed `chunk` to `body`, refusing once the total would pass
/// `cap` — a missing or lying `Content-Length` (or a compressed body that
/// expands) is caught here.
pub(super) fn push_capped(body: &mut Vec<u8>, chunk: &[u8], cap: usize) -> Result<(), String> {
    if body.len().saturating_add(chunk.len()) > cap {
        return Err(format!("registry response too large (more than {cap} bytes)"));
    }
    body.extend_from_slice(chunk);
    Ok(())
}

/// [`registry_get`] with the response headers kept, for the Hugging Face
/// search, which hands its next page out in a `Link` header. The body is
/// read in chunks and refused past `max_bytes`.
pub(super) async fn registry_response(
    url: &str,
    headers: &[(&str, &str)],
    max_bytes: usize,
) -> Result<Option<(reqwest::header::HeaderMap, Vec<u8>)>, String> {
    crate::services::crypto_provider::install_crypto_provider();
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(REGISTRY_TIMEOUT)
        .https_only(true)
        .user_agent(crate::app_name!())
        .build()
        .map_err(|e| format!("failed to query registry: {e}"))?;
    let mut request = client.get(url);
    for (name, value) in headers {
        request = request.header(*name, *value);
    }
    let mut response = request
        .send()
        .await
        .map_err(|e| format!("failed to query registry: {}", e.without_url()))?;
    if !response.status().is_success() {
        return Ok(None);
    }
    declared_len_fits(response.content_length(), max_bytes)?;
    let head = response.headers().clone();
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| format!("failed to query registry: {}", e.without_url()))?
    {
        push_capped(&mut body, &chunk, max_bytes)?;
    }
    Ok(Some((head, body)))
}

/// Fetch the Ollama registry manifest (config + layers) for a model ref, through
/// [`registry_get`]; `model` may be `name`, `name:tag`, or `namespace/name:tag`,
/// with an absent tag defaulting to `latest`. Shared by the size hint and the
/// paused-download partial-blob resolver.
pub(super) async fn fetch_registry_manifest(model: &str) -> Result<serde_json::Value, String> {
    // `validate_model_name` (inside) already restricts the characters that
    // reach the URL.
    let url = registry_manifest_url(model)?;
    let body = registry_get(&url, &[("accept", "application/vnd.docker.distribution.manifest.v2+json")])
        .await?
        .ok_or_else(|| format!("registry returned no manifest for {model}"))?;
    serde_json::from_slice(&body).map_err(|e| format!("manifest json: {e}"))
}

/// Fetch a registry blob (here: a manifest's config object) by digest. The
/// repo comes from [`registry_ref`] (already `validate_model_name`d) and the
/// digest is checked to be a bare `sha256:<hex>`, so nothing user-typed reaches
/// the URL unvalidated — the same bounded [`registry_get`] the manifest uses.
async fn fetch_registry_blob(at: &RegistryRef, digest: &str) -> Result<serde_json::Value, String> {
    let hex = digest
        .strip_prefix("sha256:")
        .filter(|h| !h.is_empty() && h.chars().all(|c| c.is_ascii_hexdigit()))
        .ok_or_else(|| "invalid config digest".to_string())?;
    let url = at.blob_url(hex);
    let body = registry_get(&url, &[])
        .await?
        .ok_or_else(|| "registry returned no config blob".to_string())?;
    serde_json::from_slice(&body).map_err(|e| format!("config json: {e}"))
}

/// A registry tag's headline facts, shown in the browse-registry list before a
/// pull so a model's fit can be judged in advance: its download size, its
/// parameter count and quantization, and whether it is a cloud model.
#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub struct RegistryDetails {
    /// Total local download size in bytes. `0` for a cloud model, whose weights
    /// live on Ollama's servers (its manifest carries no layers).
    pub size_bytes: u64,
    /// Parameter count as the registry states it, e.g. "8B", "756B". `None` when
    /// the config blob does not name one.
    pub params: Option<String>,
    /// Quantization / file type, e.g. "Q4_K_M". `None`/empty on cloud models.
    pub quant: Option<String>,
    /// True when the model runs remotely (no local weights to download).
    pub cloud: bool,
}

/// Size + parameter count + quantization for one installable tag, read from the
/// registry manifest (layer sizes) and its config blob (`model_type`/`file_type`).
/// This is what lets the browse list show the parameters and size of a model
/// that carries no size badge on the search card — including a cloud model,
/// whose parameter count (e.g. 756B) is the real "will it fit" answer even
/// though it has nothing to download. Two small HTTP reads, fetched lazily.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn ollama_registry_details(model: String) -> Result<RegistryDetails, String> {
    let at = registry_ref(&model)?;
    let manifest = fetch_registry_manifest(&model).await?;

    // Only the layer bytes are the download; the config blob is a few hundred
    // bytes of metadata, and for a cloud model it is the *only* object — so
    // summing it in would report ~290 B as the "size" of a 756B model.
    let size_bytes: u64 = manifest["layers"]
        .as_array()
        .map(|arr| arr.iter().filter_map(|l| l["size"].as_u64()).sum())
        .unwrap_or(0);
    let cloud = manifest["layers"]
        .as_array()
        .map(|a| a.is_empty())
        .unwrap_or(false);

    let (mut params, mut quant) = (None, None);
    if let Some(digest) = manifest["config"]["digest"].as_str() {
        if let Ok(cfg) = fetch_registry_blob(&at, digest).await {
            params = cfg["model_type"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from);
            // Hugging Face writes `unknown` here: the tag is the quantization.
            quant = cfg["file_type"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("unknown"))
                .map(String::from);
        }
    }
    if quant.is_none() && at.hugging_face() && at.tag != "latest" {
        quant = Some(at.tag.to_ascii_uppercase());
    }

    Ok(RegistryDetails {
        size_bytes,
        params,
        quant,
        cloud,
    })
}

// ── Live registry browse (ollama.com/search) ─────────────────────────────────
//
// Ollama exposes no JSON catalog API, only its server-rendered search page. It
// used to carry `x-test-*` hooks, but a 2026 redesign dropped them, so we key
// off the one anchor every result card has: its title links to the model page,
// `/library/<name>` for an official model or `/<user>/<name>` for a community
// one, as `<a href="/…" class="group …">`. We fetch it with [`registry_get`]
// (as `fetch_registry_manifest` does) and parse that. Filtering and ordering
// are ollama.com's own (`c=` capabilities, all of them; `s=` download size;
// `o=` sort), so every page arrives already filtered and in order and the
// frontend can lazy-load page after page. Later pages are served only to an
// htmx request (`HX-Request: true`); without that header every `page=N` is
// page 1 again.

/// One model row parsed from an ollama.com/search results page.
#[derive(serde::Serialize, Clone, PartialEq, Debug)]
pub struct RegistryModel {
    /// The pullable name: `gemma4` for an official model, `<user>/<name>` for a
    /// community one.
    pub name: String,
    /// A community upload (`<user>/<name>`), not one of Ollama's library models.
    pub community: bool,
    pub description: String,
    /// Capability badges: e.g. "tools", "vision", "thinking", "embedding", "audio".
    pub capabilities: Vec<String>,
    /// Parameter-size tags e.g. ["8b", "70b"] (also "e2b" for Gemma-3n variants).
    pub sizes: Vec<String>,
    /// Human pull count as shown, e.g. "65.8K".
    pub pulls: String,
    /// Relative update label, e.g. "1 week ago".
    pub updated: String,
    /// A Hugging Face GGUF repo (`hf.co/<user>/<repo>`, [`hf`]), whose `sizes`
    /// are its quantization tags.
    pub hugging_face: bool,
    /// Parameter count when the search already says it ("7.6B"): Hugging Face
    /// only. An Ollama row's sizes are its parameter counts.
    pub params: Option<String>,
    /// A gated Hugging Face repo: Ollama's key must be added to the user's
    /// account before it pulls.
    pub gated: bool,
}

/// One page of ollama.com/search results.
#[derive(serde::Serialize, Clone, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RegistrySearchPage {
    pub models: Vec<RegistryModel>,
    /// The page ends in the "load the next page" placeholder: there is more.
    pub has_more: bool,
}

/// Percent-encode a search query for safe inclusion in the URL's query string.
/// Keeps RFC-3986 unreserved characters; everything else becomes %XX.
pub(super) fn percent_encode_query(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push('%');
            out.push_str(&format!("{b:02X}"));
        }
    }
    out
}

/// Minimal HTML-entity unescape for the text fragments we extract (names,
/// descriptions): the named entities Ollama's templates emit and every numeric
/// one (`&#43;`, `&#x27;`). One pass, so `&amp;lt;` stays `&lt;`.
pub(super) fn html_unescape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        rest = &rest[amp..];
        let decoded = rest.find(';').filter(|&semi| semi <= 10).and_then(|semi| {
            let entity = &rest[1..semi];
            let c = match entity {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                "nbsp" => Some(' '),
                _ => {
                    let code = match entity.strip_prefix("#x").or_else(|| entity.strip_prefix("#X")) {
                        Some(hex) => u32::from_str_radix(hex, 16).ok(),
                        None => entity.strip_prefix('#').and_then(|dec| dec.parse().ok()),
                    };
                    code.and_then(char::from_u32)
                }
            };
            c.map(|c| (c, semi))
        });
        match decoded {
            Some((c, semi)) => {
                out.push(c);
                rest = &rest[semi + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// Text content right after an attribute marker: find `marker`, then the next
/// '>', then return text up to the following '<' (unescaped, trimmed).
fn tag_text_after(card: &str, marker: &str) -> Option<String> {
    let i = card.find(marker)?;
    let rest = &card[i + marker.len()..];
    let gt = rest.find('>')?;
    let after = &rest[gt + 1..];
    let lt = after.find('<')?;
    Some(html_unescape(after[..lt].trim()))
}

/// The capability/size badge texts within a single card. Each badge is a
/// `<span class="… rounded-md bg-… ">text</span>`; the exact Tailwind colour
/// (indigo/cyan for a capability, a blue for a size) is churn we don't lean on —
/// the text is partitioned by shape instead (`looks_like_size`).
fn badge_texts(card: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut pos = 0;
    while let Some(i) = card[pos..].find("rounded-md bg-") {
        let start = pos + i;
        let Some(gt) = card[start..].find('>') else {
            break;
        };
        let after = start + gt + 1;
        let Some(lt) = card[after..].find('<') else {
            break;
        };
        let text = html_unescape(card[after..after + lt].trim());
        if !text.is_empty() {
            out.push(text);
        }
        pos = after + lt;
    }
    out
}

/// Whether a badge is a parameter-size tag (`8b`, `1.8b`, `405b`, `e2b`, `335m`)
/// rather than a capability word (`tools`, `vision`, `thinking`, `embedding`).
/// Classifying by shape keeps a *new* capability from being mistaken for a size.
fn looks_like_size(badge: &str) -> bool {
    let t = badge.to_ascii_lowercase();
    // Gemma-3n variants are "e2b"/"e4b"; every other size is plain digits.
    let core = t.strip_prefix('e').unwrap_or(&t);
    let Some(num) = core.strip_suffix('b').or_else(|| core.strip_suffix('m')) else {
        return false;
    };
    !num.is_empty() && num.chars().all(|c| c.is_ascii_digit() || c == '.')
}

/// Text of the value `<span>` immediately *before* a label — the "65.8K" in
/// `<span>65.8K</span> <span>…Pulls</span>`.
fn value_before_label(card: &str, label: &str) -> Option<String> {
    let li = card.find(label)?;
    let before = &card[..li];
    let close = before.rfind("</span>")?;
    let gt = before[..close].rfind('>')?;
    Some(html_unescape(before[gt + 1..close].trim()))
}

/// Text of the value `<span>` immediately *after* a label — the "1 week ago" in
/// `<span>Updated…</span> <span>1 week ago</span>`.
fn value_after_label(card: &str, label: &str) -> Option<String> {
    let li = card.find(label)?;
    let after = &card[li + label.len()..];
    let close = after.find("</span>")?;
    let rest = &after[close + "</span>".len()..];
    let gt = rest.find('>')?;
    let lt = rest[gt + 1..].find('<')?;
    Some(html_unescape(rest[gt + 1..gt + 1 + lt].trim()))
}

/// The pull count of a card. The current page carries it as
/// `<span title="27,871,499 downloads"><svg…/><span >27.9M</span></span>`; the
/// layout before it as `<span >65.8K</span><span>&nbsp;Pulls</span>`.
fn card_pulls(card: &str) -> Option<String> {
    let marker = ["downloads\"", "download\""]
        .into_iter()
        .find_map(|m| card.find(m).map(|i| i + m.len()));
    match marker {
        Some(i) => {
            let rest = &card[i..];
            let close = rest.find("</span>")?;
            let gt = rest[..close].rfind('>')?;
            Some(html_unescape(rest[gt + 1..close].trim()))
        }
        None => value_before_label(card, "Pulls"),
    }
}

/// The update label of a card, in the long form the frontend sorts by
/// ("1 week ago"). The current page shows a short one (`1w`, `2mo`) inside
/// `<span title="Updated October 12, 2026">`; the layout before it the long form
/// after an `Updated` label.
fn card_updated(card: &str) -> Option<String> {
    match tag_text_after(card, "title=\"Updated ") {
        Some(short) => Some(long_age_label(&short)),
        None => value_after_label(card, "Updated"),
    }
}

/// `1w` → "1 week ago", `2mo` → "2 months ago"; anything else unchanged.
pub(super) fn long_age_label(short: &str) -> String {
    let digits = short.chars().take_while(|c| c.is_ascii_digit()).count();
    let (num, unit) = short.split_at(digits);
    let unit = match unit.trim() {
        "s" => "second",
        "m" | "min" => "minute",
        "h" => "hour",
        "d" => "day",
        "w" => "week",
        "mo" => "month",
        "y" => "year",
        _ => return short.to_string(),
    };
    match num.parse::<u32>() {
        Ok(1) => format!("1 {unit} ago"),
        Ok(n) => format!("{n} {unit}s ago"),
        Err(_) => short.to_string(),
    }
}

/// The model path a result card's title links to — `library/gemma4`,
/// `someone/gemma4-coder` — taken from `<a href="/<path>" class="group …">`.
/// Only a two-part path counts: a link to one of the page's own pages
/// (`/search`, `/pricing`) is not a model.
fn card_path(chunk: &str) -> Option<&str> {
    let end = chunk.find('"')?;
    let path = &chunk[..end];
    let rest = chunk[end + 1..].trim_start();
    if !rest.starts_with("class=\"group") {
        return None;
    }
    let (owner, name) = path.split_once('/')?;
    let part_ok = |p: &str| {
        !p.is_empty()
            && p != "."
            && p != ".."
            && p.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
    };
    (part_ok(owner) && part_ok(name)).then_some(path)
}

/// Parse an ollama.com/search page (or the htmx fragment a later page is) into
/// model rows. Pure + tested. A card is a list item, cut at its `</li>` so no
/// card takes in the badges of the cards after it, whose first link is a
/// [`card_path`] anchor.
pub(super) fn parse_search_html(html: &str) -> RegistrySearchPage {
    let models = html
        .split("<li")
        .skip(1)
        .filter_map(|item| {
            let card = item.split("</li>").next().unwrap_or(item);
            let (_, anchor) = card.split_once("<a href=\"/")?;
            let path = card_path(anchor)?;
            let (name, community) = match path.strip_prefix("library/") {
                Some(official) => (official.to_string(), false),
                None => (path.to_string(), true),
            };
            // The description is the card's first <p> (the `max-w-lg` one in
            // the layout before the current one).
            let description = tag_text_after(card, "class=\"max-w-lg")
                .or_else(|| tag_text_after(card, "<p "))
                .unwrap_or_default();
            let (sizes, capabilities): (Vec<String>, Vec<String>) = badge_texts(card)
                .into_iter()
                .partition(|b| looks_like_size(b));
            Some(RegistryModel {
                name,
                community,
                description,
                capabilities,
                sizes,
                pulls: card_pulls(card).unwrap_or_default(),
                updated: card_updated(card).unwrap_or_default(),
                hugging_face: false,
                params: None,
                gated: false,
            })
        })
        .collect();
    RegistrySearchPage {
        models,
        has_more: html.contains("hx-get=\"/search?page="),
    }
}

/// The ollama.com/search URL for one page. Only values ollama.com offers pass
/// through, so nothing else reaches the query string: `capabilities` are its
/// `c=` filters (a model must have all of them; `local`/`cloud` say where it
/// runs), `size` its download-size cap (`s=`), `sort` its order (`o=`).
pub(super) fn search_url(query: &str, capabilities: &[String], size: &str, sort: &str, page: u32) -> String {
    const CAPS: [&str; 7] = ["tools", "vision", "thinking", "embedding", "audio", "local", "cloud"];
    const SIZES: [&str; 5] = ["8", "16", "32", "64", "over64"];
    const SORTS: [&str; 2] = ["newest", "name"];
    let mut url = format!(
        "https://ollama.com/search?q={}&page={}",
        percent_encode_query(query.trim()),
        page.max(1)
    );
    for cap in CAPS.iter().filter(|c| capabilities.iter().any(|w| w == *c)) {
        url.push_str(&format!("&c={cap}"));
    }
    if SIZES.contains(&size) {
        url.push_str(&format!("&s={size}"));
    }
    if SORTS.contains(&sort) {
        url.push_str(&format!("&o={sort}"));
    }
    url
}

/// Browse the full Ollama registry via its search page, one page (~20 rows) at
/// a time so the frontend can lazy-load. See [`search_url`] for the filters;
/// `page` is 1-based.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn search_ollama_registry(
    query: String,
    capabilities: Vec<String>,
    size: String,
    sort: String,
    page: u32,
) -> Result<RegistrySearchPage, String> {
    let url = search_url(&query, &capabilities, &size, &sort, page);
    let body = registry_get(&url, &[("hx-request", "true")])
        .await?
        .ok_or_else(|| "ollama.com search request failed".to_string())?;
    Ok(parse_search_html(&String::from_utf8_lossy(&body)))
}
