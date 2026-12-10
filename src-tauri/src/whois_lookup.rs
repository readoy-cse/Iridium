//! WHOIS lookups (RFC 3912): plain text over TCP port 43. The IANA server is
//! asked first and its referrals are followed to the registry and registrar.

use serde::Serialize;
use std::{
    io::{Read, Write},
    net::{TcpStream, ToSocketAddrs},
    time::{Duration, Instant},
};

const START_SERVER: &str = "whois.iana.org";
const CONNECT_TIMEOUT: Duration = Duration::from_secs(6);
const READ_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_RESPONSE_BYTES: u64 = 256 * 1024;
const MAX_REFERRALS: usize = 3;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WhoisResult {
    query: String,
    /// The server that produced `text` (the last one in the chain).
    server: String,
    /// Every server asked, in order.
    chain: Vec<String>,
    text: String,
    duration_ms: u64,
}

/// Domain names or IP addresses only: no spaces, no option-like input.
fn valid_query(query: &str) -> bool {
    !query.is_empty()
        && query.len() <= 253
        && !query.starts_with('-')
        && query.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':' | '_'))
}

fn valid_server(server: &str) -> bool {
    valid_query(server) && server.contains('.') && !server.starts_with('.')
}

fn ask(server: &str, query: &str) -> Result<String, String> {
    let address = (server, 43)
        .to_socket_addrs()
        .map_err(|_| format!("Could not resolve the WHOIS server {server}."))?
        .next()
        .ok_or_else(|| format!("Could not resolve the WHOIS server {server}."))?;
    let mut stream = TcpStream::connect_timeout(&address, CONNECT_TIMEOUT)
        .map_err(|error| format!("Could not connect to {server}: {error}"))?;
    stream.set_read_timeout(Some(READ_TIMEOUT)).ok();
    stream.set_write_timeout(Some(READ_TIMEOUT)).ok();
    stream
        .write_all(format!("{query}\r\n").as_bytes())
        .map_err(|error| format!("Could not send the query to {server}: {error}"))?;

    let mut bytes = Vec::new();
    // A timeout after some data still counts as a (possibly cut-off) answer.
    let _ = stream.take(MAX_RESPONSE_BYTES).read_to_end(&mut bytes);
    if bytes.is_empty() {
        return Err(format!("{server} returned no data."));
    }
    Ok(String::from_utf8_lossy(&bytes).replace('\r', ""))
}

/// Finds the server to ask next: IANA's `refer:`/`whois:` lines, a registry's
/// `Registrar WHOIS Server:`, or an RIR's `ReferralServer: whois://host`.
fn referral(text: &str, current: &str) -> Option<String> {
    for line in text.lines() {
        let Some((key, value)) = line.split_once(':') else { continue };
        let key = key.trim().to_ascii_lowercase();
        if !matches!(key.as_str(), "refer" | "whois" | "registrar whois server" | "referralserver") {
            continue;
        }
        let host = value
            .trim()
            .trim_start_matches("whois://")
            .trim_start_matches("rwhois://")
            .split(['/', ':', ' '])
            .next()
            .unwrap_or("")
            .to_ascii_lowercase();
        if valid_server(&host) && host != current {
            return Some(host);
        }
    }
    None
}

pub fn run_whois(query: &str) -> Result<WhoisResult, String> {
    let started = Instant::now();
    let query = query.trim().trim_end_matches('.').to_string();
    if !valid_query(&query) {
        return Err("Enter a valid domain name or IP address.".to_string());
    }

    let mut chain = vec![START_SERVER.to_string()];
    let mut text = ask(START_SERVER, &query)?;
    let mut server = START_SERVER.to_string();
    for _ in 0..MAX_REFERRALS {
        let Some(next) = referral(&text, &server) else { break };
        if chain.contains(&next) {
            break;
        }
        match ask(&next, &query) {
            Ok(answer) => {
                chain.push(next.clone());
                text = answer;
                server = next;
            }
            // Keep the previous answer when a registrar server is down or refuses us.
            Err(_) => break,
        }
    }
    Ok(WhoisResult {
        query,
        server,
        chain,
        text: text.trim().to_string(),
        duration_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
    })
}

#[tauri::command]
pub async fn whois_lookup(query: String) -> Result<WhoisResult, String> {
    tauri::async_runtime::spawn_blocking(move || run_whois(&query))
        .await
        .map_err(|_| "WHOIS worker failed.".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_queries() {
        for ok in ["example.com", "93.184.216.34", "2001:db8::1", "my-site.co.uk"] {
            assert!(valid_query(ok), "{ok}");
        }
        for bad in ["", "-h evil.example", "exa mple.com", "a;b.com", "a/b.com", "x\r\ny.com"] {
            assert!(!valid_query(bad), "{bad:?}");
        }
    }

    #[test]
    fn finds_referrals() {
        assert_eq!(referral("domain: COM\nrefer:        whois.verisign-grs.com\n", START_SERVER), Some("whois.verisign-grs.com".into()));
        assert_eq!(referral("whois:        whois.nic.io\n", START_SERVER), Some("whois.nic.io".into()));
        assert_eq!(referral("Registrar WHOIS Server: whois.markmonitor.com\n", "whois.verisign-grs.com"), Some("whois.markmonitor.com".into()));
        assert_eq!(referral("ReferralServer: whois://whois.ripe.net:43\n", "whois.arin.net"), Some("whois.ripe.net".into()));
    }

    #[test]
    fn ignores_missing_self_and_unsafe_referrals() {
        assert_eq!(referral("Domain Name: EXAMPLE.COM\n", START_SERVER), None);
        assert_eq!(referral("refer: whois.iana.org\n", START_SERVER), None, "no loop to itself");
        assert_eq!(referral("refer: not a host\n", START_SERVER), None);
        assert_eq!(referral("Registrar WHOIS Server:\n", START_SERVER), None);
        assert_eq!(referral("refer: -oops.example\n", START_SERVER), None);
    }

    #[test]
    fn rejects_bad_input_before_connecting() {
        assert!(run_whois("bad host").is_err());
        assert!(run_whois("").is_err());
    }

    /// Needs internet access: `cargo test whois_lookup -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn looks_up_a_real_domain_and_ip() {
        let domain = run_whois("github.com").unwrap();
        println!("chain {:?}\n{}", domain.chain, &domain.text[..domain.text.len().min(600)]);
        assert!(domain.text.to_lowercase().contains("github.com"));
        assert!(domain.chain.len() >= 2);

        let ip = run_whois("1.1.1.1").unwrap();
        println!("chain {:?}", ip.chain);
        assert!(ip.text.to_lowercase().contains("cloudflare") || ip.text.to_lowercase().contains("apnic"));
    }
}
