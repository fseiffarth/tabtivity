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

/// The page counts of `host_statistics64` that Activity Monitor's "Memory
/// Used" is made of.
#[derive(Clone, Copy, Default)]
pub(super) struct Pages {
    /// Anonymous (app) pages.
    pub internal: u32,
    /// The part of them the owner lets the kernel drop.
    pub purgeable: u32,
    pub wired: u32,
    /// Pages the compressor itself occupies.
    pub compressor: u32,
}

/// `total - (app + wired + compressed)` in KiB, so that "used" matches
/// Activity Monitor: file cache counts as available. `status` is
/// `host_statistics64`'s return; `None` unless it succeeded and the total is
/// known, so a refused reading is unknown and never "nothing left".
pub(super) fn available_kib(status: i32, pages: Pages, page_kib: u64, total_kib: u64) -> Option<u64> {
    if status != 0 || total_kib == 0 {
        return None;
    }
    let used = u64::from(pages.internal.saturating_sub(pages.purgeable))
        + u64::from(pages.wired)
        + u64::from(pages.compressor);
    Some(total_kib.saturating_sub(used * page_kib))
}

/// `kern.memorystatus_vm_pressure_level` as read: 1 normal, 2 warn, 4
/// critical. Anything else, or a failed or short read, is unknown.
pub(super) fn pressure_level(rc: i32, len: usize, value: i32) -> Option<u32> {
    (rc == 0 && len == std::mem::size_of::<i32>() && matches!(value, 1 | 2 | 4)).then_some(value as u32)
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
    fn used_memory_is_app_wired_and_compressed() {
        let pages = Pages { internal: 1_000, purgeable: 100, wired: 200, compressor: 300 };
        assert_eq!(available_kib(0, pages, 16, 100_000), Some(100_000 - 1_400 * 16));
        // More purgeable than internal, or more used than there is: no wrap.
        let odd = Pages { internal: 1, purgeable: 9, ..pages };
        assert_eq!(available_kib(0, odd, 16, 100_000), Some(100_000 - 500 * 16));
        assert_eq!(available_kib(0, pages, 16, 100), Some(0));
    }

    #[test]
    fn a_refused_memory_reading_is_unknown_not_zero() {
        assert_eq!(available_kib(5, Pages::default(), 16, 100), None, "KERN_FAILURE");
        assert_eq!(available_kib(0, Pages::default(), 16, 0), None, "no total");
        assert_eq!(pressure_level(0, 4, 1), Some(1));
        assert_eq!(pressure_level(0, 4, 4), Some(4));
        assert_eq!(pressure_level(-1, 4, 2), None);
        assert_eq!(pressure_level(0, 0, 2), None);
        assert_eq!(pressure_level(0, 4, 0), None);
    }
}
