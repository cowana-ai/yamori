use std::process::Command;

#[get("/jobs")]
fn list() -> String { String::new() }

fn restart() {
    Command::new("svc").arg("serve").status().unwrap();
}
