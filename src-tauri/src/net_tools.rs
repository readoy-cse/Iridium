//! Ping and traceroute. These run the operating system's `ping` and
//! `tracert`/`traceroute` programs (raw ICMP sockets need elevated rights) and
//! stream parsed results to the UI as they arrive.
//!
//! The target is always resolved to an IP address here first, so user input is
//! never passed to the external program as text.

use crate::port_scan::resolve_target;
use serde::Serialize;
use std::{
    io::{BufRead, BufReader},
    net::IpAddr,
    process::{Child, Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};
use tauri::{State, ipc::Channel};

const MAX_PING_COUNT: u8 = 20;
const MAX_HOPS: u8 = 30;

/// Tracks the one running ping/traceroute so it can be stopped from the UI.
#[derive(Default)]
pub struct NetToolState {
    child: Arc<Mutex<Option<Child>>>,
    cancelled: Arc<AtomicBool>,
}

impl NetToolState {
    /// The flag `cancel_network_tool` sets; the port scan polls it too.
    pub fn cancel_flag(&self) -> Arc<AtomicBool> {
        self.cancelled.clone()
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PingReply {
    pub seq: u32,
    /// Round-trip time in milliseconds; `0.5` means "under 1 ms".
    pub ms: f64,
    pub ttl: Option<u32>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PingSummary {
    address: String,
    sent: u32,
    received: u32,
    loss_percent: f64,
    min_ms: Option<f64>,
    avg_ms: Option<f64>,
    max_ms: Option<f64>,
    cancelled: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TraceHop {
    pub hop: u32,
    pub address: Option<String>,
    /// One entry per probe; `None` is a timeout (`*`).
    pub probes: Vec<Option<f64>>,
    pub avg_ms: Option<f64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TraceSummary {
    address: String,
    hops: u32,
    /// True when the last hop is the target itself.
    reached: bool,
    cancelled: bool,
}

// ---------------------------------------------------------------- parsing

/// Reads the number right after `start` (digits and one dot) and returns it
/// with the text that follows.
fn take_number(text: &str) -> Option<(f64, &str)> {
    let end = text
        .char_indices()
        .find(|(_, c)| !(c.is_ascii_digit() || *c == '.'))
        .map_or(text.len(), |(index, _)| index);
    let value = text[..end].parse().ok()?;
    Some((value, &text[end..]))
}

/// Parses one line of `ping` output. A reply is a line that carries a TTL;
/// this works for Windows, Linux and macOS in any display language because the
/// `TTL=`/`ttl=` and `ms` markers are not translated.
pub fn parse_ping_line(line: &str, seq: u32) -> Option<PingReply> {
    let lower = line.to_ascii_lowercase();
    let ttl_at = lower.find("ttl=")?;
    let ttl = take_number(&lower[ttl_at + 4..]).map(|(value, _)| value as u32);

    let mut ms = None;
    for (index, marker) in lower.char_indices().filter(|(_, c)| *c == '=' || *c == '<') {
        if let Some((value, rest)) = take_number(&lower[index + 1..]) {
            if rest.trim_start().starts_with("ms") {
                ms = Some(if marker == '<' { 0.5 } else { value });
                break;
            }
        }
    }
    Some(PingReply { seq, ms: ms?, ttl })
}

/// Parses one line of `tracert -d` / `traceroute -n` output.
pub fn parse_trace_line(line: &str) -> Option<TraceHop> {
    let tokens: Vec<&str> = line.split_whitespace().collect();
    let hop: u32 = tokens.first()?.parse().ok()?;

    let mut probes = Vec::new();
    let mut address = None;
    let mut index = 1;
    while index < tokens.len() {
        let token = tokens[index];
        let bare = token.trim_matches(|c| c == '[' || c == ']');
        if token == "*" {
            probes.push(None);
        } else if tokens.get(index + 1) == Some(&"ms") {
            let value = token.trim_start_matches('<').parse::<f64>().ok();
            probes.push(value.map(|v| if token.starts_with('<') { 0.5 } else { v }));
            index += 1;
        } else if address.is_none() && bare.parse::<IpAddr>().is_ok() {
            address = Some(bare.to_string());
        }
        index += 1;
    }

    let answered: Vec<f64> = probes.iter().flatten().copied().collect();
    let avg_ms = (!answered.is_empty()).then(|| answered.iter().sum::<f64>() / answered.len() as f64);
    Some(TraceHop { hop, address, probes, avg_ms })
}

// -------------------------------------------------------------- running

fn spawn_tool(program: &str, args: &[String]) -> Result<Child, String> {
    let mut command = Command::new(program);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command.spawn().map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            format!("`{program}` is not installed or not on PATH.")
        } else {
            format!("Could not start `{program}`: {error}")
        }
    })
}

/// Runs `program`, feeding each output line to `on_line`. Returns whether the
/// run was cancelled. The child is parked in `state` so it can be killed.
fn run_tool(
    state: &NetToolState,
    program: &str,
    args: &[String],
    mut on_line: impl FnMut(&str),
) -> Result<bool, String> {
    let stdout = {
        let mut slot = state.child.lock().map_err(|_| "Network tool state is unavailable.".to_string())?;
        if slot.is_some() {
            return Err("Another network tool is already running. Stop it first.".to_string());
        }
        let mut child = spawn_tool(program, args)?;
        let stdout = child.stdout.take().ok_or("Could not read tool output.")?;
        state.cancelled.store(false, Ordering::SeqCst);
        *slot = Some(child);
        stdout
    };

    // Output may not be UTF-8 (Windows uses the OEM code page), so read bytes.
    let mut reader = BufReader::new(stdout);
    let mut buffer = Vec::new();
    loop {
        buffer.clear();
        match reader.read_until(b'\n', &mut buffer) {
            Ok(0) | Err(_) => break,
            Ok(_) => on_line(String::from_utf8_lossy(&buffer).trim_end()),
        }
    }

    if let Ok(mut slot) = state.child.lock() {
        if let Some(mut child) = slot.take() {
            let _ = child.wait();
        }
    }
    Ok(state.cancelled.load(Ordering::SeqCst))
}

fn ping_args(count: u8, address: &IpAddr) -> Vec<String> {
    let address = address.to_string();
    if cfg!(windows) {
        vec!["-n".into(), count.to_string(), "-w".into(), "1000".into(), address]
    } else if cfg!(target_os = "macos") {
        vec!["-c".into(), count.to_string(), address]
    } else {
        vec!["-c".into(), count.to_string(), "-W".into(), "2".into(), address]
    }
}

fn trace_command(address: &IpAddr) -> (&'static str, Vec<String>) {
    let address = address.to_string();
    if cfg!(windows) {
        ("tracert", vec!["-d".into(), "-h".into(), MAX_HOPS.to_string(), "-w".into(), "1000".into(), address])
    } else {
        (
            "traceroute",
            vec!["-n".into(), "-m".into(), MAX_HOPS.to_string(), "-w".into(), "2".into(), "-q".into(), "3".into(), address],
        )
    }
}

fn first_address(target: &str) -> Result<IpAddr, String> {
    resolve_target(target)?
        .into_iter()
        .next()
        .ok_or_else(|| "Could not resolve the target.".to_string())
}

fn run_ping(
    state: &NetToolState,
    target: &str,
    count: u8,
    mut on_reply: impl FnMut(&PingReply),
) -> Result<PingSummary, String> {
    if count == 0 || count > MAX_PING_COUNT {
        return Err(format!("Ping count must be between 1 and {MAX_PING_COUNT}."));
    }
    let address = first_address(target)?;
    let mut times: Vec<f64> = Vec::new();
    let cancelled = run_tool(state, "ping", &ping_args(count, &address), |line| {
        if let Some(reply) = parse_ping_line(line, times.len() as u32 + 1) {
            times.push(reply.ms);
            on_reply(&reply);
        }
    })?;

    let received = times.len() as u32;
    let sent = u32::from(count);
    let min_ms = times.iter().copied().reduce(f64::min);
    let max_ms = times.iter().copied().reduce(f64::max);
    let avg_ms = (!times.is_empty()).then(|| times.iter().sum::<f64>() / times.len() as f64);
    Ok(PingSummary {
        address: address.to_string(),
        sent,
        received,
        loss_percent: f64::from(sent.saturating_sub(received)) * 100.0 / f64::from(sent),
        min_ms,
        avg_ms,
        max_ms,
        cancelled,
    })
}

fn run_traceroute(
    state: &NetToolState,
    target: &str,
    mut on_hop: impl FnMut(&TraceHop),
) -> Result<TraceSummary, String> {
    let address = first_address(target)?;
    let (program, args) = trace_command(&address);
    let mut last: Option<TraceHop> = None;
    let cancelled = run_tool(state, program, &args, |line| {
        if let Some(hop) = parse_trace_line(line) {
            on_hop(&hop);
            last = Some(hop);
        }
    })?;

    let target_text = address.to_string();
    Ok(TraceSummary {
        address: target_text.clone(),
        hops: last.as_ref().map_or(0, |hop| hop.hop),
        reached: last.as_ref().and_then(|hop| hop.address.as_deref()) == Some(target_text.as_str()),
        cancelled,
    })
}

// ------------------------------------------------------------- commands

#[tauri::command]
pub async fn ping_host(
    state: State<'_, NetToolState>,
    target: String,
    count: u8,
    on_reply: Channel<PingReply>,
) -> Result<PingSummary, String> {
    let inner = NetToolState { child: state.child.clone(), cancelled: state.cancelled.clone() };
    tauri::async_runtime::spawn_blocking(move || {
        run_ping(&inner, &target, count, |reply| {
            let _ = on_reply.send(reply.clone());
        })
    })
    .await
    .map_err(|_| "Ping worker failed.".to_string())?
}

#[tauri::command]
pub async fn trace_route(
    state: State<'_, NetToolState>,
    target: String,
    on_hop: Channel<TraceHop>,
) -> Result<TraceSummary, String> {
    let inner = NetToolState { child: state.child.clone(), cancelled: state.cancelled.clone() };
    tauri::async_runtime::spawn_blocking(move || {
        run_traceroute(&inner, &target, |hop| {
            let _ = on_hop.send(hop.clone());
        })
    })
    .await
    .map_err(|_| "Traceroute worker failed.".to_string())?
}

/// Stops the running ping or traceroute, if any.
#[tauri::command]
pub fn cancel_network_tool(state: State<'_, NetToolState>) {
    state.cancelled.store(true, Ordering::SeqCst);
    if let Ok(mut slot) = state.child.lock() {
        if let Some(child) = slot.as_mut() {
            let _ = child.kill();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_windows_ping_replies() {
        let reply = parse_ping_line("Reply from 93.184.216.34: bytes=32 time=12ms TTL=56", 1).unwrap();
        assert_eq!((reply.ms, reply.ttl), (12.0, Some(56)));
        let fast = parse_ping_line("Reply from 127.0.0.1: bytes=32 time<1ms TTL=128", 2).unwrap();
        assert_eq!((fast.ms, fast.ttl), (0.5, Some(128)));
    }

    #[test]
    fn parses_unix_ping_replies() {
        let reply = parse_ping_line("64 bytes from 1.1.1.1: icmp_seq=1 ttl=57 time=8.42 ms", 1).unwrap();
        assert_eq!((reply.ms, reply.ttl), (8.42, Some(57)));
    }

    #[test]
    fn parses_ping_replies_in_other_languages() {
        let reply = parse_ping_line("Antwort von 192.168.1.1: Bytes=32 Zeit=3ms TTL=64", 1).unwrap();
        assert_eq!(reply.ms, 3.0);
        let reply = parse_ping_line("Réponse de 192.168.1.1 : octets=32 temps=7 ms TTL=64", 1).unwrap();
        assert_eq!(reply.ms, 7.0);
    }

    #[test]
    fn ignores_non_reply_ping_lines() {
        for line in [
            "Pinging 93.184.216.34 with 32 bytes of data:",
            "Request timed out.",
            "Reply from 192.168.1.1: Destination host unreachable.",
            "Packets: Sent = 4, Received = 0, Lost = 4 (100% loss),",
            "",
        ] {
            assert!(parse_ping_line(line, 1).is_none(), "{line}");
        }
    }

    #[test]
    fn parses_windows_tracert_hops() {
        let hop = parse_trace_line("  1    <1 ms    <1 ms     2 ms  192.168.1.1 ").unwrap();
        assert_eq!(hop.hop, 1);
        assert_eq!(hop.address.as_deref(), Some("192.168.1.1"));
        assert_eq!(hop.probes, [Some(0.5), Some(0.5), Some(2.0)]);
        assert!((hop.avg_ms.unwrap() - 1.0).abs() < 1e-9);

        let timeout = parse_trace_line("  3     *        *        *     Request timed out.").unwrap();
        assert_eq!(timeout.probes, [None, None, None]);
        assert!(timeout.address.is_none() && timeout.avg_ms.is_none());
    }

    #[test]
    fn parses_unix_traceroute_hops() {
        let hop = parse_trace_line(" 5  72.14.215.85  10.2 ms  10.5 ms  *").unwrap();
        assert_eq!(hop.hop, 5);
        assert_eq!(hop.address.as_deref(), Some("72.14.215.85"));
        assert_eq!(hop.probes, [Some(10.2), Some(10.5), None]);
        let v6 = parse_trace_line(" 2  2001:db8::1  4.0 ms  4.1 ms  3.9 ms").unwrap();
        assert_eq!(v6.address.as_deref(), Some("2001:db8::1"));
    }

    #[test]
    fn ignores_tracert_headers() {
        for line in ["Tracing route to example.com [93.184.216.34]", "over a maximum of 30 hops:", "Trace complete.", ""] {
            assert!(parse_trace_line(line).is_none(), "{line}");
        }
    }

    #[test]
    fn rejects_bad_ping_counts_and_targets() {
        let state = NetToolState::default();
        assert!(run_ping(&state, "127.0.0.1", 0, |_| {}).is_err());
        assert!(run_ping(&state, "127.0.0.1", 21, |_| {}).is_err());
        assert!(run_ping(&state, "-n 100 evil", 1, |_| {}).is_err());
        assert!(run_ping(&state, "0.0.0.0", 1, |_| {}).is_err());
    }

    #[test]
    fn pings_loopback() {
        let state = NetToolState::default();
        let mut replies = Vec::new();
        let summary = run_ping(&state, "127.0.0.1", 2, |reply| replies.push(reply.clone())).unwrap();
        assert_eq!(summary.sent, 2);
        assert_eq!(summary.received, 2, "loopback ping should answer");
        assert_eq!(replies.len(), 2);
        assert_eq!(summary.loss_percent, 0.0);
        assert!(summary.avg_ms.is_some() && !summary.cancelled);
    }

    #[test]
    fn traces_loopback() {
        let state = NetToolState::default();
        let mut hops = Vec::new();
        let summary = run_traceroute(&state, "127.0.0.1", |hop| hops.push(hop.clone())).unwrap();
        assert_eq!(hops[0].address.as_deref(), Some("127.0.0.1"));
        assert!(summary.reached && summary.hops >= 1);
    }

    /// Needs internet access: `cargo test net_tools -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn pings_and_traces_a_public_host() {
        let state = NetToolState::default();
        let summary = run_ping(&state, "1.1.1.1", 3, |reply| println!("reply {reply:?}")).unwrap();
        println!("{summary:?}");
        assert!(summary.received > 0, "1.1.1.1 should answer ping");

        let mut hops = Vec::new();
        let trace = run_traceroute(&state, "1.1.1.1", |hop| {
            println!("hop {hop:?}");
            hops.push(hop.clone());
        })
        .unwrap();
        println!("{trace:?}");
        assert!(!hops.is_empty());
        assert!(hops.iter().any(|hop| hop.address.is_some()));
    }

    #[test]
    fn cancel_stops_a_running_trace() {
        let state = NetToolState::default();
        let (child, cancelled) = (state.child.clone(), state.cancelled.clone());
        let stopper = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(400));
            cancelled.store(true, Ordering::SeqCst);
            if let Some(running) = child.lock().unwrap().as_mut() {
                let _ = running.kill();
            }
        });
        // TEST-NET-1 never answers, so this would take about a minute.
        let summary = run_traceroute(&state, "192.0.2.1", |_| {}).unwrap();
        stopper.join().unwrap();
        assert!(summary.cancelled);
    }
}
