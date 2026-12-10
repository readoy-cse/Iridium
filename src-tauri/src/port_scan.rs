use crate::{net_tools::NetToolState, port_info};
use serde::Serialize;
use std::{
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpStream, ToSocketAddrs},
    sync::{
        Mutex,
        atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering},
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{State, ipc::Channel};

const LOOPBACK_WORKERS: usize = 64;
const REMOTE_WORKERS: usize = 128;
const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);
const LOOPBACK_CONNECT_TIMEOUT: Duration = Duration::from_millis(250);
const REMOTE_CONNECT_TIMEOUT: Duration = Duration::from_millis(1000);

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenPort {
    port: u16,
    /// Service commonly registered for this port number (a hint, not proof).
    service: Option<&'static str>,
    description: Option<&'static str>,
    /// Local scans only: the process listening on the port, e.g. "node.exe".
    process: Option<String>,
    pid: Option<u32>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortScanResult {
    /// The address(es) that were actually scanned, after DNS resolution.
    address: String,
    /// True when every scanned address is on this computer.
    is_local: bool,
    start_port: u16,
    end_port: u16,
    duration_ms: u64,
    /// Ports actually checked; less than the range size when the scan was stopped.
    scanned: u32,
    cancelled: bool,
    open_ports: Vec<OpenPort>,
}

/// Progress of a running scan, sent to the UI about every 100 ms.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanProgress {
    /// Ports checked so far.
    scanned: u32,
    total: u32,
    /// Open ports found since the previous update.
    new_open: Vec<u16>,
}

fn validate_range(start_port: u16, end_port: u16) -> Result<(), String> {
    if start_port == 0 || end_port == 0 || start_port > end_port {
        return Err("Enter a valid port range from 1 to 65535.".to_string());
    }
    Ok(())
}

/// Unspecified, multicast and broadcast addresses are not single hosts.
fn is_scannable(address: &IpAddr) -> bool {
    !(address.is_unspecified()
        || address.is_multicast()
        || matches!(address, IpAddr::V4(v4) if v4.is_broadcast()))
}

fn is_valid_hostname(host: &str) -> bool {
    let host = host.strip_suffix('.').unwrap_or(host);
    !host.is_empty()
        && host.len() <= 253
        && host.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        })
}

/// Parses an IP literal or validates a hostname without touching the network.
/// Returns `Ok(Some(addresses))` for IPs/localhost, `Ok(None)` for a hostname
/// that still needs DNS resolution.
fn parse_target(target: &str) -> Result<Option<Vec<IpAddr>>, String> {
    let target = target.trim();
    if target.eq_ignore_ascii_case("localhost") {
        return Ok(Some(vec![
            IpAddr::V4(Ipv4Addr::LOCALHOST),
            IpAddr::V6(Ipv6Addr::LOCALHOST),
        ]));
    }

    let literal = target
        .strip_prefix('[')
        .and_then(|value| value.strip_suffix(']'))
        .unwrap_or(target);
    if let Ok(address) = literal.parse::<IpAddr>() {
        if !is_scannable(&address) {
            return Err("Unspecified, multicast and broadcast addresses cannot be scanned.".to_string());
        }
        return Ok(Some(vec![address]));
    }

    if !is_valid_hostname(target) {
        return Err("Enter a valid IP address or domain name.".to_string());
    }
    Ok(None)
}

pub(crate) fn resolve_target(target: &str) -> Result<Vec<IpAddr>, String> {
    if let Some(addresses) = parse_target(target)? {
        return Ok(addresses);
    }

    let target = target.trim();
    let mut addresses: Vec<IpAddr> = (target, 0)
        .to_socket_addrs()
        .map_err(|_| format!("Could not resolve \"{target}\"."))?
        .map(|socket| socket.ip())
        .filter(is_scannable)
        .collect();
    // Scan one host: prefer the first IPv4 address, as most services listen there.
    addresses.sort_by_key(IpAddr::is_ipv6);
    addresses.truncate(1);
    if addresses.is_empty() {
        return Err(format!("\"{target}\" did not resolve to a scannable address."));
    }
    Ok(addresses)
}

/// Runs the scan on a blocking worker thread so the window's main thread is
/// never blocked by DNS lookups or connection timeouts. Progress is streamed
/// through `on_progress`; `cancel_network_tool` stops the scan early and the
/// ports found so far are still returned.
#[tauri::command]
pub async fn scan_ports(
    state: State<'_, NetToolState>,
    target: String,
    start_port: u16,
    end_port: u16,
    on_progress: Channel<ScanProgress>,
) -> Result<PortScanResult, String> {
    let cancelled = state.cancel_flag();
    cancelled.store(false, Ordering::SeqCst);
    tauri::async_runtime::spawn_blocking(move || {
        run_scan(&target, start_port, end_port, &cancelled, |progress| {
            let _ = on_progress.send(progress);
        })
    })
    .await
    .map_err(|_| "Port scan worker failed.".to_string())?
}

/// Counts a worker as finished even if it panics, so the progress loop ends.
struct WorkerDone<'a>(&'a AtomicUsize);

impl Drop for WorkerDone<'_> {
    fn drop(&mut self) {
        self.0.fetch_add(1, Ordering::SeqCst);
    }
}

fn run_scan(
    target: &str,
    start_port: u16,
    end_port: u16,
    cancelled: &AtomicBool,
    mut on_progress: impl FnMut(ScanProgress),
) -> Result<PortScanResult, String> {
    validate_range(start_port, end_port)?;
    let started = Instant::now();
    let addresses = resolve_target(target)?;
    let is_local = addresses.iter().all(IpAddr::is_loopback);
    let timeout = if is_local {
        LOOPBACK_CONNECT_TIMEOUT
    } else {
        REMOTE_CONNECT_TIMEOUT
    };

    let total = u32::from(end_port - start_port) + 1;
    let port_count = total as usize;
    let next_index = AtomicUsize::new(0);
    let scanned = AtomicU32::new(0);
    let finished_workers = AtomicUsize::new(0);
    let open_ports = Mutex::new(Vec::new());
    let worker_count = port_count.min(if is_local { LOOPBACK_WORKERS } else { REMOTE_WORKERS });

    thread::scope(|scope| {
        for _ in 0..worker_count {
            scope.spawn(|| {
                let _done = WorkerDone(&finished_workers);
                loop {
                    if cancelled.load(Ordering::Relaxed) {
                        break;
                    }
                    let index = next_index.fetch_add(1, Ordering::Relaxed);
                    if index >= port_count {
                        break;
                    }

                    let port = start_port + index as u16;
                    let is_open = addresses.iter().any(|address| {
                        let socket = SocketAddr::new(*address, port);
                        TcpStream::connect_timeout(&socket, timeout).is_ok()
                    });
                    if is_open {
                        if let Ok(mut ports) = open_ports.lock() {
                            ports.push(port);
                        }
                    }
                    scanned.fetch_add(1, Ordering::Relaxed);
                }
            });
        }

        // Report progress from this thread until every worker has finished.
        let mut reported_open = 0;
        let mut last_scanned = u32::MAX;
        loop {
            let done = finished_workers.load(Ordering::SeqCst) == worker_count;
            let checked = scanned.load(Ordering::Relaxed);
            let new_open = match open_ports.lock() {
                Ok(ports) => {
                    let fresh = ports[reported_open..].to_vec();
                    reported_open = ports.len();
                    fresh
                }
                Err(_) => Vec::new(),
            };
            if checked != last_scanned || !new_open.is_empty() || done {
                last_scanned = checked;
                on_progress(ScanProgress { scanned: checked, total, new_open });
            }
            if done {
                break;
            }
            thread::sleep(PROGRESS_INTERVAL);
        }
    });

    let mut ports = open_ports
        .into_inner()
        .map_err(|_| "Port scan result lock failed.".to_string())?;
    ports.sort_unstable();
    let checked = scanned.load(Ordering::SeqCst);

    let listeners = if is_local && !ports.is_empty() {
        port_info::local_listeners()
    } else {
        Default::default()
    };
    let open_ports = ports
        .into_iter()
        .map(|port| {
            let (service, description) = port_info::well_known_service(port).unzip();
            let process = listeners.get(&port).and_then(|processes| processes.first());
            OpenPort {
                port,
                service,
                description,
                process: process.and_then(|process| process.name.clone()),
                pid: process.map(|process| process.pid),
            }
        })
        .collect();

    Ok(PortScanResult {
        address: addresses
            .iter()
            .map(IpAddr::to_string)
            .collect::<Vec<_>>()
            .join(", "),
        is_local,
        start_port,
        end_port,
        duration_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
        scanned: checked,
        cancelled: checked < total && cancelled.load(Ordering::SeqCst),
        open_ports,
    })
}

#[cfg(test)]
mod tests {
    use super::{PortScanResult, ScanProgress, parse_target, run_scan, validate_range};
    use std::{
        net::{IpAddr, TcpListener},
        sync::atomic::AtomicBool,
    };

    fn scan(target: &str, start: u16, end: u16) -> PortScanResult {
        run_scan(target, start, end, &AtomicBool::new(false), |_| {}).unwrap()
    }

    fn open_port_numbers(result: &PortScanResult) -> Vec<u16> {
        result.open_ports.iter().map(|open| open.port).collect()
    }

    #[test]
    fn localhost_maps_to_both_loopback_addresses() {
        assert_eq!(
            parse_target("localhost").unwrap(),
            Some(vec![
                IpAddr::from([127, 0, 0, 1]),
                IpAddr::from([0, 0, 0, 0, 0, 0, 0, 1])
            ])
        );
    }

    #[test]
    fn accepts_remote_ips_and_domains() {
        assert_eq!(
            parse_target("192.0.2.1").unwrap(),
            Some(vec![IpAddr::from([192, 0, 2, 1])])
        );
        assert!(parse_target("[2001:db8::1]").unwrap().is_some());
        assert_eq!(parse_target("example.com").unwrap(), None);
        assert_eq!(parse_target(" my-server.local. ").unwrap(), None);
    }

    #[test]
    fn rejects_invalid_and_non_host_targets() {
        assert!(parse_target("").is_err());
        assert!(parse_target("bad host!").is_err());
        assert!(parse_target("-bad.example").is_err());
        assert!(parse_target("0.0.0.0").is_err());
        assert!(parse_target("255.255.255.255").is_err());
        assert!(parse_target("224.0.0.1").is_err());
    }

    #[test]
    fn accepts_any_valid_range_and_rejects_invalid_ones() {
        assert!(validate_range(1, 65535).is_ok());
        assert!(validate_range(1, 1001).is_ok());
        assert!(validate_range(5, 5).is_ok());
        assert!(validate_range(0, 10).is_err());
        assert!(validate_range(10, 0).is_err());
        assert!(validate_range(20, 10).is_err());
    }

    #[test]
    fn reports_a_listening_local_port() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();

        let result = scan("localhost", port, port);
        assert_eq!(open_port_numbers(&result), [port]);
        assert!(!result.cancelled);
    }

    #[test]
    fn scans_a_range_larger_than_256_ports_and_streams_progress() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let start = port.saturating_sub(700).max(1);
        let end = port.saturating_add(300);
        let total = u32::from(end - start) + 1;
        assert!(total > 256);

        let mut events: Vec<ScanProgress> = Vec::new();
        let result = run_scan("127.0.0.1", start, end, &AtomicBool::new(false), |progress| events.push(progress)).unwrap();

        assert_eq!(result.scanned, total);
        assert!(!result.cancelled);
        assert!(open_port_numbers(&result).contains(&port));
        let last = events.last().expect("progress is reported at least once");
        assert_eq!((last.scanned, last.total), (total, total));
        assert!(events.windows(2).all(|pair| pair[0].scanned <= pair[1].scanned), "progress never goes backwards");
        let streamed: Vec<u16> = events.iter().flat_map(|event| event.new_open.clone()).collect();
        assert!(streamed.contains(&port), "open ports are streamed as they are found");
    }

    #[test]
    fn a_cancelled_scan_stops_early_and_says_so() {
        let cancelled = AtomicBool::new(true);
        let result = run_scan("127.0.0.1", 1, 65535, &cancelled, |_| {}).unwrap();
        assert!(result.cancelled);
        assert!(result.scanned < 65535);
    }

    /// Needs internet access: `cargo test port_scan -- --ignored`.
    #[test]
    #[ignore]
    fn resolves_and_scans_a_public_domain() {
        let result = scan("example.com", 443, 443);
        assert!(!result.address.is_empty());
        assert_eq!(result.open_ports[0].port, 443);
        assert_eq!(result.open_ports[0].service, Some("HTTPS"));
        assert!(!result.is_local);
    }

    #[test]
    fn closed_port_is_not_reported() {
        let port = {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            listener.local_addr().unwrap().port()
        };

        assert!(scan("127.0.0.1", port, port).open_ports.is_empty());
    }
}
