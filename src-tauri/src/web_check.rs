//! HTTP(S) checks and TLS certificate inspection.
//!
//! `http_check` is a small HTTP/1.1 client that reports status, headers, the
//! redirect chain and where the time went (DNS, connect, TLS, wait, download).
//! `tls_check` completes a handshake and describes the certificate chain. If a
//! certificate cannot be verified, the chain is still fetched (without trust)
//! so the user can see exactly what is wrong.

use rustls::{
    ClientConfig, ClientConnection, DigitallySignedStruct, ProtocolVersion, RootCertStore, SignatureScheme, StreamOwned,
    client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier},
    crypto::{CryptoProvider, verify_tls12_signature, verify_tls13_signature},
    pki_types::{CertificateDer, ServerName, UnixTime},
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    io::{self, Read, Write},
    net::{IpAddr, SocketAddr, TcpStream, ToSocketAddrs},
    sync::Arc,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use x509_parser::{extensions::GeneralName, public_key::PublicKey};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(8);
const IO_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_REDIRECTS: usize = 10;
const MAX_HEADER_BYTES: usize = 64 * 1024;
const MAX_BODY_BYTES: u64 = 2 * 1024 * 1024;

fn ms(duration: Duration) -> f64 {
    duration.as_secs_f64() * 1000.0
}

// ------------------------------------------------------------------ TLS

#[derive(Debug)]
struct AcceptAnyCert(Arc<CryptoProvider>);

impl ServerCertVerifier for AcceptAnyCert {
    fn verify_server_cert(
        &self,
        _end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(&self, message: &[u8], cert: &CertificateDer<'_>, dss: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls12_signature(message, cert, dss, &self.0.signature_verification_algorithms)
    }

    fn verify_tls13_signature(&self, message: &[u8], cert: &CertificateDer<'_>, dss: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls13_signature(message, cert, dss, &self.0.signature_verification_algorithms)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}

#[allow(deprecated)]
fn client_config(insecure: bool) -> Arc<ClientConfig> {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let builder = ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()
        .expect("the ring provider supports the default TLS versions");
    let config = if insecure {
        builder
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(AcceptAnyCert(provider)))
            .with_no_client_auth()
    } else {
        let mut roots = RootCertStore::empty();
        roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        builder.with_root_certificates(roots).with_no_client_auth()
    };
    Arc::new(config)
}

struct TlsFailure {
    message: String,
    /// The certificate was rejected (as opposed to a network or protocol error).
    trust_problem: bool,
}

fn describe_tls_error(error: &io::Error) -> TlsFailure {
    use rustls::CertificateError as Cert;
    match error.get_ref().and_then(|inner| inner.downcast_ref::<rustls::Error>()) {
        Some(rustls::Error::InvalidCertificate(reason)) => {
            let message = match reason {
                Cert::Expired | Cert::ExpiredContext { .. } => "the certificate has expired".to_string(),
                Cert::NotValidYet | Cert::NotValidYetContext { .. } => "the certificate is not valid yet".to_string(),
                Cert::UnknownIssuer => "the certificate is not trusted (unknown issuer or self-signed)".to_string(),
                Cert::NotValidForName | Cert::NotValidForNameContext { .. } => "the certificate is not valid for this host name".to_string(),
                other => format!("certificate problem: {other:?}"),
            };
            TlsFailure { message, trust_problem: true }
        }
        Some(other) => TlsFailure { message: other.to_string(), trust_problem: false },
        None => TlsFailure { message: error.to_string(), trust_problem: false },
    }
}

type TlsStream = StreamOwned<ClientConnection, TcpStream>;

fn tls_handshake(mut tcp: TcpStream, host: &str, insecure: bool) -> Result<TlsStream, TlsFailure> {
    let fail = |message: String| TlsFailure { message, trust_problem: false };
    let server_name = ServerName::try_from(host.to_string()).map_err(|_| fail(format!("\"{host}\" is not a valid TLS server name.")))?;
    let mut connection = ClientConnection::new(client_config(insecure), server_name).map_err(|error| fail(error.to_string()))?;
    while connection.is_handshaking() {
        connection.complete_io(&mut tcp).map_err(|error| describe_tls_error(&error))?;
    }
    Ok(StreamOwned::new(connection, tcp))
}

fn protocol_label(connection: &ClientConnection) -> String {
    match connection.protocol_version() {
        Some(ProtocolVersion::TLSv1_3) => "TLS 1.3".to_string(),
        Some(ProtocolVersion::TLSv1_2) => "TLS 1.2".to_string(),
        Some(other) => format!("{other:?}"),
        None => "unknown".to_string(),
    }
}

fn cipher_label(connection: &ClientConnection) -> String {
    connection
        .negotiated_cipher_suite()
        .map_or_else(|| "unknown".to_string(), |suite| format!("{:?}", suite.suite()))
}

// ------------------------------------------------------------ networking

fn is_valid_host(host: &str) -> bool {
    if host.parse::<IpAddr>().is_ok() {
        return true;
    }
    let name = host.strip_suffix('.').unwrap_or(host);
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

/// Resolves `host`, preferring IPv4. Returns the address and the time it took.
fn resolve(host: &str, port: u16) -> Result<(SocketAddr, Duration), String> {
    let started = Instant::now();
    let mut addresses: Vec<SocketAddr> = (host, port)
        .to_socket_addrs()
        .map_err(|_| format!("Could not resolve \"{host}\"."))?
        .collect();
    addresses.sort_by_key(|address| address.is_ipv6());
    let address = addresses.into_iter().next().ok_or_else(|| format!("Could not resolve \"{host}\"."))?;
    Ok((address, started.elapsed()))
}

fn connect(address: SocketAddr) -> Result<TcpStream, String> {
    let stream = TcpStream::connect_timeout(&address, CONNECT_TIMEOUT).map_err(|error| match error.kind() {
        io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock => format!("Connecting to {address} timed out."),
        io::ErrorKind::ConnectionRefused => format!("{address} refused the connection."),
        _ => format!("Could not connect to {address}: {error}"),
    })?;
    stream.set_read_timeout(Some(IO_TIMEOUT)).ok();
    stream.set_write_timeout(Some(IO_TIMEOUT)).ok();
    stream.set_nodelay(true).ok();
    Ok(stream)
}

// ----------------------------------------------------------- certificates

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CertInfo {
    subject: String,
    common_name: Option<String>,
    issuer: String,
    not_before: String,
    not_after: String,
    /// Whole days until expiry; negative once expired.
    days_left: i64,
    sans: Vec<String>,
    serial: String,
    signature_algorithm: String,
    public_key: String,
    fingerprint_sha256: String,
    is_ca: bool,
    self_signed: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TlsResult {
    host: String,
    port: u16,
    address: String,
    protocol: String,
    cipher: String,
    /// True when the chain verified against the public root certificates.
    trusted: bool,
    trust_error: Option<String>,
    hostname_matches: bool,
    certificates: Vec<CertInfo>,
    duration_ms: u64,
}

fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let day_of_era = z.rem_euclid(146_097);
    let year_of_era = (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_part = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_part + 2) / 5 + 1;
    let month = if month_part < 10 { month_part + 3 } else { month_part - 9 };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    (year, month as u32, day as u32)
}

fn format_utc(timestamp: i64) -> String {
    let (year, month, day) = civil_from_days(timestamp.div_euclid(86_400));
    let seconds = timestamp.rem_euclid(86_400);
    format!("{year:04}-{month:02}-{day:02} {:02}:{:02}:{:02} UTC", seconds / 3600, seconds % 3600 / 60, seconds % 60)
}

fn name_matches(host: &str, pattern: &str) -> bool {
    let host = host.to_ascii_lowercase();
    let pattern = pattern.to_ascii_lowercase();
    match pattern.strip_prefix("*.") {
        Some(rest) => host.split_once('.').is_some_and(|(_, tail)| tail == rest),
        None => host == pattern,
    }
}

fn oid_name(oid: &str) -> String {
    match oid {
        "1.2.840.113549.1.1.1" => "RSA",
        "1.2.840.113549.1.1.5" => "SHA-1 with RSA",
        "1.2.840.113549.1.1.11" => "SHA-256 with RSA",
        "1.2.840.113549.1.1.12" => "SHA-384 with RSA",
        "1.2.840.113549.1.1.13" => "SHA-512 with RSA",
        "1.2.840.113549.1.1.10" => "RSA-PSS",
        "1.2.840.10045.2.1" => "EC",
        "1.2.840.10045.4.3.2" => "ECDSA with SHA-256",
        "1.2.840.10045.4.3.3" => "ECDSA with SHA-384",
        "1.2.840.10045.4.3.4" => "ECDSA with SHA-512",
        "1.3.101.112" => "Ed25519",
        other => return other.to_string(),
    }
    .to_string()
}

fn describe_cert(der: &[u8], now: i64) -> Result<CertInfo, String> {
    let (_, cert) = x509_parser::parse_x509_certificate(der).map_err(|error| format!("Could not read a certificate: {error}"))?;
    let not_before = cert.validity().not_before.timestamp();
    let not_after = cert.validity().not_after.timestamp();

    let mut sans = Vec::new();
    if let Ok(Some(extension)) = cert.subject_alternative_name() {
        for name in &extension.value.general_names {
            match name {
                GeneralName::DNSName(dns) => sans.push((*dns).to_string()),
                GeneralName::IPAddress(bytes) => match bytes.len() {
                    4 => sans.push(IpAddr::from([bytes[0], bytes[1], bytes[2], bytes[3]]).to_string()),
                    16 => {
                        let mut octets = [0u8; 16];
                        octets.copy_from_slice(bytes);
                        sans.push(IpAddr::from(octets).to_string());
                    }
                    _ => {}
                },
                _ => {}
            }
        }
    }

    let public_key = match cert.public_key().parsed() {
        Ok(PublicKey::RSA(rsa)) => format!("RSA {} bit", rsa.key_size()),
        Ok(PublicKey::EC(point)) => format!("EC {} bit", point.key_size()),
        _ => oid_name(&cert.public_key().algorithm.algorithm.to_id_string()),
    };
    let fingerprint = Sha256::digest(der)
        .iter()
        .map(|byte| format!("{byte:02X}"))
        .collect::<Vec<_>>()
        .join(":");

    Ok(CertInfo {
        subject: cert.subject().to_string(),
        common_name: cert.subject().iter_common_name().next().and_then(|name| name.as_str().ok()).map(str::to_string),
        issuer: cert.issuer().to_string(),
        not_before: format_utc(not_before),
        not_after: format_utc(not_after),
        days_left: (not_after - now).div_euclid(86_400),
        sans,
        serial: cert.raw_serial_as_string(),
        signature_algorithm: oid_name(&cert.signature_algorithm.algorithm.to_id_string()),
        public_key,
        fingerprint_sha256: fingerprint,
        is_ca: cert.is_ca(),
        self_signed: cert.subject().as_raw() == cert.issuer().as_raw(),
    })
}

fn unix_now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |elapsed| elapsed.as_secs() as i64)
}

fn handshake_to(address: SocketAddr, host: &str, insecure: bool) -> Result<TlsStream, TlsFailure> {
    let tcp = connect(address).map_err(|message| TlsFailure { message, trust_problem: false })?;
    tls_handshake(tcp, host, insecure)
}

pub fn run_tls_check(host: &str, port: u16) -> Result<TlsResult, String> {
    let started = Instant::now();
    let host = host.trim().trim_start_matches('[').trim_end_matches(']').to_string();
    if !is_valid_host(&host) {
        return Err("Enter a valid domain name or IP address.".to_string());
    }
    if port == 0 {
        return Err("Enter a port between 1 and 65535.".to_string());
    }
    let (address, _) = resolve(&host, port)?;

    let mut trust_error = None;
    let stream = match handshake_to(address, &host, false) {
        Ok(stream) => stream,
        Err(failure) if failure.trust_problem => {
            trust_error = Some(failure.message);
            handshake_to(address, &host, true).map_err(|failure| failure.message)?
        }
        Err(failure) => return Err(format!("TLS handshake with {host}:{port} failed: {}", failure.message)),
    };

    let chain = stream.conn.peer_certificates().ok_or("The server did not send a certificate.")?;
    let now = unix_now();
    let certificates = chain.iter().map(|der| describe_cert(der.as_ref(), now)).collect::<Result<Vec<_>, _>>()?;
    let hostname_matches = certificates.first().is_some_and(|leaf| {
        let names: Vec<&String> = if leaf.sans.is_empty() { leaf.common_name.iter().collect() } else { leaf.sans.iter().collect() };
        names.iter().any(|name| name_matches(&host, name))
    });

    Ok(TlsResult {
        host,
        port,
        address: address.ip().to_string(),
        protocol: protocol_label(&stream.conn),
        cipher: cipher_label(&stream.conn),
        trusted: trust_error.is_none(),
        trust_error,
        hostname_matches,
        certificates,
        duration_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
    })
}

// ----------------------------------------------------------------- HTTP

#[derive(Debug, Clone, PartialEq)]
struct UrlParts {
    https: bool,
    host: String,
    port: u16,
    path: String,
}

fn strip_prefix_ignore_case<'a>(text: &'a str, prefix: &str) -> Option<&'a str> {
    text.get(..prefix.len()).filter(|start| start.eq_ignore_ascii_case(prefix)).map(|_| &text[prefix.len()..])
}

/// Percent-encodes bytes that must not appear raw in a request line.
fn encode_path(path: &str) -> String {
    path.bytes()
        .map(|byte| {
            if byte.is_ascii_graphic() && !matches!(byte, b'"' | b'<' | b'>' | b'\\' | b'^' | b'`' | b'{' | b'|' | b'}') {
                (byte as char).to_string()
            } else {
                format!("%{byte:02X}")
            }
        })
        .collect()
}

impl UrlParts {
    fn parse(input: &str) -> Result<Self, String> {
        let input = input.trim();
        let (https, rest) = if let Some(rest) = strip_prefix_ignore_case(input, "https://") {
            (true, rest)
        } else if let Some(rest) = strip_prefix_ignore_case(input, "http://") {
            (false, rest)
        } else if input.contains("://") {
            return Err("Only http:// and https:// URLs are supported.".to_string());
        } else {
            (true, input)
        };
        let rest = rest.split('#').next().unwrap_or("");
        let (authority, path) = match rest.find(['/', '?']) {
            Some(index) => (&rest[..index], &rest[index..]),
            None => (rest, "/"),
        };
        let path = if path.starts_with('?') { format!("/{path}") } else { path.to_string() };
        if authority.contains('@') {
            return Err("URLs with a user name or password are not supported.".to_string());
        }

        let default_port = if https { 443 } else { 80 };
        let (host, port) = if let Some(inner) = authority.strip_prefix('[') {
            let (host, after) = inner.split_once(']').ok_or("The IPv6 address is missing a closing bracket.")?;
            let port = match after.strip_prefix(':') {
                Some(port) => port.parse().map_err(|_| "The port in the URL is not valid.".to_string())?,
                None if after.is_empty() => default_port,
                None => return Err("The URL is not valid.".to_string()),
            };
            (host.to_string(), port)
        } else {
            match authority.rsplit_once(':') {
                Some((host, port)) => (host.to_string(), port.parse().map_err(|_| "The port in the URL is not valid.".to_string())?),
                None => (authority.to_string(), default_port),
            }
        };
        if !is_valid_host(&host) {
            return Err("The host name in the URL is not valid.".to_string());
        }
        Ok(Self { https, host: host.to_ascii_lowercase(), port, path: encode_path(&path) })
    }

    fn host_header(&self) -> String {
        let host = if self.host.contains(':') { format!("[{}]", self.host) } else { self.host.clone() };
        if self.port == if self.https { 443 } else { 80 } { host } else { format!("{host}:{}", self.port) }
    }

    fn text(&self) -> String {
        format!("{}://{}{}", if self.https { "https" } else { "http" }, self.host_header(), self.path)
    }

    /// Resolves a `Location` header against this URL.
    fn join(&self, location: &str) -> Result<Self, String> {
        let location = location.trim();
        if location.contains("://") {
            return Self::parse(location);
        }
        let origin = format!("{}://{}", if self.https { "https" } else { "http" }, self.host_header());
        let absolute = if let Some(rest) = location.strip_prefix("//") {
            format!("{}://{rest}", if self.https { "https" } else { "http" })
        } else if location.starts_with('/') {
            format!("{origin}{location}")
        } else {
            let directory = self.path.split('?').next().unwrap_or("/");
            let directory = &directory[..directory.rfind('/').map_or(0, |index| index + 1)];
            format!("{origin}{directory}{location}")
        };
        Self::parse(&absolute)
    }
}

enum Connection {
    Plain(TcpStream),
    Tls(Box<TlsStream>),
}

impl Read for Connection {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        match self {
            Self::Plain(stream) => stream.read(buffer),
            Self::Tls(stream) => stream.read(buffer),
        }
    }
}

impl Write for Connection {
    fn write(&mut self, buffer: &[u8]) -> io::Result<usize> {
        match self {
            Self::Plain(stream) => stream.write(buffer),
            Self::Tls(stream) => stream.write(buffer),
        }
    }

    fn flush(&mut self) -> io::Result<()> {
        match self {
            Self::Plain(stream) => stream.flush(),
            Self::Tls(stream) => stream.flush(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct HttpHeader {
    name: String,
    value: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpTimings {
    dns_ms: f64,
    connect_ms: f64,
    /// `None` for plain http.
    tls_ms: Option<f64>,
    /// Request sent until the first byte of the response.
    wait_ms: f64,
    download_ms: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpHop {
    url: String,
    status: u16,
    location: Option<String>,
    ms: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpResult {
    url: String,
    final_url: String,
    status: u16,
    reason: String,
    http_version: String,
    remote_ip: String,
    /// Negotiated TLS version and cipher for https.
    tls: Option<String>,
    total_ms: f64,
    timings: HttpTimings,
    /// Body bytes received (capped at 2 MiB); 0 for HEAD.
    size_bytes: u64,
    size_truncated: bool,
    headers: Vec<HttpHeader>,
    redirects: Vec<HttpHop>,
}

struct Exchange {
    status: u16,
    reason: String,
    version: String,
    headers: Vec<HttpHeader>,
    remote_ip: IpAddr,
    tls: Option<String>,
    timings: HttpTimings,
    size_bytes: u64,
    size_truncated: bool,
    total: Duration,
}

fn header_value<'a>(headers: &'a [HttpHeader], name: &str) -> Option<&'a str> {
    headers.iter().find(|header| header.name.eq_ignore_ascii_case(name)).map(|header| header.value.as_str())
}

fn find_header_end(buffer: &[u8]) -> Option<usize> {
    buffer.windows(4).position(|window| window == b"\r\n\r\n")
}

fn parse_head(head: &str) -> Result<(String, u16, String, Vec<HttpHeader>), String> {
    let mut lines = head.split("\r\n");
    let status_line = lines.next().unwrap_or("");
    let mut parts = status_line.splitn(3, ' ');
    let version = parts.next().unwrap_or("").to_string();
    let status: u16 = parts
        .next()
        .and_then(|code| code.parse().ok())
        .filter(|_| version.starts_with("HTTP/"))
        .ok_or_else(|| "The server did not answer with valid HTTP.".to_string())?;
    let reason = parts.next().unwrap_or("").trim().to_string();
    let headers = lines
        .filter_map(|line| line.split_once(':'))
        .map(|(name, value)| HttpHeader { name: name.trim().to_string(), value: value.trim().to_string() })
        .collect();
    Ok((version, status, reason, headers))
}

fn request_once(url: &UrlParts, method: &str, insecure: bool) -> Result<Exchange, String> {
    let started = Instant::now();
    let (address, dns) = resolve(&url.host, url.port)?;

    let connect_started = Instant::now();
    let tcp = connect(address)?;
    let connect_time = connect_started.elapsed();

    let (mut connection, tls, tls_time) = if url.https {
        let tls_started = Instant::now();
        let stream = tls_handshake(tcp, &url.host, insecure).map_err(|failure| {
            if failure.trust_problem {
                format!("TLS verification failed: {}. Enable \"Ignore TLS errors\" to inspect the response anyway.", failure.message)
            } else {
                format!("TLS handshake failed: {}", failure.message)
            }
        })?;
        let label = format!("{}, {}", protocol_label(&stream.conn), cipher_label(&stream.conn));
        (Connection::Tls(Box::new(stream)), Some(label), Some(tls_started.elapsed()))
    } else {
        (Connection::Plain(tcp), None, None)
    };

    let request = format!(
        "{method} {} HTTP/1.1\r\nHost: {}\r\nUser-Agent: Iridium/0.1\r\nAccept: */*\r\nAccept-Encoding: identity\r\nConnection: close\r\n\r\n",
        url.path,
        url.host_header()
    );
    connection.write_all(request.as_bytes()).map_err(|error| format!("Could not send the request: {error}"))?;
    connection.flush().ok();

    let sent = Instant::now();
    let mut first_byte: Option<Duration> = None;
    let mut buffer: Vec<u8> = Vec::new();
    let mut chunk = [0u8; 8192];
    let header_end = loop {
        if let Some(end) = find_header_end(&buffer) {
            break end;
        }
        if buffer.len() > MAX_HEADER_BYTES {
            return Err("The response headers are too large.".to_string());
        }
        match connection.read(&mut chunk) {
            Ok(0) => return Err("The connection closed before a response was received.".to_string()),
            Ok(count) => {
                first_byte.get_or_insert_with(|| sent.elapsed());
                buffer.extend_from_slice(&chunk[..count]);
            }
            Err(error) if matches!(error.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut) => {
                return Err("The server did not respond in time.".to_string());
            }
            Err(error) => return Err(format!("Could not read the response: {error}")),
        }
    };
    let wait = first_byte.unwrap_or_else(|| sent.elapsed());
    let (version, status, reason, headers) = parse_head(&String::from_utf8_lossy(&buffer[..header_end]))?;

    let download_started = Instant::now();
    let mut size_bytes = (buffer.len() - header_end - 4) as u64;
    let mut size_truncated = false;
    if method != "HEAD" {
        loop {
            if size_bytes >= MAX_BODY_BYTES {
                size_truncated = true;
                break;
            }
            match connection.read(&mut chunk) {
                Ok(0) => break,
                Ok(count) => size_bytes += count as u64,
                // A server that closes without a TLS close_notify, or a timeout
                // after the headers, still gave us a usable response.
                Err(_) => break,
            }
        }
    } else {
        size_bytes = 0;
    }

    Ok(Exchange {
        status,
        reason,
        version,
        headers,
        remote_ip: address.ip(),
        tls,
        timings: HttpTimings {
            dns_ms: ms(dns),
            connect_ms: ms(connect_time),
            tls_ms: tls_time.map(ms),
            wait_ms: ms(wait),
            download_ms: ms(download_started.elapsed()),
        },
        size_bytes,
        size_truncated,
        total: started.elapsed(),
    })
}

pub fn run_http_check(url: &str, method: &str, follow_redirects: bool, insecure: bool) -> Result<HttpResult, String> {
    let method = match method.trim().to_ascii_uppercase().as_str() {
        "GET" => "GET",
        "HEAD" => "HEAD",
        _ => return Err("Choose GET or HEAD.".to_string()),
    };
    let started = Instant::now();
    let first = UrlParts::parse(url)?;
    let mut current = first.clone();
    let mut redirects: Vec<HttpHop> = Vec::new();

    for _ in 0..=MAX_REDIRECTS {
        let exchange = request_once(&current, method, insecure)?;
        let location = header_value(&exchange.headers, "location").map(str::to_string);
        if follow_redirects && matches!(exchange.status, 301 | 302 | 303 | 307 | 308) {
            if let Some(location) = location {
                redirects.push(HttpHop { url: current.text(), status: exchange.status, location: Some(location.clone()), ms: ms(exchange.total) });
                current = current.join(&location)?;
                continue;
            }
        }
        return Ok(HttpResult {
            url: first.text(),
            final_url: current.text(),
            status: exchange.status,
            reason: exchange.reason,
            http_version: exchange.version,
            remote_ip: exchange.remote_ip.to_string(),
            tls: exchange.tls,
            total_ms: ms(started.elapsed()),
            timings: exchange.timings,
            size_bytes: exchange.size_bytes,
            size_truncated: exchange.size_truncated,
            headers: exchange.headers,
            redirects,
        });
    }
    Err(format!("Stopped after {MAX_REDIRECTS} redirects (possible redirect loop)."))
}

// ------------------------------------------------------------- commands

#[tauri::command]
pub async fn http_check(url: String, method: String, follow_redirects: bool, insecure: bool) -> Result<HttpResult, String> {
    tauri::async_runtime::spawn_blocking(move || run_http_check(&url, &method, follow_redirects, insecure))
        .await
        .map_err(|_| "HTTP check worker failed.".to_string())?
}

#[tauri::command]
pub async fn tls_check(host: String, port: u16) -> Result<TlsResult, String> {
    tauri::async_runtime::spawn_blocking(move || run_tls_check(&host, port))
        .await
        .map_err(|_| "TLS check worker failed.".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        net::TcpListener,
        thread::{self, JoinHandle},
    };

    /// Serves each canned response to one connection, in order.
    fn serve(responses: Vec<&'static str>) -> (u16, JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let handle = thread::spawn(move || {
            for response in responses {
                let (mut stream, _) = listener.accept().unwrap();
                let mut request = [0u8; 2048];
                let _ = stream.read(&mut request);
                stream.write_all(response.as_bytes()).unwrap();
            }
        });
        (port, handle)
    }

    #[test]
    fn parses_urls() {
        let url = UrlParts::parse("https://Example.com:8443/a/b?x=1#frag").unwrap();
        assert_eq!((url.https, url.host.as_str(), url.port, url.path.as_str()), (true, "example.com", 8443, "/a/b?x=1"));
        assert_eq!(UrlParts::parse("example.com").unwrap().text(), "https://example.com/");
        assert_eq!(UrlParts::parse("http://example.com?q=1").unwrap().path, "/?q=1");
        assert_eq!(UrlParts::parse("http://[::1]:3000/x").unwrap().host, "::1");
        assert_eq!(UrlParts::parse("http://[::1]:3000/x").unwrap().text(), "http://[::1]:3000/x");
        assert_eq!(UrlParts::parse("http://example.com/a b").unwrap().path, "/a%20b");
        for bad in ["ftp://example.com", "http://user:pw@example.com", "http://exa mple.com", "http://example.com:99999", "http://"] {
            assert!(UrlParts::parse(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn joins_redirect_locations() {
        let base = UrlParts::parse("http://example.com/dir/page?x=1").unwrap();
        assert_eq!(base.join("/root").unwrap().text(), "http://example.com/root");
        assert_eq!(base.join("next").unwrap().text(), "http://example.com/dir/next");
        assert_eq!(base.join("//other.org/p").unwrap().text(), "http://other.org/p");
        assert_eq!(base.join("https://secure.org/").unwrap().text(), "https://secure.org/");
    }

    #[test]
    fn parses_response_heads() {
        let (version, status, reason, headers) = parse_head("HTTP/1.1 404 Not Found\r\nContent-Type: text/html\r\nX-A:  b ").unwrap();
        assert_eq!((version.as_str(), status, reason.as_str()), ("HTTP/1.1", 404, "Not Found"));
        assert_eq!(header_value(&headers, "content-type"), Some("text/html"));
        assert_eq!(header_value(&headers, "x-a"), Some("b"));
        assert!(parse_head("garbage").is_err());
        assert!(parse_head("HTTP/1.1 abc OK").is_err());
    }

    #[test]
    fn formats_dates_and_matches_names() {
        assert_eq!(format_utc(0), "1970-01-01 00:00:00 UTC");
        assert_eq!(format_utc(1_700_000_000), "2023-11-14 22:13:20 UTC");
        assert_eq!(format_utc(951_782_400), "2000-02-29 00:00:00 UTC");
        assert!(name_matches("www.example.com", "*.example.com"));
        assert!(name_matches("EXAMPLE.com", "example.com"));
        assert!(!name_matches("example.com", "*.example.com"));
        assert!(!name_matches("a.b.example.com", "*.example.com"));
    }

    #[test]
    fn checks_a_plain_http_server() {
        let (port, server) = serve(vec!["HTTP/1.1 200 OK\r\nContent-Length: 5\r\nX-Test: yes\r\nConnection: close\r\n\r\nhello"]);
        let result = run_http_check(&format!("http://127.0.0.1:{port}/path"), "GET", true, false).unwrap();
        server.join().unwrap();
        assert_eq!((result.status, result.reason.as_str(), result.size_bytes), (200, "OK", 5));
        assert_eq!(header_value(&result.headers, "x-test"), Some("yes"));
        assert!(result.tls.is_none() && result.timings.tls_ms.is_none());
        assert_eq!(result.remote_ip, "127.0.0.1");
        assert!(result.redirects.is_empty());
    }

    #[test]
    fn follows_or_reports_redirects() {
        let redirect = "HTTP/1.1 302 Found\r\nLocation: /final\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
        let target = "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok";

        let (port, server) = serve(vec![redirect, target]);
        let followed = run_http_check(&format!("http://127.0.0.1:{port}/start"), "GET", true, false).unwrap();
        server.join().unwrap();
        assert_eq!((followed.status, followed.redirects.len()), (200, 1));
        assert!(followed.final_url.ends_with("/final"));
        assert_eq!((followed.redirects[0].status, followed.redirects[0].location.as_deref()), (302, Some("/final")));

        let (port, server) = serve(vec![redirect]);
        let stopped = run_http_check(&format!("http://127.0.0.1:{port}/start"), "GET", false, false).unwrap();
        server.join().unwrap();
        assert_eq!(stopped.status, 302);
        assert!(stopped.redirects.is_empty());
    }

    #[test]
    fn head_requests_report_no_body() {
        let (port, server) = serve(vec!["HTTP/1.1 200 OK\r\nContent-Length: 1000\r\nConnection: close\r\n\r\n"]);
        let result = run_http_check(&format!("http://127.0.0.1:{port}/"), "HEAD", true, false).unwrap();
        server.join().unwrap();
        assert_eq!((result.status, result.size_bytes), (200, 0));
    }

    #[test]
    fn reports_connection_problems_and_bad_input() {
        let closed = {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            listener.local_addr().unwrap().port()
        };
        assert!(run_http_check(&format!("http://127.0.0.1:{closed}/"), "GET", true, false).is_err());
        assert!(run_http_check("http://127.0.0.1/", "POST", true, false).is_err());
        assert!(run_http_check("ftp://example.com", "GET", true, false).is_err());
        assert!(run_tls_check("bad host", 443).is_err());
        assert!(run_tls_check("example.com", 0).is_err());
    }

    #[test]
    fn detects_a_redirect_loop() {
        let looping = "HTTP/1.1 302 Found\r\nLocation: /again\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
        let (port, server) = serve(vec![looping; MAX_REDIRECTS + 1]);
        let error = run_http_check(&format!("http://127.0.0.1:{port}/"), "GET", true, false).unwrap_err();
        server.join().unwrap();
        assert!(error.contains("redirects"), "{error}");
    }

    /// Needs internet access: `cargo test web_check -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn inspects_real_certificates_and_sites() {
        let ok = run_tls_check("example.com", 443).unwrap();
        println!("{} {} trusted={} match={} chain={}", ok.protocol, ok.cipher, ok.trusted, ok.hostname_matches, ok.certificates.len());
        for cert in &ok.certificates {
            println!("  {} | issuer {} | {} -> {} ({} days) | {} | {} | sans {:?} | ca={} self={}", cert.subject, cert.issuer, cert.not_before, cert.not_after, cert.days_left, cert.public_key, cert.signature_algorithm, cert.sans.len(), cert.is_ca, cert.self_signed);
        }
        assert!(ok.trusted && ok.hostname_matches && ok.certificates[0].days_left > 0);

        let expired = run_tls_check("expired.badssl.com", 443).unwrap();
        println!("expired: {:?} days={}", expired.trust_error, expired.certificates[0].days_left);
        assert!(!expired.trusted && expired.certificates[0].days_left < 0);
        let self_signed = run_tls_check("self-signed.badssl.com", 443).unwrap();
        println!("self-signed: {:?}", self_signed.trust_error);
        assert!(!self_signed.trusted);
        let wrong_host = run_tls_check("wrong.host.badssl.com", 443).unwrap();
        println!("wrong host: {:?} match={}", wrong_host.trust_error, wrong_host.hostname_matches);
        assert!(!wrong_host.trusted && !wrong_host.hostname_matches);

        let page = run_http_check("http://github.com", "GET", true, false).unwrap();
        println!("{} {} -> {} hops={} total={:.0}ms {:?}", page.url, page.status, page.final_url, page.redirects.len(), page.total_ms, page.timings);
        assert_eq!(page.status, 200);
        assert!(page.final_url.starts_with("https://"));
        assert!(run_http_check("https://expired.badssl.com", "GET", true, false).is_err());
        assert!(run_http_check("https://expired.badssl.com", "GET", true, true).is_ok());
    }
}
