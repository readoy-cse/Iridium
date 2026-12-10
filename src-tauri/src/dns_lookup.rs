//! DNS lookups against a chosen resolver (like `dig @1.1.1.1 example.com MX`).
//!
//! A small DNS client over UDP with TCP fallback, so record types such as MX,
//! TXT, NS, SOA and CAA work the same on every operating system.

use serde::Serialize;
use std::{
    io::{Read, Write},
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpStream, UdpSocket},
    sync::atomic::{AtomicU16, Ordering},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const TIMEOUT: Duration = Duration::from_secs(3);
const ALL_TYPES: [&str; 8] = ["A", "AAAA", "CNAME", "MX", "NS", "TXT", "SOA", "CAA"];

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DnsRecord {
    pub name: String,
    pub record_type: String,
    pub ttl: u32,
    pub data: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DnsResult {
    /// The name that was queried (the reverse name when an IP address was given).
    query: String,
    resolver: String,
    records: Vec<DnsRecord>,
    /// Per-type problems such as NXDOMAIN, SERVFAIL or a timeout.
    errors: Vec<String>,
    duration_ms: u64,
}

fn type_code(name: &str) -> Option<u16> {
    Some(match name {
        "A" => 1,
        "NS" => 2,
        "CNAME" => 5,
        "SOA" => 6,
        "PTR" => 12,
        "MX" => 15,
        "TXT" => 16,
        "AAAA" => 28,
        "SRV" => 33,
        "CAA" => 257,
        _ => return None,
    })
}

fn type_name(code: u16) -> String {
    match code {
        1 => "A",
        2 => "NS",
        5 => "CNAME",
        6 => "SOA",
        12 => "PTR",
        15 => "MX",
        16 => "TXT",
        28 => "AAAA",
        33 => "SRV",
        257 => "CAA",
        other => return format!("TYPE{other}"),
    }
    .to_string()
}

fn valid_dns_name(name: &str) -> bool {
    let name = name.strip_suffix('.').unwrap_or(name);
    !name.is_empty()
        && name.len() <= 253
        && name.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        })
}

/// `1.2.3.4` -> `4.3.2.1.in-addr.arpa`, IPv6 -> nibble-reversed `ip6.arpa`.
fn reverse_name(address: &IpAddr) -> String {
    match address {
        IpAddr::V4(v4) => {
            let [a, b, c, d] = v4.octets();
            format!("{d}.{c}.{b}.{a}.in-addr.arpa")
        }
        IpAddr::V6(v6) => {
            let mut nibbles: Vec<String> = v6
                .octets()
                .iter()
                .flat_map(|byte| [byte >> 4, byte & 0x0f])
                .map(|nibble| format!("{nibble:x}"))
                .collect();
            nibbles.reverse();
            format!("{}.ip6.arpa", nibbles.join("."))
        }
    }
}

fn next_id() -> u16 {
    static COUNTER: AtomicU16 = AtomicU16::new(0);
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.subsec_nanos());
    (nanos as u16) ^ COUNTER.fetch_add(0x9e37, Ordering::Relaxed)
}

fn build_query(id: u16, name: &str, qtype: u16) -> Result<Vec<u8>, String> {
    if !valid_dns_name(name) {
        return Err(format!("\"{name}\" is not a valid domain name."));
    }
    let mut packet = Vec::with_capacity(32 + name.len());
    packet.extend(id.to_be_bytes());
    packet.extend([0x01, 0x00]); // recursion desired
    packet.extend([0, 1, 0, 0, 0, 0, 0, 0]); // one question
    for label in name.trim_end_matches('.').split('.') {
        packet.push(label.len() as u8);
        packet.extend(label.bytes());
    }
    packet.push(0);
    packet.extend(qtype.to_be_bytes());
    packet.extend([0, 1]); // class IN
    Ok(packet)
}

fn read_name(msg: &[u8], start: usize) -> Result<(String, usize), String> {
    let mut labels: Vec<String> = Vec::new();
    let mut pos = start;
    let mut end = None;
    let mut jumps = 0;
    loop {
        let len = *msg.get(pos).ok_or("truncated DNS name")? as usize;
        if len == 0 {
            pos += 1;
            break;
        }
        if len & 0xC0 == 0xC0 {
            let low = *msg.get(pos + 1).ok_or("truncated DNS pointer")? as usize;
            end.get_or_insert(pos + 2);
            pos = ((len & 0x3F) << 8) | low;
            jumps += 1;
            if jumps > 64 {
                return Err("DNS name compression loop".to_string());
            }
            continue;
        }
        if len & 0xC0 != 0 {
            return Err("unsupported DNS label type".to_string());
        }
        let label = msg.get(pos + 1..pos + 1 + len).ok_or("truncated DNS label")?;
        labels.push(String::from_utf8_lossy(label).into_owned());
        pos += 1 + len;
    }
    let name = if labels.is_empty() { ".".to_string() } else { labels.join(".") };
    Ok((name, end.unwrap_or(pos)))
}

fn be16(msg: &[u8], at: usize) -> Result<u16, String> {
    let bytes = msg.get(at..at + 2).ok_or("truncated DNS record")?;
    Ok(u16::from_be_bytes([bytes[0], bytes[1]]))
}

fn be32(msg: &[u8], at: usize) -> Result<u32, String> {
    let bytes = msg.get(at..at + 4).ok_or("truncated DNS record")?;
    Ok(u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
}

fn decode_rdata(msg: &[u8], start: usize, len: usize, rtype: u16) -> Result<String, String> {
    let data = msg.get(start..start + len).ok_or("truncated DNS record")?;
    Ok(match rtype {
        1 if len == 4 => Ipv4Addr::new(data[0], data[1], data[2], data[3]).to_string(),
        28 if len == 16 => {
            let mut octets = [0u8; 16];
            octets.copy_from_slice(data);
            Ipv6Addr::from(octets).to_string()
        }
        2 | 5 | 12 => read_name(msg, start)?.0,
        15 => format!("{} {}", be16(msg, start)?, read_name(msg, start + 2)?.0),
        16 => {
            let mut text = String::new();
            let mut index = 0;
            while index < data.len() {
                let part = data.get(index + 1..index + 1 + data[index] as usize).ok_or("truncated TXT record")?;
                text.push_str(&String::from_utf8_lossy(part));
                index += 1 + data[index] as usize;
            }
            format!("\"{text}\"")
        }
        6 => {
            let (primary, after_primary) = read_name(msg, start)?;
            let (admin, numbers) = read_name(msg, after_primary)?;
            format!(
                "{primary} {admin} serial={} refresh={} retry={} expire={} minimum={}",
                be32(msg, numbers)?,
                be32(msg, numbers + 4)?,
                be32(msg, numbers + 8)?,
                be32(msg, numbers + 12)?,
                be32(msg, numbers + 16)?
            )
        }
        33 => format!(
            "{} {} {} {}",
            be16(msg, start)?,
            be16(msg, start + 2)?,
            be16(msg, start + 4)?,
            read_name(msg, start + 6)?.0
        ),
        257 if len >= 2 => {
            let tag_len = data[1] as usize;
            let tag = data.get(2..2 + tag_len).ok_or("truncated CAA record")?;
            let value = &data[2 + tag_len..];
            format!("{} {} \"{}\"", data[0], String::from_utf8_lossy(tag), String::from_utf8_lossy(value))
        }
        _ => format!("(type {rtype}, {len} bytes)"),
    })
}

struct Response {
    rcode: u8,
    truncated: bool,
    answers: Vec<DnsRecord>,
}

fn parse_response(msg: &[u8], expected_id: u16) -> Result<Response, String> {
    if msg.len() < 12 {
        return Err("DNS response is too short".to_string());
    }
    if be16(msg, 0)? != expected_id {
        return Err("DNS response does not match the query".to_string());
    }
    let flags = be16(msg, 2)?;
    let questions = be16(msg, 4)?;
    let answers_count = be16(msg, 6)?;

    let mut pos = 12;
    for _ in 0..questions {
        pos = read_name(msg, pos)?.1 + 4;
    }
    let mut answers = Vec::new();
    for _ in 0..answers_count {
        let (name, after_name) = read_name(msg, pos)?;
        let rtype = be16(msg, after_name)?;
        let ttl = be32(msg, after_name + 4)?;
        let rdlen = be16(msg, after_name + 8)? as usize;
        let rdata_start = after_name + 10;
        answers.push(DnsRecord {
            name,
            record_type: type_name(rtype),
            ttl,
            data: decode_rdata(msg, rdata_start, rdlen, rtype)?,
        });
        pos = rdata_start + rdlen;
    }
    Ok(Response { rcode: (flags & 0x000F) as u8, truncated: flags & 0x0200 != 0, answers })
}

fn exchange_udp(resolver: IpAddr, query: &[u8]) -> Result<Vec<u8>, String> {
    let bind = if resolver.is_ipv4() { "0.0.0.0:0" } else { "[::]:0" };
    let socket = UdpSocket::bind(bind).map_err(|e| format!("Could not open a UDP socket: {e}"))?;
    socket.set_read_timeout(Some(TIMEOUT)).map_err(|e| e.to_string())?;
    socket.connect(SocketAddr::new(resolver, 53)).map_err(|e| format!("Could not reach {resolver}: {e}"))?;
    socket.send(query).map_err(|e| format!("Could not send the query to {resolver}: {e}"))?;
    let mut buffer = [0u8; 4096];
    let received = socket.recv(&mut buffer).map_err(|_| format!("No answer from {resolver} (timed out)"))?;
    Ok(buffer[..received].to_vec())
}

fn exchange_tcp(resolver: IpAddr, query: &[u8]) -> Result<Vec<u8>, String> {
    let mut stream = TcpStream::connect_timeout(&SocketAddr::new(resolver, 53), TIMEOUT)
        .map_err(|e| format!("Could not reach {resolver} over TCP: {e}"))?;
    stream.set_read_timeout(Some(TIMEOUT)).ok();
    stream.set_write_timeout(Some(TIMEOUT)).ok();
    let mut framed = (query.len() as u16).to_be_bytes().to_vec();
    framed.extend(query);
    stream.write_all(&framed).map_err(|e| e.to_string())?;
    let mut length = [0u8; 2];
    stream.read_exact(&mut length).map_err(|_| format!("No TCP answer from {resolver}"))?;
    let mut body = vec![0u8; u16::from_be_bytes(length) as usize];
    stream.read_exact(&mut body).map_err(|_| format!("Incomplete TCP answer from {resolver}"))?;
    Ok(body)
}

fn query_type(resolver: IpAddr, name: &str, type_label: &str) -> Result<Vec<DnsRecord>, String> {
    let code = type_code(type_label).ok_or_else(|| format!("Unsupported record type {type_label}."))?;
    let id = next_id();
    let query = build_query(id, name, code)?;
    let mut response = parse_response(&exchange_udp(resolver, &query)?, id)?;
    if response.truncated {
        response = parse_response(&exchange_tcp(resolver, &query)?, id)?;
    }
    match response.rcode {
        0 => Ok(response.answers),
        2 => Err(format!("{resolver} failed to resolve {name} (SERVFAIL)")),
        3 => Err(format!("{name} does not exist (NXDOMAIN)")),
        5 => Err(format!("{resolver} refused the query (REFUSED)")),
        other => Err(format!("{resolver} answered with error code {other}")),
    }
}

fn expand_types(types: &[String]) -> Result<Vec<String>, String> {
    let mut list: Vec<String> = Vec::new();
    for item in types {
        let upper = item.trim().to_ascii_uppercase();
        let expanded: Vec<String> = if upper == "ALL" {
            ALL_TYPES.iter().map(|t| (*t).to_string()).collect()
        } else if type_code(&upper).is_some() {
            vec![upper]
        } else {
            return Err(format!("Unsupported record type {item}."));
        };
        for label in expanded {
            if !list.contains(&label) {
                list.push(label);
            }
        }
    }
    if list.is_empty() {
        return Err("Choose at least one record type.".to_string());
    }
    Ok(list)
}

pub fn run_lookup(query: &str, types: &[String], resolver: &str) -> Result<DnsResult, String> {
    let started = Instant::now();
    let resolver_ip: IpAddr = resolver
        .trim()
        .parse()
        .map_err(|_| "The resolver must be an IP address such as 1.1.1.1.".to_string())?;
    let query = query.trim();

    // An IP address means "who is this?": ask for its PTR record.
    let (name, types) = match query.parse::<IpAddr>() {
        Ok(address) => (reverse_name(&address), vec!["PTR".to_string()]),
        Err(_) => (query.to_string(), expand_types(types)?),
    };
    if !valid_dns_name(&name) {
        return Err("Enter a valid domain name or IP address.".to_string());
    }

    let outcomes: Vec<(String, Result<Vec<DnsRecord>, String>)> = thread::scope(|scope| {
        let handles: Vec<_> = types
            .iter()
            .map(|label| {
                let name = name.as_str();
                (label.clone(), scope.spawn(move || query_type(resolver_ip, name, label)))
            })
            .collect();
        handles
            .into_iter()
            .map(|(label, handle)| (label, handle.join().unwrap_or_else(|_| Err("lookup failed".to_string()))))
            .collect()
    });

    let mut records: Vec<DnsRecord> = Vec::new();
    let mut errors: Vec<String> = Vec::new();
    for (_, outcome) in outcomes {
        match outcome {
            Ok(found) => {
                for record in found {
                    if !records.contains(&record) {
                        records.push(record);
                    }
                }
            }
            Err(message) => {
                if !errors.contains(&message) {
                    errors.push(message);
                }
            }
        }
    }
    if records.is_empty() && errors.is_empty() {
        errors.push("No records of the requested type.".to_string());
    }
    Ok(DnsResult {
        query: name,
        resolver: resolver_ip.to_string(),
        records,
        errors,
        duration_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
    })
}

#[tauri::command]
pub async fn dns_lookup(query: String, types: Vec<String>, resolver: String) -> Result<DnsResult, String> {
    tauri::async_runtime::spawn_blocking(move || run_lookup(&query, &types, &resolver))
        .await
        .map_err(|_| "DNS lookup worker failed.".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Header + question for `example.com A` followed by the given answers.
    fn response_with(id: u16, flags: u16, answers: &[Vec<u8>]) -> Vec<u8> {
        let mut msg = Vec::new();
        msg.extend(id.to_be_bytes());
        msg.extend(flags.to_be_bytes());
        msg.extend([0, 1]);
        msg.extend((answers.len() as u16).to_be_bytes());
        msg.extend([0, 0, 0, 0]);
        msg.extend([7]);
        msg.extend(b"example");
        msg.extend([3]);
        msg.extend(b"com");
        msg.extend([0, 0, 1, 0, 1]);
        for answer in answers {
            msg.extend(answer);
        }
        msg
    }

    /// An answer whose owner name is a pointer to the question name at offset 12.
    fn answer(rtype: u16, ttl: u32, rdata: &[u8]) -> Vec<u8> {
        let mut record = vec![0xC0, 12];
        record.extend(rtype.to_be_bytes());
        record.extend([0, 1]);
        record.extend(ttl.to_be_bytes());
        record.extend((rdata.len() as u16).to_be_bytes());
        record.extend(rdata);
        record
    }

    #[test]
    fn builds_a_query_packet() {
        let packet = build_query(0xABCD, "example.com", 28).unwrap();
        assert_eq!(&packet[..4], [0xAB, 0xCD, 0x01, 0x00]);
        assert_eq!(&packet[12..], [7, b'e', b'x', b'a', b'm', b'p', b'l', b'e', 3, b'c', b'o', b'm', 0, 0, 28, 0, 1]);
    }

    #[test]
    fn rejects_bad_names() {
        for name in ["", "bad name", "-bad.example", "a..b", "exa$mple.com"] {
            assert!(build_query(1, name, 1).is_err(), "{name}");
        }
        assert!(build_query(1, "_dmarc.example.com", 16).is_ok());
        assert!(build_query(1, "example.com.", 1).is_ok());
    }

    #[test]
    fn parses_a_and_aaaa_records_with_compressed_names() {
        let mut v6 = [0u8; 16];
        v6[0] = 0x26;
        v6[1] = 0x06;
        v6[15] = 0x01;
        let msg = response_with(7, 0x8180, &[answer(1, 300, &[93, 184, 216, 34]), answer(28, 60, &v6)]);
        let parsed = parse_response(&msg, 7).unwrap();
        assert_eq!(parsed.rcode, 0);
        assert_eq!(parsed.answers[0], DnsRecord { name: "example.com".into(), record_type: "A".into(), ttl: 300, data: "93.184.216.34".into() });
        assert_eq!(parsed.answers[1].data, "2606::1");
    }

    #[test]
    fn parses_mx_txt_cname_and_caa_records() {
        let mut mx = vec![0, 10, 4];
        mx.extend(b"mail");
        mx.extend([0xC0, 12]);
        let txt = [&[5u8][..], b"v=spf", &[3u8][..], b"1 a"].concat();
        let mut cname = vec![3];
        cname.extend(b"www");
        cname.extend([0xC0, 12]);
        let caa = [&[0u8, 5][..], b"issue", b"letsencrypt.org"].concat();
        let msg = response_with(9, 0x8180, &[answer(15, 1, &mx), answer(16, 2, &txt), answer(5, 3, &cname), answer(257, 4, &caa)]);
        let parsed = parse_response(&msg, 9).unwrap();
        let data: Vec<&str> = parsed.answers.iter().map(|r| r.data.as_str()).collect();
        assert_eq!(data, ["10 mail.example.com", "\"v=spf1 a\"", "www.example.com", "0 issue \"letsencrypt.org\""]);
    }

    #[test]
    fn parses_soa_and_srv() {
        let mut soa = vec![3];
        soa.extend(b"ns1");
        soa.extend([0xC0, 12, 5]);
        soa.extend(b"admin");
        soa.extend([0xC0, 12]);
        for number in [2024u32, 7200, 3600, 1209600, 300] {
            soa.extend(number.to_be_bytes());
        }
        let mut srv = vec![0, 1, 0, 2, 0x1F, 0x90, 3];
        srv.extend(b"sip");
        srv.extend([0xC0, 12]);
        let msg = response_with(3, 0x8180, &[answer(6, 1, &soa), answer(33, 1, &srv)]);
        let parsed = parse_response(&msg, 3).unwrap();
        assert_eq!(parsed.answers[0].data, "ns1.example.com admin.example.com serial=2024 refresh=7200 retry=3600 expire=1209600 minimum=300");
        assert_eq!(parsed.answers[1].data, "1 2 8080 sip.example.com");
    }

    #[test]
    fn reports_error_codes_truncation_and_bad_packets() {
        assert_eq!(parse_response(&response_with(1, 0x8183, &[]), 1).unwrap().rcode, 3);
        assert!(parse_response(&response_with(1, 0x8380, &[]), 1).unwrap().truncated);
        assert!(parse_response(&response_with(1, 0x8180, &[]), 2).is_err(), "id mismatch");
        assert!(parse_response(&[0; 5], 0).is_err());
        let looping = [0xC0, 0x00];
        assert!(read_name(&looping, 0).is_err(), "compression loop is rejected");
    }

    #[test]
    fn builds_reverse_names() {
        assert_eq!(reverse_name(&"1.2.3.4".parse().unwrap()), "4.3.2.1.in-addr.arpa");
        let v6 = reverse_name(&"2001:db8::1".parse().unwrap());
        assert!(v6.starts_with("1.0.0.0.") && v6.ends_with(".8.b.d.0.1.0.0.2.ip6.arpa"), "{v6}");
    }

    #[test]
    fn expands_record_types() {
        let all = expand_types(&["all".to_string()]).unwrap();
        assert_eq!(all.len(), ALL_TYPES.len());
        assert_eq!(expand_types(&["mx".into(), "MX".into(), "txt".into()]).unwrap(), ["MX", "TXT"]);
        assert!(expand_types(&["BOGUS".into()]).is_err());
        assert!(expand_types(&[]).is_err());
    }

    #[test]
    fn rejects_a_bad_resolver() {
        assert!(run_lookup("example.com", &["A".to_string()], "not-an-ip").is_err());
    }

    /// Needs internet access: `cargo test dns_lookup -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn resolves_real_records() {
        let result = run_lookup("example.com", &["A".to_string(), "MX".to_string(), "TXT".to_string(), "NS".to_string()], "1.1.1.1").unwrap();
        for record in &result.records {
            println!("{} {} {} {}", record.name, record.record_type, record.ttl, record.data);
        }
        assert!(result.records.iter().any(|r| r.record_type == "A"));
        assert!(result.records.iter().any(|r| r.record_type == "NS"));

        let reverse = run_lookup("1.1.1.1", &[], "8.8.8.8").unwrap();
        println!("{:?}", reverse.records);
        assert!(reverse.records.iter().any(|r| r.data.contains("one.one.one.one")));

        let missing = run_lookup("this-name-does-not-exist-iridium.example", &["A".to_string()], "1.1.1.1").unwrap();
        assert!(missing.errors.iter().any(|e| e.contains("NXDOMAIN")));
    }
}
