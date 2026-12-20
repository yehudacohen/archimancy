#[tokio::main]
async fn main() {
    if let Err(error) = archimancy_operator_host::run_from_env().await {
        eprintln!("archimancy operator host failed: {error}");
        std::process::exit(1);
    }
}
