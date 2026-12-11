use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct UdsRequest {
    pub id: String,
    pub action: String,
    #[serde(default = "default_empty_object")]
    pub params: Value,
    #[serde(default)]
    pub approval_token: Option<String>,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
    #[serde(default)]
    pub stream: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct UdsStreamChunk {
    pub id: String,
    pub event: &'static str,
    pub stream: &'static str,
    pub chunk: String,
}

fn default_empty_object() -> Value {
    Value::Object(serde_json::Map::new())
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct UdsError {
    pub code: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rule: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct UdsResponse {
    pub id: String,
    pub ok: bool,
    pub requires_approval: bool,
    pub data: Option<Value>,
    pub error: Option<UdsError>,
}

impl UdsResponse {
    pub fn ok(id: String, data: Value) -> Self {
        Self {
            id,
            ok: true,
            requires_approval: false,
            data: Some(data),
            error: None,
        }
    }

    pub fn approval_required(id: String, rule: String, message: String) -> Self {
        Self {
            id,
            ok: false,
            requires_approval: true,
            data: None,
            error: Some(UdsError {
                code: "APPROVAL_REQUIRED".to_string(),
                rule: Some(rule),
                message,
            }),
        }
    }

    pub fn err(id: String, code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            id,
            ok: false,
            requires_approval: false,
            data: None,
            error: Some(UdsError {
                code: code.into(),
                rule: None,
                message: message.into(),
            }),
        }
    }
}

/// Deterministic canonical JSON serializer with recursively sorted object keys.
/// Matches `@my-agent/shared`'s `canonicalJson` byte-for-byte for cross-language HMAC binding.
pub fn canonical_json(value: &Value) -> String {
    match value {
        Value::Null => "null".to_string(),
        Value::Bool(b) => if *b { "true" } else { "false" }.to_string(),
        // The sender uses JSON.stringify on double-precision numbers.
        Value::Number(n) => ryu_js::Buffer::new()
            .format_finite(n.as_f64().unwrap())
            .to_string(),
        Value::String(s) => serde_json::to_string(s).unwrap_or_else(|_| "\"\"".to_string()),
        Value::Array(arr) => {
            let items: Vec<String> = arr.iter().map(canonical_json).collect();
            format!("[{}]", items.join(","))
        }
        Value::Object(map) => {
            let mut entries: Vec<(&String, &Value)> = map.iter().collect();
            entries.sort_by(|(a, _), (b, _)| a.encode_utf16().cmp(b.encode_utf16()));
            let body: Vec<String> = entries
                .into_iter()
                .map(|(k, v)| {
                    let key_json = serde_json::to_string(k).unwrap_or_else(|_| "\"\"".to_string());
                    format!("{}:{}", key_json, canonical_json(v))
                })
                .collect();
            format!("{{{}}}", body.join(","))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn canonical_json_matches_typescript_order() {
        let a = json!({ "z": 1, "a": { "d": 4, "c": 3 }, "b": [2, { "y": 9, "x": 8 }] });
        assert_eq!(
            canonical_json(&a),
            r#"{"a":{"c":3,"d":4},"b":[2,{"x":8,"y":9}],"z":1}"#
        );
    }
}
