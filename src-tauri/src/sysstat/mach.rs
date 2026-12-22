//! The arithmetic behind the macOS sampler (`sysstat`'s macOS `platform`),
//! apart from its mach calls so every OS's test run checks it.

/// `ticks` of Mach absolute time in nanoseconds, by `mach_timebase_info`'s
/// ratio: 1/1 on Intel, 125/3 on Apple Silicon. `None` for a timebase the
/// system did not give (a zero in it).
pub(super) fn ticks_to_ns(ticks: u64, (numer, denom): (u32, u32)) -> Option<u64> {
    if numer == 0 || denom == 0 {
        return None;
    }
    // 128 bits: a tick count times 125 leaves 64 after some decades of CPU time.
    let ns = u128::from(ticks) * u128::from(numer) / u128::from(denom);
    Some(u64::try_from(ns).unwrap_or(u64::MAX))
}

/// Free plus inactive pages, the usual "available" proxy, in KiB. `status` is
/// `host_statistics64`'s return; `None` unless it succeeded, so a refused
/// reading is unknown and never "nothing left".
pub(super) fn available_kib(status: i32, free: u32, inactive: u32, page_kib: u64) -> Option<u64> {
    (status == 0).then(|| (u64::from(free) + u64::from(inactive)) * page_kib)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mach_ticks_become_nanoseconds_and_intel_stays_as_it_is() {
        assert_eq!(ticks_to_ns(123_456_789, (1, 1)), Some(123_456_789));
        // Apple Silicon's 24 MHz counter: one second is 24 million ticks.
        assert_eq!(ticks_to_ns(24_000_000, (125, 3)), Some(1_000_000_000));
        assert_eq!(ticks_to_ns(0, (125, 3)), Some(0));
        // No overflow on the way, and none in the result.
        assert_eq!(ticks_to_ns(u64::MAX / 125, (125, 3)), Some((u64::MAX / 125 * 125) / 3));
        assert_eq!(ticks_to_ns(u64::MAX, (125, 3)), Some(u64::MAX));
        assert_eq!(ticks_to_ns(5, (0, 0)), None);
    }

    #[test]
    fn a_refused_memory_reading_is_unknown_not_zero() {
        assert_eq!(available_kib(0, 1_000, 2_000, 16), Some(48_000));
        assert_eq!(available_kib(0, 0, 0, 16), Some(0));
        assert_eq!(available_kib(5, 0, 0, 16), None, "KERN_FAILURE");
        assert_eq!(available_kib(0, u32::MAX, u32::MAX, 16), Some(2 * u64::from(u32::MAX) * 16));
    }
}
