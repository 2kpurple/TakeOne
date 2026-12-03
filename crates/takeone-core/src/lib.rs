pub mod domain;
pub mod engine;
pub mod store;

pub fn core_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}
