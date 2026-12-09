//! The local-model speed test (`services::model_speed`). Running one is
//! `admin`: it may load a model into the shared memory and holds the GPU while
//! it runs. Reading the kept results is `core`.

use crate::services::model_speed::{self, SpeedSample};

/// Run the speed test on `model`: Ollama's when `runtimeId` is absent, else
/// the saved runtime's. Answers the sample it kept (the model's latest).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn test_local_model_speed(runtime_id: Option<String>, model: String) -> Result<SpeedSample, String> {
    // A test is a model run: none while AI is off.
    crate::services::ai_switch::check()?;
    app_core::rt::try_blocking("model-speed", move || match runtime_id.as_deref() {
        Some(id) => model_speed::test_runtime(id, &model),
        None => model_speed::test_ollama(&model),
    })
    .await
}

/// The kept speed-test results, newest first (one per model).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn local_model_speeds() -> Result<Vec<SpeedSample>, String> {
    app_core::rt::try_blocking("model-speed", || Ok(model_speed::samples())).await
}
