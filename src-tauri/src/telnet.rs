//! Minimal Telnet (RFC 854) protocol helpers: option negotiation, input escaping and
//! window-size reporting. The socket handling lives in `terminal.rs`.

pub const IAC: u8 = 255;
const DONT: u8 = 254;
const DO: u8 = 253;
const WONT: u8 = 252;
const WILL: u8 = 251;
const SB: u8 = 250;
const SE: u8 = 240;

const OPT_ECHO: u8 = 1;
const OPT_SGA: u8 = 3;
const OPT_TTYPE: u8 = 24;
const OPT_NAWS: u8 = 31;

const TERMINAL_TYPE: &[u8] = b"xterm-256color";

#[derive(Clone, Copy, PartialEq, Eq)]
enum State {
    Data,
    Iac,
    Negotiate(u8),
    Sub,
    SubIac,
}

pub struct TelnetFilter {
    state: State,
    sub: Vec<u8>,
    local: [bool; 256],
    remote: [bool; 256],
    /// Set when the server asked for window-size reports; the caller sends the size and clears it.
    pub naws_requested: bool,
}

impl Default for TelnetFilter {
    fn default() -> Self {
        Self {
            state: State::Data,
            sub: Vec::new(),
            local: [false; 256],
            remote: [false; 256],
            naws_requested: false,
        }
    }
}

impl TelnetFilter {
    /// Splits received bytes into terminal data (`out`) and protocol answers (`replies`).
    pub fn feed(&mut self, input: &[u8], out: &mut Vec<u8>, replies: &mut Vec<u8>) {
        for &byte in input {
            match self.state {
                State::Data => match byte {
                    IAC => self.state = State::Iac,
                    0 => {}
                    _ => out.push(byte),
                },
                State::Iac => match byte {
                    IAC => {
                        out.push(IAC);
                        self.state = State::Data;
                    }
                    DO | DONT | WILL | WONT => self.state = State::Negotiate(byte),
                    SB => {
                        self.sub.clear();
                        self.state = State::Sub;
                    }
                    _ => self.state = State::Data,
                },
                State::Negotiate(command) => {
                    self.negotiate(command, byte, replies);
                    self.state = State::Data;
                }
                State::Sub => {
                    if byte == IAC {
                        self.state = State::SubIac;
                    } else if self.sub.len() < 512 {
                        self.sub.push(byte);
                    }
                }
                State::SubIac => match byte {
                    SE => {
                        self.finish_subnegotiation(replies);
                        self.state = State::Data;
                    }
                    IAC => {
                        if self.sub.len() < 512 {
                            self.sub.push(IAC);
                        }
                        self.state = State::Sub;
                    }
                    _ => self.state = State::Data,
                },
            }
        }
    }

    fn negotiate(&mut self, command: u8, option: u8, replies: &mut Vec<u8>) {
        let slot = option as usize;
        match command {
            DO => {
                if matches!(option, OPT_TTYPE | OPT_SGA | OPT_NAWS) {
                    if !self.local[slot] {
                        self.local[slot] = true;
                        replies.extend_from_slice(&[IAC, WILL, option]);
                        if option == OPT_NAWS {
                            self.naws_requested = true;
                        }
                    }
                } else {
                    replies.extend_from_slice(&[IAC, WONT, option]);
                }
            }
            DONT => {
                if self.local[slot] {
                    self.local[slot] = false;
                    replies.extend_from_slice(&[IAC, WONT, option]);
                }
            }
            WILL => {
                if matches!(option, OPT_ECHO | OPT_SGA) {
                    if !self.remote[slot] {
                        self.remote[slot] = true;
                        replies.extend_from_slice(&[IAC, DO, option]);
                    }
                } else {
                    replies.extend_from_slice(&[IAC, DONT, option]);
                }
            }
            WONT => {
                if self.remote[slot] {
                    self.remote[slot] = false;
                    replies.extend_from_slice(&[IAC, DONT, option]);
                }
            }
            _ => {}
        }
    }

    fn finish_subnegotiation(&mut self, replies: &mut Vec<u8>) {
        // IAC SB TERMINAL-TYPE SEND IAC SE -> answer with our terminal type.
        if self.sub.as_slice() == [OPT_TTYPE, 1] {
            replies.extend_from_slice(&[IAC, SB, OPT_TTYPE, 0]);
            replies.extend_from_slice(TERMINAL_TYPE);
            replies.extend_from_slice(&[IAC, SE]);
        }
    }
}

/// Escapes user input for the wire: doubles IAC and turns a lone carriage return into CR LF.
pub fn encode_input(data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(data.len() + 2);
    let mut index = 0;
    while index < data.len() {
        let byte = data[index];
        match byte {
            IAC => out.extend_from_slice(&[IAC, IAC]),
            b'\r' => {
                out.extend_from_slice(b"\r\n");
                if data.get(index + 1) == Some(&b'\n') {
                    index += 1;
                }
            }
            _ => out.push(byte),
        }
        index += 1;
    }
    out
}

/// IAC SB NAWS <cols> <rows> IAC SE, with any 255 byte doubled.
pub fn naws_packet(cols: u16, rows: u16) -> Vec<u8> {
    let mut packet = vec![IAC, SB, OPT_NAWS];
    for byte in [cols.to_be_bytes(), rows.to_be_bytes()].concat() {
        packet.push(byte);
        if byte == IAC {
            packet.push(IAC);
        }
    }
    packet.extend_from_slice(&[IAC, SE]);
    packet
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(filter: &mut TelnetFilter, input: &[u8]) -> (Vec<u8>, Vec<u8>) {
        let (mut out, mut replies) = (Vec::new(), Vec::new());
        filter.feed(input, &mut out, &mut replies);
        (out, replies)
    }

    #[test]
    fn passes_text_and_unescapes_iac() {
        let mut filter = TelnetFilter::default();
        let (out, replies) = run(&mut filter, &[b'h', b'i', IAC, IAC, b'\r', 0, b'\n']);
        assert_eq!(out, vec![b'h', b'i', IAC, b'\r', b'\n']);
        assert!(replies.is_empty());
    }

    #[test]
    fn negotiates_options_across_chunks_without_looping() {
        let mut filter = TelnetFilter::default();
        let (out, replies) = run(&mut filter, &[IAC, DO]);
        assert!(out.is_empty() && replies.is_empty());
        let (_, replies) = run(&mut filter, &[OPT_NAWS, IAC, DO, OPT_NAWS, IAC, DO, 99, IAC, WILL, OPT_ECHO, IAC, WILL, 5]);
        assert_eq!(
            replies,
            vec![IAC, WILL, OPT_NAWS, IAC, WONT, 99, IAC, DO, OPT_ECHO, IAC, DONT, 5]
        );
        assert!(filter.naws_requested);
    }

    #[test]
    fn answers_terminal_type_request() {
        let mut filter = TelnetFilter::default();
        let (out, replies) = run(&mut filter, &[IAC, SB, OPT_TTYPE, 1, IAC, SE, b'x']);
        assert_eq!(out, vec![b'x']);
        let mut expected = vec![IAC, SB, OPT_TTYPE, 0];
        expected.extend_from_slice(TERMINAL_TYPE);
        expected.extend_from_slice(&[IAC, SE]);
        assert_eq!(replies, expected);
    }

    #[test]
    fn encodes_input_and_window_size() {
        assert_eq!(encode_input(&[b'a', IAC, b'\r']), vec![b'a', IAC, IAC, b'\r', b'\n']);
        assert_eq!(encode_input(b"x\r\ny"), b"x\r\ny".to_vec());
        assert_eq!(naws_packet(80, 24), vec![IAC, SB, OPT_NAWS, 0, 80, 0, 24, IAC, SE]);
        assert_eq!(naws_packet(255, 24), vec![IAC, SB, OPT_NAWS, 0, IAC, IAC, 0, 24, IAC, SE]);
    }
}
