//! Wire format of The OpenReadEra Project's bridge (orebridge/StProtocol.h).
//!
//! A request is one command byte, with bit 0x80 set when data follows. A
//! response is a command byte and a result byte. Each datum is a type byte
//! (bit 0x80 when another datum follows) and a 32-bit little-endian value;
//! arrays follow their length value. Strings are NUL-terminated UTF-8 arrays.

use std::io::{Read, Write};

pub const CMD_NOTIF_READY: u8 = 1;
pub const CMD_REQ_OPEN: u8 = 2;
pub const CMD_REQ_QUIT: u8 = 4;
pub const CMD_REQ_PAGE_INFO: u8 = 6;
pub const CMD_REQ_PAGE_FREE: u8 = 12;
pub const CMD_REQ_SMART_CROP: u8 = 22;
pub const CMD_REQ_PAGE_RENDER: u8 = 10;
pub const CMD_REQ_PAGE_TEXT: u8 = 14;
pub const CMD_REQ_OUTLINE: u8 = 16;
pub const CMD_REQ_SET_FONT_CONFIG: u8 = 18;
pub const CMD_REQ_SET_CONFIG: u8 = 20;
pub const CMD_REQ_CRE_PAGE_BY_XPATH: u8 = 24;
pub const CMD_REQ_CRE_PAGE_XPATH: u8 = 26;
pub const CMD_REQ_LINKS: u8 = 32;
pub const CMD_REQ_RANGE_HITBOX: u8 = 40;
pub const CMD_REQ_XPATH_BY_RECT_ID: u8 = 46;
pub const CMD_REQ_SEARCH_PREVIEWS: u8 = 48;
pub const CMD_REQ_SEARCH_HITBOXES: u8 = 50;

const RES_OK: u8 = 0;
const TYPE_WORDS: u8 = 2;
const TYPE_INT: u8 = 3;
const TYPE_FLOAT: u8 = 4;
const TYPE_ARRAY: u8 = 5;
const HAS_NEXT: u8 = 0x80;
const HAS_DATA: u8 = 0x80;
/// A rendered page is width × height × 4 bytes. Refuse anything a phone
/// screen could not produce so a corrupt stream cannot allocate gigabytes.
const MAX_ARRAY: u32 = 256 << 20;

#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    Int(u32),
    Float(f32),
    Words(u16, u16),
    Bytes(Vec<u8>),
}

impl Value {
    pub fn text(text: &str) -> Self {
        let mut bytes = Vec::with_capacity(text.len() + 1);
        bytes.extend_from_slice(text.as_bytes());
        bytes.push(0);
        Value::Bytes(bytes)
    }
}

pub fn encode_request(cmd: u8, args: &[Value]) -> Vec<u8> {
    let mut out = vec![cmd | if args.is_empty() { 0 } else { HAS_DATA }];
    for (index, arg) in args.iter().enumerate() {
        let next = if index + 1 < args.len() { HAS_NEXT } else { 0 };
        match arg {
            Value::Int(v) => {
                out.push(TYPE_INT | next);
                out.extend_from_slice(&v.to_le_bytes());
            }
            Value::Float(v) => {
                out.push(TYPE_FLOAT | next);
                out.extend_from_slice(&v.to_le_bytes());
            }
            Value::Words(a, b) => {
                out.push(TYPE_WORDS | next);
                out.extend_from_slice(&a.to_le_bytes());
                out.extend_from_slice(&b.to_le_bytes());
            }
            Value::Bytes(bytes) => {
                out.push(TYPE_ARRAY | next);
                out.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
                out.extend_from_slice(bytes);
            }
        }
    }
    out
}

pub fn write_request(output: &mut impl Write, cmd: u8, args: &[Value]) -> std::io::Result<()> {
    output.write_all(&encode_request(cmd, args))?;
    output.flush()
}

pub struct Response {
    pub cmd: u8,
    pub result: u8,
    pub data: Vec<Value>,
}

impl Response {
    pub fn ok(self, expected: u8) -> Result<Vec<Value>, String> {
        if self.cmd != expected {
            return Err(format!("Resposta inesperada do motor: {} em vez de {expected}.", self.cmd));
        }
        if self.result != RES_OK {
            return Err(format!("O motor recusou o pedido (código {}).", self.result));
        }
        Ok(self.data)
    }
}

pub fn read_response(input: &mut impl Read) -> std::io::Result<Response> {
    let mut head = [0u8; 2];
    input.read_exact(&mut head)?;
    let mut data = Vec::new();
    let mut more = head[0] & HAS_DATA != 0;
    while more {
        let mut item = [0u8; 5];
        input.read_exact(&mut item)?;
        more = item[0] & HAS_NEXT != 0;
        let raw = [item[1], item[2], item[3], item[4]];
        data.push(match item[0] & 0x7f {
            TYPE_INT => Value::Int(u32::from_le_bytes(raw)),
            TYPE_FLOAT => Value::Float(f32::from_le_bytes(raw)),
            TYPE_WORDS => Value::Words(
                u16::from_le_bytes([raw[0], raw[1]]),
                u16::from_le_bytes([raw[2], raw[3]]),
            ),
            TYPE_ARRAY => {
                let len = u32::from_le_bytes(raw);
                if len > MAX_ARRAY {
                    return Err(std::io::Error::other("Bloco de dados do motor grande demais."));
                }
                let mut bytes = vec![0; len as usize];
                input.read_exact(&mut bytes)?;
                Value::Bytes(bytes)
            }
            other => {
                return Err(std::io::Error::other(format!("Tipo de dado desconhecido: {other}.")))
            }
        });
    }
    Ok(Response { cmd: head[0] & 0x7f, result: head[1], data })
}

/// Reads typed values from a response in order.
pub struct Fields(std::vec::IntoIter<Value>);

impl Fields {
    pub fn new(values: Vec<Value>) -> Self {
        Fields(values.into_iter())
    }
    pub fn is_empty(&self) -> bool {
        self.0.len() == 0
    }
    pub fn int(&mut self) -> Result<u32, String> {
        match self.0.next() {
            Some(Value::Int(v)) => Ok(v),
            other => Err(format!("Esperava um inteiro do motor, recebeu {other:?}.")),
        }
    }
    pub fn float(&mut self) -> Result<f32, String> {
        match self.0.next() {
            Some(Value::Float(v)) => Ok(v),
            other => Err(format!("Esperava um número do motor, recebeu {other:?}.")),
        }
    }
    pub fn words(&mut self) -> Result<(u16, u16), String> {
        match self.0.next() {
            Some(Value::Words(a, b)) => Ok((a, b)),
            other => Err(format!("Esperava um par do motor, recebeu {other:?}.")),
        }
    }
    pub fn bytes(&mut self) -> Result<Vec<u8>, String> {
        match self.0.next() {
            Some(Value::Bytes(v)) => Ok(v),
            other => Err(format!("Esperava dados do motor, recebeu {other:?}.")),
        }
    }
    /// An array of 32-bit floats (EraPDF's page size and crop box).
    pub fn floats(&mut self) -> Result<Vec<f32>, String> {
        let bytes = self.bytes()?;
        Ok(bytes.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect())
    }
    pub fn text(&mut self) -> Result<String, String> {
        let mut bytes = self.bytes()?;
        if let Some(end) = bytes.iter().position(|&b| b == 0) {
            bytes.truncate(end);
        }
        Ok(String::from_utf8_lossy(&bytes).into_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_a_response() {
        // A response is framed like a request with one extra result byte.
        let mut wire = encode_request(
            25,
            &[Value::Int(7), Value::Float(0.5), Value::Words(10, 3), Value::text("/body/p[2]")],
        );
        wire.insert(1, 0);
        let response = read_response(&mut wire.as_slice()).unwrap();
        let mut fields = Fields::new(response.ok(25).unwrap());
        assert_eq!(fields.int().unwrap(), 7);
        assert_eq!(fields.float().unwrap(), 0.5);
        assert_eq!(fields.words().unwrap(), (10, 3));
        assert_eq!(fields.text().unwrap(), "/body/p[2]");
        assert!(fields.is_empty());
    }

    #[test]
    fn reports_refusals() {
        let wire = [CMD_REQ_OPEN + 1, 3];
        let response = read_response(&mut wire.as_slice()).unwrap();
        assert!(response.ok(CMD_REQ_OPEN + 1).is_err());
    }
}
