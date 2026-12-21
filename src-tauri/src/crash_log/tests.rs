use super::*;

fn crash_line(code: u32, addr: usize, cap: usize) -> (String, usize) {
    let mut buf = vec![0u8; cap];
    let len = format_crash_line(code, addr, &mut buf);
    (String::from_utf8(buf[..len].to_vec()).unwrap(), len)
}

#[test]
fn crash_push_dec_pads_and_truncates() {
    let mut buf = [0u8; 16];
    let mut pos = crash_push_dec(&mut buf, 0, 7, 2);
    pos = crash_push_dec(&mut buf, pos, 2026, 4);
    pos = crash_push_dec(&mut buf, pos, 0, 1);
    assert_eq!(std::str::from_utf8(&buf[..pos]).unwrap(), "0720260");
    // The buffer bounds every write; u64::MAX has 20 digits.
    let mut small = [0u8; 6];
    assert_eq!(crash_push_dec(&mut small, 0, u64::MAX, 1), 6);
    assert_eq!(&small, b"184467");
}

#[test]
fn format_kill_line_names_the_sender() {
    let mut buf = [0u8; 96];
    let len = format_kill_line(b"SIGHUP", 0, 4242, 1000, &mut buf);
    assert_eq!(
        std::str::from_utf8(&buf[..len]).unwrap(),
        "=== KILLED: SIGHUP from pid=4242 uid=1000 code=0x0 ===\n"
    );
    let mut small = [0u8; 10];
    assert_eq!(format_kill_line(b"SIGUSR1", 0, 1, 1, &mut small), 10);
}

#[test]
fn format_signal_line_names_signal_code_and_address() {
    let mut buf = [0u8; 96];
    // SEGV_MAPERR at a null page: the shape of a plain null dereference.
    let len = format_signal_line(b"SIGSEGV", 1, 0x10, &mut buf);
    assert_eq!(
        std::str::from_utf8(&buf[..len]).unwrap(),
        "=== CRASH: SIGSEGV code=0x1 addr=0x10 ===\n"
    );
    // A `raise`d SIGABRT carries si_code SI_TKILL (-6): the cast keeps it a
    // fixed-width value rather than a sign-extended 16-digit one.
    let len = format_signal_line(b"SIGABRT", -6, 0, &mut buf);
    assert_eq!(
        std::str::from_utf8(&buf[..len]).unwrap(),
        "=== CRASH: SIGABRT code=0xFFFFFFFA addr=0x0 ===\n"
    );
    // Never overruns a short buffer.
    let mut small = [0u8; 8];
    let len = format_signal_line(b"SIGBUS", 2, usize::MAX, &mut small);
    assert_eq!(len, 8);
}

#[test]
fn format_crash_line_access_violation() {
    // 0xC0000005 = STATUS_ACCESS_VIOLATION, the canonical native crash.
    let (s, _) = crash_line(0xC000_0005, 0x7FF6_1234_ABCD, 64);
    assert_eq!(s, "=== CRASH: code=0xC0000005 addr=0x7FF61234ABCD ===\n");
}

#[test]
fn format_crash_line_pads_code_to_8_digits_and_addr_to_1() {
    let (s, _) = crash_line(0x5, 0x0, 64);
    assert_eq!(s, "=== CRASH: code=0x00000005 addr=0x0 ===\n");
}

#[test]
fn format_crash_line_truncates_without_panicking() {
    for cap in 0..48 {
        let (s, len) = crash_line(0xC000_0005, usize::MAX, cap);
        assert!(len <= cap, "len {len} must fit cap {cap}");
        assert!("=== CRASH: code=0xC0000005 addr=0xFFFFFFFFFFFFFFFF ===\n".starts_with(&s));
    }
}

#[test]
fn format_crash_line_max_values_fit_a_64_byte_buffer() {
    let (s, len) = crash_line(u32::MAX, usize::MAX, 64);
    assert!(len < 64, "worst case must fit the filter's stack buffer");
    assert_eq!(
        s,
        "=== CRASH: code=0xFFFFFFFF addr=0xFFFFFFFFFFFFFFFF ===\n"
    );
}
