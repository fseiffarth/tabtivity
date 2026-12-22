//! Parsers for macOS `netstat` output, built under test on every OS.

use super::{NetworkConnection, NetworkInterface};

/// Parse `netstat -ibn` output into per-interface byte counters. Only the
/// `<Link#N>` rows are interface totals (per-address rows repeat the counters
/// per bound address and carry no `<Link#…>` cell). The Address column is
/// EMPTY for some link rows (`lo0`, `gif0`, …), so columns are indexed from
/// the END of the row: … Ipkts Ierrs Ibytes Opkts Oerrs Obytes Coll — Ibytes
/// is `len-5` and Obytes `len-2`. Loopback = name starts with "lo"; a `*`
/// after the name is `netstat`'s mark for an interface that is down.
pub(super) fn parse_netstat_ibn(text: &str) -> Vec<NetworkInterface> {
    text.lines()
        .filter_map(|line| {
            if !line.contains("<Link#") {
                return None;
            }
            let fields: Vec<&str> = line.split_whitespace().collect();
            if fields.len() < 8 {
                return None;
            }
            let raw = *fields.first()?;
            let name = raw.trim_end_matches('*');
            let rx_bytes = fields.get(fields.len() - 5)?.parse().ok()?;
            let tx_bytes = fields.get(fields.len() - 2)?.parse().ok()?;
            Some(NetworkInterface {
                name: name.to_string(),
                rx_bytes,
                tx_bytes,
                up: name == raw,
                loopback: name.starts_with("lo"),
            })
        })
        .collect()
}

/// Where the owning pid sits after the state cell, read off the header line.
#[derive(Clone, Copy)]
struct PidColumn {
    /// Numeric cells between the state and the pid.
    skip: usize,
    /// The newest form: one `process:pid` cell, the name possibly spaced.
    named: bool,
}

/// `None` for a header this does not know: no pid beats a buffer size shown as
/// one. The column names before `(state)` contain spaces, so only what follows
/// it is counted.
fn pid_column(header: &[&str]) -> Option<PidColumn> {
    let state = header.iter().position(|&c| c == "(state)")?;
    let after = &header[state + 1..];
    let skip = after.iter().position(|&c| c == "pid" || c == "process:pid")?;
    let known = matches!(
        after[..skip],
        ["rhiwat", "shiwat"] | ["rxbytes", "txbytes", "rhiwat", "shiwat"]
    );
    known.then(|| PidColumn { skip, named: after[skip] == "process:pid" })
}

impl PidColumn {
    /// `cells` are the row's cells after the state.
    fn read(self, cells: &[&str]) -> Option<u32> {
        if !cells.get(..self.skip)?.iter().all(|c| c.parse::<u64>().is_ok()) {
            return None;
        }
        let rest = &cells[self.skip..];
        let pid = if self.named {
            // The process name may hold spaces and colons: the cell that ends
            // the name is the one followed by the hex `state` and `options`.
            let hex = |i: usize, len: usize| {
                rest.get(i)
                    .is_some_and(|c| c.len() == len && c.bytes().all(|b| b.is_ascii_hexdigit()))
            };
            rest.iter().enumerate().find_map(|(i, cell)| {
                let pid = cell.rsplit_once(':')?.1.parse::<u32>().ok()?;
                (hex(i + 1, 5) && hex(i + 2, 8)).then_some(pid)
            })
        } else {
            rest.first()?.parse::<u32>().ok()
        };
        pid.filter(|&p| p > 0)
    }
}

/// Parse `netstat -anv -p tcp` / `-p udp` (macOS) into connections. `-v` adds
/// the owning pid, in a column that moved between `network_cmds` releases, so
/// the header line says where it is:
///
/// ```text
/// (state)  rhiwat shiwat pid epid …                    up to macOS 13
/// (state)  rxbytes txbytes rhiwat shiwat pid epid …    macOS 14
/// (state)  rxbytes txbytes rhiwat shiwat process:pid … newer
/// ```
///
/// UDP rows leave the state cell blank. Endpoints use `.` as the port
/// separator (`*.22`, `fe80::1%lo0.8080`), so the port is whatever follows the
/// LAST dot.
pub(super) fn parse_netstat_anv(text: &str) -> Vec<NetworkConnection> {
    fn endpoint(raw: &str) -> (String, String) {
        match raw.rsplit_once('.') {
            Some((addr, port)) => (addr.to_string(), port.to_string()),
            None => (raw.to_string(), String::new()),
        }
    }
    let mut column = None;
    text.lines()
        .filter_map(|line| {
            let f: Vec<&str> = line.split_whitespace().collect();
            let proto = f.first()?;
            if *proto == "Proto" {
                column = pid_column(&f);
                return None;
            }
            let (protocol, tcp) = if proto.starts_with("tcp") {
                ("TCP", true)
            } else if proto.starts_with("udp") {
                ("UDP", false)
            } else {
                return None;
            };
            let after_state = if tcp { 6 } else { 5 };
            let cells = f.get(after_state..)?;
            let (local_address, local_port) = endpoint(f[3]);
            let (remote_address, remote_port) = endpoint(f[4]);
            let state = if tcp { f[5] } else { "UNCONN" };
            Some(NetworkConnection {
                protocol: protocol.to_string(),
                state: state.to_string(),
                local_address,
                local_port,
                remote_address,
                remote_port,
                pid: column.and_then(|c: PidColumn| c.read(cells)),
                process: None,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const HEAD: &str = "Active Internet connections (including servers)\n\
Proto Recv-Q Send-Q  Local Address          Foreign Address        (state)    ";

    // `network_cmds` up to 671 (macOS 13).
    const OLD: &str = "  rhiwat  shiwat    pid   epid  state  options           gencnt    flags   flags1 usscnt rtncnt fltrs
tcp4       0      0  198.51.100.5.52000     203.0.113.4.22         ESTABLISHED  131072  131072    842      0 00102 00000020 0000000000000001 00000000 00000000      1      0 000000
tcp6       0      0  ::1.8080               *.*                    LISTEN       131072  131072   1234      0 00000 00000106 0000000000000002 00000000 00000000      1      0 000000
udp4       0      0  *.5353                 *.*                                 196724    9216    311      0 00000 00000000 0000000000000003 00000000 00000000      1      0 000000
udp6       0      0  fe80::1%lo0.123        *.*                                 196724    9216    312      0 00000 00000000 0000000000000004 00000000 00000000      1      0 000000
";
    // 696 and 705 (macOS 14).
    const BYTES: &str = "      rxbytes      txbytes  rhiwat  shiwat    pid   epid state  options           gencnt    flags   flags1 usecnt rtncnt fltrs
tcp4       0      0  198.51.100.5.52000     203.0.113.4.22         ESTABLISHED       120000        45000  131072  131072    842      0 00102 00000020 0000000000000001 00000000 00000000      1      0 000000
tcp6       0      0  ::1.8080               *.*                    LISTEN                 0            0  131072  131072   1234      0 00000 00000106 0000000000000002 00000000 00000000      1      0 000000
udp4       0      0  *.5353                 *.*                                        9000          800  196724    9216    311      0 00000 00000000 0000000000000003 00000000 00000000      1      0 000000
udp6       0      0  fe80::1%lo0.123        *.*                                           0            0  196724    9216    312      0 00000 00000000 0000000000000004 00000000 00000000      1      0 000000
";
    // 730 and later.
    const NAMED: &str = "      rxbytes      txbytes  rhiwat  shiwat          process:pid    state  options           gencnt    flags   flags1   usecnt rtncnt fltrs
tcp4       0      0  198.51.100.5.52000     203.0.113.4.22         ESTABLISHED       120000        45000  131072  131072              ssh:842    00102 00000020 0000000000000001 00000000 00000000      1      0 000000
tcp6       0      0  ::1.8080               *.*                    LISTEN                 0            0  131072  131072  Google Chrome He:1234   00000 00000106 0000000000000002 00000000 00000000      1      0 000000
udp4       0      0  *.5353                 *.*                                        9000          800  196724    9216    mDNSResponder:311    00000 00000000 0000000000000003 00000000 00000000      1      0 000000
udp6       0      0  fe80::1%lo0.123        *.*                                           0            0  196724    9216                  :312    00000 00000000 0000000000000004 00000000 00000000      1      0 000000
";

    #[test]
    fn finds_the_pid_in_every_form() {
        for form in [OLD, BYTES, NAMED] {
            let parsed = parse_netstat_anv(&format!("{HEAD}{form}"));
            let pids: Vec<_> = parsed.iter().map(|c| c.pid).collect();
            assert_eq!(pids, [Some(842), Some(1234), Some(311), Some(312)], "{form}");
            assert_eq!(parsed[0].protocol, "TCP");
            assert_eq!(parsed[0].state, "ESTABLISHED");
            assert_eq!(parsed[0].local_address, "198.51.100.5");
            assert_eq!(parsed[0].local_port, "52000");
            assert_eq!(parsed[0].remote_address, "203.0.113.4");
            assert_eq!(parsed[0].remote_port, "22");
            assert_eq!(parsed[1].local_address, "::1");
            assert_eq!(parsed[1].remote_port, "*");
            assert_eq!(parsed[2].protocol, "UDP");
            assert_eq!(parsed[2].state, "UNCONN");
            assert_eq!(parsed[2].local_port, "5353");
            assert_eq!(parsed[3].local_address, "fe80::1%lo0");
        }
    }

    #[test]
    fn an_unknown_header_gives_no_pid() {
        for head in [
            "",
            "Proto Recv-Q Send-Q Local Address Foreign Address (state) rhiwat shiwat epid pid\n",
            "Proto Recv-Q Send-Q Local Address Foreign Address (state) newcol rhiwat shiwat pid\n",
        ] {
            let row = "tcp4 0 0 *.22 *.* LISTEN 131072 131072 131072 9 0\n";
            let parsed = parse_netstat_anv(&format!("{head}{row}"));
            assert_eq!(parsed.len(), 1);
            assert_eq!(parsed[0].pid, None, "{head}");
        }
    }

    #[test]
    fn parses_netstat_ibn_link_rows() {
        // Real `netstat -ibn` shape: header, a Link row WITHOUT an Address
        // cell (lo0), per-address rows that repeat counters (must be skipped),
        // a Link row WITH a MAC address (en0) and a down interface (en5*).
        let input = "\
Name  Mtu   Network       Address            Ipkts Ierrs     Ibytes    Opkts Oerrs     Obytes  Coll
lo0   16384 <Link#1>                         354628     0   82789666   354628     0   82789666     0
lo0   16384 127           127.0.0.1          354628     -   82789666   354628     -   82789666     -
lo0   16384 ::1/128     ::1                  354628     -   82789666   354628     -   82789666     -
en0   1500  <Link#4>    a4:83:e7:00:11:22  1755892     0 1863340029  1084887     0  212930751     0
en0   1500  192.0.2       192.0.2.23         1755892     - 1863340029  1084887     -  212930751     -
en5*  1500  <Link#9>    a4:83:e7:00:11:33        0     0          0        0     0          0     0
utun0 1380  <Link#16>                            123     0      45678      321     0      98765     0
";
        let parsed = parse_netstat_ibn(input);
        assert_eq!(parsed.len(), 4, "only <Link#N> rows are interface totals");
        assert_eq!(parsed[0].name, "lo0");
        assert!(parsed[0].loopback);
        assert_eq!(parsed[0].rx_bytes, 82_789_666);
        assert_eq!(parsed[0].tx_bytes, 82_789_666);
        assert_eq!(parsed[1].name, "en0");
        assert!(!parsed[1].loopback);
        assert_eq!(parsed[1].rx_bytes, 1_863_340_029);
        assert_eq!(parsed[1].tx_bytes, 212_930_751);
        assert_eq!(parsed[2].name, "en5");
        assert!(!parsed[2].up);
        assert_eq!(parsed[3].name, "utun0");
        assert_eq!(parsed[3].rx_bytes, 45_678);
        assert_eq!(parsed[3].tx_bytes, 98_765);
        assert!(parsed.iter().filter(|i| i.up).count() == 3);
        // Garbage/empty input degrades to no interfaces, not a panic.
        assert!(parse_netstat_ibn("").is_empty());
        assert!(parse_netstat_ibn("Name Mtu\nen0 1500 broken").is_empty());
    }
}
