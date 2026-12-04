pub mod ai;
pub mod domain;
pub mod engine;
pub mod store;

pub use domain::{EffectivePronunciationConfig, ProjectPronunciationConfig};

pub fn core_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}
