//! MCP resources: a project's schema and each block's SQL, addressed as
//! `graft://projects/<project>/schema` and
//! `graft://projects/<project>/blocks/<block id>` (segments percent-encoded).

const URI_PREFIX: &str = "graft://projects/";
const SCHEMA_SUFFIX: &str = "/schema";
const BLOCKS_SEGMENT: &str = "/blocks/";

/// What a resource URI designates.
#[derive(Debug, PartialEq)]
pub enum ResourceTarget {
    Schema { project: String },
    Block { project: String, block_id: String },
}

pub fn schema_uri(project: &str) -> String {
    format!("{URI_PREFIX}{}{SCHEMA_SUFFIX}", encode_segment(project))
}

pub fn block_uri(project: &str, block_id: &str) -> String {
    format!(
        "{URI_PREFIX}{}{BLOCKS_SEGMENT}{}",
        encode_segment(project),
        encode_segment(block_id)
    )
}

pub const SCHEMA_URI_TEMPLATE: &str = "graft://projects/{project}/schema";
pub const BLOCK_URI_TEMPLATE: &str = "graft://projects/{project}/blocks/{block_id}";

pub fn parse_resource_uri(uri: &str) -> Option<ResourceTarget> {
    let rest = uri.strip_prefix(URI_PREFIX)?;
    if let Some(project) = rest.strip_suffix(SCHEMA_SUFFIX) {
        return Some(ResourceTarget::Schema {
            project: decode_segment(project)?,
        });
    }
    let (project, block_id) = rest.split_once(BLOCKS_SEGMENT)?;
    Some(ResourceTarget::Block {
        project: decode_segment(project)?,
        block_id: decode_segment(block_id)?,
    })
}

/// Project names may hold spaces, slashes, accents…
fn encode_segment(segment: &str) -> String {
    segment
        .bytes()
        .map(|byte| match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (byte as char).to_string()
            }
            other => format!("%{other:02X}"),
        })
        .collect()
}

fn decode_segment(segment: &str) -> Option<String> {
    let mut bytes = Vec::with_capacity(segment.len());
    let mut input = segment.bytes();
    while let Some(byte) = input.next() {
        if byte != b'%' {
            bytes.push(byte);
            continue;
        }
        let hex = [input.next()?, input.next()?];
        bytes.push(u8::from_str_radix(std::str::from_utf8(&hex).ok()?, 16).ok()?);
    }
    String::from_utf8(bytes).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resource_uris_round_trip() {
        assert_eq!(
            parse_resource_uri(&schema_uri("my shop/é")),
            Some(ResourceTarget::Schema {
                project: "my shop/é".into()
            })
        );
        assert_eq!(
            parse_resource_uri(&block_uri("shop", "block-1")),
            Some(ResourceTarget::Block {
                project: "shop".into(),
                block_id: "block-1".into()
            })
        );
        assert_eq!(parse_resource_uri("file:///etc/passwd"), None);
        assert_eq!(parse_resource_uri("graft://projects/%zz/schema"), None);
    }
}
