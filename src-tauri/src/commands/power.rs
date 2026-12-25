//! AC-vs-battery power state for Energy Saver mode.
//!
//! A single read-only command backing the frontend `stores/power.ts` poller.
//! The classification is pulled out into a pure [`classify`] so it can be
//! unit-tested without a real `Manager` (which needs OS battery devices). We
//! follow the `commands::monitor` shape: a `supported` flag lets the frontend
//! degrade gracefully — when detection fails we report `supported: false` and
//! `on_battery: false` (fail open to AC) so a machine where the query breaks is
//! never left feeling sluggish.

use starship_battery::units::ratio::percent;
use starship_battery::State;

#[derive(serde::Serialize)]
pub struct PowerState {
    /// True when a battery is draining (i.e. unplugged) and none is charging
    /// or full.
    pub on_battery: bool,
    /// False when the battery manager could not be queried at all.
    pub supported: bool,
    /// Average state-of-charge across all present batteries, 0-100. `None`
    /// when unsupported or no batteries are present (a desktop).
    pub percentage: Option<f32>,
}

/// Decide whether we are running on battery from the states of all present
/// batteries. Pure so it can be tested without OS battery devices.
///
/// - Any battery charging or full → `false` (a charger is attached).
/// - Else any battery discharging or empty → `true`.
/// - Else (no batteries, or only unknown) → `false`. "Unknown" is what a
///   plugged-in battery held below full reads as: macOS at a charge limit, and
///   Linux's "Not charging", which the crate does not parse.
fn classify(states: &[State]) -> bool {
    !states
        .iter()
        .any(|s| matches!(s, State::Charging | State::Full))
        && states
            .iter()
            .any(|s| matches!(s, State::Discharging | State::Empty))
}

/// Average state-of-charge across every present battery, or `None` if there
/// are none (a desktop, or an unreadable manager).
fn average_percentage(percentages: &[f32]) -> Option<f32> {
    if percentages.is_empty() {
        None
    } else {
        Some(percentages.iter().sum::<f32>() / percentages.len() as f32)
    }
}

/// Read the state + charge percentage of every present battery, or `None` if
/// the manager or its enumeration fails. Split from the command so the
/// command stays trivial.
fn read_batteries() -> Option<Vec<(State, f32)>> {
    let manager = starship_battery::Manager::new().ok()?;
    let batteries = manager.batteries().ok()?;
    // A single battery that fails to read shouldn't sink the whole query; skip it.
    Some(
        batteries
            .flatten()
            .map(|b| (b.state(), b.state_of_charge().get::<percent>()))
            .collect(),
    )
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn get_power_state() -> PowerState {
    match read_batteries() {
        Some(readings) => {
            let states: Vec<State> = readings.iter().map(|(s, _)| *s).collect();
            let percentages: Vec<f32> = readings.iter().map(|(_, p)| *p).collect();
            PowerState {
                on_battery: classify(&states),
                supported: true,
                percentage: average_percentage(&percentages),
            }
        }
        None => PowerState {
            on_battery: false,
            supported: false,
            percentage: None,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_batteries_is_ac() {
        assert!(!classify(&[]));
    }

    #[test]
    fn any_charging_is_ac() {
        assert!(!classify(&[State::Discharging, State::Charging]));
    }

    #[test]
    fn full_is_ac() {
        assert!(!classify(&[State::Full]));
    }

    #[test]
    fn all_discharging_is_on_battery() {
        assert!(classify(&[State::Discharging]));
        assert!(classify(&[State::Discharging, State::Discharging]));
    }

    #[test]
    fn plugged_in_but_not_charging_is_ac() {
        assert!(!classify(&[State::Unknown]));
        assert!(!classify(&[State::Unknown, State::Unknown]));
    }

    #[test]
    fn a_draining_battery_beside_an_unknown_one_is_on_battery() {
        assert!(classify(&[State::Unknown, State::Discharging]));
        assert!(classify(&[State::Empty]));
    }

    #[test]
    fn average_percentage_of_no_batteries_is_none() {
        assert_eq!(average_percentage(&[]), None);
    }

    #[test]
    fn average_percentage_averages_all_batteries() {
        assert_eq!(average_percentage(&[80.0]), Some(80.0));
        assert_eq!(average_percentage(&[80.0, 40.0]), Some(60.0));
    }
}
