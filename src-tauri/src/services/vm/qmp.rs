//! QEMU's control channel (QMP) for a project VM: where its endpoint is, and
//! the ACPI powerdown sent over it.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// The longest path `bind(2)` takes for a Unix socket (`ssh_exec` has the why).
const SOCKET_PATH_MAX: usize = if cfg!(target_os = "linux") { 107 } else { 103 };

/// The socket of a VM about to boot: `qmp.sock` in its dir, or, where that path
/// is too long for a socket (macOS's state dir with a user name over nine
/// letters; QEMU then refuses to start), a short name in [`short_dir`].
pub(super) fn socket_for_boot(dir: &Path) -> Result<PathBuf, String> {
    let mut places = socket_places(dir);
    places.retain(|sock| fits(sock));
    places.pop().ok_or_else(|| "no private folder with a path short enough for the VM's control socket".to_string())
}

fn fits(sock: &Path) -> bool {
    sock.as_os_str().len() <= SOCKET_PATH_MAX
}

/// Where the socket of the VM in `dir` can be, whichever build booted it.
fn socket_places(dir: &Path) -> Vec<PathBuf> {
    socket_places_in(dir, short_dir)
}

fn socket_places_in(dir: &Path, short_dir: impl FnOnce() -> Option<PathBuf>) -> Vec<PathBuf> {
    let own = dir.join("qmp.sock");
    let short = if fits(&own) { None } else { short_dir().map(|short| short.join(short_name(dir))) };
    std::iter::once(own).chain(short).collect()
}

pub(super) fn remove_sockets(dir: &Path) {
    for sock in socket_places(dir) {
        let _ = std::fs::remove_file(sock);
    }
}

/// One name per VM dir, so two state dirs never share a socket.
fn short_name(dir: &Path) -> String {
    let digest = crate::digest::sha256_hex(dir.as_os_str().as_encoded_bytes());
    format!("{}.sock", &digest[..16])
}

/// `vm` in the ssh control folder (`ssh_exec::control_dir`, which has already
/// moved out of a state dir too long for a socket).
fn short_dir() -> Option<PathBuf> {
    private_dir_in(&crate::services::ssh_exec::control_dir())
}

/// `<parent>/vm`, created `0700`, and only when it is a real folder of this
/// uid that no one else can enter: whoever reaches the socket runs the VM.
#[cfg(unix)]
fn private_dir_in(parent: &Path) -> Option<PathBuf> {
    use std::os::unix::fs::{DirBuilderExt, MetadataExt};
    let dir = parent.join("vm");
    std::fs::create_dir_all(parent).ok()?;
    let _ = std::fs::DirBuilder::new().mode(0o700).create(&dir);
    // SAFETY: geteuid has no preconditions.
    let uid = unsafe { libc::geteuid() };
    std::fs::symlink_metadata(&dir)
        .is_ok_and(|m| m.is_dir() && m.uid() == uid && m.mode() & 0o077 == 0)
        .then_some(dir)
}

#[cfg(not(unix))]
fn private_dir_in(_parent: &Path) -> Option<PathBuf> {
    None
}

/// The `-qmp` endpoint: the Unix socket of [`socket_for_boot`], or on Windows a loopback
/// TCP port (no `AF_UNIX` in Windows QEMU). QEMU reads `,,` as one comma.
pub fn qmp_endpoint(qmp_sock: &Path, qmp_port: Option<u16>) -> String {
    match qmp_port {
        Some(port) => format!("tcp:127.0.0.1:{port},server=on,wait=off"),
        None => format!("unix:{},server=on,wait=off", qmp_sock.display().to_string().replace(',', ",,")),
    }
}

/// Greeting → capabilities negotiation → `system_powerdown`, over any QMP
/// stream. Replies are read loosely; only acceptance of the command matters.
fn qmp_session<S: Read + Write>(conn: &mut S) -> Result<(), String> {
    let mut buf = [0u8; 1024];
    let _ = conn.read(&mut buf);
    conn.write_all(b"{\"execute\":\"qmp_capabilities\"}\n")
        .map_err(|e| e.to_string())?;
    let _ = conn.read(&mut buf);
    conn.write_all(b"{\"execute\":\"system_powerdown\"}\n")
        .map_err(|e| e.to_string())?;
    let _ = conn.read(&mut buf);
    Ok(())
}

/// Ask the QEMU of the VM in `dir` for an ACPI powerdown over its QMP endpoint
/// — its Unix socket ([`socket_places`]), or the loopback port `vm.json`
/// recorded on Windows. Best-effort: any failure falls through to the process
/// escalation.
pub(super) fn qmp_powerdown(dir: &Path, qmp_port: Option<u16>) -> Result<(), String> {
    if let Some(port) = qmp_port {
        let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
        let mut conn = std::net::TcpStream::connect_timeout(&addr, Duration::from_secs(3))
            .map_err(|e| e.to_string())?;
        conn.set_read_timeout(Some(Duration::from_secs(3)))
            .map_err(|e| e.to_string())?;
        conn.set_write_timeout(Some(Duration::from_secs(3)))
            .map_err(|e| e.to_string())?;
        return qmp_session(&mut conn);
    }
    #[cfg(unix)]
    {
        use std::os::unix::net::UnixStream;
        let mut conn = socket_places(dir)
            .iter()
            .find_map(|sock| UnixStream::connect(sock).ok())
            .ok_or("no QMP socket answers")?;
        conn.set_read_timeout(Some(Duration::from_secs(3)))
            .map_err(|e| e.to_string())?;
        conn.set_write_timeout(Some(Duration::from_secs(3)))
            .map_err(|e| e.to_string())?;
        qmp_session(&mut conn)
    }
    #[cfg(not(unix))]
    {
        let _ = dir;
        Err("no QMP endpoint recorded".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn qmp_endpoint_is_a_socket_on_unix_and_a_port_on_windows() {
        assert_eq!(
            qmp_endpoint(Path::new("/state/vm/p1/qmp.sock"), None),
            "unix:/state/vm/p1/qmp.sock,server=on,wait=off"
        );
        assert_eq!(
            qmp_endpoint(Path::new("ignored"), Some(4444)),
            "tcp:127.0.0.1:4444,server=on,wait=off"
        );
    }

    #[test]
    fn a_vm_dir_too_long_for_a_socket_gets_a_short_private_one() {
        let short = Path::new("/state/vm/p1");
        assert_eq!(socket_for_boot(short).unwrap(), short.join("qmp.sock"));
        assert_eq!(socket_places(short), [short.join("qmp.sock")]);

        let vms = Path::new("/Users/ten-letter/Library/Application Support").join(crate::app_slug!()).join("vm");
        let long = vms.join("01234567-89ab-cdef-0123-456789abcdef");
        let long = if cfg!(target_os = "linux") { long.join("and-more") } else { long };
        assert_ne!(short_name(&long), short_name(&vms));
        let control = Path::new("/tmp").join("ssh-501").join("vm");
        let places = socket_places_in(&long, || Some(control.clone()));
        // An earlier build's place is still asked first.
        assert_eq!(places, [long.join("qmp.sock"), control.join(short_name(&long))]);
        assert!(!fits(&places[0]) && fits(&places[1]));
        assert_eq!(socket_places_in(&long, || None).len(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn the_short_folder_is_refused_unless_it_is_private_and_real() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::tempdir().unwrap();
        let parent = tmp.path().join("control");
        let dir = private_dir_in(&parent).unwrap();
        assert_eq!(dir, parent.join("vm"));
        assert_eq!(std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777, 0o700);
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(private_dir_in(&parent).is_none());
        std::fs::remove_dir(&dir).unwrap();
        let elsewhere = tmp.path().join("elsewhere");
        std::fs::create_dir(&elsewhere).unwrap();
        std::fs::set_permissions(&elsewhere, std::fs::Permissions::from_mode(0o700)).unwrap();
        std::os::unix::fs::symlink(&elsewhere, &dir).unwrap();
        assert!(private_dir_in(&parent).is_none());
    }

    #[cfg(unix)]
    #[test]
    fn powerdown_reaches_the_socket_in_the_vm_dir() {
        let tmp = tempfile::tempdir().unwrap();
        let listener = std::os::unix::net::UnixListener::bind(tmp.path().join("qmp.sock")).unwrap();
        let qemu = std::thread::spawn(move || {
            let (mut conn, _) = listener.accept().unwrap();
            conn.write_all(b"{\"QMP\":{}}\n").unwrap();
            let mut seen = String::new();
            let mut buf = [0u8; 256];
            while !seen.contains("system_powerdown") {
                let n = conn.read(&mut buf).unwrap();
                assert!(n > 0, "closed after {seen}");
                seen.push_str(&String::from_utf8_lossy(&buf[..n]));
                conn.write_all(b"{\"return\":{}}\n").unwrap();
            }
        });
        qmp_powerdown(tmp.path(), None).unwrap();
        qemu.join().unwrap();
        remove_sockets(tmp.path());
        assert!(qmp_powerdown(tmp.path(), None).is_err());
    }
}
