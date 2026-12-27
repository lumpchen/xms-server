//! Background jobs: incremental scanning, purging removed sources and file watching.

pub mod scanner;
pub mod watch;

pub use scanner::Scanner;
