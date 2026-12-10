//! Describes open ports: the service commonly registered for a port number and,
//! for scans of this computer, the local process that is listening on it.

use std::collections::HashMap;
#[cfg(any(windows, unix))]
use std::process::Command;

/// A process listening on a local TCP port.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ListeningProcess {
    pub pid: u32,
    pub name: Option<String>,
}

/// Returns the service usually found on `port` as `(name, description)`.
pub fn well_known_service(port: u16) -> Option<(&'static str, &'static str)> {
    let service = match port {
        20 => ("FTP-DATA", "FTP data transfer"),
        21 => ("FTP", "File Transfer Protocol"),
        22 => ("SSH", "Secure Shell remote login and SFTP"),
        23 => ("Telnet", "Unencrypted remote login"),
        25 => ("SMTP", "Mail delivery between servers"),
        53 => ("DNS", "Domain name resolution"),
        67 => ("DHCP", "DHCP server"),
        69 => ("TFTP", "Trivial File Transfer Protocol"),
        80 => ("HTTP", "Web server"),
        88 => ("Kerberos", "Kerberos authentication"),
        110 => ("POP3", "Mail retrieval"),
        111 => ("RPCbind", "ONC RPC port mapper"),
        123 => ("NTP", "Network time"),
        135 => ("MS-RPC", "Windows RPC endpoint mapper"),
        137 => ("NetBIOS-NS", "NetBIOS name service"),
        138 => ("NetBIOS-DGM", "NetBIOS datagram service"),
        139 => ("NetBIOS-SSN", "NetBIOS session / legacy file sharing"),
        143 => ("IMAP", "Mail retrieval"),
        161 => ("SNMP", "Network device monitoring"),
        179 => ("BGP", "Border Gateway Protocol routing"),
        389 => ("LDAP", "Directory service"),
        443 => ("HTTPS", "Secure web server"),
        445 => ("SMB", "Windows file and printer sharing"),
        465 => ("SMTPS", "Mail submission over TLS"),
        514 => ("Syslog", "Remote system logging"),
        515 => ("LPD", "Line printer daemon"),
        548 => ("AFP", "Apple file sharing"),
        587 => ("Submission", "Mail submission"),
        631 => ("IPP", "Internet Printing Protocol / CUPS"),
        636 => ("LDAPS", "Directory service over TLS"),
        873 => ("rsync", "rsync file synchronization"),
        902 => ("VMware", "VMware authentication daemon"),
        989 => ("FTPS-DATA", "FTP data over TLS"),
        990 => ("FTPS", "FTP over TLS"),
        993 => ("IMAPS", "Mail retrieval over TLS"),
        995 => ("POP3S", "Mail retrieval over TLS"),
        1080 => ("SOCKS", "SOCKS proxy"),
        1194 => ("OpenVPN", "OpenVPN tunnel"),
        1433 => ("MSSQL", "Microsoft SQL Server"),
        1521 => ("Oracle", "Oracle database listener"),
        1723 => ("PPTP", "PPTP VPN"),
        1883 => ("MQTT", "IoT message broker"),
        2049 => ("NFS", "Network File System"),
        2179 => ("Hyper-V", "Hyper-V virtual machine console"),
        2375 => ("Docker", "Docker API (unencrypted)"),
        2376 => ("Docker", "Docker API over TLS"),
        3000 => ("Dev server", "Node.js / React / Grafana development server"),
        3128 => ("Squid", "HTTP proxy"),
        3306 => ("MySQL", "MySQL / MariaDB database"),
        3389 => ("RDP", "Windows Remote Desktop"),
        4200 => ("Dev server", "Angular development server"),
        5000 => ("Dev server", "Flask / ASP.NET / UPnP development server"),
        5040 => ("CDP", "Windows Connected Devices Platform"),
        5173 => ("Vite", "Vite development server"),
        5222 => ("XMPP", "Chat client connections"),
        5353 => ("mDNS", "Multicast DNS / Bonjour"),
        5357 => ("WSDAPI", "Windows network device discovery"),
        5432 => ("PostgreSQL", "PostgreSQL database"),
        5672 => ("AMQP", "RabbitMQ message broker"),
        5900 => ("VNC", "Remote desktop (VNC)"),
        5985 => ("WinRM", "Windows Remote Management over HTTP"),
        5986 => ("WinRM", "Windows Remote Management over HTTPS"),
        6379 => ("Redis", "Redis key-value store"),
        6443 => ("Kubernetes", "Kubernetes API server"),
        7680 => ("WUDO", "Windows Update delivery optimization"),
        8000 => ("HTTP-alt", "Alternate web / development server"),
        8080 => ("HTTP-alt", "Alternate web server or proxy"),
        8443 => ("HTTPS-alt", "Alternate secure web server"),
        8888 => ("HTTP-alt", "Jupyter / alternate web server"),
        9000 => ("HTTP-alt", "PHP-FPM / SonarQube / Portainer"),
        9090 => ("Prometheus", "Prometheus monitoring / web console"),
        9092 => ("Kafka", "Apache Kafka broker"),
        9200 => ("Elasticsearch", "Elasticsearch REST API"),
        9418 => ("Git", "Git protocol"),
        11211 => ("Memcached", "Memcached cache"),
        25565 => ("Minecraft", "Minecraft server"),
        27017 => ("MongoDB", "MongoDB database"),
        _ => return None,
    };
    Some(service)
}

/// Extracts the port from an address such as `0.0.0.0:80`, `[::1]:631` or `*:22`.
fn port_of(address: &str) -> Option<u16> {
    address.rsplit_once(':')?.1.parse().ok()
}

#[cfg_attr(not(windows), allow(dead_code))]
/// Parses `netstat -ano` output into `port -> pids` for listening TCP sockets.
/// A listening socket has a wildcard foreign address (`0.0.0.0:0` / `[::]:0`);
/// that is used instead of the State column, which Windows localizes.
pub fn parse_netstat(output: &str) -> HashMap<u16, Vec<u32>> {
    let mut listeners: HashMap<u16, Vec<u32>> = HashMap::new();
    for line in output.lines() {
        let fields: Vec<&str> = line.split_whitespace().collect();
        if fields.len() < 5 || !fields[0].eq_ignore_ascii_case("TCP") {
            continue;
        }
        let foreign = fields[2];
        if foreign != "0.0.0.0:0" && foreign != "[::]:0" {
            continue;
        }
        let (Some(port), Ok(pid)) = (port_of(fields[1]), fields[fields.len() - 1].parse()) else {
            continue;
        };
        let pids = listeners.entry(port).or_default();
        if !pids.contains(&pid) {
            pids.push(pid);
        }
    }
    listeners
}

#[cfg_attr(not(windows), allow(dead_code))]
/// Parses `tasklist /FO CSV /NH` output into `pid -> image name`.
pub fn parse_tasklist(output: &str) -> HashMap<u32, String> {
    output
        .lines()
        .filter_map(|line| {
            let mut fields = line.split("\",\"");
            let name = fields.next()?.trim_start_matches('"');
            let pid = fields.next()?.trim_matches('"').parse().ok()?;
            Some((pid, name.to_string()))
        })
        .collect()
}

#[cfg_attr(windows, allow(dead_code))]
/// Parses `lsof -nP -iTCP -sTCP:LISTEN -Fpcn` output into listening processes.
pub fn parse_lsof(output: &str) -> HashMap<u16, Vec<ListeningProcess>> {
    let mut listeners: HashMap<u16, Vec<ListeningProcess>> = HashMap::new();
    let mut pid = None;
    let mut name: Option<String> = None;
    for line in output.lines() {
        let (tag, value) = line.split_at(line.len().min(1));
        match tag {
            "p" => {
                pid = value.parse().ok();
                name = None;
            }
            "c" => name = Some(value.to_string()),
            "n" => {
                if let (Some(pid), Some(port)) = (pid, port_of(value)) {
                    let processes = listeners.entry(port).or_default();
                    if !processes.iter().any(|process| process.pid == pid) {
                        processes.push(ListeningProcess { pid, name: name.clone() });
                    }
                }
            }
            _ => {}
        }
    }
    listeners
}

#[cfg(any(windows, unix))]
fn run_quiet(program: &str, args: &[&str]) -> Option<String> {
    let mut command = Command::new(program);
    command.args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let output = command.output().ok()?;
    output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).into_owned())
}

/// Lists processes listening on local TCP ports. Returns an empty map when the
/// operating system tools are unavailable; process names are best effort.
pub fn local_listeners() -> HashMap<u16, Vec<ListeningProcess>> {
    #[cfg(windows)]
    {
        let Some(netstat) = run_quiet("netstat", &["-ano"]) else {
            return HashMap::new();
        };
        let names = run_quiet("tasklist", &["/FO", "CSV", "/NH"])
            .map(|output| parse_tasklist(&output))
            .unwrap_or_default();
        parse_netstat(&netstat)
            .into_iter()
            .map(|(port, pids)| {
                let processes = pids
                    .into_iter()
                    .map(|pid| ListeningProcess {
                        pid,
                        name: names.get(&pid).cloned().or_else(|| (pid == 4).then(|| "System".to_string())),
                    })
                    .collect();
                (port, processes)
            })
            .collect()
    }
    #[cfg(all(unix, not(windows)))]
    {
        run_quiet("lsof", &["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpcn"])
            .map(|output| parse_lsof(&output))
            .unwrap_or_default()
    }
    #[cfg(not(any(windows, unix)))]
    {
        HashMap::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_common_services() {
        assert_eq!(well_known_service(22).unwrap().0, "SSH");
        assert_eq!(well_known_service(443).unwrap().0, "HTTPS");
        assert_eq!(well_known_service(5432).unwrap().0, "PostgreSQL");
        assert!(well_known_service(49_999).is_none());
    }

    #[test]
    fn parses_listening_sockets_from_netstat() {
        let output = "\
Active Connections

  Proto  Local Address          Foreign Address        State           PID
  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1736
  TCP    127.0.0.1:1420         0.0.0.0:0              ABHÖREN         9000
  TCP    127.0.0.1:50000        127.0.0.1:1420         ESTABLISHED     1234
  TCP    [::]:135               [::]:0                 LISTENING       1736
  TCP    [::1]:5173             [::]:0                 LISTENING       42
  UDP    0.0.0.0:5353           *:*                                    77
";
        let listeners = parse_netstat(output);
        assert_eq!(listeners[&135], [1736]);
        assert_eq!(listeners[&1420], [9000]);
        assert_eq!(listeners[&5173], [42]);
        assert!(!listeners.contains_key(&50000));
        assert!(!listeners.contains_key(&5353));
    }

    #[test]
    fn parses_tasklist_csv() {
        let output = "\"System Idle Process\",\"0\",\"Services\",\"0\",\"8 K\"\n\"node.exe\",\"9000\",\"Console\",\"1\",\"109,628 K\"\n";
        let names = parse_tasklist(output);
        assert_eq!(names[&9000], "node.exe");
        assert_eq!(names[&0], "System Idle Process");
    }

    #[test]
    fn parses_lsof_field_output() {
        let output = "p101\ncsshd\nn*:22\nn[::]:22\np202\ncnode\nn127.0.0.1:3000\n";
        let listeners = parse_lsof(output);
        assert_eq!(
            listeners[&22],
            [ListeningProcess { pid: 101, name: Some("sshd".to_string()) }]
        );
        assert_eq!(listeners[&3000][0].name.as_deref(), Some("node"));
    }

    #[test]
    fn finds_this_test_process_listening() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let listeners = local_listeners();
        // Best effort: only assert when the OS tool is available.
        if !listeners.is_empty() {
            let processes = &listeners[&port];
            assert!(processes.iter().any(|process| process.pid == std::process::id()));
        }
    }
}
