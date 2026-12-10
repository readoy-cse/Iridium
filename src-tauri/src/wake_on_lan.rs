//! Wake-on-LAN: sends the "magic packet" (6 x 0xFF followed by the MAC address
//! 16 times) as a UDP broadcast so a sleeping machine on the LAN powers on.

use std::net::{IpAddr, SocketAddr, UdpSocket};

const DEFAULT_BROADCAST: &str = "255.255.255.255";

/// Accepts `AA:BB:CC:DD:EE:FF`, `AA-BB-CC-DD-EE-FF`, `AABB.CCDD.EEFF` or `AABBCCDDEEFF`.
fn parse_mac(mac: &str) -> Result<[u8; 6], String> {
    let digits: String = mac
        .trim()
        .chars()
        .filter(|c| !matches!(c, ':' | '-' | '.' | ' '))
        .collect();
    if digits.len() != 12 || !digits.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("Enter a MAC address like AA:BB:CC:DD:EE:FF.".to_string());
    }
    let mut bytes = [0u8; 6];
    for (index, byte) in bytes.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&digits[index * 2..index * 2 + 2], 16).map_err(|e| e.to_string())?;
    }
    Ok(bytes)
}

fn magic_packet(mac: [u8; 6]) -> Vec<u8> {
    let mut packet = vec![0xFF; 6];
    for _ in 0..16 {
        packet.extend(mac);
    }
    packet
}

fn format_mac(mac: [u8; 6]) -> String {
    mac.iter().map(|byte| format!("{byte:02X}")).collect::<Vec<_>>().join(":")
}

fn send_magic_packet(mac: &str, broadcast: &str, port: u16) -> Result<String, String> {
    let mac = parse_mac(mac)?;
    if port == 0 {
        return Err("Enter a UDP port between 1 and 65535 (usually 9 or 7).".to_string());
    }
    let broadcast = if broadcast.trim().is_empty() { DEFAULT_BROADCAST } else { broadcast.trim() };
    let address: IpAddr = broadcast
        .parse()
        .map_err(|_| "The broadcast address must be an IP address such as 255.255.255.255 or 192.168.1.255.".to_string())?;

    let bind = if address.is_ipv4() { "0.0.0.0:0" } else { "[::]:0" };
    let socket = UdpSocket::bind(bind).map_err(|e| format!("Could not open a UDP socket: {e}"))?;
    socket.set_broadcast(true).map_err(|e| format!("Could not enable broadcast: {e}"))?;
    socket
        .send_to(&magic_packet(mac), SocketAddr::new(address, port))
        .map_err(|e| format!("Could not send the packet: {e}"))?;
    Ok(format_mac(mac))
}

/// Returns the normalised MAC address that was woken.
#[tauri::command]
pub fn wake_on_lan(mac: String, broadcast: String, port: u16) -> Result<String, String> {
    send_magic_packet(&mac, &broadcast, port)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn parses_common_mac_formats() {
        let expected = [0xAA, 0xBB, 0xCC, 0x01, 0x02, 0x03];
        for text in ["AA:BB:CC:01:02:03", "aa-bb-cc-01-02-03", "aabb.cc01.0203", "AABBCC010203", " aa:bb:cc:01:02:03 "] {
            assert_eq!(parse_mac(text).unwrap(), expected, "{text}");
        }
        for bad in ["", "AA:BB:CC", "ZZ:BB:CC:01:02:03", "AA:BB:CC:01:02:03:04"] {
            assert!(parse_mac(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn builds_a_102_byte_magic_packet() {
        let mac = [1, 2, 3, 4, 5, 6];
        let packet = magic_packet(mac);
        assert_eq!(packet.len(), 102);
        assert!(packet[..6].iter().all(|byte| *byte == 0xFF));
        assert!(packet[6..].chunks(6).all(|chunk| chunk == mac));
        assert_eq!(format_mac(mac), "01:02:03:04:05:06");
    }

    #[test]
    fn rejects_bad_destinations() {
        assert!(send_magic_packet("AA:BB:CC:01:02:03", "not-an-ip", 9).is_err());
        assert!(send_magic_packet("AA:BB:CC:01:02:03", "255.255.255.255", 0).is_err());
        assert!(send_magic_packet("nope", "255.255.255.255", 9).is_err());
    }

    #[test]
    fn delivers_the_packet_over_udp() {
        let receiver = UdpSocket::bind("127.0.0.1:0").unwrap();
        receiver.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
        let port = receiver.local_addr().unwrap().port();

        let shown = send_magic_packet("aa-bb-cc-01-02-03", "127.0.0.1", port).unwrap();
        assert_eq!(shown, "AA:BB:CC:01:02:03");

        let mut buffer = [0u8; 256];
        let received = receiver.recv(&mut buffer).unwrap();
        assert_eq!(&buffer[..received], magic_packet([0xAA, 0xBB, 0xCC, 1, 2, 3]).as_slice());
    }
}
