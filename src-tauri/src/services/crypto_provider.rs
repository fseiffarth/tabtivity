//! The process-wide rustls `CryptoProvider`, installed once by every host
//! (the window, the Mobile sidecar, the server daemon) and by each client
//! builder before anything can reach TLS.

/// Install the process-wide rustls `CryptoProvider`.
///
/// rustls 0.23 **panics at first use** with *"no process-level CryptoProvider
/// available"* when more than one provider is compiled into the binary and none
/// has been installed. More than one is exactly what a dependency tree gives you
/// sooner or later (any crate pulling `aws-lc-rs` alongside our `ring`), and the
/// failure lands at the first TLS handshake — i.e. at runtime, on a user's
/// machine, in the middle of connecting. So it is installed explicitly, once,
/// before anything can reach TLS, and an already-installed provider is ignored
/// rather than fought over.
///
/// rustls 0.23.48 deprecates `ring` (no post-quantum key exchange) but keeps it;
/// moving to `aws-lc-rs`, a C library in every OS's build, is its own decision.
pub fn install_crypto_provider() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// rustls refuses to guess between two compiled-in providers and panics at
    /// the *first handshake* if none is installed — a failure that would only
    /// ever show up on a user's machine, mid-connect.
    #[test]
    fn provider_is_installed() {
        install_crypto_provider();
        assert!(rustls::crypto::CryptoProvider::get_default().is_some());
    }

    #[test]
    fn installing_twice_is_harmless() {
        install_crypto_provider();
        install_crypto_provider();
        assert!(rustls::crypto::CryptoProvider::get_default().is_some());
    }
}
